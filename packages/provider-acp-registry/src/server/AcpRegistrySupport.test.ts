import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { resolveProviderInstanceEnabled } from "@t3tools/contracts/settings";
import { AcpRegistrySettings } from "../settings.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as AcpRegistrySupport from "./AcpRegistrySupport.ts";

// Coder: upstream's local-command cases; the registry, its downloads, and its installs are not
// carried.
const decodeAcpRegistrySettings = Schema.decodeSync(AcpRegistrySettings);

function layerResolver(environment: NodeJS.ProcessEnv = process.env) {
  return Layer.mergeAll(
    NodeServices.layer,
    Layer.succeed(HostProcess.Platform, "linux"),
    Layer.succeed(HostProcess.Architecture, "x64"),
    Layer.succeed(HostProcess.Environment, environment),
  );
}

describe("AcpRegistryCatalog", () => {
  it("defaults to Kilo Code's ACP command", () => {
    expect(decodeAcpRegistrySettings({})).toMatchObject({
      commandPath: "kilo",
      commandArgs: ["acp"],
    });
  });

  it("starts disabled in the shared settings resolution, matching its schema default", () => {
    expect(decodeAcpRegistrySettings({}).enabled).toBe(false);
    expect(
      resolveProviderInstanceEnabled({
        driver: ProviderDriverKind.make("acpRegistry"),
        config: {},
      }),
    ).toBe(false);
  });

  it.effect("resolves a local command on the selected environment", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const cacheDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-acp-local-" });
      const commandPath = `${cacheDir}/dsh`;
      yield* fileSystem.writeFileString(commandPath, "#!/bin/sh\n");
      yield* fileSystem.chmod(commandPath, 0o755);
      const hostEnvironment = { PATH: "/missing-host-bin", INHERITED: "host", OVERRIDE: "host" };
      const environment = { ...hostEnvironment, PATH: cacheDir, OVERRIDE: "provider" };
      const resolver = yield* AcpRegistrySupport.makeAcpRegistryCatalog().pipe(
        Effect.provideService(HostProcess.Environment, hostEnvironment),
        Effect.provideService(HostProcess.HomeDirectory, cacheDir),
      );
      const localSettings = decodeAcpRegistrySettings({
        commandPath: "dsh",
        commandArgs: ["--profile", "acp", "", " spaced ", "$(touch injected); $VALUE"],
      });

      expect(yield* resolver.inspect(localSettings)).toMatchObject({ status: "missing_runner" });
      expect(yield* resolver.inspect(localSettings, environment)).toEqual({
        status: "ready",
        agentId: "dsh",
        version: null,
        distribution: "local",
      });
      const resolved = yield* resolver.resolve(localSettings, "/workspace", environment);
      expect(resolved).toEqual({
        distribution: "local",
        spawn: {
          command: commandPath,
          args: ["--profile", "acp", "", " spaced ", "$(touch injected); $VALUE"],
          cwd: "/workspace",
          env: environment,
          shell: false,
        },
      });
      const homeSettings = decodeAcpRegistrySettings({ commandPath: "~/dsh" });
      expect((yield* resolver.resolve(homeSettings, "/workspace")).spawn.command).toBe(commandPath);
    }).pipe(Effect.scoped, Effect.provide(layerResolver())),
  );

  it.effect("reports missing or non-executable local commands", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const cacheDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-acp-local-missing-",
      });
      const resolver = yield* AcpRegistrySupport.makeAcpRegistryCatalog();
      const environment = { PATH: cacheDir };
      const unconfigured = decodeAcpRegistrySettings({ commandPath: "" });
      expect(yield* resolver.inspect(unconfigured, environment)).toEqual({
        status: "unconfigured",
      });
      expect(
        yield* resolver.resolve(unconfigured, "/workspace", environment).pipe(Effect.flip),
      ).toMatchObject({ reason: "agent_not_configured" });

      const nonExecutable = `${cacheDir}/non-executable`;
      yield* fileSystem.writeFileString(nonExecutable, "#!/bin/sh\n");
      yield* fileSystem.chmod(nonExecutable, 0o644);
      for (const commandPath of ["kilo", `${cacheDir}/missing`, cacheDir, nonExecutable]) {
        const localSettings = decodeAcpRegistrySettings({ commandPath });
        expect(yield* resolver.inspect(localSettings, environment)).toEqual({
          status: "missing_runner",
          version: null,
          distribution: "local",
        });
        expect(
          yield* resolver.resolve(localSettings, "/workspace", environment).pipe(Effect.flip),
        ).toMatchObject({
          reason: "runner_unavailable",
          detail: "Local ACP executable is not available on this environment's PATH.",
        });
      }
    }).pipe(Effect.scoped, Effect.provide(layerResolver())),
  );
});
