import { type ServerConfig, type ServerConfigStreamEvent } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { describe, expect, it } from "vite-plus/test";

import {
  applyServerConfigProjection,
  expandServerConfigStreamEvent,
  reuseUnchanged,
} from "./serverConfigProjection.ts";

describe("reuseUnchanged", () => {
  const provider = (checkedAt: string, skills: ReadonlyArray<string>) => ({
    instanceId: "claude",
    checkedAt,
    models: [{ slug: "opus", name: "Opus" }],
    skills: skills.map((name) => ({ name })),
  });

  it("takes the new value when keys or lengths change", () => {
    const previous = [provider("a", ["x"])];
    const next = reuseUnchanged(previous, [provider("a", ["x", "z"])]);
    expect(next[0]!.skills).toHaveLength(2);
    expect(next[0]!.models).toBe(previous[0]!.models);
    const dropped = reuseUnchanged({ a: 1, b: 2 }, { a: 1 });
    expect(dropped).toEqual({ a: 1 });
  });
});

it("applies published-theme changes and removals without disturbing other config", () => {
  const config = {
    providers: [],
    environment: { capabilities: { environmentThemes: true } },
  } as unknown as ServerConfig;
  const snapshot: ServerConfigStreamEvent = { version: 1, type: "snapshot", config };
  const initial = applyServerConfigProjection(Option.none(), snapshot);
  const themes = [
    { id: "night", name: "Night", appearance: "dark" as const, canvas: "#111", accent: "#f80" },
  ];
  const updated = applyServerConfigProjection(initial, {
    version: 1,
    type: "environmentThemesUpdated",
    payload: { themes },
  });
  expect(Option.getOrThrow(updated).config).toEqual({ ...config, environmentThemes: themes });
  const removed = applyServerConfigProjection(updated, {
    version: 1,
    type: "environmentThemesUpdated",
    payload: { themes: [] },
  });
  // An empty list stays (#36042): undefined means the theme event has not arrived yet.
  expect(Option.getOrThrow(removed).config.environmentThemes).toEqual([]);
  expect(
    applyServerConfigProjection(Option.none(), {
      version: 1,
      type: "environmentThemesUpdated",
      payload: { themes },
    }),
  ).toEqual(Option.none());
});

it("replaces the entire provider array and carries themes across snapshots", () => {
  const config = {
    providers: [],
    environment: { capabilities: { environmentThemes: true } },
  } as unknown as ServerConfig;
  const themes = [
    { id: "night", name: "Night", appearance: "dark" as const, canvas: "#111", accent: "#f80" },
  ];
  const snapshot = { version: 1 as const, type: "snapshot" as const, config };
  const initial = applyServerConfigProjection(Option.none(), snapshot);
  const themed = applyServerConfigProjection(initial, {
    version: 1,
    type: "environmentThemesUpdated",
    payload: { themes },
  });
  expect(
    Option.getOrThrow(applyServerConfigProjection(themed, snapshot)).config.environmentThemes,
  ).toEqual(themes);
  const providers = [{ instanceId: "codex" }] as unknown as ServerConfig["providers"];
  const updated = applyServerConfigProjection(themed, {
    version: 1,
    type: "providerStatuses",
    payload: { providers },
  });
  expect(Option.getOrThrow(updated).config.providers).toEqual(providers);
  const cleared = applyServerConfigProjection(updated, {
    version: 1,
    type: "providerStatuses",
    payload: { providers: [] },
  });
  expect(Option.getOrThrow(cleared).config.providers).toEqual([]);
});

describe("applyServerConfigProjection provider catalogs", () => {
  const provider = (fields: Record<string, unknown>) =>
    ({
      instanceId: "claude",
      checkedAt: "a",
      models: [],
      ...fields,
    }) as unknown as ServerConfig["providers"][number];
  const projection = (providers: ServerConfig["providers"]) =>
    Option.some({
      config: { providers } as unknown as ServerConfig,
      latestEvent: {} as ServerConfigStreamEvent,
      source: "cache" as const,
    });
  const apply = (current: ReturnType<typeof projection>, event: unknown) =>
    Option.getOrThrow(applyServerConfigProjection(current, event as ServerConfigStreamEvent)).config
      .providers[0]!;

  it("keeps held slash commands and skills when the server sends a digest in their place", () => {
    const slashCommands = [{ name: "compact" }];
    const skills = [{ name: "review", path: "/skills/review", enabled: true }];
    const held = provider({
      slashCommands,
      skills,
      catalogDigest: "d1",
      loadedCatalogDigest: "d1",
    });
    const sent = (fields: Record<string, unknown>) =>
      provider({ slashCommands: [], skills: [], catalogDigest: "d1", ...fields });

    const reconnected = apply(projection([held]), {
      type: "snapshot",
      config: { providers: [sent({ checkedAt: "b" })] },
    });
    expect(reconnected).toMatchObject({ checkedAt: "b", loadedCatalogDigest: "d1" });
    expect(reconnected.slashCommands).toBe(slashCommands);
    expect(reconnected.skills).toBe(skills);

    // A changed catalog keeps the stale lists; the old marker says they need a reload.
    const { slashCommands: _c, skills: _s, ...delta } = sent({ catalogDigest: "d2" });
    const changed = apply(projection([held]), {
      type: "providerStatusDeltas",
      payload: { providers: [delta] },
    });
    expect(changed).toMatchObject({ catalogDigest: "d2", loadedCatalogDigest: "d1" });
    expect(changed.skills).toBe(skills);

    // Lists cached before digests existed carry over without a marker.
    const legacy = apply(projection([provider({ slashCommands, skills })]), {
      type: "providerStatuses",
      payload: { providers: [sent({})] },
    });
    expect(legacy.slashCommands).toBe(slashCommands);
    expect(legacy.loadedCatalogDigest).toBeUndefined();
  });
});

describe("expandServerConfigStreamEvent", () => {
  it("puts profiled option descriptors back on a compact snapshot and a provider delta", () => {
    const effort = [{ id: "effort", label: "Effort", type: "boolean" }];
    const providers = [
      {
        instanceId: "claude",
        models: ["opus", "sonnet"].map((slug) => ({
          slug,
          capabilities: { optionProfileId: "p0" },
        })),
      },
    ];
    const modelCapabilityProfiles = { p0: effort };
    const expected = [
      {
        instanceId: "claude",
        models: ["opus", "sonnet"].map((slug) => ({
          slug,
          capabilities: { optionDescriptors: effort },
        })),
      },
    ];

    const snapshot = expandServerConfigStreamEvent({
      version: 1,
      type: "compactSnapshot",
      config: { providers, modelCapabilityProfiles },
    } as unknown as ServerConfigStreamEvent);
    expect(snapshot).toEqual({ version: 1, type: "snapshot", config: { providers: expected } });

    const delta = expandServerConfigStreamEvent({
      version: 1,
      type: "providerStatusDeltas",
      payload: { providers, modelCapabilityProfiles },
    } as unknown as ServerConfigStreamEvent);
    expect(delta).toEqual({
      version: 1,
      type: "providerStatusDeltas",
      payload: { providers: expected },
    });
  });
});
