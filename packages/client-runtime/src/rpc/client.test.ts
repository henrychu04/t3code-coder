import {
  EnvironmentId,
  GitManagerError,
  type ServerConfig,
  type ServerLifecycleStreamEvent,
  WS_METHODS,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";
import { RpcClientError } from "effect/rpc";

import {
  AVAILABLE_CONNECTION_STATE,
  ConnectionTarget,
  type PreparedConnection,
  type SupervisorConnectionState,
} from "../connection/model.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import type { WsRpcProtocolClient } from "./protocol.ts";
import type * as RpcSession from "./session.ts";
import {
  requestGuarded,
  refreshVcsBranch,
  RpcPermissionGuard,
  runStreamGuarded,
  subscribe,
  subscribeDynamicWithSession,
} from "./client.ts";
import { setErrorDiagnosticReporter, type ErrorDiagnostic } from "../errors/diagnostics.ts";

const TARGET = new ConnectionTarget({
  environmentId: EnvironmentId.make("environment-1"),
  label: "Test environment",
  httpBaseUrl: "https://environment.example.test",
  wsBaseUrl: "wss://environment.example.test",
});

const decodeNumber = Schema.decodeUnknownEffect(Schema.Number);

function session(client: WsRpcProtocolClient): RpcSession.RpcSession {
  return {
    client,
    initialConfig: Effect.never,
    subscribeServerConfig: (input = {}) => client.subscribeServerConfig(input),
    ready: Effect.void,
    probe: Effect.void,
    inboundFrames: Effect.succeed(0),
    awaitingReply: Effect.succeed(false),
    closed: Effect.never,
  };
}

const makeHarness = Effect.fn("TestEnvironmentRpc.makeHarness")(function* () {
  const state = yield* SubscriptionRef.make<SupervisorConnectionState>(AVAILABLE_CONNECTION_STATE);
  const activeSession = yield* SubscriptionRef.make<Option.Option<RpcSession.RpcSession>>(
    Option.none(),
  );
  const prepared = yield* SubscriptionRef.make<Option.Option<PreparedConnection>>(Option.none());
  const retryCount = yield* Ref.make(0);
  const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
    target: TARGET,
    state,
    session: activeSession,
    prepared,
    connect: Effect.void,
    disconnect: Effect.void,
    retryNow: Ref.update(retryCount, (count) => count + 1),
  } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"]);
  return { activeSession, retryCount, supervisor };
});

describe("environment RPC", () => {
  it.effect(
    "records unary, streamed, and recovered subscription failures before callers handle them",
    () =>
      Effect.gen(function* () {
        const diagnostics: ErrorDiagnostic[] = [];
        const restore = setErrorDiagnosticReporter((event) => diagnostics.push(event));
        yield* Effect.addFinalizer(() => Effect.sync(restore));
        const checkoutError = new GitManagerError({
          operation: "preparePullRequestThread",
          cwd: "/private-repo",
          detail: "This merge-request branch is already checked out in the main repository.",
        });
        const streamError = new Error("Push failed");
        const subscriptionError = new Error("Subscription failed");
        const client = {
          [WS_METHODS.gitPreparePullRequestThread]: () => Effect.fail(checkoutError),
          [WS_METHODS.gitRunStackedAction]: () => Stream.fail(streamError),
        } as unknown as WsRpcProtocolClient;
        const { activeSession, supervisor } = yield* makeHarness();
        yield* SubscriptionRef.set(
          activeSession,
          Option.some({
            client,
            initialConfig: Effect.never,
            subscribeServerConfig: () => Stream.fail(subscriptionError),
            ready: Effect.void,
            probe: Effect.void,
            closed: Effect.never,
          } as unknown as RpcSession.RpcSession),
        );
        const grantAll = { authorize: () => Effect.void };
        const checkout = yield* requestGuarded(WS_METHODS.gitPreparePullRequestThread, {
          cwd: "/private-repo",
          reference: "42",
          mode: "worktree",
        }).pipe(
          Effect.flip,
          Effect.provideService(RpcPermissionGuard, grantAll),
          Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        );
        expect(checkout).toBe(checkoutError);
        yield* runStreamGuarded(WS_METHODS.gitRunStackedAction, {
          actionId: "test",
          cwd: "/private-repo",
          action: "push",
        }).pipe(
          Stream.runDrain,
          Effect.flip,
          Effect.provideService(RpcPermissionGuard, grantAll),
          Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        );
        const handled = yield* Deferred.make<void>();
        const subscription = yield* subscribe(
          WS_METHODS.subscribeServerConfig,
          {},
          {
            onExpectedFailure: () => Deferred.succeed(handled, undefined).pipe(Effect.asVoid),
          },
        ).pipe(
          Stream.runDrain,
          Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
          Effect.forkChild,
        );
        yield* Deferred.await(handled);
        yield* Fiber.interrupt(subscription);
        expect(diagnostics.map((entry) => entry.source)).toEqual([
          WS_METHODS.gitPreparePullRequestThread,
          WS_METHODS.gitRunStackedAction,
          WS_METHODS.subscribeServerConfig,
        ]);
        expect(diagnostics[0]?.message).toContain("already checked out in the main repository");
        expect(JSON.stringify(diagnostics)).not.toContain("/private-repo");
      }),
  );

  it.effect("keeps durable subscriptions alive when a failed opening route closes its client", () =>
    Effect.gen(function* () {
      const subscriptions: string[] = [];
      const subscriptionChanges = yield* Queue.make<void>();
      // Stands in for the opening route's RpcClient, whose scope fails open stream queues with
      // an interrupt when the route attempt fails.
      const openingStream = yield* Queue.unbounded<never, Cause.NoSuchElementError>();
      const openingClient = {
        [WS_METHODS.subscribeTerminalMetadata]: () => {
          subscriptions.push("opening");
          Queue.offerUnsafe(subscriptionChanges, undefined);
          return Stream.fromQueue(openingStream);
        },
      } as unknown as WsRpcProtocolClient;
      const fallbackClient = {
        [WS_METHODS.subscribeTerminalMetadata]: () => {
          subscriptions.push("fallback");
          Queue.offerUnsafe(subscriptionChanges, undefined);
          return Stream.never;
        },
      } as unknown as WsRpcProtocolClient;
      const { activeSession, supervisor } = yield* makeHarness();
      const openingSession = yield* SubscriptionRef.make<Option.Option<RpcSession.RpcSession>>(
        Option.none(),
      );

      const subscriptionFiber = yield* subscribe(
        WS_METHODS.subscribeTerminalMetadata,
        {},
        { includeOpeningSession: true },
      ).pipe(
        Stream.runDrain,
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, {
          ...supervisor,
          openingSession,
        }),
        Effect.forkChild,
      );
      yield* SubscriptionRef.set(openingSession, Option.some(session(openingClient)));
      while (subscriptions.length < 1) {
        yield* Queue.take(subscriptionChanges);
      }
      // The route scope closes before the supervisor clears the opening session.
      yield* Queue.failCause(openingStream, Cause.interrupt(1));
      yield* Effect.yieldNow;
      yield* SubscriptionRef.set(openingSession, Option.none());
      yield* SubscriptionRef.set(activeSession, Option.some(session(fallbackClient)));
      yield* Effect.yieldNow;

      expect(
        subscriptionFiber.pollUnsafe(),
        "durable subscription ended when the failed opening route's client closed",
      ).toBeUndefined();
      expect(subscriptions).toEqual(["opening", "fallback"]);
      yield* Fiber.interrupt(subscriptionFiber);
    }),
  );

  // The session stays healthy (`closed` never resolves), as when one stream chunk fails to decode,
  // so the supervisor will not replace it and only resubscribing restores delivery.
  const resumesOnTheSameSession = Effect.fn("TestEnvironmentRpc.resumesOnTheSameSession")(
    function* (streamFailure: Stream.Stream<never, unknown>) {
      const resumedValue = { source: "resumed" } as unknown as ServerLifecycleStreamEvent;
      const firstSubscribed = yield* Deferred.make<void>();
      let subscriptions = 0;
      const client = {
        [WS_METHODS.subscribeServerLifecycle]: () => {
          subscriptions += 1;
          return subscriptions === 1
            ? Stream.fromEffect(Deferred.succeed(firstSubscribed, undefined)).pipe(
                Stream.drain,
                Stream.concat(streamFailure),
              )
            : Stream.make(resumedValue).pipe(Stream.concat(Stream.never));
        },
      } as unknown as WsRpcProtocolClient;
      const { activeSession, retryCount, supervisor } = yield* makeHarness();

      yield* SubscriptionRef.set(activeSession, Option.some(session(client)));
      const resultFiber = yield* subscribe(WS_METHODS.subscribeServerLifecycle, {}).pipe(
        Stream.runHead,
        Effect.timeoutOption("2 seconds"),
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        Effect.forkChild,
      );
      yield* Deferred.await(firstSubscribed);
      yield* TestClock.adjust("2 seconds");

      expect(
        yield* Fiber.join(resultFiber),
        "durable subscription stopped delivering after its stream ended on a healthy session",
      ).toEqual(Option.some(Option.some(resumedValue)));
      expect(subscriptions).toBe(2);
      expect(yield* Ref.get(retryCount)).toBe(0);
    },
  );

  it.effect("resubscribes on the same session after a transport failure", () =>
    resumesOnTheSameSession(
      Stream.fail(
        new RpcClientError.RpcClientError({
          reason: new RpcClientError.RpcClientDefect({
            message: "stream failed",
            cause: new Error("stream failed"),
          }),
        }),
      ),
    ),
  );

  it.effect("resubscribes on the same session after a stream chunk fails to decode", () =>
    // Mirrors RpcClient, which decodes each chunk with `Effect.orDie`.
    resumesOnTheSameSession(
      Stream.fromEffect(decodeNumber("not a number").pipe(Effect.orDie)).pipe(Stream.drain),
    ),
  );

  it.effect(
    "backs off a same-session stream that keeps failing to decode after its first value",
    () =>
      Effect.gen(function* () {
        // Like the shell stream: a valid value (metadata) arrives, then a chunk fails to decode.
        const value = { source: "metadata" } as unknown as ServerLifecycleStreamEvent;
        const decodeDefect = decodeNumber("not a number").pipe(Effect.orDie);
        const subscriptions = yield* Queue.unbounded<{
          readonly session: "first" | "second";
          readonly at: number;
        }>();
        let secondSubscriptions = 0;
        const failingClient = (name: "first" | "second") =>
          ({
            [WS_METHODS.subscribeServerLifecycle]: () =>
              Stream.unwrap(
                Effect.gen(function* () {
                  yield* Queue.offer(subscriptions, {
                    session: name,
                    at: yield* Clock.currentTimeMillis,
                  });
                  if (name === "second" && ++secondSubscriptions > 2) return Stream.never;
                  return Stream.make(value).pipe(
                    Stream.concat(Stream.fromEffect(decodeDefect).pipe(Stream.drain)),
                  );
                }),
              ),
          }) as unknown as WsRpcProtocolClient;
        const { activeSession, retryCount, supervisor } = yield* makeHarness();

        yield* SubscriptionRef.set(activeSession, Option.some(session(failingClient("first"))));
        const subscriptionFiber = yield* subscribe(
          WS_METHODS.subscribeServerLifecycle,
          {},
          {
            onExpectedFailure: () => Effect.void,
            retryExpectedFailureAfter: "250 millis",
          },
        ).pipe(
          Stream.runDrain,
          Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
          Effect.forkChild,
        );

        const expectedFirstSessionDelays = [250, 500, 1_000, 2_000, 4_000, 8_000, 16_000, 30_000];
        const firstSessionDelays: number[] = [];
        let previous = yield* Queue.take(subscriptions);
        for (const delay of expectedFirstSessionDelays) {
          yield* TestClock.adjust(delay);
          const next = yield* Queue.take(subscriptions);
          firstSessionDelays.push(next.at - previous.at);
          previous = next;
        }

        // A replacement session starts a fresh backoff.
        yield* SubscriptionRef.set(activeSession, Option.some(session(failingClient("second"))));
        const replaced = yield* Queue.take(subscriptions);
        yield* TestClock.adjust(250);
        const retried = yield* Queue.take(subscriptions);
        yield* Fiber.interrupt(subscriptionFiber);

        expect(
          firstSessionDelays,
          "same-session decode retries reset to the base delay after every first value",
        ).toEqual(expectedFirstSessionDelays);
        expect([replaced.session, retried.session]).toEqual(["second", "second"]);
        expect(retried.at - replaced.at).toBe(250);
        expect(yield* Ref.get(retryCount)).toBe(0);
      }),
  );

  it.effect.each(["input", "stream"] as const)(
    "reports %s subscription defects and resubscribes on the next session",
    (where) =>
      Effect.gen(function* () {
        const defect = new Error("subscription invariant failed");
        let expectedFailureCount = 0;
        let inputs = 0;
        let streams = 0;
        const observedDefects: unknown[] = [];
        const defectObserved = yield* Deferred.make<void>();
        const resubscribed = yield* Deferred.make<void>();
        const firstClient = {
          [WS_METHODS.subscribeTerminalMetadata]: () => {
            streams += 1;
            return where === "stream" ? Stream.die(defect) : Stream.never;
          },
        } as unknown as WsRpcProtocolClient;
        const secondClient = {
          [WS_METHODS.subscribeTerminalMetadata]: () => {
            Deferred.doneUnsafe(resubscribed, Effect.void);
            return Stream.never;
          },
        } as unknown as WsRpcProtocolClient;
        const { activeSession, supervisor } = yield* makeHarness();

        yield* SubscriptionRef.set(activeSession, Option.some(session(firstClient)));
        const subscriptionFiber = yield* subscribeDynamicWithSession(
          WS_METHODS.subscribeTerminalMetadata,
          () =>
            Effect.suspend(() => {
              inputs += 1;
              return where === "input" && inputs === 1 ? Effect.die(defect) : Effect.succeed({});
            }),
          {
            onDefect: (cause) =>
              Effect.sync(() => {
                observedDefects.push(Cause.squash(cause));
                Deferred.doneUnsafe(defectObserved, Effect.void);
              }),
            onExpectedFailure: () =>
              Effect.sync(() => {
                expectedFailureCount += 1;
              }),
            retryExpectedFailureAfter: "250 millis",
          },
        ).pipe(
          Stream.runDrain,
          Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
          Effect.forkChild,
        );
        yield* Deferred.await(defectObserved);

        expect(inputs).toBe(1);
        expect(streams).toBe(where === "input" ? 0 : 1);
        expect(expectedFailureCount).toBe(0);
        expect(observedDefects).toEqual([defect]);

        // Let the defect settle before the next session arrives, as it does on a real device.
        yield* TestClock.adjust("1 second");
        expect(subscriptionFiber.pollUnsafe()).toBeUndefined();
        yield* SubscriptionRef.set(activeSession, Option.some(session(secondClient)));
        yield* Deferred.await(resubscribed);
        yield* Fiber.interrupt(subscriptionFiber);

        expect(inputs).toBe(2);
      }),
  );
});

it.effect.each([true, false])(
  "refreshes branches using the connected server capability (%s)",
  (supported) =>
    Effect.gen(function* () {
      const { activeSession, supervisor } = yield* makeHarness();
      const inputs: unknown[] = [];
      const client = {
        [supported ? WS_METHODS.vcsRefreshBranch : WS_METHODS.vcsRefreshStatus]: (
          input: unknown,
        ) => {
          inputs.push(input);
          return Effect.void;
        },
      } as unknown as WsRpcProtocolClient;
      yield* SubscriptionRef.set(
        activeSession,
        Option.some({
          ...session(client),
          initialConfig: Effect.succeed({
            environment: { capabilities: supported ? { vcsBranchStatus: true } : {} },
          } as ServerConfig),
        }),
      );
      expect(
        yield* refreshVcsBranch({ cwd: "/repo" }).pipe(
          Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        ),
      ).toBeUndefined();
      expect(inputs).toEqual(supported ? [{ cwd: "/repo" }] : []);
    }),
);

it.effect("binds branch capability selection and execution to one session", () =>
  Effect.gen(function* () {
    const { activeSession, supervisor } = yield* makeHarness();
    const configRequested = yield* Deferred.make<void>();
    const config = yield* Deferred.make<ServerConfig>();
    const executed = yield* Deferred.make<void>();
    const original = {
      [WS_METHODS.vcsRefreshBranch]: () =>
        Deferred.succeed(executed, undefined).pipe(Effect.asVoid),
    } as unknown as WsRpcProtocolClient;
    const replacement = {
      [WS_METHODS.vcsRefreshStatus]: () => Effect.succeed({ refName: "replacement" }),
    } as unknown as WsRpcProtocolClient;
    yield* SubscriptionRef.set(
      activeSession,
      Option.some({
        ...session(original),
        initialConfig: Deferred.succeed(configRequested, undefined).pipe(
          Effect.andThen(Deferred.await(config)),
        ),
      }),
    );
    const refresh = yield* refreshVcsBranch({ cwd: "/repo" }).pipe(
      Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
      Effect.forkChild,
    );
    yield* Deferred.await(configRequested);
    yield* SubscriptionRef.set(activeSession, Option.some(session(replacement)));
    yield* Deferred.succeed(config, {
      environment: { capabilities: { vcsBranchStatus: true } },
    } as ServerConfig);
    expect(yield* Fiber.join(refresh)).toBeUndefined();
    yield* Deferred.await(executed);
  }),
);
