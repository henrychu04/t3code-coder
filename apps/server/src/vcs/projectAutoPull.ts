import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationProjectShell } from "@t3tools/contracts/orchestrationProject";
import { DEFAULT_SERVER_SETTINGS, type ServerSettings } from "@t3tools/contracts/settings";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as GitWorkflowService from "../git/GitWorkflowService.ts";
import * as GitVcsDriver from "./GitVcsDriver.ts";
import { remoteRefreshFailureDelay } from "./VcsStatusBroadcaster.ts";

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

// A slow scan that succeeds (e.g. a dirty checkout that stays behind) waits this many times its own
// duration, so a huge checkout cannot keep Git busy around the clock.
const AUTO_PULL_DURATION_PACING_FACTOR = 4;
const AUTO_PULL_MAX_PACING_DELAY = Duration.minutes(15);

export interface AutoPullPacing {
  readonly interval: Duration.Duration;
  readonly roots: Map<string, { readonly consecutiveFailures: number; readonly retryAtMs: number }>;
}

export const autoPullProjects = Effect.fn("autoPullProjects")(function* (
  projects: ReadonlyArray<Pick<OrchestrationProjectShell, "id" | "workspaceRoot" | "autoPull">>,
  settings: ServerSettings = DEFAULT_SERVER_SETTINGS,
  pacing?: AutoPullPacing,
) {
  const git = yield* GitVcsDriver.GitVcsDriver;
  const workflow = yield* GitWorkflowService.GitWorkflowService;
  const workspaceRoots = [
    ...new Set(
      projects
        // Coder: retain per-project enablement from the fork settings model.
        .filter((project) => resolveProjectAutoPull(settings, project.id, project.autoPull))
        .map((project) => project.workspaceRoot),
    ),
  ];
  const passStartedAtMs = yield* Clock.currentTimeMillis;
  const dueRoots = pacing
    ? workspaceRoots.filter((cwd) => (pacing.roots.get(cwd)?.retryAtMs ?? 0) <= passStartedAtMs)
    : workspaceRoots;

  yield* Effect.forEach(
    dueRoots,
    (cwd) =>
      Effect.gen(function* () {
        const startedAtMs = yield* Clock.currentTimeMillis;
        let notARepository = false;
        const failure = yield* Effect.gen(function* () {
          // Startup checks once, so it waits for the fetch rather than reading the old references.
          // The remote status is cheap; the working-tree scan runs only for a checkout that is behind.
          const remote = yield* git
            .statusDetailsRemote(cwd, { includeAheadOfDefault: false })
            .pipe(Effect.provideService(GitVcsDriver.AwaitStatusFetch, true));
          const skip = (reason: string) =>
            Effect.logDebug("Skipped automatic project pull", { cwd, reason });
          if (!remote.isRepo) {
            notARepository = true;
            return yield* skip("not-a-repository");
          }
          if (!remote.isDefaultBranch || remote.branch === null)
            return yield* skip("not-on-default-branch");
          if (!remote.hasUpstream) return yield* skip("no-upstream");
          if (remote.aheadCount > 0) return yield* skip("local-commits");
          if (remote.behindCount <= 0) return;

          const result = yield* workflow.autoPullDefaultBranch(cwd, remote.branch);
          if (typeof result === "string") return yield* skip(result);
          yield* Effect.logDebug("Automatic project pull completed", {
            cwd,
            status: result.status,
            refName: result.refName,
          });
        }).pipe(
          Effect.as(undefined),
          Effect.catch((cause) => Effect.succeed({ cause })),
        );
        if (!pacing) {
          if (failure)
            yield* Effect.logWarning("Automatic project pull failed", { cwd, ...failure });
          return;
        }
        const finishedAtMs = yield* Clock.currentTimeMillis;
        const backOff = failure !== undefined || notARepository;
        const consecutiveFailures = backOff
          ? (pacing.roots.get(cwd)?.consecutiveFailures ?? 0) + 1
          : 0;
        const nextDelayMs = Math.max(
          Math.min(
            (finishedAtMs - startedAtMs) * AUTO_PULL_DURATION_PACING_FACTOR,
            Duration.toMillis(AUTO_PULL_MAX_PACING_DELAY),
          ),
          backOff
            ? Duration.toMillis(remoteRefreshFailureDelay(consecutiveFailures, pacing.interval))
            : 0,
        );
        pacing.roots.set(cwd, { consecutiveFailures, retryAtMs: finishedAtMs + nextDelayMs });
        if (failure) {
          yield* Effect.logWarning("Automatic project pull failed", {
            cwd,
            ...failure,
            consecutiveFailures,
            nextDelayMs,
          });
        }
      }),
    { concurrency: 4, discard: true },
  );
});
