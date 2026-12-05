import {
  DEFAULT_SERVER_SETTINGS,
  type OrchestrationProjectShell,
  type ProjectId,
  type ServerSettings,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as GitVcsDriver from "./GitVcsDriver.ts";

// Coder: upstream deleted this resolver (#26238) once its own callers moved to
// `resolveProjectSettings`; the fork keeps it to honor legacy project auto-pull opt-ins.
export function resolveProjectAutoPull(
  settings: Pick<
    ServerSettings,
    "defaultAutoPull" | "projectAutoPullOverrides" | "projectSettingsOverrides"
  >,
  projectId: ProjectId,
  legacyAutoPull: boolean | undefined,
): boolean {
  return (
    settings.projectSettingsOverrides[projectId]?.defaultAutoPull ??
    settings.projectAutoPullOverrides[projectId] ??
    (legacyAutoPull === true || settings.defaultAutoPull)
  );
}

export const autoPullProjects = Effect.fn("autoPullProjects")(function* (
  projects: ReadonlyArray<Pick<OrchestrationProjectShell, "id" | "workspaceRoot" | "autoPull">>,
  settings: ServerSettings = DEFAULT_SERVER_SETTINGS,
) {
  const git = yield* GitVcsDriver.GitVcsDriver;
  const workspaceRoots = [
    ...new Set(
      projects
        // Coder: retain per-project enablement from the fork settings model.
        .filter((project) => resolveProjectAutoPull(settings, project.id, project.autoPull))
        .map((project) => project.workspaceRoot),
    ),
  ];

  yield* Effect.forEach(
    workspaceRoots,
    (cwd) =>
      Effect.gen(function* () {
        // Startup checks once, so it waits for the fetch rather than reading the old references.
        // The remote status is cheap; the working-tree scan runs only for a checkout that is behind.
        const remote = yield* git
          .statusDetailsRemote(cwd, { includeAheadOfDefault: false })
          .pipe(Effect.provideService(GitVcsDriver.AwaitStatusFetch, true));
        const skip = (reason: string) =>
          Effect.logDebug("Skipped automatic project pull", { cwd, reason });
        if (!remote.isRepo) return yield* skip("not-a-repository");
        if (!remote.isDefaultBranch) return yield* skip("not-on-default-branch");
        if (!remote.hasUpstream) return yield* skip("no-upstream");
        if (remote.aheadCount > 0) return yield* skip("local-commits");
        if (remote.behindCount <= 0) return;

        const local = yield* git.statusDetailsLocal(cwd, { includeDivergence: false });
        if (local.hasWorkingTreeChanges) return yield* skip("working-tree-changes");

        const result = yield* git.pullCurrentBranch(cwd);
        yield* Effect.logDebug("Automatic project pull completed", {
          cwd,
          status: result.status,
          refName: result.refName,
        });
      }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("Automatic project pull failed", {
            cwd,
            cause,
          }),
        ),
      ),
    { concurrency: 4, discard: true },
  );
});
