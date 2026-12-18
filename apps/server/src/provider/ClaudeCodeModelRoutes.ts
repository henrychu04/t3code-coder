import type {
  ModelInfo as ClaudeModelInfo,
  SettingSource,
  Settings as ClaudeSdkSettings,
} from "@anthropic-ai/claude-agent-sdk";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";

import { claudeLocalSettingsDirectory } from "./Drivers/ClaudeHome.ts";
import { type ClaudeModelCatalog, withClaudeCodeModelRoutes } from "./ClaudeModelCatalog.ts";

// Env names that pick the backend, its region, or the model a family alias resolves to.
const MODEL_SETTINGS_ENV_PREFIXES = [
  "ANTHROPIC_",
  "CLAUDE_CODE_USE_",
  "AWS_",
  "CLOUD_ML_",
  "VERTEX_",
];

/** Equal keys mean Claude Code resolves model ids the same way under both settings. */
function claudeModelSettingsKey(settings: ClaudeSdkSettings): string {
  const sortedEntries = (record: Readonly<Record<string, string | undefined>> | undefined) =>
    Object.entries(record ?? {}).toSorted(([a], [b]) => a.localeCompare(b));
  return JSON.stringify([
    settings.availableModels ?? null,
    sortedEntries(settings.modelOverrides),
    sortedEntries(settings.env).filter(([name]) =>
      MODEL_SETTINGS_ENV_PREFIXES.some((prefix) => name.startsWith(prefix)),
    ),
  ]);
}

const NO_MODEL_SETTINGS_KEY = claudeModelSettingsKey({});

// Coder: the Agent SDK is type-only, so the model settings are read from Claude Code's settings
// files (user, project, local) instead of the SDK's `resolveSettings`. Later sources override
// earlier ones field by field, as the key only compares these fields.
const decodeSettingsJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);

const readSettingsFile = Effect.fnUntraced(function* (file: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const contents = yield* fileSystem.readFileString(file).pipe(Effect.option);
  if (Option.isNone(contents)) return {};
  return Option.getOrUndefined(decodeSettingsJson(contents.value)) as ClaudeSdkSettings | undefined;
});

const readModelSettings = Effect.fnUntraced(function* (
  settingSources: ReadonlyArray<SettingSource>,
  cwd: string | null,
) {
  const path = yield* Path.Path;
  const environment = yield* HostProcess.Environment;
  const userDirectory =
    environment.CLAUDE_CONFIG_DIR?.trim() || path.join(yield* HostProcess.HomeDirectory, ".claude");
  const files = settingSources.flatMap((source) => {
    if (source === "user") return [path.join(userDirectory, "settings.json")];
    if (cwd === null) return [];
    if (source === "project") return [path.join(cwd, ".claude", "settings.json")];
    if (source === "local") return [path.join(cwd, ".claude", "settings.local.json")];
    return [];
  });
  let effective: ClaudeSdkSettings = {};
  // oxlint-disable-next-line oxc/no-accumulating-spread -- Coder: at most three settings files
  for (const file of files) {
    const settings = yield* readSettingsFile(file);
    // An unreadable file makes the key unknown, as a failed SDK read did.
    if (settings === undefined) return undefined;
    effective = {
      ...effective,
      ...(settings.availableModels === undefined
        ? {}
        : { availableModels: settings.availableModels }),
      modelOverrides: { ...effective.modelOverrides, ...settings.modelOverrides },
      env: { ...effective.env, ...settings.env },
    };
  }
  return effective;
});

export const resolveClaudeModelSettingsKey = Effect.fn("resolveClaudeModelSettingsKey")(function* (
  settingSources: ReadonlyArray<SettingSource>,
  cwd: string | null,
) {
  // The SDK reads the local file from cwd, Claude Code from the main checkout's root. No key, so
  // no routes, when that root file touches model settings.
  const localDirectory = cwd === null ? null : yield* claudeLocalSettingsDirectory(cwd);
  if (localDirectory !== null && localDirectory !== cwd) {
    const rootLocal = yield* readModelSettings(["local"], localDirectory);
    if (claudeModelSettingsKey(rootLocal ?? {}) !== NO_MODEL_SETTINGS_KEY) return undefined;
  }
  const effective = yield* readModelSettings(settingSources, cwd);
  return effective === undefined ? undefined : claudeModelSettingsKey(effective);
});

type ReportedModel = Pick<ClaudeModelInfo, "value" | "resolvedModel">;

/**
 * Claude Code's reported model ids, applied to a turn only where its cwd resolves model settings
 * as the probe's cwd did. `settle` releases turns waiting for the first probe, whatever its outcome.
 */
export const makeClaudeCodeModelRoutes = Effect.fn("makeClaudeCodeModelRoutes")(function* (
  settingsKey: (cwd: string | null) => Effect.Effect<string | undefined>,
  probeCwd: string,
) {
  const firstProbeSettled = yield* Deferred.make<void>();
  const reported = yield* Ref.make<{
    readonly models: ReadonlyArray<ReportedModel>;
    readonly settingsKey: string | undefined;
  }>({ models: [], settingsKey: undefined });
  return {
    record: Effect.fn("ClaudeCodeModelRoutes.record")(function* (
      models: ReadonlyArray<ReportedModel>,
    ) {
      yield* Ref.set(reported, { models, settingsKey: yield* settingsKey(probeCwd) });
    }),
    settle: Deferred.succeed(firstProbeSettled, undefined).pipe(Effect.asVoid),
    route: Effect.fn("ClaudeCodeModelRoutes.route")(function* (
      base: ClaudeModelCatalog,
      cwd: string | null,
      launchSettings?: ClaudeSdkSettings,
    ) {
      // Leave room for the sequential version and capability probes before falling back once;
      // an expired wait counts as settled so later calls do not wait again.
      yield* Deferred.await(firstProbeSettled).pipe(
        Effect.timeoutOption("2 minutes"),
        Effect.andThen(Deferred.succeed(firstProbeSettled, undefined)),
      );
      if (claudeModelSettingsKey(launchSettings ?? {}) !== NO_MODEL_SETTINGS_KEY) return base;
      const { models, settingsKey: probeKey } = yield* Ref.get(reported);
      const routed = withClaudeCodeModelRoutes(base, models);
      // Project settings can point an alias at another model, so routes hold only where the
      // cwd resolves the same model settings as the probe's.
      if (routed === base || probeKey === undefined) return base;
      return (yield* settingsKey(cwd)) === probeKey ? routed : base;
    }),
  };
});
