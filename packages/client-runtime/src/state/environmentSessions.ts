import type { EnvironmentAuthorizationError } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerConfig } from "@t3tools/contracts/server";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as RcMap from "effect/RcMap";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import type { PreparedConnection, SupervisorConnectionState } from "../connection/model.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import { safeErrorLogAttributes } from "../errors/safeLog.ts";
import type { RpcSession } from "../rpc/session.ts";
import { followStreamInEnvironment } from "./environmentStreams.ts";

export function initialConfigOption<E>(
  initialConfig: Effect.Effect<ServerConfig, E>,
): Effect.Effect<Option.Option<ServerConfig>> {
  return initialConfig.pipe(
    Effect.asSome,
    Effect.catch((error) =>
      Effect.logWarning("Could not load the initial environment configuration.").pipe(
        Effect.annotateLogs({ ...safeErrorLogAttributes(error) }),
        Effect.as(Option.none<ServerConfig>()),
      ),
    ),
  );
}

const supervisorChanges = <A>(
  environmentId: EnvironmentId,
  select: (supervisor: EnvironmentSupervisor.EnvironmentSupervisor["Service"]) => Stream.Stream<A>,
  onRemoved?: Stream.Stream<A>,
) =>
  followStreamInEnvironment(
    environmentId,
    Stream.unwrap(EnvironmentSupervisor.EnvironmentSupervisor.pipe(Effect.map(select))),
    onRemoved === undefined ? undefined : { onRemoved },
  );

/**
 * The bootstrap config each transport session captured. Current provider and settings state is
 * the server config, not this.
 */
export const initialConfigChanges = (environmentId: EnvironmentId) =>
  supervisorChanges(
    environmentId,
    (supervisor) =>
      SubscriptionRef.changes(supervisor.session).pipe(
        Stream.mapEffect(
          Option.match({
            onNone: () => Effect.succeed(Option.none<ServerConfig>()),
            onSome: (session) => initialConfigOption(session.initialConfig),
          }),
        ),
      ),
    Stream.make(Option.none<ServerConfig>()),
  );

export const preparedConnectionChanges = (environmentId: EnvironmentId) =>
  supervisorChanges(
    environmentId,
    (supervisor) => SubscriptionRef.changes(supervisor.prepared),
    Stream.make(Option.none<PreparedConnection>()),
  );

export const transportSessionChanges = (environmentId: EnvironmentId) =>
  supervisorChanges(
    environmentId,
    (supervisor) => SubscriptionRef.changes(supervisor.session),
    Stream.make(Option.none<RpcSession>()),
  );

export type EnvironmentConnection = readonly [SupervisorConnectionState, Option.Option<RpcSession>];

export const connectionChanges = (environmentId: EnvironmentId) =>
  supervisorChanges(environmentId, (supervisor) =>
    SubscriptionRef.changes(supervisor.state).pipe(
      Stream.zipLatest(SubscriptionRef.changes(supervisor.session)),
    ),
  );

export interface SessionGeneration {
  readonly session: RpcSession | null;
  readonly count: number;
}

export const INITIAL_SESSION_GENERATION: SessionGeneration = { session: null, count: 0 };

/**
 * Counts established sessions; it changes only when a new one comes up. Keyed on the session
 * object because the supervisor's `generation` restarts when the registry installs a new
 * supervisor (re-pairing, route edits).
 */
export function nextSessionGeneration(
  previous: SessionGeneration,
  connection: EnvironmentConnection | null,
): SessionGeneration {
  if (connection === null || connection[0].phase !== "connected") return previous;
  const session = Option.getOrNull(connection[1]);
  return session === null || session === previous.session
    ? previous
    : { session, count: previous.count + 1 };
}

/**
 * Every environment's transport session, synced once per environment and shared by everyone
 * reading it, and the scope check commands make (`runEnvironmentCommand` in runtime.ts).
 */
export class EnvironmentSessions extends Context.Service<
  EnvironmentSessions,
  {
    readonly initialConfig: (
      environmentId: EnvironmentId,
    ) => Stream.Stream<Option.Option<ServerConfig>>;
    readonly preparedConnection: (
      environmentId: EnvironmentId,
    ) => Stream.Stream<Option.Option<PreparedConnection>>;
    readonly transportSession: (
      environmentId: EnvironmentId,
    ) => Stream.Stream<Option.Option<RpcSession>>;
    /** Established sessions so far; a failed one-shot read can watch it to run again. */
    readonly sessionGeneration: (environmentId: EnvironmentId) => Stream.Stream<number>;
    /**
     * Coder: always passes. Coder authenticates the workspace owner and the helper serves no
     * `/api/auth/session`, so a connected workspace grants every scope (`commandPermissions.ts`).
     */
    readonly authorize: (
      environmentId: EnvironmentId,
      method: string,
      input?: unknown,
    ) => Effect.Effect<void, EnvironmentAuthorizationError>;
  }
>()("@t3tools/client-runtime/state/environmentSessions") {}

const IDLE_TIME_TO_LIVE = "30 seconds";

interface SessionEntry {
  readonly initialConfig: SubscriptionRef.SubscriptionRef<Option.Option<ServerConfig>>;
  readonly prepared: SubscriptionRef.SubscriptionRef<Option.Option<PreparedConnection>>;
  readonly session: SubscriptionRef.SubscriptionRef<Option.Option<RpcSession>>;
  readonly generation: SubscriptionRef.SubscriptionRef<number>;
}

const make = Effect.gen(function* () {
  // Covered by the enclosing `EnvironmentSessions.sync` span; per-stream spans add noise on every env.
  const follow = Effect.fnUntraced(function* <A, R>(
    stream: Stream.Stream<A, never, R>,
    initial: A,
  ) {
    const ref = yield* SubscriptionRef.make(initial);
    yield* stream.pipe(
      Stream.runForEach((next) => SubscriptionRef.set(ref, next)),
      Effect.forkScoped,
    );
    return ref;
  });
  const entries = yield* RcMap.make({
    lookup: Effect.fn("EnvironmentSessions.sync")(function* (environmentId: EnvironmentId) {
      const session = yield* SubscriptionRef.make(Option.none<RpcSession>());
      const generation = yield* SubscriptionRef.make(0);
      let seenGeneration = INITIAL_SESSION_GENERATION;
      // Update generation before session from the same connection stream so readers waiting on
      // transportSession observe the established session's generation without racing.
      yield* followStreamInEnvironment(
        environmentId,
        Stream.unwrap(
          EnvironmentSupervisor.EnvironmentSupervisor.pipe(
            Effect.map((supervisor) =>
              SubscriptionRef.changes(supervisor.state).pipe(
                Stream.zipLatest(SubscriptionRef.changes(supervisor.session)),
              ),
            ),
          ),
        ),
        {
          onRemoved: Stream.make(null as EnvironmentConnection | null),
        },
      ).pipe(
        Stream.runForEach((connection) =>
          Effect.gen(function* () {
            if (connection === null) {
              seenGeneration = { ...seenGeneration, session: null };
              yield* SubscriptionRef.set(session, Option.none());
              return;
            }
            const next = nextSessionGeneration(seenGeneration, connection);
            if (next.count !== seenGeneration.count) {
              seenGeneration = next;
              yield* SubscriptionRef.set(generation, next.count);
            }
            const nextSession = connection[1];
            const currentSession = yield* SubscriptionRef.get(session);
            if (Option.getOrNull(currentSession) !== Option.getOrNull(nextSession)) {
              yield* SubscriptionRef.set(session, nextSession);
            }
          }),
        ),
        Effect.forkScoped,
      );
      const entry: SessionEntry = {
        initialConfig: yield* follow(
          initialConfigChanges(environmentId),
          Option.none<ServerConfig>(),
        ),
        prepared: yield* follow(
          preparedConnectionChanges(environmentId),
          Option.none<PreparedConnection>(),
        ),
        session,
        generation,
      };
      return entry;
    }),
    idleTimeToLive: IDLE_TIME_TO_LIVE,
  });
  const changes =
    <A>(select: (entry: SessionEntry) => SubscriptionRef.SubscriptionRef<A>) =>
    (environmentId: EnvironmentId) =>
      Stream.unwrap(
        Effect.map(RcMap.get(entries, environmentId), (entry) =>
          SubscriptionRef.changes(select(entry)),
        ),
      );

  return EnvironmentSessions.of({
    initialConfig: changes((entry) => entry.initialConfig),
    preparedConnection: changes((entry) => entry.prepared),
    transportSession: changes((entry) => entry.session),
    sessionGeneration: changes((entry) => entry.generation),
    // oxlint-disable-next-line effecttsgo/effect-fn-opportunity -- a constant effect needs no span
    authorize: () => Effect.void,
  });
});

export const layer = Layer.effect(EnvironmentSessions, make);
