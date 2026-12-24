// Coder: only #41086's program check is carried. The CLI transport (`ClaudeCli.ts`) spawns the
// workspace's `claude` itself, so upstream's SDK executable resolution for Windows shims is not.
// oxlint-disable effecttsgo/node-builtin-import -- reads the link of an installed binary synchronously
import * as NodeFS from "node:fs";

import * as HostProcess from "@t3tools/shared/HostProcess";
import { SpawnExecutableResolution } from "@t3tools/shared/shell";
import * as Effect from "effect/Effect";

/**
 * Returns an effect reading the identity of the installed Claude program.
 * Updates repoint the installed link to a new version file, or on Windows swap
 * the file in place, so the identity covers both the real path and the file.
 */
export const claudeProgramReader = Effect.fn("claudeProgramReader")(function* (
  binaryPath: string,
  environment: NodeJS.ProcessEnv,
): Effect.fn.Return<Effect.Effect<string | undefined>> {
  const platform = yield* HostProcess.Platform;
  const resolveExecutable = yield* SpawnExecutableResolution;
  return Effect.promise(async () => {
    try {
      const resolved = await resolveExecutable(binaryPath, platform, environment);
      if (resolved === undefined) return undefined;
      const program = await NodeFS.promises.realpath(resolved);
      const { ino, size, mtimeMs } = await NodeFS.promises.stat(program);
      return [program, ino, size, mtimeMs].join("\0");
    } catch {
      return undefined;
    }
  });
});

/**
 * Reports whether an update replaced the program a live CLI process started
 * from. An unreadable program on either side reports no update.
 */
export const claudeProgramWasReplaced = (
  startedFrom: string | undefined,
  now: string | undefined,
): boolean => startedFrom !== undefined && now !== undefined && startedFrom !== now;
