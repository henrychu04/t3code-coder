import {
  EnvironmentId,
  ProjectId,
  PullRequestOperationError,
  SourceControlProviderKind,
  WS_METHODS,
  type PullRequestListInput,
  type PullRequestListEntry,
} from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as PubSub from "effect/PubSub";
import * as Deferred from "effect/Deferred";
import * as Exit from "effect/Exit";
import * as Latch from "effect/Latch";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as PubSub from "effect/PubSub";
import { RpcClientError } from "effect/rpc";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { vi } from "vite-plus/test";

import {
  AVAILABLE_CONNECTION_STATE,
  ConnectionTarget,
  type PreparedConnection,
  type SupervisorConnectionState,
} from "../connection/model.ts";
import * as EnvironmentRegistry from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import type { WsRpcProtocolClient } from "../rpc/protocol.ts";
import type { RpcSession } from "../rpc/session.ts";
import {
  applyPullRequestSummaryEdits,
  createLinkedPullRequestSummaryAtomFamily,
  createPullRequestEnvironmentAtoms,
  editHeldPullRequestListEntries,
  heldPullRequestListEntriesAtom,
  pullRequestHostAnswer,
  pullRequestPendingEditsAtom,
  pullRequestPendingEditsFor,
} from "./pullRequests.ts";
import { executeAtomQuery } from "./runtime.ts";

class MutationRefused extends Schema.TaggedError<MutationRefused>()("MutationRefused", {}) {}

// Coder: one connection target; upstream's cross-environment routing tests (shared probes,
// alternates, routed viewed marks and writes) are not carried with that routing.
const TARGET = new ConnectionTarget({
  environmentId: EnvironmentId.make("environment-1"),
  label: "Test environment",
  httpBaseUrl: "https://environment.example.test",
  wsBaseUrl: "wss://environment.example.test",
});

function session(client: WsRpcProtocolClient): RpcSession {
  return {
    client: {
      ...client,
      [WS_METHODS.pullRequestsInvalidate]:
        client[WS_METHODS.pullRequestsInvalidate] ?? (() => Effect.void),
    },
    initialConfig: client[WS_METHODS.serverGetConfig]?.({}).pipe(Effect.orDie) ?? Effect.never,
    subscribeServerConfig: (input = {}) => client.subscribeServerConfig(input),
    ready: Effect.void,
    probe: Effect.void,
    inboundFrames: Effect.succeed(0),
    awaitingReply: Effect.succeed(false),
    closed: Effect.never,
  };
}

// Coder: one connection target and no query store, so the local client and origin are unused.
const makeTestRuntime = Effect.fn("makeTestRuntime")(function* (
  client: WsRpcProtocolClient,
  _localClient?: WsRpcProtocolClient,
  _localOrigin = false,
  onAnswer: Parameters<typeof createPullRequestEnvironmentAtoms>[1] = {},
) {
  const connectionState: SupervisorConnectionState = {
    ...AVAILABLE_CONNECTION_STATE,
    desired: true,
    network: "online",
    phase: "connected",
    attempt: 1,
    generation: 1,
  };
  const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
    target: TARGET,
    state: yield* SubscriptionRef.make(connectionState),
    session: yield* SubscriptionRef.make(Option.some(session(client))),
    prepared: yield* SubscriptionRef.make(Option.none<PreparedConnection>()),
    connect: Effect.void,
    disconnect: Effect.void,
    retryNow: Effect.void,
  } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"]);
  const environmentRegistry = EnvironmentRegistry.EnvironmentRegistry.of({
    run: (_environmentId, effect) =>
      Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
    runStream: (_environmentId, stream) =>
      Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
    followStream: (_environmentId, stream) =>
      Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
  } as EnvironmentRegistry.EnvironmentRegistry["Service"]);
  const runtime = Atom.runtime(
    Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, environmentRegistry),
  );
  const atoms = createPullRequestEnvironmentAtoms(runtime, onAnswer);
  const registry = yield* Effect.acquireRelease(Effect.sync(AtomRegistry.make), (registry) =>
    Effect.sync(() => registry.dispose()),
  );
  return { runtime, atoms, registry, supervisor };
});

it.effect("keeps concurrent diff file reads on different hosts separate", () =>
  Effect.gen(function* () {
    const release = yield* Latch.make();
    const started = yield* Latch.make();
    const calls: string[] = [];
    const client = {
      [WS_METHODS.pullRequestsDiffFileContents]: (input: { readonly host: string }) =>
        Effect.gen(function* () {
          calls.push(input.host);
          yield* started.open;
          yield* release.await;
          return { oldContents: "", newContents: input.host };
        }),
    } as unknown as WsRpcProtocolClient;
    const { atoms, registry } = yield* makeTestRuntime(client);
    const input = {
      projectId: ProjectId.make("project-1"),
      repository: "acme/web",
      number: 1,
      changeType: "change",
      oldPath: "src/app.ts",
      newPath: "src/app.ts",
    } as const;
    const first = yield* Effect.forkChild(
      Effect.exit(
        atoms.diffFileContents.run(registry, {
          environmentId: TARGET.environmentId,
          input: { ...input, host: "github.com" },
        }),
      ),
      { startImmediately: true },
    );
    yield* started.await;
    const second = yield* Effect.forkChild(
      Effect.exit(
        atoms.diffFileContents.run(registry, {
          environmentId: TARGET.environmentId,
          input: { ...input, host: "github.example.com" },
        }),
      ),
      { startImmediately: true },
    );
    yield* release.open;

    const results = yield* Fiber.joinAll([first, second]);
    expect(results).toMatchObject([
      { _tag: "Success", value: { newContents: "github.com" } },
      { _tag: "Success", value: { newContents: "github.example.com" } },
    ]);
    expect(calls).toEqual(["github.com", "github.example.com"]);
  }),
);

it.effect("resends a diff file read after its connection was lost", () =>
  Effect.gen(function* () {
    let calls = 0;
    const client = {
      [WS_METHODS.pullRequestsDiffFileContents]: () =>
        Effect.gen(function* () {
          calls += 1;
          if (calls > 1) return { oldContents: "", newContents: "file" };
          // The replacement session can arrive before the read fails, while still connected.
          yield* SubscriptionRef.set(supervisor.session, Option.some(session(client)));
          return yield* new RpcClientError.RpcClientError({
            reason: new RpcClientError.RpcClientDefect({
              message: "socket closed",
              cause: new Error("socket closed"),
            }),
          });
        }),
    } as unknown as WsRpcProtocolClient;
    const { atoms, registry, supervisor } = yield* makeTestRuntime(client);

    const result = yield* atoms.diffFileContents.run(registry, {
      environmentId: TARGET.environmentId,
      input: {
        projectId: ProjectId.make("project-1"),
        repository: "acme/web",
        number: 1,
        changeType: "change",
        oldPath: "src/app.ts",
        newPath: "src/app.ts",
      },
    });

    expect(result).toEqual({ oldContents: "", newContents: "file" });
    expect(calls).toBe(2);
  }),
);

it.effect.each(["closed", "draft", "permission", "stack", "method"] as const)(
  "rejects an unsafe quick merge with %s and keeps later actions running",
  (reason) =>
    Effect.gen(function* () {
      const calls: string[] = [];
      const client = {
        [WS_METHODS.pullRequestsDetail]: () =>
          Effect.succeed({
            state: reason === "closed" ? "closed" : "open",
            isDraft: reason === "draft",
            capabilities: { actions: ["merge"], stackActions: true },
            viewerPermissions: { actions: reason === "permission" ? [] : ["merge"] },
          }),
        [WS_METHODS.pullRequestsStack]: () => Effect.succeed(reason === "stack" ? {} : null),
        [WS_METHODS.pullRequestsRunAction]: (input: { action: string }) =>
          Effect.sync(() => calls.push(input.action)),
      } as unknown as WsRpcProtocolClient;
      const { atoms, registry } = yield* makeTestRuntime(client);
      const target = {
        environmentId: TARGET.environmentId,
        input: { projectId: ProjectId.make("project-1"), repository: "acme/web", number: 1 },
      };
      const merge = yield* Effect.forkChild(
        Effect.exit(
          atoms.runAction.run(registry, {
            ...target,
            input: {
              ...target.input,
              action: "merge",
              resolveMergeMethod: () => {
                if (reason === "method") throw new Error("No merge method is available.");
                return "squash";
              },
            },
          }),
        ),
        { startImmediately: true },
      );
      const close = yield* Effect.forkChild(
        Effect.exit(
          atoms.runAction.run(registry, {
            ...target,
            input: { ...target.input, action: "close" },
          }),
        ),
        { startImmediately: true },
      );
      const results = yield* Fiber.joinAll([merge, close]);
      expect(results.map((result) => result._tag)).toEqual(["Failure", "Success"]);
      expect(calls).toEqual(["close"]);
    }),
);

it.effect("pins a quick merge to the head it judged mergeable unless the caller showed one", () =>
  Effect.gen(function* () {
    const pinned: Array<string | undefined> = [];
    const client = {
      [WS_METHODS.pullRequestsDetail]: () =>
        Effect.succeed({
          state: "open",
          isDraft: false,
          headSha: "checked-head",
          capabilities: { actions: ["merge"] },
          viewerPermissions: { actions: ["merge"] },
        }),
      [WS_METHODS.pullRequestsRunAction]: (input: { expectedHeadSha?: string }) =>
        Effect.sync(() => void pinned.push(input.expectedHeadSha)),
    } as unknown as WsRpcProtocolClient;
    const { atoms, registry } = yield* makeTestRuntime(client);
    const input = {
      projectId: ProjectId.make("project-1"),
      repository: "acme/web",
      number: 1,
      action: "merge" as const,
      resolveMergeMethod: () => "squash" as const,
    };
    for (const shown of [{}, { expectedHeadSha: "shown-head" }]) {
      yield* atoms.runAction.run(registry, {
        environmentId: TARGET.environmentId,
        input: { ...input, ...shown },
      });
    }
    expect(pinned).toEqual(["checked-head", "shown-head"]);
  }),
);

it.effect("keeps a close batch ordered and continues after a refused close", () =>
  Effect.gen(function* () {
    const calls: number[] = [];
    const started = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const client = {
      [WS_METHODS.pullRequestsRunAction]: (input: { number: number; action: string }) =>
        Effect.gen(function* () {
          expect(input.action).toBe("close");
          calls.push(input.number);
          if (input.number === 6) {
            yield* Deferred.succeed(started, undefined);
            yield* Deferred.await(release);
          }
          if (input.number === 5)
            return yield* new PullRequestOperationError({
              operation: "runAction",
              detail: "You cannot close this pull request.",
            });
        }),
    } as unknown as WsRpcProtocolClient;
    const { atoms, registry } = yield* makeTestRuntime(client);
    const batch = yield* Effect.forEach([6, 5, 4], (number) =>
      Effect.forkChild(
        Effect.exit(
          atoms.runAction.run(registry, {
            environmentId: TARGET.environmentId,
            input: {
              projectId: ProjectId.make("project-1"),
              repository: "acme/web",
              number,
              action: "close",
            },
          }),
        ),
        { startImmediately: true },
      ),
    );
    yield* Deferred.await(started);
    expect(calls).toEqual([6]);
    yield* Deferred.succeed(release, undefined);
    const results = yield* Fiber.joinAll(batch);
    expect(results.map((result) => result._tag)).toEqual(["Success", "Failure", "Success"]);
    expect(calls).toEqual([6, 5, 4]);
  }),
);

const actionReference = {
  projectId: ProjectId.make("project-1"),
  host: "github.example.com",
  repository: "acme/web",
  number: 1,
};
const actionReply = {
  ...actionReference,
  provider: "github",
  title: "Ship it",
  url: "https://github.example.com/acme/web/pull/1",
  headBranch: "feature",
  baseBranch: "main",
  state: "merged" as const,
  isDraft: false,
  updatedAt: "2026-10-27T10:00:00Z",
  observedAt: 200,
};

const actionListEntry: PullRequestListEntry = {
  ...actionReply,
  provider: SourceControlProviderKind.make("github"),
  projectTitle: "Web",
  state: "open",
  author: null,
  mergeability: "unknown",
  additions: 0,
  deletions: 0,
  createdAt: actionReply.updatedAt,
  viewerReviewRequested: false,
  labels: [],
};

function actionReplyClient(overrides: Record<string, unknown> = {}) {
  return {
    [WS_METHODS.pullRequestsSubscribeRefreshes]: () => Stream.never,
    [WS_METHODS.pullRequestsRunAction]: () => Effect.succeed(actionReply),
    ...overrides,
  } as unknown as WsRpcProtocolClient;
}

it.effect("waits for a fresh check status before clearing a workflow approval", () =>
  Effect.gen(function* () {
    const afterApproval = yield* Deferred.make<void>();
    const checksStarted = yield* Deferred.make<void>();
    const staleReadStarted = yield* Deferred.make<void>();
    const approvalStarted = yield* Deferred.make<void>();
    const commitApproval = yield* Deferred.make<void>();
    let reads = 0;
    let approved = false;
    const client = actionReplyClient({
      [WS_METHODS.pullRequestsRunAction]: () =>
        Effect.gen(function* () {
          yield* Deferred.succeed(approvalStarted, undefined);
          yield* Deferred.await(commitApproval);
          approved = true;
        }),
      [WS_METHODS.pullRequestsChecks]: () =>
        Effect.gen(function* () {
          if (++reads === 1) return { state: "open", checks: [], workflowApprovalsRequired: 1 };
          if (!approved) {
            yield* Deferred.succeed(staleReadStarted, undefined);
            return yield* Effect.never;
          }
          yield* Deferred.succeed(checksStarted, undefined);
          yield* Deferred.await(afterApproval);
          return { state: "open", checks: [], workflowApprovalsRequired: 0 };
        }),
    });
    const { atoms, registry } = yield* makeTestRuntime(client);
    const target = { environmentId: TARGET.environmentId, input: actionReference };
    const checks = atoms.checks(target);
    yield* AtomRegistry.mount(registry, checks);
    yield* AtomRegistry.getResult(registry, checks);
    const action = yield* atoms.runAction
      .run(registry, { ...target, input: { ...actionReference, action: "approve-workflows" } })
      .pipe(Effect.forkChild);
    yield* Deferred.await(approvalStarted);
    registry.refresh(checks);
    yield* Deferred.await(staleReadStarted);
    yield* Deferred.succeed(commitApproval, undefined);
    yield* Effect.raceFirst(
      Deferred.await(checksStarted),
      Fiber.join(action).pipe(
        Effect.andThen(Effect.die("Approval finished before refreshing the checks")),
      ),
    );
    yield* Deferred.succeed(afterApproval, undefined);
    yield* Fiber.join(action);
    expect(Option.getOrThrow(AsyncResult.value(registry.get(checks)))).toMatchObject({
      workflowApprovalsRequired: 0,
    });
  }),
);

it.effect("shows an action's reply in loaded readers and moves list rows without reads", () =>
  Effect.gen(function* () {
    const reads: string[] = [];
    const open = { ...actionReference, state: "open", isDraft: true, observedAt: 100 };
    const read = (name: string) => () =>
      Effect.sync(() => {
        reads.push(name);
        return open;
      });
    const replies: unknown[] = [];
    const listAnswers: unknown[] = [];
    const client = actionReplyClient({
      [WS_METHODS.pullRequestsDetail]: read("detail"),
      [WS_METHODS.pullRequestsPreview]: read("preview"),
      [WS_METHODS.pullRequestsSummary]: read("summary"),
      [WS_METHODS.pullRequestsList]: (input: { readonly state: string }) =>
        Effect.sync(() => {
          reads.push(`list:${input.state}`);
          return {
            entries: input.state === "merged" ? [] : [open],
            viewers: {},
            providers: [],
            errors: [],
            truncated: false,
            nextCursors: {},
          };
        }),
    });
    const { atoms, registry, runtime } = yield* makeTestRuntime(client, undefined, false, {
      actionReply: (target, reply) => Effect.sync(() => replies.push({ target, reply })),
      list: (_target, value) => Effect.sync(() => listAnswers.push(value.entries)),
    });
    const target = { environmentId: TARGET.environmentId, input: actionReference };
    const list = (input: PullRequestListInput) =>
      atoms.list({ environmentId: target.environmentId, input });
    const readers: ReadonlyArray<Atom.Atom<AsyncResult.AsyncResult<object, unknown>>> = [
      atoms.detail(target),
      atoms.preview(target),
      createLinkedPullRequestSummaryAtomFamily(runtime, atoms.refreshes)(target),
    ];
    const all = list({ state: "all" });
    const openDrafts = list({ state: "open", filters: { draft: "only" } });
    const merged = list({ state: "merged" });
    for (const atom of [...readers, all, openDrafts, merged]) {
      registry.mount(atom);
      yield* Effect.promise(() => executeAtomQuery(registry, atom));
    }
    reads.length = 0;

    const answer = yield* Effect.exit(
      atoms.runAction.run(registry, { ...target, input: { ...target.input, action: "merge" } }),
    );

    expect(answer).toMatchObject({ _tag: "Success", value: actionReply });
    for (const atom of readers) {
      expect(Option.getOrThrow(AsyncResult.value(registry.get(atom)))).toMatchObject({
        state: "merged",
        isDraft: false,
        title: "Ship it",
      });
    }
    expect(Option.getOrThrow(AsyncResult.value(registry.get(all))).entries).toMatchObject([
      // The row keeps its own read time: the reply does not carry its checks or labels.
      { state: "merged", isDraft: false, observedAt: 100 },
    ]);
    expect(Option.getOrThrow(AsyncResult.value(registry.get(openDrafts))).entries).toEqual([]);
    expect(replies).toEqual([{ target, reply: actionReply }]);
    // Coder: no query persistence, so no saved answer to replace.
    // Snapshot writers see the patched rows the way they see an answer.
    expect(listAnswers).toContainEqual([expect.objectContaining({ state: "merged" })]);
    // Only a read can place a row the listing did not hold.
    yield* AtomRegistry.getResult(registry, merged, { suspendOnWaiting: true });
    expect(reads).toEqual(["list:merged"]);
  }),
);

it.effect("keeps an action's reply when a refresh started before the action answers late", () =>
  Effect.gen(function* () {
    let state: "open" | "merged" = "open";
    let reads = 0;
    const started = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const settled = yield* Deferred.make<void>();
    const client = actionReplyClient({
      [WS_METHODS.pullRequestsDetail]: () =>
        Effect.gen(function* () {
          reads++;
          const snapshot = { ...actionReference, state, isDraft: false, observedAt: 100 };
          if (reads === 2) {
            yield* Deferred.succeed(started, undefined);
            yield* Deferred.await(release).pipe(
              Effect.onExit(() => Deferred.succeed(settled, undefined)),
            );
          }
          return snapshot;
        }),
      [WS_METHODS.pullRequestsRunAction]: () =>
        Effect.sync(() => {
          state = "merged";
          return actionReply;
        }),
    });
    const { atoms, registry } = yield* makeTestRuntime(client);
    const target = { environmentId: TARGET.environmentId, input: actionReference };
    const detail = atoms.detail(target);
    registry.mount(detail);
    yield* AtomRegistry.getResult(registry, detail, { suspendOnWaiting: true });
    registry.refresh(detail);
    yield* Deferred.await(started);

    yield* Effect.exit(
      atoms.runAction.run(registry, {
        ...target,
        input: { ...actionReference, action: "merge" },
      }),
    );
    yield* Deferred.succeed(release, undefined);
    yield* Deferred.await(settled);

    expect(
      (yield* AtomRegistry.getResult(registry, detail, { suspendOnWaiting: true })).state,
    ).toBe("merged");
    expect(Option.getOrThrow(AsyncResult.value(registry.get(detail))).state).toBe("merged");
  }),
);

it.effect("keeps a list read the server's refresh started before the action replied", () =>
  Effect.gen(function* () {
    const refreshEvents = yield* PubSub.unbounded<number>();
    let state: "open" | "merged" = "open";
    let reads = 0;
    const actionInputs: unknown[] = [];
    const listWaiting = Latch.makeUnsafe();
    const release = yield* Deferred.make<void>();
    const client = actionReplyClient({
      [WS_METHODS.pullRequestsSubscribeRefreshes]: () => Stream.fromPubSub(refreshEvents),
      [WS_METHODS.pullRequestsList]: () =>
        Effect.gen(function* () {
          reads++;
          const entries = [
            { ...actionReference, state, isDraft: false, updatedAt: actionReply.updatedAt },
          ];
          if (reads === 2) yield* Deferred.await(release);
          return {
            entries,
            viewers: {},
            providers: [],
            errors: [],
            truncated: false,
            nextCursors: {},
          };
        }),
      [WS_METHODS.pullRequestsRunAction]: (input: unknown) =>
        Effect.gen(function* () {
          actionInputs.push(input);
          state = "merged";
          // The server announces its refresh before it replies.
          yield* PubSub.publish(refreshEvents, 1);
          yield* listWaiting.await;
          return actionReply;
        }),
    });
    const { atoms, registry } = yield* makeTestRuntime(client);
    const target = { environmentId: TARGET.environmentId, input: actionReference };
    const list = atoms.list({ environmentId: target.environmentId, input: { state: "all" } });
    const unmount = registry.mount(list);
    yield* Effect.addFinalizer(() => Effect.sync(unmount));
    yield* Effect.promise(() => executeAtomQuery(registry, list));
    const stop = registry.subscribe(list, (result) => {
      if (result.waiting) listWaiting.openUnsafe();
    });
    yield* Effect.addFinalizer(() => Effect.sync(stop));

    yield* Effect.exit(
      atoms.runAction.run(registry, {
        ...target,
        input: { ...actionReference, action: "merge" },
      }),
    );
    yield* Deferred.succeed(release, undefined);

    expect(
      (yield* AtomRegistry.getResult(registry, list, { suspendOnWaiting: true })).entries,
    ).toMatchObject([{ state: "merged" }]);
    expect(reads).toBe(2);
    expect(actionInputs).toEqual([expect.objectContaining({ replyWithSummary: true })]);
  }),
);

it.effect("restarts a list page read sent while the action was in flight", () =>
  Effect.gen(function* () {
    const refreshEvents = yield* PubSub.unbounded<number>();
    let state: "open" | "closed" = "open";
    let pageReads = 0;
    const actionSent = yield* Deferred.make<void>();
    const pageStarted = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const settled = yield* Deferred.make<void>();
    const listResult = (entries: ReadonlyArray<object>) => ({
      entries,
      viewers: {},
      providers: [],
      errors: [],
      truncated: false,
      nextCursors: {},
    });
    const client = actionReplyClient({
      [WS_METHODS.pullRequestsSubscribeRefreshes]: () => Stream.fromPubSub(refreshEvents),
      [WS_METHODS.pullRequestsList]: (input: PullRequestListInput) =>
        Effect.gen(function* () {
          const entries =
            state === "open"
              ? [{ ...actionReference, state, isDraft: false, updatedAt: "2026-10-27T09:00:00Z" }]
              : [];
          if (input.cursors !== undefined && ++pageReads === 2) {
            yield* Deferred.succeed(pageStarted, undefined);
            yield* Deferred.await(release).pipe(
              Effect.onExit(() => Deferred.succeed(settled, undefined)),
            );
          }
          return listResult(input.cursors === undefined ? [] : entries);
        }),
      [WS_METHODS.pullRequestsRunAction]: () =>
        Effect.gen(function* () {
          yield* Deferred.succeed(actionSent, undefined);
          yield* Deferred.await(pageStarted);
          state = "closed";
          yield* PubSub.publish(refreshEvents, 1);
          return { ...actionReply, state: "closed" };
        }),
    });
    const { atoms, registry } = yield* makeTestRuntime(client);
    const target = { environmentId: TARGET.environmentId, input: actionReference };
    const listInput = { state: "open" } as const;
    const head = atoms.list({ environmentId: target.environmentId, input: listInput });
    const page = atoms.list({
      environmentId: target.environmentId,
      input: { ...listInput, cursors: { "github.example.com": "page-2" } },
    });
    for (const atom of [head, page]) {
      const unmount = registry.mount(atom);
      yield* Effect.addFinalizer(() => Effect.sync(unmount));
      yield* Effect.promise(() => executeAtomQuery(registry, atom));
    }

    const action = yield* Effect.exit(
      atoms.runAction.run(registry, {
        ...target,
        input: { ...actionReference, action: "close" },
      }),
    ).pipe(Effect.forkScoped);
    yield* Deferred.await(actionSent);
    // Loading more rows re-reads a page while the close is on the wire.
    registry.refresh(page);
    yield* Fiber.join(action);
    yield* Deferred.succeed(release, undefined);
    yield* Deferred.await(settled);

    expect(
      (yield* AtomRegistry.getResult(registry, page, { suspendOnWaiting: true })).entries,
    ).toEqual([]);
  }),
);

it.effect("shows a reopen reply at once and re-reads the fields it lacks", () =>
  Effect.gen(function* () {
    let reads = 0;
    const release = yield* Deferred.make<void>();
    const client = actionReplyClient({
      [WS_METHODS.pullRequestsDetail]: () =>
        Effect.gen(function* () {
          reads++;
          if (reads === 1) return { ...actionReference, state: "closed", observedAt: 100 };
          yield* Deferred.await(release);
          return { ...actionReference, state: "open", observedAt: 300 };
        }),
      [WS_METHODS.pullRequestsRunAction]: () => Effect.succeed({ ...actionReply, state: "open" }),
    });
    const { atoms, registry } = yield* makeTestRuntime(client);
    const target = { environmentId: TARGET.environmentId, input: actionReference };
    const detail = atoms.detail(target);
    registry.mount(detail);
    yield* AtomRegistry.getResult(registry, detail, { suspendOnWaiting: true });

    yield* Effect.exit(
      atoms.runAction.run(registry, {
        ...target,
        input: { ...actionReference, action: "reopen" },
      }),
    );

    expect(Option.getOrThrow(AsyncResult.value(registry.get(detail))).state).toBe("open");
    expect(reads).toBe(2);
    yield* Deferred.succeed(release, undefined);
    expect(
      (yield* AtomRegistry.getResult(registry, detail, { suspendOnWaiting: true })).observedAt,
    ).toBe(300);
  }),
);

it.effect("keeps each reader's read time when a reply leaves its checks as they were", () =>
  Effect.gen(function* () {
    const shown = {
      ...actionReference,
      state: "open",
      isDraft: true,
      updatedAt: "2026-10-27T09:00:00Z",
      observedAt: 100,
      checks: [{ status: "success" }],
      checksState: "passing",
    };
    const client = actionReplyClient({
      [WS_METHODS.pullRequestsDetail]: () => Effect.succeed(shown),
      [WS_METHODS.pullRequestsSummary]: () => Effect.succeed(shown),
      [WS_METHODS.pullRequestsList]: () =>
        Effect.succeed({
          entries: [shown],
          viewers: {},
          providers: [],
          errors: [],
          truncated: false,
          nextCursors: {},
        }),
      [WS_METHODS.pullRequestsRunAction]: () =>
        Effect.succeed({ ...actionReply, state: "open", observedAt: 300 }),
    });
    const answeredAt: Array<number | undefined> = [];
    const { atoms, registry, runtime } = yield* makeTestRuntime(client, undefined, false, {
      detail: (_target, value) => Effect.sync(() => answeredAt.push(value.observedAt)),
    });
    const target = { environmentId: TARGET.environmentId, input: actionReference };
    const readers: ReadonlyArray<Atom.Atom<AsyncResult.AsyncResult<object, unknown>>> = [
      atoms.detail(target),
      createLinkedPullRequestSummaryAtomFamily(runtime, atoms.refreshes)(target),
    ];
    const list = atoms.list({ environmentId: target.environmentId, input: { state: "all" } });
    for (const atom of [...readers, list]) {
      registry.mount(atom);
      yield* Effect.promise(() => executeAtomQuery(registry, atom));
    }

    yield* Effect.exit(
      atoms.runAction.run(registry, {
        ...target,
        input: { ...actionReference, action: "ready" },
      }),
    );

    // Checks read at 100 must not pass for a read at 300 against a newer checks read.
    for (const atom of readers) {
      expect(Option.getOrThrow(AsyncResult.value(registry.get(atom)))).toMatchObject({
        isDraft: false,
        observedAt: 100,
      });
    }
    expect(Option.getOrThrow(AsyncResult.value(registry.get(list))).entries).toMatchObject([
      { isDraft: false, checksState: "passing", observedAt: 100 },
    ]);
    expect(answeredAt).toEqual([100, 100]);
  }),
);

it.effect("re-reads an unstamped preview rather than order a reply against it", () =>
  Effect.gen(function* () {
    let reads = 0;
    const client = actionReplyClient({
      // Previews from servers before action replies carry neither update nor read time.
      [WS_METHODS.pullRequestsPreview]: () =>
        Effect.sync(() => {
          reads++;
          return {
            ...actionReference,
            title: "Reopened elsewhere",
            url: actionReply.url,
            author: null,
            state: "open",
            isDraft: false,
            createdAt: "2026-10-27T08:00:00Z",
          };
        }),
      [WS_METHODS.pullRequestsRunAction]: () => Effect.succeed({ ...actionReply, state: "closed" }),
    });
    const { atoms, registry } = yield* makeTestRuntime(client);
    const target = { environmentId: TARGET.environmentId, input: actionReference };
    const preview = atoms.preview(target);
    registry.mount(preview);
    yield* AtomRegistry.getResult(registry, preview, { suspendOnWaiting: true });

    yield* Effect.exit(
      atoms.runAction.run(registry, {
        ...target,
        input: { ...actionReference, action: "close" },
      }),
    );

    expect(Option.getOrThrow(AsyncResult.value(registry.get(preview))).state).toBe("open");
    expect(
      (yield* AtomRegistry.getResult(registry, preview, { suspendOnWaiting: true })).state,
    ).toBe("open");
    expect(reads).toBe(2);
  }),
);

it.effect("leaves a loaded list page alone when the reply concerns none of its rows", () =>
  Effect.gen(function* () {
    let pageReads = 0;
    const client = actionReplyClient({
      [WS_METHODS.pullRequestsList]: () =>
        Effect.sync(() => {
          pageReads++;
          return {
            entries: [
              {
                ...actionReference,
                number: 2,
                state: "open",
                isDraft: false,
                updatedAt: "2026-10-27T09:00:00Z",
              },
            ],
            viewers: {},
            providers: [],
            errors: [],
            truncated: false,
            nextCursors: {},
          };
        }),
      [WS_METHODS.pullRequestsRunAction]: () => Effect.succeed({ ...actionReply, state: "open" }),
    });
    const { atoms, registry } = yield* makeTestRuntime(client);
    const target = { environmentId: TARGET.environmentId, input: actionReference };
    const page = atoms.list({
      environmentId: target.environmentId,
      input: { state: "open", cursors: { "github.example.com": "page-2" } },
    });
    const unmount = registry.mount(page);
    yield* Effect.addFinalizer(() => Effect.sync(unmount));
    yield* Effect.promise(() => executeAtomQuery(registry, page));

    yield* Effect.exit(
      atoms.runAction.run(registry, {
        ...target,
        input: { ...actionReference, action: "ready" },
      }),
    );

    yield* AtomRegistry.getResult(registry, page, { suspendOnWaiting: true });
    expect(pageReads).toBe(1);
  }),
);

it.effect("keeps the server's post-commit read when a reopen reply lacks fields", () =>
  Effect.gen(function* () {
    const refreshEvents = yield* PubSub.unbounded<number>();
    let reads = 0;
    const detailWaiting = Latch.makeUnsafe();
    const release = yield* Deferred.make<void>();
    const client = actionReplyClient({
      [WS_METHODS.pullRequestsSubscribeRefreshes]: () => Stream.fromPubSub(refreshEvents),
      [WS_METHODS.pullRequestsDetail]: () =>
        Effect.gen(function* () {
          reads++;
          if (reads === 1) return { ...actionReference, state: "closed", observedAt: 100 };
          yield* Deferred.await(release);
          return { ...actionReference, state: "open", observedAt: 300 };
        }),
      [WS_METHODS.pullRequestsRunAction]: () =>
        Effect.gen(function* () {
          // The server announces its refresh before it replies.
          yield* PubSub.publish(refreshEvents, 1);
          yield* detailWaiting.await;
          return { ...actionReply, state: "open" };
        }),
    });
    const { atoms, registry } = yield* makeTestRuntime(client);
    const target = { environmentId: TARGET.environmentId, input: actionReference };
    const detail = atoms.detail(target);
    const unmount = registry.mount(detail);
    yield* Effect.addFinalizer(() => Effect.sync(unmount));
    yield* AtomRegistry.getResult(registry, detail, { suspendOnWaiting: true });
    const stop = registry.subscribe(detail, (result) => {
      if (result.waiting) detailWaiting.openUnsafe();
    });
    yield* Effect.addFinalizer(() => Effect.sync(stop));

    yield* Effect.exit(
      atoms.runAction.run(registry, {
        ...target,
        input: { ...actionReference, action: "reopen" },
      }),
    );
    expect(Option.getOrThrow(AsyncResult.value(registry.get(detail))).state).toBe("open");
    yield* Deferred.succeed(release, undefined);

    expect(
      (yield* AtomRegistry.getResult(registry, detail, { suspendOnWaiting: true })).observedAt,
    ).toBe(300);
    expect(reads).toBe(2);
  }),
);

it.effect.each([
  ["a newer update", "open", "2026-10-27T10:00:01Z", 100, "open"],
  ["a merge", "merged", "2026-10-27T09:00:00Z", 100, "open"],
] as const)(
  "keeps %s when an older or reverting action reply arrives",
  ([, shownState, updatedAt, observedAt, replyState]) =>
    Effect.gen(function* () {
      const shown = {
        ...actionReference,
        state: shownState,
        isDraft: true,
        updatedAt,
        observedAt,
      };
      const client = actionReplyClient({
        [WS_METHODS.pullRequestsDetail]: () => Effect.succeed(shown),
        [WS_METHODS.pullRequestsPreview]: () => Effect.succeed(shown),
        [WS_METHODS.pullRequestsRunAction]: () =>
          Effect.succeed({ ...actionReply, state: replyState }),
      });
      const { atoms, registry } = yield* makeTestRuntime(client);
      const target = { environmentId: TARGET.environmentId, input: actionReference };
      const readers = [atoms.detail(target), atoms.preview(target), atoms.previewCard(target)];
      for (const reader of readers) {
        registry.mount(reader);
        yield* AtomRegistry.getResult(registry, reader, { suspendOnWaiting: true });
      }

      yield* Effect.exit(
        atoms.runAction.run(registry, {
          ...target,
          input: { ...actionReference, action: "ready" },
        }),
      );
      for (const reader of readers) {
        expect(Option.getOrThrow(AsyncResult.value(registry.get(reader)))).toMatchObject({
          state: shownState,
          isDraft: true,
        });
      }
    }),
);

it.effect("keeps hover previews fresh after edits and turns", () =>
  Effect.gen(function* () {
    const refreshEvents = yield* PubSub.unbounded<number>();
    let title = "Original title";
    let reads = 0;
    const read = (input: unknown) =>
      Effect.sync(() => {
        expect(input).toEqual(reference);
        reads++;
        return { ...reference, title };
      });
    const reference = {
      projectId: ProjectId.make("project-1"),
      repository: "acme/web",
      number: 1,
      host: "github.example.com",
    };
    const client = {
      [WS_METHODS.pullRequestsSubscribeRefreshes]: () => Stream.fromPubSub(refreshEvents),
      [WS_METHODS.pullRequestsPreview]: read,
      [WS_METHODS.pullRequestsDetail]: read,
      [WS_METHODS.pullRequestsUpdate]: (input: { title: string }) =>
        Effect.sync(() => {
          title = input.title;
        }),
      [WS_METHODS.pullRequestsRunAction]: () =>
        Effect.sync(() => {
          title = "Closed";
        }),
      [WS_METHODS.pullRequestsInvalidate]: () => Effect.void,
    } as unknown as WsRpcProtocolClient;
    const { atoms, registry } = yield* makeTestRuntime(client);
    const target = { environmentId: TARGET.environmentId, input: reference };
    const preview = atoms.preview(target);
    const unmount = registry.mount(preview);
    yield* Effect.addFinalizer(() => Effect.sync(unmount));
    expect(
      (yield* AtomRegistry.getResult(registry, preview, { suspendOnWaiting: true })).title,
    ).toBe(title);
    yield* Effect.promise(() => executeAtomQuery(registry, preview));
    expect(reads).toBe(1);
    const edited = yield* Effect.exit(
      atoms.update.run(registry, { ...target, input: { ...reference, title: "Edited" } }),
    );
    expect(Exit.isSuccess(edited)).toBe(true);
    expect(
      (yield* AtomRegistry.getResult(registry, preview, { suspendOnWaiting: true })).title,
    ).toBe("Edited");
    yield* Effect.exit(
      atoms.runAction.run(registry, { ...target, input: { ...reference, action: "close" } }),
    );
    expect(
      (yield* AtomRegistry.getResult(registry, preview, { suspendOnWaiting: true })).title,
    ).toBe("Closed");
    title = "Refreshed";
    yield* Effect.exit(
      atoms.invalidate.run(registry, {
        environmentId: target.environmentId,
        input: { reference },
      }),
    );
    expect(
      (yield* AtomRegistry.getResult(registry, preview, { suspendOnWaiting: true })).title,
    ).toBe("Refreshed");
    const refreshed = Latch.makeUnsafe();
    const stop = registry.subscribe(preview, (result) => {
      if (AsyncResult.isSuccess(result) && result.value.title === "After turn")
        refreshed.openUnsafe();
    });
    yield* Effect.addFinalizer(() => Effect.sync(stop));
    title = "After turn";
    yield* PubSub.publish(refreshEvents, 1);
    yield* refreshed.await;
  }),
);

it.effect("shares one refresh stream between independently created pull request readers", () =>
  Effect.gen(function* () {
    const revision = yield* SubscriptionRef.make(0);
    let subscriptions = 0;
    let title = "Original title";
    const client = {
      [WS_METHODS.pullRequestsSubscribeRefreshes]: () =>
        Stream.unwrap(
          Effect.sync(() => {
            subscriptions++;
            return SubscriptionRef.changes(revision);
          }),
        ),
      [WS_METHODS.pullRequestsSummary]: () => Effect.sync(() => ({ title, state: "open" })),
      [WS_METHODS.pullRequestsDetail]: () => Effect.sync(() => ({ title, state: "open" })),
    } as unknown as WsRpcProtocolClient;
    const { runtime, atoms, registry } = yield* makeTestRuntime(client);
    const target = {
      environmentId: TARGET.environmentId,
      input: { projectId: ProjectId.make("project-1"), repository: "acme/web", number: 1 },
    };
    const summary = createLinkedPullRequestSummaryAtomFamily(runtime)(target);
    const detail = atoms.detail(target);
    for (const atom of [summary, detail]) {
      const unmount = registry.mount(atom);
      yield* Effect.addFinalizer(() => Effect.sync(unmount));
      expect((yield* AtomRegistry.getResult(registry, atom)).title).toBe(title);
    }
    yield* AtomRegistry.getResult(
      registry,
      atoms.refreshes({ environmentId: target.environmentId, input: {} }),
    );
    expect(subscriptions).toBe(1);

    const changed = [summary, detail].map((atom) => {
      const ready = Latch.makeUnsafe();
      const stop = registry.subscribe(atom, (result) => {
        if (AsyncResult.isSuccess(result) && result.value.title === "Updated title") {
          ready.openUnsafe();
        }
      });
      return { ready, stop };
    });
    yield* Effect.addFinalizer(() => Effect.sync(() => changed.forEach(({ stop }) => stop())));
    title = "Updated title";
    yield* SubscriptionRef.update(revision, (value) => value + 1);
    for (const { ready } of changed) yield* ready.await;
    expect(subscriptions).toBe(1);
  }),
);

it.effect.each([
  { linkedThreadRefreshes: undefined, polledReads: 1, signalledReads: 0 },
  { linkedThreadRefreshes: true, polledReads: 0, signalledReads: 1 },
])(
  "polls linked threads only on servers without linked-thread refreshes ($linkedThreadRefreshes)",
  ({ linkedThreadRefreshes, polledReads, signalledReads }) =>
    Effect.gen(function* () {
      let reads = 0;
      const linkedThreadSignal = yield* SubscriptionRef.make(0);
      const client = {
        // Coder: the harness's session reads its initial config from the client, in place of
        // upstream's mocked session atoms.
        [WS_METHODS.serverGetConfig]: () =>
          Effect.succeed({ environment: { capabilities: { linkedThreadRefreshes } } }),
        [WS_METHODS.pullRequestsSubscribeRefreshes]: () => Stream.never,
        [WS_METHODS.pullRequestsSubscribeLinkedThreadRefreshes]: () =>
          SubscriptionRef.changes(linkedThreadSignal).pipe(Stream.filter((value) => value > 0)),
        [WS_METHODS.pullRequestsLinkedThreads]: () =>
          Effect.sync(() => {
            reads++;
            return { threads: [] };
          }),
      } as unknown as WsRpcProtocolClient;
      vi.useFakeTimers();
      yield* Effect.addFinalizer(() => Effect.sync(() => vi.useRealTimers()));
      const { atoms, registry } = yield* makeTestRuntime(client);
      const linked = atoms.linkedThreads({
        environmentId: TARGET.environmentId,
        input: { projectId: ProjectId.make("project-1"), repository: "acme/web", number: 1 },
      });
      const unmount = registry.mount(linked);
      yield* Effect.addFinalizer(() => Effect.sync(unmount));
      yield* AtomRegistry.getResult(registry, linked);
      expect(reads).toBe(1);

      yield* Effect.promise(() => vi.advanceTimersByTimeAsync(10_000));
      expect(reads).toBe(1 + polledReads);

      yield* SubscriptionRef.set(linkedThreadSignal, 1);
      yield* Effect.promise(() => vi.advanceTimersByTimeAsync(0));
      expect(reads).toBe(1 + polledReads + signalledReads);
    }),
);

it.effect("shares close, reopen, and merge with an untouched client's mounted PR readers", () =>
  Effect.gen(function* () {
    const revision = yield* SubscriptionRef.make(0);
    let state: "open" | "closed" | "merged" = "open";
    const client = {
      [WS_METHODS.pullRequestsSubscribeRefreshes]: () => SubscriptionRef.changes(revision),
      [WS_METHODS.pullRequestsSummary]: () => Effect.sync(() => ({ state })),
      [WS_METHODS.pullRequestsDetail]: () => Effect.sync(() => ({ state })),
      [WS_METHODS.pullRequestsList]: () => Effect.sync(() => ({ entries: [{ number: 1, state }] })),
      [WS_METHODS.pullRequestsRunAction]: (input: {
        readonly action: "close" | "reopen" | "merge";
      }) =>
        Effect.gen(function* () {
          state =
            input.action === "close" ? "closed" : input.action === "merge" ? "merged" : "open";
          yield* SubscriptionRef.update(revision, (value) => value + 1);
        }),
    } as unknown as WsRpcProtocolClient;
    const writer = yield* makeTestRuntime(client);
    const reader = yield* makeTestRuntime(client);
    const target = {
      environmentId: TARGET.environmentId,
      input: {
        projectId: ProjectId.make("project-1"),
        host: "github.example.com",
        repository: "acme/web",
        number: 1,
      },
    };
    const detail = reader.atoms.detail(target);
    const summary = createLinkedPullRequestSummaryAtomFamily(
      reader.runtime,
      reader.atoms.refreshes,
    )(target);
    const list = reader.atoms.list({
      environmentId: TARGET.environmentId,
      input: { state: "all" },
    });
    const unmountDetail = reader.registry.mount(detail);
    const unmountSummary = reader.registry.mount(summary);
    const unmountList = reader.registry.mount(list);
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        unmountDetail();
        unmountSummary();
        unmountList();
      }),
    );
    expect((yield* AtomRegistry.getResult(reader.registry, detail)).state).toBe("open");
    expect((yield* AtomRegistry.getResult(reader.registry, summary)).state).toBe("open");
    expect((yield* AtomRegistry.getResult(reader.registry, list)).entries[0]?.state).toBe("open");

    for (const [action, expected] of [
      ["close", "closed"],
      ["reopen", "open"],
      ["merge", "merged"],
    ] as const) {
      const detailChanged = Latch.makeUnsafe();
      const summaryChanged = Latch.makeUnsafe();
      const listChanged = Latch.makeUnsafe();
      const stops = [
        reader.registry.subscribe(detail, (result) => {
          if (AsyncResult.isSuccess(result) && result.value.state === expected) {
            detailChanged.openUnsafe();
          }
        }),
        reader.registry.subscribe(summary, (result) => {
          if (AsyncResult.isSuccess(result) && result.value.state === expected) {
            summaryChanged.openUnsafe();
          }
        }),
        reader.registry.subscribe(list, (result) => {
          if (AsyncResult.isSuccess(result) && result.value.entries[0]?.state === expected) {
            listChanged.openUnsafe();
          }
        }),
      ];
      yield* Effect.addFinalizer(() => Effect.sync(() => stops.forEach((stop) => stop())));
      const result = yield* Effect.exit(
        writer.atoms.runAction.run(writer.registry, {
          ...target,
          input: { ...target.input, action },
        }),
      );
      expect(Exit.isSuccess(result)).toBe(true);
      yield* detailChanged.await;
      yield* summaryChanged.await;
      yield* listChanged.await;
      expect((yield* AtomRegistry.getResult(reader.registry, detail)).state).toBe(expected);
      expect((yield* AtomRegistry.getResult(reader.registry, summary)).state).toBe(expected);
      expect((yield* AtomRegistry.getResult(reader.registry, list)).entries[0]?.state).toBe(
        expected,
      );
      stops.forEach((stop) => stop());
    }
  }),
);

it.effect("shares checks reads across reference property order", () =>
  Effect.gen(function* () {
    let reads = 0;
    const client = {
      [WS_METHODS.pullRequestsSubscribeRefreshes]: () => Stream.never,
      [WS_METHODS.pullRequestsChecks]: () =>
        Effect.sync(() => {
          reads += 1;
          return { state: "open", checks: [], observedAt: 1_000 };
        }),
    } as unknown as WsRpcProtocolClient;
    const { atoms, registry } = yield* makeTestRuntime(client);
    const projectId = ProjectId.make("project-1");
    const row = atoms.checks({
      environmentId: TARGET.environmentId,
      input: { host: "github.com", repository: "acme/web", number: 1, projectId },
    });
    const panel = atoms.checks({
      environmentId: TARGET.environmentId,
      input: { projectId, host: "github.com", repository: "acme/web", number: 1 },
    });
    yield* AtomRegistry.getResult(registry, row);
    yield* AtomRegistry.getResult(registry, panel);
    expect(reads).toBe(1);
  }),
);

it.effect("keeps live detail reads separate from reads that allow stale data", () =>
  Effect.gen(function* () {
    let reads = 0;
    let hostStamp: number | undefined;
    let hold = false;
    const readStarted = yield* Latch.make();
    const releaseRead = yield* Latch.make();
    const client = {
      [WS_METHODS.pullRequestsSubscribeRefreshes]: () => Stream.never,
      [WS_METHODS.pullRequestsDetail]: (input: { allowStale?: boolean }) =>
        Effect.gen(function* () {
          reads++;
          if (hold) {
            yield* readStarted.open;
            yield* releaseRead.await;
          }
          return {
            title: input.allowStale === false ? "latest checks" : "cached checks",
            ...(hostStamp === undefined ? {} : { observedAt: hostStamp }),
          };
        }),
    } as unknown as WsRpcProtocolClient;
    const { atoms, registry, supervisor } = yield* makeTestRuntime(client);
    const target = {
      environmentId: TARGET.environmentId,
      input: { projectId: ProjectId.make("project-1"), repository: "acme/web", number: 1 },
    };
    const cached = atoms.detail(target);
    const live = atoms.detail({ ...target, input: { ...target.input, allowStale: false } });
    const first = yield* AtomRegistry.getResult(registry, cached);
    expect(first.title).toBe("cached checks");
    expect(first.observedAt).toBeUndefined();
    const reading = atoms.detailReadVersion(target);
    const firstVersion = registry.get(reading);
    expect(firstVersion).toBeGreaterThan(0);
    expect((yield* AtomRegistry.getResult(registry, live)).title).toBe("latest checks");
    expect(reads).toBe(2);
    hold = true;
    registry.refresh(cached);
    yield* readStarted.await;
    expect(registry.get(reading)).toBe(firstVersion);
    yield* releaseRead.open;
    expect(yield* AtomRegistry.getResult(registry, cached, { suspendOnWaiting: true })).toBe(first);
    const settledVersion = registry.get(reading);
    expect(settledVersion).toBeGreaterThan(firstVersion);
    hold = false;

    // Coder: no offline query store (mobile-only persistence), so an offline refresh has no
    // cached answer to serve; upstream's offline step is not carried.
    yield* SubscriptionRef.update(supervisor.state, (state) => ({
      ...state,
      phase: "connected" as const,
    }));
    yield* Effect.yieldNow;
    registry.refresh(cached);
    const reread = yield* AtomRegistry.getResult(registry, cached, { suspendOnWaiting: true });
    expect(reread).toBe(first);
    expect(reread.observedAt).toBeUndefined();
    expect(registry.get(reading)).toBeGreaterThan(settledVersion);

    hostStamp = 27;
    registry.refresh(cached);
    expect(
      (yield* AtomRegistry.getResult(registry, cached, { suspendOnWaiting: true })).observedAt,
    ).toBe(hostStamp);
  }),
);

it.effect("updates cached labels after successful edits without rereading the host", () =>
  Effect.gen(function* () {
    let detailReads = 0;
    let candidateReads = 0;
    let refuse = false;
    let failDetail = false;
    const applied = new Set(["existing"]);
    const existing = { name: "existing", color: "111111" };
    const addedLabel = { name: "new", color: "abcdef" };
    const detailRefreshStarted = yield* Latch.make();
    const releaseDetailRefresh = yield* Latch.make();
    const client = {
      [WS_METHODS.pullRequestsSubscribeRefreshes]: () => Stream.never,
      [WS_METHODS.pullRequestsDetail]: () =>
        Effect.gen(function* () {
          detailReads++;
          if (failDetail) {
            yield* detailRefreshStarted.open;
            yield* releaseDetailRefresh.await;
            return yield* new MutationRefused();
          }
          return { title: "keep this title", labels: [existing] };
        }),
      [WS_METHODS.pullRequestsLabelCandidates]: () =>
        Effect.sync(() => {
          candidateReads++;
          return {
            candidates: [
              { ...existing, description: null, isApplied: applied.has("existing") },
              { ...addedLabel, description: "description", isApplied: applied.has("new") },
            ],
            truncated: false,
          };
        }),
      [WS_METHODS.pullRequestsSetLabels]: (input: {
        readonly labels: ReadonlyArray<string>;
        readonly applied: boolean;
      }) =>
        Effect.suspend(() => {
          if (refuse) return Effect.fail(new MutationRefused());
          for (const name of input.labels) {
            if (input.applied) applied.add(name);
            else applied.delete(name);
          }
          return Effect.void;
        }),
    } as unknown as WsRpcProtocolClient;
    const { atoms, registry } = yield* makeTestRuntime(client);
    const target = {
      environmentId: TARGET.environmentId,
      input: {
        projectId: ProjectId.make("project-1"),
        repository: "acme/web",
        number: 1,
        host: "github.example.com",
      },
    };
    const detail = atoms.detail({ ...target, input: { ...target.input, allowStale: false } });
    const candidates = atoms.labelCandidates(target);
    registry.mount(detail);
    const unmountCandidates = registry.mount(candidates);
    yield* AtomRegistry.getResult(registry, detail, { suspendOnWaiting: true });
    yield* AtomRegistry.getResult(registry, candidates, { suspendOnWaiting: true });

    const added = yield* Effect.exit(
      atoms.setLabels.run(registry, {
        ...target,
        input: {
          host: target.input.host,
          projectId: target.input.projectId,
          repository: target.input.repository,
          number: target.input.number,
          labels: ["new"],
          applied: true,
        },
      }),
    );
    expect(Exit.isSuccess(added)).toBe(true);
    expect(yield* AtomRegistry.getResult(registry, detail)).toEqual({
      title: "keep this title",
      labels: [existing, addedLabel],
    });
    unmountCandidates();
    registry.mount(atoms.labelCandidates(target));
    expect((yield* AtomRegistry.getResult(registry, candidates)).candidates[1]).toEqual({
      ...addedLabel,
      description: "description",
      isApplied: true,
    });

    for (const name of ["existing", "new"]) {
      refuse = name === "new";
      const result = yield* Effect.exit(
        atoms.setLabels.run(registry, {
          ...target,
          input: { ...target.input, labels: [name], applied: false },
        }),
      );
      expect(result._tag).toBe(refuse ? "Failure" : "Success");
      expect((yield* AtomRegistry.getResult(registry, detail)).labels).toEqual([addedLabel]);
      expect((yield* AtomRegistry.getResult(registry, candidates)).candidates).toMatchObject([
        { name: "existing", isApplied: false },
        { name: "new", isApplied: true },
      ]);
    }
    expect(detailReads).toBe(1);
    // A refused change may have been applied partway, so only it rereads the candidates.
    expect(candidateReads).toBe(2);

    failDetail = true;
    registry.refresh(detail);
    yield* detailRefreshStarted.await;
    expect(registry.get(detail).waiting).toBe(true);
    expect(AsyncResult.getOrThrow(registry.get(detail)).labels).toEqual([addedLabel]);
    yield* releaseDetailRefresh.open;
    yield* Effect.exit(AtomRegistry.getResult(registry, detail, { suspendOnWaiting: true }));
    expect(AsyncResult.isFailure(registry.get(detail))).toBe(true);
    expect(AsyncResult.getOrThrow(registry.get(detail)).labels).toEqual([addedLabel]);
    failDetail = false;
    registry.refresh(detail);
    expect(
      (yield* AtomRegistry.getResult(registry, detail, { suspendOnWaiting: true })).labels,
    ).toEqual([existing]);
    expect(detailReads).toBe(3);
  }),
);

it.effect("publishes the accepted guide run before the follow-up read finishes", () =>
  Effect.gen(function* () {
    const accepted = {
      guide: null,
      currentHeadSha: "head",
      run: { _tag: "Running" as const, headSha: "head", startedAt: "2026-10-11T00:00:00.000Z" },
    };
    let reads = 0;
    const refreshStarted = yield* Latch.make();
    const client = {
      [WS_METHODS.pullRequestsSubscribeRefreshes]: () => Stream.never,
      [WS_METHODS.pullRequestsReviewGuide]: () =>
        Effect.gen(function* () {
          if (++reads > 1) {
            yield* refreshStarted.open;
            return yield* Effect.never;
          }
          return { guide: null, run: null, currentHeadSha: "head" };
        }),
      [WS_METHODS.pullRequestsGenerateReviewGuide]: () => Effect.succeed(accepted),
    } as unknown as WsRpcProtocolClient;
    const { atoms, registry } = yield* makeTestRuntime(client);
    const target = {
      environmentId: TARGET.environmentId,
      input: { projectId: ProjectId.make("project-1"), repository: "acme/web", number: 1 },
    };
    const query = atoms.reviewGuide(target);
    registry.mount(query);
    yield* AtomRegistry.getResult(registry, query, { suspendOnWaiting: true });
    const result = yield* Effect.exit(atoms.generateReviewGuide.run(registry, target));
    expect(result._tag).toBe("Success");
    yield* refreshStarted.await;
    expect(AsyncResult.getOrElse(registry.get(query), () => null)).toEqual(accepted);
  }),
);

const listResult = (entries: ReadonlyArray<object>) => ({
  entries,
  viewers: {},
  providers: [],
  errors: [],
  truncated: false,
  nextCursors: {},
});

it.effect.each([
  ["close", { state: "closed" }, "open"],
  ["reopen", { state: "open" }, "closed"],
  ["ready", { isDraft: false }, "open"],
  ["draft", { isDraft: true }, "open"],
  ["enable-auto-merge", { autoMergeEnabled: true }, "open"],
  ["disable-auto-merge", { autoMergeEnabled: false }, "open"],
] as const)("shows %s in loaded readers before the host replies", ([action, shown, from]) =>
  Effect.scoped(
    Effect.gen(function* () {
      let reads = 0;
      const sent = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const before = {
        ...actionReference,
        provider: "github",
        title: "Ship it",
        url: actionReply.url,
        author: null,
        headBranch: "feature",
        baseBranch: "main",
        state: from,
        isDraft: action === "ready",
        autoMergeEnabled: action === "disable-auto-merge",
        createdAt: "2026-10-27T08:00:00Z",
        updatedAt: "2026-10-27T09:00:00Z",
        observedAt: 100,
      };
      const read = () =>
        Effect.sync(() => {
          reads++;
          return before;
        });
      const client = actionReplyClient({
        [WS_METHODS.pullRequestsDetail]: read,
        [WS_METHODS.pullRequestsPreview]: read,
        [WS_METHODS.pullRequestsSummary]: read,
        [WS_METHODS.pullRequestsList]: () =>
          Effect.sync(() => {
            reads++;
            return listResult([before]);
          }),
        [WS_METHODS.pullRequestsRunAction]: () =>
          Effect.gen(function* () {
            yield* Deferred.succeed(sent, undefined);
            yield* Deferred.await(release);
            return { ...before, ...shown, updatedAt: "2026-10-27T10:00:00Z", observedAt: 200 };
          }),
      });
      const { atoms, registry, runtime } = yield* makeTestRuntime(client);
      const target = { environmentId: TARGET.environmentId, input: actionReference };
      const readers: ReadonlyArray<Atom.Atom<AsyncResult.AsyncResult<object, unknown>>> = [
        atoms.detail(target),
        atoms.preview(target),
        createLinkedPullRequestSummaryAtomFamily(runtime, atoms.refreshes)(target),
      ];
      const list = atoms.list({ environmentId: target.environmentId, input: { state: from } });
      for (const atom of [...readers, list]) {
        registry.mount(atom);
        yield* Effect.promise(() => executeAtomQuery(registry, atom));
      }
      reads = 0;

      const acting = yield* Effect.exit(
        atoms.runAction.run(registry, { ...target, input: { ...actionReference, action } }),
      ).pipe(Effect.forkScoped);
      yield* Deferred.await(sent);

      for (const atom of readers.slice(0, action.includes("auto-merge") ? 1 : readers.length)) {
        expect(Option.getOrThrow(AsyncResult.value(registry.get(atom)))).toMatchObject(shown);
      }
      const rows = Option.getOrThrow(AsyncResult.value(registry.get(list))).entries;
      if ("state" in shown) expect(rows).toEqual([]);
      else if ("isDraft" in shown) expect(rows).toMatchObject([shown]);
      else expect(rows).toHaveLength(1);
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(acting);
      expect(Option.getOrThrow(AsyncResult.value(registry.get(readers[0]!)))).toMatchObject({
        ...shown,
        updatedAt: "2026-10-27T10:00:00Z",
      });
      // Only a reopen re-reads, for the branch data and permissions its reply lacks.
      expect(reads).toBe(action === "reopen" ? 1 : 0);
    }),
  ),
);

it.effect("puts readers back when the host refuses an action, and saves nothing it guessed", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const sent = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const open = { ...actionReference, state: "open", isDraft: false, observedAt: 100 };
      const client = actionReplyClient({
        [WS_METHODS.pullRequestsDetail]: () => Effect.succeed(open),
        [WS_METHODS.pullRequestsList]: () => Effect.succeed(listResult([open])),
        [WS_METHODS.pullRequestsRunAction]: () =>
          Effect.gen(function* () {
            yield* Deferred.succeed(sent, undefined);
            yield* Deferred.await(release);
            return yield* new PullRequestOperationError({
              operation: "runAction",
              detail: "You cannot close this pull request.",
            });
          }),
      });
      // Coder: no query store (upstream's offline persistence is mobile-only), so nothing to save.
      const { atoms, registry } = yield* makeTestRuntime(client);
      const target = { environmentId: TARGET.environmentId, input: actionReference };
      const detail = atoms.detail(target);
      const list = atoms.list({ environmentId: target.environmentId, input: { state: "open" } });
      const loaded: ReadonlyArray<Atom.Atom<AsyncResult.AsyncResult<object, unknown>>> = [
        detail,
        list,
      ];
      for (const atom of loaded) {
        registry.mount(atom);
        yield* Effect.promise(() => executeAtomQuery(registry, atom));
      }

      const acting = yield* Effect.exit(
        atoms.runAction.run(registry, {
          ...target,
          input: { ...actionReference, action: "close" },
        }),
      ).pipe(Effect.forkScoped);
      yield* Deferred.await(sent);
      expect(Option.getOrThrow(AsyncResult.value(registry.get(detail))).state).toBe("closed");
      const held = Option.getOrThrow(
        AsyncResult.value(registry.get(pullRequestHostAnswer(list))),
      ).entries;
      const shownHeld = () =>
        editHeldPullRequestListEntries({ state: "open" }, held, () =>
          registry.get(pullRequestPendingEditsFor(target.environmentId, actionReference)),
        );
      expect(shownHeld()).toEqual([]);
      yield* Deferred.succeed(release, undefined);
      expect((yield* Fiber.join(acting))._tag).toBe("Failure");

      expect(Option.getOrThrow(AsyncResult.value(registry.get(detail))).state).toBe("open");
      expect(Option.getOrThrow(AsyncResult.value(registry.get(list))).entries).toMatchObject([
        { state: "open" },
      ]);
      expect(shownHeld()).toMatchObject([{ state: "open" }]);
    }),
  ),
);

it.effect(
  "keeps an accepted change on screen until the re-read when the reply has no summary",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        let state = "open";
        let reads = 0;
        const rereadStarted = yield* Deferred.make<void>();
        const releaseReread = yield* Deferred.make<void>();
        const client = actionReplyClient({
          [WS_METHODS.pullRequestsDetail]: () =>
            Effect.gen(function* () {
              reads++;
              const answer = { ...actionReference, state, observedAt: reads };
              if (reads === 2) {
                yield* Deferred.succeed(rereadStarted, undefined);
                yield* Deferred.await(releaseReread);
              }
              return answer;
            }),
          [WS_METHODS.pullRequestsRunAction]: () =>
            Effect.sync(() => {
              state = "closed";
              return undefined;
            }),
        });
        let held = [actionListEntry] as ReadonlyArray<PullRequestListEntry>;
        const { atoms, registry } = yield* makeTestRuntime(client, undefined, false, {
          acceptedEdit: (_target, edit) =>
            Effect.sync(() => {
              held = editHeldPullRequestListEntries({ state: "all" }, held, () => [edit]);
            }),
        });
        const target = { environmentId: TARGET.environmentId, input: actionReference };
        const retained = heldPullRequestListEntriesAtom(
          target.environmentId,
          { state: "all" },
          held,
        );
        registry.mount(retained);
        const detail = atoms.detail(target);
        registry.mount(detail);
        yield* Effect.promise(() => executeAtomQuery(registry, detail));

        yield* Effect.exit(
          atoms.runAction.run(registry, {
            ...target,
            input: { ...actionReference, action: "close" },
          }),
        );
        yield* Deferred.await(rereadStarted);

        expect(Option.getOrThrow(AsyncResult.value(registry.get(detail))).state).toBe("closed");
        expect(held[0]?.state).toBe("closed");
        expect(Option.getOrThrow(AsyncResult.value(registry.get(retained)))[0]?.state).toBe(
          "closed",
        );
        yield* Deferred.succeed(releaseReread, undefined);
        expect(
          (yield* AtomRegistry.getResult(registry, detail, { suspendOnWaiting: true })).observedAt,
        ).toBe(2);
      }),
    ),
);

it.effect.each([
  ["with", { ...actionReply, state: "closed" as const }],
  ["without", undefined],
] as const)("shows a queued close before the action ahead of it answers, %s a reply", ([, reply]) =>
  Effect.scoped(
    Effect.gen(function* () {
      const firstSent = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const releaseReopen = yield* Deferred.make<void>();
      const rows = [1, 2].map((number) => ({
        ...actionReference,
        number,
        state: "open",
        isDraft: false,
        updatedAt: `2026-10-27T0${number}:00:00Z`,
      }));
      const client = actionReplyClient({
        [WS_METHODS.pullRequestsList]: () => Effect.succeed(listResult(rows)),
        [WS_METHODS.pullRequestsRunAction]: (input: {
          readonly number: number;
          readonly action: string;
        }) =>
          Effect.gen(function* () {
            if (input.action === "reopen") {
              yield* Deferred.await(releaseReopen);
              return yield* new PullRequestOperationError({
                operation: "runAction",
                detail: "reopen refused",
              });
            }
            if (input.number === 1) {
              yield* Deferred.succeed(firstSent, undefined);
              yield* Deferred.await(release);
              return reply;
            }
            return undefined;
          }),
      });
      const { atoms, registry } = yield* makeTestRuntime(client);
      const list = atoms.list({ environmentId: TARGET.environmentId, input: { state: "open" } });
      registry.mount(list);
      yield* Effect.promise(() => executeAtomQuery(registry, list));

      const closes = yield* Effect.forEach([1, 2], (number) =>
        Effect.forkChild(
          Effect.exit(
            atoms.runAction.run(registry, {
              environmentId: TARGET.environmentId,
              input: { ...actionReference, number, action: "close" },
            }),
          ),
          { startImmediately: true },
        ),
      );
      yield* Deferred.await(firstSent);

      expect(Option.getOrThrow(AsyncResult.value(registry.get(list))).entries).toEqual([]);

      const reopen = yield* Effect.forkChild(
        Effect.exit(
          atoms.runAction.run(registry, {
            environmentId: TARGET.environmentId,
            input: { ...actionReference, number: 1, action: "reopen" },
          }),
        ),
        { startImmediately: true },
      );
      expect(
        Option.getOrThrow(AsyncResult.value(registry.get(list))).entries.map((row) => row.number),
      ).toEqual([1]);
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.joinAll(closes);
      expect(
        Option.getOrThrow(AsyncResult.value(registry.get(list))).entries.map((row) => row.number),
      ).toEqual([1]);
      yield* Deferred.succeed(releaseReopen, undefined);
      expect((yield* Fiber.join(reopen))._tag).toBe("Failure");
      expect(Option.getOrThrow(AsyncResult.value(registry.get(list))).entries).toEqual([]);
    }),
  ),
);

it.effect("leaves a merge as it is until the host says what it did", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const sent = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const client = actionReplyClient({
        [WS_METHODS.pullRequestsDetail]: () =>
          Effect.succeed({ ...actionReference, state: "open", observedAt: 100 }),
        [WS_METHODS.pullRequestsRunAction]: () =>
          Effect.gen(function* () {
            yield* Deferred.succeed(sent, undefined);
            yield* Deferred.await(release);
            // A merge queue takes the merge and merges later.
            return { ...actionReply, state: "open", autoMergeEnabled: true };
          }),
      });
      const { atoms, registry } = yield* makeTestRuntime(client);
      const target = { environmentId: TARGET.environmentId, input: actionReference };
      const detail = atoms.detail(target);
      registry.mount(detail);
      yield* Effect.promise(() => executeAtomQuery(registry, detail));

      const acting = yield* Effect.exit(
        atoms.runAction.run(registry, {
          ...target,
          input: { ...actionReference, action: "merge" },
        }),
      ).pipe(Effect.forkScoped);
      yield* Deferred.await(sent);
      expect(Option.getOrThrow(AsyncResult.value(registry.get(detail))).state).toBe("open");
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(acting);
      expect(Option.getOrThrow(AsyncResult.value(registry.get(detail)))).toMatchObject({
        state: "open",
        autoMergeEnabled: true,
      });
    }),
  ),
);

it.effect.each(["accepted", "refused"] as const)(
  "shows a title edit at once and keeps it only when the host takes it (%s)",
  (outcome) =>
    Effect.scoped(
      Effect.gen(function* () {
        let title = "Original";
        let reads = 0;
        const sent = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const read = () =>
          Effect.sync(() => {
            reads++;
            return { ...actionReference, state: "open", title, observedAt: reads };
          });
        const client = actionReplyClient({
          [WS_METHODS.pullRequestsDetail]: read,
          [WS_METHODS.pullRequestsPreview]: read,
          [WS_METHODS.pullRequestsList]: () =>
            Effect.sync(() => {
              reads++;
              return listResult([
                { ...actionReference, state: "open", title, updatedAt: actionReply.updatedAt },
              ]);
            }),
          [WS_METHODS.pullRequestsUpdate]: (input: { readonly title: string }) =>
            Effect.gen(function* () {
              yield* Deferred.succeed(sent, undefined);
              yield* Deferred.await(release);
              if (outcome === "refused") return yield* new MutationRefused();
              title = input.title;
            }),
        });
        let held: ReadonlyArray<PullRequestListEntry> = [];
        let observedTitle = "Original";
        const handlers = {
          detail: (_target: unknown, detail: { readonly title: string }) =>
            Effect.sync(() => {
              observedTitle = detail.title;
            }),
          acceptedEdit: (
            _target: unknown,
            edit: Parameters<typeof applyPullRequestSummaryEdits>[2][number],
          ) =>
            Effect.sync(() => {
              observedTitle = edit.title ?? observedTitle;
              held = editHeldPullRequestListEntries({ state: "open" }, held, () => [edit]);
            }),
        };
        const { atoms, registry } = yield* makeTestRuntime(client, undefined, false, handlers);
        const target = { environmentId: TARGET.environmentId, input: actionReference };
        const detail = atoms.detail(target);
        const preview = atoms.preview(target);
        const list = atoms.list({ environmentId: target.environmentId, input: { state: "open" } });
        const loaded: ReadonlyArray<Atom.Atom<AsyncResult.AsyncResult<object, unknown>>> = [
          detail,
          preview,
          list,
        ];
        for (const atom of loaded) {
          registry.mount(atom);
          yield* Effect.promise(() => executeAtomQuery(registry, atom));
        }
        held = Option.getOrThrow(
          AsyncResult.value(registry.get(pullRequestHostAnswer(list))),
        ).entries;
        const retained = heldPullRequestListEntriesAtom(
          target.environmentId,
          { state: "open" },
          held,
        );
        registry.mount(retained);
        const titles = () => [
          Option.getOrThrow(AsyncResult.value(registry.get(detail))).title,
          Option.getOrThrow(AsyncResult.value(registry.get(preview))).title,
          Option.getOrThrow(AsyncResult.value(registry.get(list))).entries[0]?.title,
          applyPullRequestSummaryEdits(
            actionReference,
            {
              ...actionReply,
              provider: SourceControlProviderKind.make("github"),
              title: observedTitle,
            },
            registry.get(pullRequestPendingEditsAtom(target.environmentId)),
          )?.title,
        ];

        const editing = yield* Effect.exit(
          atoms.update.run(registry, { ...target, input: { ...actionReference, title: "Edited" } }),
        ).pipe(Effect.forkScoped);
        yield* Deferred.await(sent);
        expect(titles()).toEqual(["Edited", "Edited", "Edited", "Edited"]);
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(editing);

        expect(titles()).toEqual(
          outcome === "refused"
            ? ["Original", "Original", "Original", "Original"]
            : ["Edited", "Edited", "Edited", "Edited"],
        );
        expect(observedTitle).toBe(outcome === "refused" ? "Original" : "Edited");
        expect(held[0]?.title).toBe(outcome === "refused" ? "Original" : "Edited");
        expect(Option.getOrThrow(AsyncResult.value(registry.get(retained)))[0]?.title).toBe(
          outcome === "refused" ? "Original" : "Edited",
        );
        // The edit is known, so no reader asks the host again.
        expect(reads).toBe(3);
      }),
    ),
);

it.effect.each(["accepted", "refused"] as const)(
  "keeps a label change on retained rows only when the host takes it (%s)",
  (outcome) =>
    Effect.scoped(
      Effect.gen(function* () {
        const sent = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const existing = { name: "existing", color: "111111" };
        const added = { name: "new", color: "abcdef" };
        const client = actionReplyClient({
          [WS_METHODS.pullRequestsDetail]: () =>
            Effect.succeed({ ...actionReference, state: "open", labels: [existing] }),
          [WS_METHODS.pullRequestsLabelCandidates]: () =>
            Effect.succeed({
              candidates: [
                { ...existing, description: null, isApplied: true },
                { ...added, description: null, isApplied: false },
              ],
              truncated: false,
            }),
          [WS_METHODS.pullRequestsSetLabels]: () =>
            Effect.gen(function* () {
              yield* Deferred.succeed(sent, undefined);
              yield* Deferred.await(release);
              if (outcome === "refused") return yield* new MutationRefused();
            }),
        });
        let held: ReadonlyArray<PullRequestListEntry> = [
          { ...actionListEntry, labels: [existing] },
        ];
        const { atoms, registry } = yield* makeTestRuntime(client, undefined, false, {
          acceptedEdit: (_target, edit) =>
            Effect.sync(() => {
              held = editHeldPullRequestListEntries({ state: "open" }, held, () => [edit]);
            }),
        });
        const target = { environmentId: TARGET.environmentId, input: actionReference };
        const retained = heldPullRequestListEntriesAtom(
          target.environmentId,
          { state: "open" },
          held,
        );
        registry.mount(retained);
        const detail = atoms.detail(target);
        const candidates = atoms.labelCandidates(target);
        const loaded: ReadonlyArray<Atom.Atom<AsyncResult.AsyncResult<object, unknown>>> = [
          detail,
          candidates,
        ];
        for (const atom of loaded) {
          registry.mount(atom);
          yield* Effect.promise(() => executeAtomQuery(registry, atom));
        }

        const labelling = yield* Effect.exit(
          atoms.setLabels.run(registry, {
            ...target,
            input: { ...actionReference, labels: ["new"], applied: true },
          }),
        ).pipe(Effect.forkScoped);
        yield* Deferred.await(sent);
        expect(Option.getOrThrow(AsyncResult.value(registry.get(detail))).labels).toEqual([
          existing,
          added,
        ]);
        expect(
          Option.getOrThrow(AsyncResult.value(registry.get(candidates))).candidates.map(
            (candidate) => candidate.isApplied,
          ),
        ).toEqual([true, true]);
        yield* Deferred.succeed(release, undefined);
        expect((yield* Fiber.join(labelling))._tag).toBe(
          outcome === "refused" ? "Failure" : "Success",
        );
        expect(held[0]?.labels).toEqual(outcome === "refused" ? [existing] : [existing, added]);
        expect(Option.getOrThrow(AsyncResult.value(registry.get(retained)))[0]?.labels).toEqual(
          outcome === "refused" ? [existing] : [existing, added],
        );

        expect(Option.getOrThrow(AsyncResult.value(registry.get(detail))).labels).toEqual(
          outcome === "refused" ? [existing] : [existing, added],
        );
        expect(
          Option.getOrThrow(AsyncResult.value(registry.get(candidates))).candidates.map(
            (candidate) => candidate.isApplied,
          ),
        ).toEqual(outcome === "refused" ? [true, false] : [true, true]);
      }),
    ),
);

it.effect.each(["loaded", "loading"] as const)(
  "keeps an accepted label change when a candidates read sent before it answers late (%s)",
  (shown) =>
    Effect.scoped(
      Effect.gen(function* () {
        let applied = false;
        let reads = 0;
        const readStarted = yield* Deferred.make<void>();
        const releaseRead = yield* Deferred.make<void>();
        const client = actionReplyClient({
          [WS_METHODS.pullRequestsLabelCandidates]: () =>
            Effect.gen(function* () {
              reads++;
              const answer = {
                candidates: [{ name: "new", color: null, description: null, isApplied: applied }],
                truncated: false,
              };
              if (reads === (shown === "loaded" ? 2 : 1)) {
                yield* Deferred.succeed(readStarted, undefined);
                yield* Deferred.await(releaseRead);
              }
              return answer;
            }),
          [WS_METHODS.pullRequestsSetLabels]: () =>
            Effect.sync(() => {
              applied = true;
            }),
        });
        const { atoms, registry } = yield* makeTestRuntime(client);
        const target = { environmentId: TARGET.environmentId, input: actionReference };
        const candidates = atoms.labelCandidates(target);
        registry.mount(candidates);
        if (shown === "loaded") {
          yield* Effect.promise(() => executeAtomQuery(registry, candidates));
          registry.refresh(candidates);
        }
        yield* Deferred.await(readStarted);

        yield* Effect.exit(
          atoms.setLabels.run(registry, {
            ...target,
            input: { ...actionReference, labels: ["new"], applied: true },
          }),
        );
        yield* Deferred.succeed(releaseRead, undefined);

        expect(
          (yield* AtomRegistry.getResult(registry, candidates, { suspendOnWaiting: true }))
            .candidates[0]?.isApplied,
        ).toBe(true);
      }),
    ),
);

it.effect.each(["accepted", "refused"] as const)(
  "shows a close in the checks read the panel takes its state from (%s)",
  (outcome) =>
    Effect.scoped(
      Effect.gen(function* () {
        const sent = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        let reads = 0;
        const client = actionReplyClient({
          [WS_METHODS.pullRequestsChecks]: () =>
            reads++ === 0
              ? Effect.succeed({ state: "open", checks: [], observedAt: 100 })
              : Effect.never,
          [WS_METHODS.pullRequestsRunAction]: () =>
            Effect.gen(function* () {
              yield* Deferred.succeed(sent, undefined);
              yield* Deferred.await(release);
              if (outcome === "accepted") return { ...actionReply, state: "closed" as const };
              return yield* new PullRequestOperationError({
                operation: "runAction",
                detail: "You cannot close this pull request.",
              });
            }),
        });
        const { atoms, registry } = yield* makeTestRuntime(client);
        const target = { environmentId: TARGET.environmentId, input: actionReference };
        const checks = atoms.checks(target);
        registry.mount(checks);
        yield* Effect.promise(() => executeAtomQuery(registry, checks));
        const state = () => Option.getOrThrow(AsyncResult.value(registry.get(checks)))?.state;

        const acting = yield* Effect.exit(
          atoms.runAction.run(registry, {
            ...target,
            input: { ...actionReference, action: "close" },
          }),
        ).pipe(Effect.forkScoped);
        yield* Deferred.await(sent);
        expect(state()).toBe("closed");
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(acting);
        // An accepted close stays while the next checks read is still out.
        expect(state()).toBe(outcome === "accepted" ? "closed" : "open");
      }),
    ),
);

// Coder: upstream's "paints a saved stack answer at once" test needs the offline query store,
// which is not carried.

it.effect("loads the diff again for a new guide head without sending the head", () =>
  Effect.gen(function* () {
    const inputs: unknown[] = [];
    // Coder: the diff loads over the helper RPC, not upstream's HTTP diff loader.
    const { atoms, registry } = yield* makeTestRuntime({
      [WS_METHODS.pullRequestsDiff]: (input: unknown) =>
        Effect.sync(() => {
          inputs.push(input);
          return { patch: "", truncated: false, nextCursor: null };
        }),
    } as unknown as WsRpcProtocolClient);
    const reference = { projectId: ProjectId.make("project-1"), repository: "acme/web", number: 1 };
    for (const cacheHeadSha of ["old-head", "new-head"]) {
      const query = atoms.diff({
        environmentId: TARGET.environmentId,
        input: { ...reference, cacheHeadSha },
      });
      registry.mount(query);
      yield* AtomRegistry.getResult(registry, query, { suspendOnWaiting: true });
    }
    expect(inputs).toEqual([reference, reference]);
  }),
);
