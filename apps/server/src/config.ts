// Coder: the helper's configuration is paths under the workspace state directory only; upstream's
// listener, desktop, dev-server, telemetry, and OTLP settings do not exist.
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import { sweepStaleAtomicWriteDirectories } from "@t3tools/shared/atomicWrite";
import { sweepStalePendingAttachments } from "./attachmentStore.ts";
import { markNoCopyOnWrite } from "./noCopyOnWrite.ts";

export interface ServerDerivedPaths {
  readonly stateDir: string;
  readonly environmentThemesDir: string;
  readonly dbPath: string;
  readonly keybindingsConfigPath: string;
  readonly settingsPath: string;
  readonly providerStatusCacheDir: string;
  readonly worktreesDir: string;
  /** Where workflow definition files live. In the home itself: they are the user's own code. */
  readonly workflowsDir: string;
  readonly logsDir: string;
  readonly terminalLogsDir: string;
  readonly environmentIdPath: string;
  readonly secretsDir: string;
  readonly attachmentsDir: string;
  readonly screenshotArtifactsDir: string;
}

export class ServerConfig extends Context.Service<
  ServerConfig,
  ServerDerivedPaths & {
    readonly cwd: string;
    readonly baseDir: string;
  }
>()("t3/config/ServerConfig") {
  static readonly layerTest = (
    cwd: string,
    baseDirOrPrefix: string | { readonly prefix: string },
  ) => layerTest(cwd, baseDirOrPrefix);
}

export const deriveServerPaths = Effect.fn(function* (baseDir: string) {
  const path = yield* Path.Path;
  const stateDir = path.join(baseDir, "userdata");
  const logsDir = path.join(stateDir, "logs");
  return {
    stateDir,
    environmentThemesDir: path.join(stateDir, "themes"),
    dbPath: path.join(stateDir, "statev2.sqlite"),
    keybindingsConfigPath: path.join(stateDir, "keybindings.json"),
    settingsPath: path.join(stateDir, "settings.json"),
    providerStatusCacheDir: path.join(baseDir, "caches"),
    worktreesDir: path.join(baseDir, "worktrees"),
    workflowsDir: path.join(baseDir, "workflows"),
    logsDir,
    terminalLogsDir: path.join(logsDir, "terminals"),
    environmentIdPath: path.join(stateDir, "environment-id"),
    secretsDir: path.join(stateDir, "secrets"),
    attachmentsDir: path.join(baseDir, "attachments"),
    screenshotArtifactsDir: path.join(baseDir, "artifacts"),
  } satisfies ServerDerivedPaths;
});

export const ensureServerDirectories = Effect.fn(function* (paths: ServerDerivedPaths) {
  const fileSystem = yield* FileSystem.FileSystem;
  yield* fileSystem.makeDirectory(paths.stateDir, { recursive: true });
  // Only before the database exists: a No_COW WAL beside an existing copy-on-write database
  // could not be reflinked into one backup folder with it. When unsure, leave the folder as is.
  if (!(yield* fileSystem.exists(paths.dbPath).pipe(Effect.orElseSucceed(() => true)))) {
    yield* Effect.promise(() => markNoCopyOnWrite(paths.stateDir));
  }
  yield* Effect.forEach(
    [
      paths.logsDir,
      paths.terminalLogsDir,
      paths.providerStatusCacheDir,
      paths.worktreesDir,
      paths.attachmentsDir,
    ],
    (directory) => fileSystem.makeDirectory(directory, { recursive: true }),
    { concurrency: "unbounded", discard: true },
  );
  // Logs, traces and the database are written with the process umask; keep them owner-only.
  yield* fileSystem
    .chmod(paths.stateDir, 0o700)
    .pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Could not restrict state directory permissions.", { cause }),
      ),
    );

  // Staged composer images that were never sent expire after a day, as upstream's do.
  sweepStalePendingAttachments({
    attachmentsDir: paths.attachmentsDir,
    nowMs: yield* Clock.currentTimeMillis,
  });

  for (const directory of [paths.stateDir, paths.providerStatusCacheDir]) {
    const { deleted } = yield* sweepStaleAtomicWriteDirectories(directory);
    if (deleted > 0) {
      yield* Effect.logInfo("Removed abandoned atomic-write folders.", { directory, deleted });
    }
  }
});

/** @public Service construction is part of the canonical Effect module API. */
export const layer = (config: ServerConfig["Service"]) =>
  Layer.succeed(ServerConfig, ServerConfig.of(config));

const makeTest = Effect.fn(function* (
  cwd: string,
  baseDirOrPrefix: string | { readonly prefix: string },
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const baseDir =
    typeof baseDirOrPrefix === "string"
      ? baseDirOrPrefix
      : // macOS temp dirs live under the /var -> /private/var symlink; storage cleanup's
        // symlink guards compare resolved paths, so generated test dirs must be real paths.
        yield* fileSystem.realPath(
          yield* fileSystem.makeTempDirectoryScoped({ prefix: baseDirOrPrefix.prefix }),
        );
  const paths = yield* deriveServerPaths(baseDir);
  yield* ensureServerDirectories(paths);
  return ServerConfig.of({ cwd, baseDir, ...paths });
});

export const layerTest = (cwd: string, baseDirOrPrefix: string | { readonly prefix: string }) =>
  Layer.effect(ServerConfig, makeTest(cwd, baseDirOrPrefix));
/** @deprecated Import and use `layerTest` from this module. */
