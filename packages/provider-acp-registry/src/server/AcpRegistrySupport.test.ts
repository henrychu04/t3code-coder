import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { ProviderDriverKind, resolveProviderInstanceEnabled } from "@t3tools/contracts";
import { AcpRegistrySettings } from "../settings.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { SpawnExecutableResolution } from "@t3tools/shared/shell";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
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
    Layer.succeed(HostProcess.LinuxLibc, "gnu"),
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
    }).pipe(Effect.scoped, Effect.provide(layerResolver())),
  );

  it.effect("resolves a local executable path and inherits the host environment", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const cacheDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-acp-local-path-" });
      const commandPath = `${cacheDir}/dsh wrapper`;
      yield* fileSystem.writeFileString(commandPath, "#!/bin/sh\n");
      yield* fileSystem.chmod(commandPath, 0o755);
      const environment = { PATH: "/unused", INHERITED: "host" };
      const resolver = yield* AcpRegistrySupport.makeAcpRegistryCatalog().pipe(
        Effect.provideService(HostProcess.Environment, environment),
      );
      const resolved = yield* resolver.resolve(
        decodeAcpRegistrySettings({
          commandPath: (yield* Path.Path).relative(process.cwd(), commandPath),
          commandArgs: [],
        }),
        "/workspace",
      );

      expect(resolved.spawn).toMatchObject({
        args: [],
        cwd: "/workspace",
        env: environment,
        shell: false,
      });
      expect((yield* Path.Path).isAbsolute(resolved.spawn.command)).toBe(true);
      expect(yield* fileSystem.realPath(resolved.spawn.command)).toBe(
        yield* fileSystem.realPath(commandPath),
      );

      yield* fileSystem.makeDirectory(`${cacheDir}/target/nested`, { recursive: true });
      yield* fileSystem.writeFileString(
        `${cacheDir}/target/dsh wrapper`,
        "#!/bin/sh\necho target\n",
      );
      yield* fileSystem.chmod(`${cacheDir}/target/dsh wrapper`, 0o755);
      yield* fileSystem.symlink(`${cacheDir}/target/nested`, `${cacheDir}/link`);
      const symlinkCommand = `${cacheDir}/link/../dsh wrapper`;
      for (const command of [
        symlinkCommand,
        `${(yield* Path.Path).relative(process.cwd(), cacheDir)}/link/../dsh wrapper`,
      ]) {
        const throughSymlink = yield* resolver.resolve(
          decodeAcpRegistrySettings({ commandPath: command }),
          "/workspace",
        );
        expect((yield* Path.Path).isAbsolute(throughSymlink.spawn.command)).toBe(true);
        expect(yield* fileSystem.readFileString(throughSymlink.spawn.command)).toBe(
          "#!/bin/sh\necho target\n",
        );
      }

      for (const extension of [".cmd", ".BAT"]) {
        const windowsResolver = yield* AcpRegistrySupport.makeAcpRegistryCatalog().pipe(
          Effect.provideService(HostProcess.Platform, "win32"),
          Effect.provideService(SpawnExecutableResolution, async () => `C:\\bin\\dsh${extension}`),
        );
        const localSettings = decodeAcpRegistrySettings({ commandPath: "dsh" });
        for (const failure of [
          yield* windowsResolver.inspect(localSettings).pipe(Effect.flip),
          yield* windowsResolver.resolve(localSettings, "/workspace").pipe(Effect.flip),
        ]) {
          expect(failure).toMatchObject({
            reason: "runner_unavailable",
            detail: expect.stringContaining("node.exe"),
          });
        }
      }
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

describe("on a Windows host", () => {
  // Node's report walks worker threads and can corrupt the heap on Windows (nodejs/node#67133).
  it.effect("never builds a Node diagnostic report to detect Linux libc", () => {
    const getReport = vi.spyOn(process.report, "getReport");
    return Effect.gen(function* () {
      const cacheDir = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
      yield* AcpRegistrySupport.makeAcpRegistryCatalog({
        cacheDir,
        toolsDir: `${cacheDir}/tools`,
        registryUrl,
      });
      yield* AcpRegistrySupport.acpRegistryManagedBinaryDirectories({
        cacheDir,
        toolsDir: `${cacheDir}/tools`,
        platform: "win32",
        architecture: "x64",
      });
      expect(getReport).not.toHaveBeenCalled();
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          NodeServices.layer,
          NodeCrypto.layer,
          TestProviderHost.layer().pipe(
            Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
          ),
          Layer.succeed(HostProcess.Platform, "win32"),
          Layer.succeed(HostProcess.Architecture, "x64"),
          Layer.succeed(
            HttpClient.HttpClient,
            HttpClient.make(() => Effect.die("no network")),
          ),
        ),
      ),
      Effect.ensuring(Effect.sync(() => getReport.mockRestore())),
    );
  });
});
