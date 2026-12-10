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
import * as Deferred from "effect/Deferred";
import * as Exit from "effect/Exit";
import * as Latch from "effect/Latch";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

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

it.effect.each(["accepted"] as const)(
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
