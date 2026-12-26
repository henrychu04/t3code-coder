import { assert, it, expect } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationProjectShell } from "@t3tools/contracts/orchestrationProject";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import * as GitWorkflowService from "../git/GitWorkflowService.ts";
import * as GitVcsDriver from "./GitVcsDriver.ts";
import { type AutoPullPacing, autoPullProjects } from "./projectAutoPull.ts";

const project = {
  id: ProjectId.make("project"),
  workspaceRoot: "/repo",
  autoPull: true,
} as OrchestrationProjectShell;
const eligible = {
  isRepo: true,
  isDefaultBranch: true,
  branch: "main",
  hasUpstream: true,
  aheadCount: 0,
  behindCount: 1,
} as GitVcsDriver.GitRemoteStatusDetails;

it.effect.each([
  ["eligible", {}, true],
  ["not a repository", { isRepo: false }, false],
  ["feature branch", { isDefaultBranch: false }, false],
  ["no upstream", { hasUpstream: false }, false],
  ["local commits", { aheadCount: 1 }, false],
  ["already current", { behindCount: 0 }, false],
] as const)("startup auto-pull: %s", ([_name, changes, expected]) => {
  const pulls: string[] = [];
  return autoPullProjects([project]).pipe(
    Effect.provide(
      Layer.mergeAll(
        Layer.mock(GitVcsDriver.GitVcsDriver)({
          statusDetailsRemote: () => Effect.succeed({ ...eligible, ...changes }),
        }),
        // Coder: #52950 checks the working tree and pulls under the checkout's lock in here.
        Layer.mock(GitWorkflowService.GitWorkflowService)({
          autoPullDefaultBranch: (cwd) =>
            Effect.sync(() => {
              pulls.push(cwd);
              return { status: "pulled" as const, refName: "main", upstreamRef: "origin/main" };
            }),
        }),
      ),
    ),
    Effect.tap(() => Effect.sync(() => expect(pulls).toEqual(expected ? ["/repo"] : []))),
  );
});

it.effect("startup auto-pull respects per-project enablement and deduplicates roots", () => {
  const reads: string[] = [];
  return autoPullProjects(
    [
      { ...project, autoPull: false, workspaceRoot: "/disabled" },
      project,
      { ...project, id: ProjectId.make("duplicate") },
    ],
    DEFAULT_SERVER_SETTINGS,
  ).pipe(
    Effect.provide(
      Layer.mergeAll(
        Layer.mock(GitVcsDriver.GitVcsDriver)({
          statusDetailsRemote: (cwd) =>
            Effect.sync(() => {
              reads.push(cwd);
              return { ...eligible, behindCount: 0 };
            }),
        }),
        Layer.mock(GitWorkflowService.GitWorkflowService)({}),
      ),
    ),
    Effect.tap(() => Effect.sync(() => expect(reads).toEqual(["/repo"]))),
  );
});

it.effect("automatic pull backs off failing checkouts and paces slow ones", () =>
  Effect.gen(function* () {
    const attempts: string[] = [];
    let slowFails = true;
    let bigScan = Duration.seconds(20);
    const git = Layer.mock(GitVcsDriver.GitVcsDriver)({
      statusDetailsRemote: (cwd: string) =>
        Effect.suspend(() => {
          attempts.push(cwd);
          if (cwd === "/big") {
            return TestClock.adjust(bigScan).pipe(
              Effect.as({ isRepo: true, isDefaultBranch: false, branch: "feature" } as never),
            );
          }
          return cwd === "/slow" && slowFails
            ? Effect.fail(new Error("Git command timed out.") as never)
            : Effect.succeed({
                isRepo: true,
                branch: "main",
                isDefaultBranch: true,
                hasUpstream: true,
                aheadCount: 0,
                behindCount: 0,
              } as never);
        }),
    });
    const workflow = Layer.mock(GitWorkflowService.GitWorkflowService)({});
    const projects = ["/slow", "/fast"].map(
      (workspaceRoot) => ({ id: ProjectId.make(workspaceRoot), workspaceRoot }) as never,
    );
    const pacing: AutoPullPacing = {
      interval: Duration.seconds(30),
      roots: new Map(),
    };
    const pass = autoPullProjects(
      projects,
      { ...DEFAULT_SERVER_SETTINGS, defaultAutoPull: true },
      pacing,
    ).pipe(Effect.provide([git, workflow]));
    const passAfter = (seconds: number) =>
      Effect.gen(function* () {
        attempts.length = 0;
        yield* TestClock.adjust(Duration.seconds(seconds));
        yield* pass;
        return [...attempts].sort();
      });

    yield* pass;
    // Failures wait 30 s, 60 s, 120 s, ... before the next try; healthy roots keep every pass.
    assert.deepStrictEqual(yield* passAfter(30), ["/fast", "/slow"]);
    assert.deepStrictEqual(yield* passAfter(30), ["/fast"]);
    assert.deepStrictEqual(yield* passAfter(30), ["/fast", "/slow"]);
    assert.deepStrictEqual(yield* passAfter(60), ["/fast"]);
    slowFails = false;
    assert.deepStrictEqual(yield* passAfter(60), ["/fast", "/slow"]);
    assert.strictEqual(pacing.roots.get("/slow")?.consecutiveFailures, 0);
    assert.deepStrictEqual(yield* passAfter(30), ["/fast", "/slow"]);

    // A scan that succeeds but takes 20 s waits 4x its duration (80 s) before the next one.
    const projectsBig = [{ id: ProjectId.make("/big"), workspaceRoot: "/big" }] as never;
    const bigPass = autoPullProjects(
      projectsBig,
      { ...DEFAULT_SERVER_SETTINGS, defaultAutoPull: true },
      pacing,
    ).pipe(Effect.provide([git, workflow]));
    const bigPassAfter = (seconds: number) =>
      Effect.gen(function* () {
        attempts.length = 0;
        yield* TestClock.adjust(Duration.seconds(seconds));
        yield* bigPass;
        return attempts.length;
      });
    yield* bigPass;
    bigScan = Duration.zero;
    assert.strictEqual(yield* bigPassAfter(30), 0);
    assert.strictEqual(yield* bigPassAfter(30), 0);
    assert.strictEqual(yield* bigPassAfter(30), 1);
    // Once the scan is fast again, it runs on every pass.
    assert.strictEqual(yield* bigPassAfter(30), 1);
  }),
);

it.effect("automatic pull backs off a project folder that is gone or not a repository", () =>
  Effect.gen(function* () {
    const attempts: string[] = [];
    const git = Layer.mock(GitVcsDriver.GitVcsDriver)({
      statusDetailsRemote: (cwd) =>
        Effect.sync(() => {
          attempts.push(cwd);
          return {
            ...eligible,
            isRepo: false,
            branch: null,
            hasUpstream: false,
            isDefaultBranch: false,
          };
        }),
    });
    const workflow = Layer.mock(GitWorkflowService.GitWorkflowService)({});
    const pacing: AutoPullPacing = { interval: Duration.seconds(30), roots: new Map() };
    const pass = autoPullProjects(
      [{ ...project, workspaceRoot: "/gone" }],
      { ...DEFAULT_SERVER_SETTINGS, defaultAutoPull: true },
      pacing,
    ).pipe(Effect.provide([git, workflow]));
    yield* pass;
    for (let i = 0; i < 5; i++) {
      yield* TestClock.adjust(Duration.seconds(30));
      yield* pass;
    }
    assert.isAbove(attempts.length, 0);
    assert.isBelow(attempts.length, 6);
  }),
);
