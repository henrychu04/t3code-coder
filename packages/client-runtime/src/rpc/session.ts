import { msg } from "gt-i18n";
import { translatableDetail } from "../errors/translatable.ts";
import { WsSubscribeServerConfigRpc, WS_METHODS } from "@t3tools/contracts/rpc";
import {
  applyServerProviderCheckStamps,
  applyServerProviderDeltas,
  expandSnapshotUnchangedConfig,
  type ServerConfig,
  type ServerConfigStreamEvent,
  type ServerProvider,
} from "@t3tools/contracts/server";
import { SERVER_SETTINGS_DEFAULTS_DIGEST } from "@t3tools/contracts/settings";
import { KEYBINDINGS_DEFAULTS_DIGEST } from "@t3tools/shared/keybindings";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Latch from "effect/Latch";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import type * as Rpc from "effect/rpc/Rpc";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcClientError from "effect/rpc/RpcClientError";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as Socket from "effect/socket/Socket";

import { UNRESPONSIVE_HOST_HINT } from "../errors/network.ts";
import type {
  ConnectionAttemptError,
  ConnectionTransientError,
  PreparedConnection,
} from "../connection/model.ts";
import { ConnectionTransientError as ConnectionTransientErrorClass } from "../connection/model.ts";
import {
  applyServerConfigProjection,
  expandServerConfigStreamEvent,
  withoutEnvironmentThemes,
  type ServerConfigProjection,
} from "../state/serverConfigProjection.ts";
import { makeWsRpcProtocolClient, PING_TIMEOUT, type WsRpcProtocolClient } from "./protocol.ts";
import { ConnectionBlockedError } from "../connection/model.ts";
import { recordServerClock } from "../clock.ts";
import * as Persistence from "../platform/persistence.ts";
import { serverConfigDigest } from "../platform/serverConfigDigest.ts";

const SOCKET_OPEN_TIMEOUT = "15 seconds";
const DEFAULT_PING_INTERVAL = Duration.seconds(5);
const MAX_PING_REPLY_GRACE_NANOS = Duration.toNanosUnsafe("5 seconds");
const MIN_COALESCED_PING_IDLE_NANOS = Duration.toNanosUnsafe("1 second");
const CLIENT_PING_FRAME = '{"_tag":"Ping"}';

const minBigInt = (a: bigint, b: bigint) => (a < b ? a : b);
const maxBigInt = (a: bigint, b: bigint) => (a > b ? a : b);

/** Sockets of one client; a due ping lets the others ping early so the radio wakes once. */
type PingCohort = Set<() => void>;

function withIdleOnlyClientPings(
  socket: Socket.Socket,
  clock: Clock.Clock,
  options: {
    readonly pingInterval: Duration.Duration;
    readonly pingTimeout: Duration.Duration;
    readonly onPingTimeout: () => void;
    readonly pingCohort: PingCohort;
  },
): Socket.Socket {
  const intervalMillis = Duration.toMillis(options.pingInterval);
  const timeoutMillis = Duration.toMillis(options.pingTimeout);
  if (!Number.isFinite(intervalMillis) || intervalMillis <= 0 || !Number.isFinite(timeoutMillis)) {
    return socket;
  }
  const intervalNanos = Duration.toNanosUnsafe(options.pingInterval);
  const timeoutNanos = Duration.toNanosUnsafe(options.pingTimeout);
  // A delayed first tick still needs time for a reply, but a longer idle interval
  // must not extend the 15s silence deadline by another full interval after sleep.
  const probeReplyWindowNanos = minBigInt(intervalNanos, MAX_PING_REPLY_GRACE_NANOS);
  // Sockets that just received a frame stay quiet while other idle sockets share the burst.
  const minCoalescedIdleNanos = minBigInt(intervalNanos / 4n, MIN_COALESCED_PING_IDLE_NANOS);
  return Socket.make({
    reader: Effect.gen(function* () {
      const reader = yield* socket.reader;
      const writer = yield* socket.writer;
      type PullResult = Effect.Success<typeof reader.pull>;
      type PullError = Effect.Error<typeof reader.pull>;
      let lastInboundNanos = clock.monotonicTimeNanosUnsafe();
      let firstPingSentNanos: bigint | undefined;
      let lastPingSentNanos: bigint | undefined;
      let closed = false;
      let coalescedPingRequested = false;
      let pingWakeup: ((effect: Effect.Effect<void>) => void) | undefined;
      let readyBatch: PullResult | undefined;
      let terminalEffect: Effect.Effect<never, PullError> | undefined;
      let consumerWaiter: ((effect: Effect.Effect<PullResult, PullError>) => void) | undefined;
      let demandWaiter: ((effect: Effect.Effect<void>) => void) | undefined;

      const pingCohort = options.pingCohort;
      const wakeForCoalescedPing = () => {
        if (closed) return;
        coalescedPingRequested = true;
        if (pingWakeup === undefined) return;
        const wake = pingWakeup;
        pingWakeup = undefined;
        wake(Effect.void);
      };
      yield* Effect.acquireRelease(
        Effect.sync(() => pingCohort.add(wakeForCoalescedPing)),
        () => Effect.sync(() => pingCohort.delete(wakeForCoalescedPing)),
      );

      const waitForCoalescedPing = Effect.callback<void>((resume) => {
        if (coalescedPingRequested || closed) return resume(Effect.void);
        pingWakeup = resume;
        return Effect.sync(() => {
          if (pingWakeup === resume) pingWakeup = undefined;
        });
      });

      const sleepForPing = (delayNanos: bigint) =>
        Effect.raceFirst(Effect.sleep(Duration.nanos(delayNanos)), waitForCoalescedPing);

      // Only a due ping wakes the cohort, so early pings never cascade.
      const sendPing = (now: bigint, due: boolean) => {
        lastPingSentNanos = now;
        if (due) {
          for (const wake of pingCohort) {
            if (wake !== wakeForCoalescedPing) wake();
          }
        }
        return writer.write(CLIENT_PING_FRAME).pipe(Effect.ignore);
      };

      const wakeDemand = () => {
        if (demandWaiter === undefined) return;
        const wake = demandWaiter;
        demandWaiter = undefined;
        wake(Effect.void);
      };

      const failPull = (effect: Effect.Effect<never, PullError>) => {
        terminalEffect ??= effect;
        if (consumerWaiter !== undefined) {
          const resume = consumerWaiter;
          consumerWaiter = undefined;
          resume(terminalEffect);
        }
      };

      const waitForDemand = Effect.callback<void>((resume) => {
        if (readyBatch === undefined || closed) return resume(Effect.void);
        demandWaiter = resume;
        return Effect.sync(() => {
          if (demandWaiter === resume) demandWaiter = undefined;
        });
      });

      const pullExit = Effect.exit(reader.pull);
      const readerPump = Effect.gen(function* () {
        for (;;) {
          if (closed) return;
          const exit = yield* pullExit;
          if (Exit.isFailure(exit)) {
            closed = true;
            if (!Cause.hasInterruptsOnly(exit.cause)) {
              failPull(Effect.failCause(exit.cause));
            }
            return;
          }
          if (closed) return;
          lastInboundNanos = clock.monotonicTimeNanosUnsafe();
          firstPingSentNanos = undefined;
          lastPingSentNanos = undefined;
          if (consumerWaiter !== undefined) {
            const resume = consumerWaiter;
            consumerWaiter = undefined;
            resume(Effect.succeed(exit.value));
            continue;
          }
          readyBatch = exit.value;
          yield* waitForDemand;
        }
      });

      const pumpFiber = yield* Effect.forkScoped(readerPump);

      // Only arm ping timeout once a Ping frame is actually sent, so suppressed
      // ticks or background-tab timer throttling never time out an unprobed socket.
      const pingLoop = Effect.gen(function* () {
        while (!closed) {
          const now = clock.monotonicTimeNanosUnsafe();
          const coalesced = coalescedPingRequested;
          coalescedPingRequested = false;
          if (firstPingSentNanos !== undefined) {
            const timeoutAt = maxBigInt(
              lastInboundNanos + timeoutNanos,
              firstPingSentNanos + probeReplyWindowNanos,
            );
            if (now >= timeoutAt) {
              closed = true;
              readyBatch = undefined;
              options.onPingTimeout();
              failPull(
                Effect.fail(
                  new Socket.SocketError({
                    reason: new Socket.SocketReadError({
                      cause: new Error("ping timeout"),
                    }),
                  }),
                ),
              );
              wakeDemand();
              yield* Fiber.interrupt(pumpFiber);
              return;
            }
            const lastPingAt = lastPingSentNanos ?? firstPingSentNanos;
            const nextPingAt = lastPingAt + intervalNanos;
            const due = now >= nextPingAt;
            if (due || (coalesced && now - lastPingAt >= minCoalescedIdleNanos)) {
              yield* sendPing(now, due);
              continue;
            }
            yield* sleepForPing(minBigInt(timeoutAt, nextPingAt) - now);
            continue;
          }

          const nextPingAt = lastInboundNanos + intervalNanos;
          const due = now >= nextPingAt;
          if (due || (coalesced && now - lastInboundNanos >= minCoalescedIdleNanos)) {
            firstPingSentNanos = now;
            yield* sendPing(now, due);
            continue;
          }
          yield* sleepForPing(nextPingAt - now);
        }
      });

      yield* Effect.forkScoped(pingLoop);
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          closed = true;
          wakeDemand();
        }),
      );

      return {
        upgrade: reader.upgrade,
        pull: Effect.callback<PullResult, PullError>((resume) => {
          if (readyBatch !== undefined) {
            const batch = readyBatch;
            readyBatch = undefined;
            wakeDemand();
            return resume(Effect.succeed(batch));
          }
          if (terminalEffect !== undefined) {
            return resume(terminalEffect);
          }
          consumerWaiter = resume;
          return Effect.sync(() => {
            if (consumerWaiter === resume) consumerWaiter = undefined;
          });
        }),
      };
    }),
    writer: socket.writer,
  });
}

export interface RpcSession {
  readonly client: WsRpcProtocolClient;
  readonly initialConfig: Effect.Effect<ServerConfig, ConnectionAttemptError>;
  readonly subscribeServerConfig: (
    input?: ServerConfigSubscriptionInput,
  ) => ServerConfigSubscription;
  readonly ready: Effect.Effect<void, ConnectionAttemptError>;
  /** Completes once the host accepts the WebSocket upgrade, and fails if the socket ends before. */
  readonly socketOpened: Effect.Effect<void, ConnectionTransientError>;
  readonly probe: Effect.Effect<void, ConnectionAttemptError>;
  /** Frames received so far: proof the socket is alive that needs no reply. */
  readonly inboundFrames: Effect.Effect<number>;
  /** Whether a request went out after the last frame came in. */
  readonly awaitingReply: Effect.Effect<boolean>;
  /** Wakes the supervisor on the first request after a frame, including one already sent. */
  readonly awaitRequest?: Effect.Effect<void>;
  readonly closed: Effect.Effect<never, ConnectionAttemptError>;
}

export class RpcSessionFactory extends Context.Service<
  RpcSessionFactory,
  {
    readonly connect: (
      connection: PreparedConnection,
    ) => Effect.Effect<RpcSession, ConnectionAttemptError, Scope.Scope>;
  }
>()("@t3tools/client-runtime/rpc/session/RpcSessionFactory") {}

type InitialConfigError = Effect.Error<
  ReturnType<WsRpcProtocolClient[typeof WS_METHODS.serverGetConfig]>
>;
type ProbeError = Effect.Error<ReturnType<WsRpcProtocolClient[typeof WS_METHODS.serverProbe]>>;
type ServerConfigSubscriptionError =
  | Rpc.ErrorExit<typeof WsSubscribeServerConfigRpc>
  | RpcClientError.RpcClientError;
type ServerConfigSubscription = Stream.Stream<
  ServerConfigStreamEvent,
  ServerConfigSubscriptionError
>;
type ServerConfigSubscriptionInput = Parameters<
  WsRpcProtocolClient[typeof WS_METHODS.subscribeServerConfig]
>[0];

interface ServerConfigReplayState {
  readonly projection: ServerConfigProjection;
  readonly revision: number;
  readonly themesEvent:
    | Extract<ServerConfigStreamEvent, { type: "environmentThemesUpdated" }>
    | undefined;
}

interface BufferedServerConfigEvent {
  readonly event: ServerConfigStreamEvent;
  readonly replay: ServerConfigReplayState;
  readonly revision: number;
}

function serverConfigReplayEvents(
  state: ServerConfigReplayState,
): ReadonlyArray<ServerConfigStreamEvent> {
  const snapshot = {
    version: 1 as const,
    type: "snapshot" as const,
    config: withoutEnvironmentThemes(state.projection.config),
  };
  return [snapshot, ...(state.themesEvent === undefined ? [] : [state.themesEvent])];
}

const PING_TIMEOUT_DURATION = Duration.fromInputUnsafe(PING_TIMEOUT);
const PING_TIMEOUT_SECONDS = Duration.toSeconds(PING_TIMEOUT);

const isSocketErrorReason = Schema.is(Socket.SocketErrorReason);

function mapSessionRpcError(
  error: InitialConfigError | ProbeError | ServerConfigSubscriptionError | ConnectionAttemptError,
  socketFailure: () => ConnectionTransientError,
): ConnectionAttemptError {
  switch (error._tag) {
    case "ConnectionBlockedError":
    case "ConnectionTransientError":
      return error;
    // Coder: the helper has no authorization layer and never emits this error.
    case "EnvironmentAuthorizationError":
      return new ConnectionBlockedError({
        reason: "configuration",
        detail: error.message,
      });
    case "KeybindingsConfigParseError":
    case "ServerSettingsError":
      return new ConnectionTransientErrorClass({
        reason: "remote-unavailable",
        detail: error.message,
      });
    case "RpcClientError":
      return isSocketErrorReason(error.reason)
        ? socketFailure()
        : new ConnectionTransientErrorClass({
            reason: "transport",
            detail: error.message,
          });
  }
}

// Coder: upstream web's config negotiation without its usage-limit and host-pressure options.
// Config-state subscribers pass this same input so they reuse the session's stream.
export const SESSION_SERVER_CONFIG_INPUT: ServerConfigSubscriptionInput = {
  keybindingsOverridesOnly: true,
  sparseSettings: true,
  environmentThemes: true,
  providerCatalogsOnDemand: true,
  providerCatalogDigests: true,
  providerStatusDeltas: true,
  modelCapabilityProfiles: true,
};

const make = Effect.gen(function* () {
  const webSocketConstructor = yield* Socket.WebSocketConstructor;
  const cacheStore = yield* Effect.serviceOption(Persistence.EnvironmentCacheStore);
  const serverConfigInput = SESSION_SERVER_CONFIG_INPUT;
  // Config state merges fetched snapshots and check-stamp deltas back in,
  // so no subscriber needs them broadcast. An explicit `false` opts a subscriber out.
  // Coder: no discovery deltas; the fork's ServerConfig has no discovery fields.
  const withSessionConfigDefaults = (
    input: ServerConfigSubscriptionInput,
  ): ServerConfigSubscriptionInput => ({
    ...input,
    checkStampDeltas: input.checkStampDeltas ?? true,
  });
  const withWireSubscriptionDefaults = (input: ServerConfigSubscriptionInput) => ({
    ...input,
    workspaceSnapshotsOnDemand: true,
    ...(input.omitKeybindings !== true &&
    input.keybindingsOverridesOnly === true &&
    input.keybindingsDefaultsDigest === undefined
      ? { keybindingsDefaultsDigest: KEYBINDINGS_DEFAULTS_DIGEST }
      : {}),
    ...(input.sparseSettings === true && input.settingsDefaultsDigest === undefined
      ? { settingsDefaultsDigest: SERVER_SETTINGS_DEFAULTS_DIGEST }
      : {}),
  });
  const normalizedSubscriptionInput = (input: ServerConfigSubscriptionInput) =>
    withWireSubscriptionDefaults(withSessionConfigDefaults(input));
  const pingCohort: PingCohort = new Set();
  const withoutDeltaOptions = (
    input: ServerConfigSubscriptionInput,
  ): ServerConfigSubscriptionInput => {
    const {
      providerStatusDeltas: _deltas,
      checkStampDeltas: _checkStamps,
      knownConfigDigest: _knownConfigDigest,
      ...rest
    } = input;
    return rest;
  };
  const sessionWireSubscriptionInput = normalizedSubscriptionInput(serverConfigInput);

  const connect = Effect.fnUntraced(function* (connection: PreparedConnection) {
    const configs = Option.getOrUndefined(cacheStore);
    const keepConfig = configs?.keepServerConfigs?.(connection.environmentId);
    const knownConfigFiber =
      configs === undefined
        ? undefined
        : yield* Effect.gen(function* () {
            const known = yield* (
              configs.knownServerConfig?.(connection.environmentId) ?? Effect.undefined
            );
            if (known !== undefined) return known;
            const config = Option.getOrUndefined(
              yield* configs.loadServerConfig(connection.environmentId),
            );
            return config?.environment.environmentId === connection.environmentId
              ? { digest: serverConfigDigest(config), load: Effect.succeedSome(config) }
              : undefined;
          }).pipe(
            Effect.orElseSucceed(() => undefined),
            Effect.forkScoped({ startImmediately: true }),
          );
    yield* Effect.annotateCurrentSpan({
      "connection.environment.id": connection.environmentId,
    });

    const connected = yield* Deferred.make<void>();
    const disconnected = yield* Deferred.make<never, ConnectionTransientError>();
    let pingTimedOut = false;
    // Coder: one gateway route, so no relay network hint or failure location.
    const socketFailure = () =>
      new ConnectionTransientErrorClass({
        reason: "transport",
        ...(!Deferred.isDoneUnsafe(connected)
          ? translatableDetail(
              msg`${{ host: connection.label }} could not establish a WebSocket connection.`,
            )
          : pingTimedOut
            ? translatableDetail(
                msg`${{ host: connection.label }} stopped responding for ${{ seconds: String(PING_TIMEOUT_SECONDS) }}s.`,
                UNRESPONSIVE_HOST_HINT,
              )
            : translatableDetail(msg`${{ host: connection.label }} disconnected.`)),
      });
    const mapRpcError = (error: Parameters<typeof mapSessionRpcError>[0]) =>
      mapSessionRpcError(error, socketFailure);
    const hooks = RpcClient.ConnectionHooks.of({
      onConnect: Deferred.succeed(connected, undefined).pipe(Effect.asVoid),
      onDisconnect: Effect.suspend(() => Deferred.fail(disconnected, socketFailure())).pipe(
        Effect.asVoid,
      ),
    });
    // The protocol never reopens its socket, so every frame counted here came
    // from this session's one socket.
    let inboundFrames = 0;
    const awaitingReply = yield* Latch.make();
    const countingWebSocketConstructor: typeof webSocketConstructor = (url, options) => {
      const socket = webSocketConstructor(url, options);
      socket.addEventListener("message", () => {
        inboundFrames += 1;
        awaitingReply.closeUnsafe();
      });
      return socket;
    };
    // Coder: no socket frame parts (#23758); the gateway forwards whole helper stdio frames.
    // The idle-only pings (#48440) pass through it to the helper, which answers each Pong.
    const layerSocket = Layer.effect(
      Socket.Socket,
      Effect.gen(function* () {
        const clock = yield* Clock.Clock;
        const socket = yield* Effect.service(Socket.Socket);
        return withIdleOnlyClientPings(socket, clock, {
          pingInterval: DEFAULT_PING_INTERVAL,
          pingTimeout: PING_TIMEOUT_DURATION,
          onPingTimeout: () => {
            pingTimedOut = true;
          },
          pingCohort,
        });
      }),
    ).pipe(
      Layer.provide(
        Socket.layerWebSocket(connection.socketUrl, {
          openTimeout: SOCKET_OPEN_TIMEOUT,
        }),
      ),
      Layer.provide(Layer.succeed(Socket.WebSocketConstructor, countingWebSocketConstructor)),
    );
    const layerProtocol = Layer.effect(
      RpcClient.Protocol,
      RpcClient.makeProtocolSocket({
        // Owned by withIdleOnlyClientPings so idle suppression never arms a stale timeout.
        pingInterval: Duration.infinity,
        pingTimeout: Duration.infinity,
        retryTransientErrors: false,
        retryPolicy: Schedule.recurs(0),
      }).pipe(
        // Teardown sends an interrupt per open stream, and a write to a socket that
        // is closed or not open yet waits out the client's 1s interrupt timeout
        // before reconnecting. A request canceled before the open was never sent.
        // Requests still go through, so they fail with the protocol error.
        Effect.map((protocol) => ({
          ...protocol,
          send: (clientId, request, transferables) =>
            request._tag === "Request"
              ? Effect.sync(() => {
                  awaitingReply.openUnsafe();
                }).pipe(Effect.andThen(protocol.send(clientId, request, transferables)))
              : Deferred.isDoneUnsafe(disconnected) ||
                  (request._tag === "Interrupt" && !Deferred.isDoneUnsafe(connected))
                ? Effect.void
                : protocol.send(clientId, request, transferables),
        })),
      ),
    ).pipe(
      Layer.provide(
        Layer.mergeAll(
          layerSocket,
          RpcSerialization.layerJson,
          Layer.succeed(RpcClient.ConnectionHooks, hooks),
        ),
      ),
    );
    const protocolContext = yield* Layer.build(layerProtocol).pipe(
      Effect.withSpan("environment.websocket.connect"),
    );
    const socketOpened = Deferred.await(connected).pipe(
      Effect.raceFirst(Deferred.await(disconnected)),
    );
    // Building the protocol only starts the socket; this span times the
    // handshake up to the first open, without making `connect` wait for it.
    yield* socketOpened.pipe(
      Effect.withSpan("environment.websocket.open"),
      Effect.ignore,
      Effect.forkScoped,
    );
    const protocolClient = yield* makeWsRpcProtocolClient.pipe(Effect.provide(protocolContext));
    const initialConfigDeferred = yield* Deferred.make<ServerConfig>();
    const serverConfigExit = yield* Deferred.make<
      void,
      ServerConfigSubscriptionError | ConnectionAttemptError
    >();
    const configSubscriptionClosed = yield* Deferred.make<never, ConnectionAttemptError>();
    const serverConfigState = yield* Ref.make(Option.none<ServerConfigReplayState>());
    const serverConfigUpdates = yield* PubSub.sliding<BufferedServerConfigEvent>(64);
    const configSubscriptionEndedError = new ConnectionTransientErrorClass({
      reason: "remote-unavailable",
      detail: `${connection.label} config subscription ended.`,
    });
    // An interrupt while the session is not closing came from the server; it ends the subscription.
    let closingSession = false;
    let configRequestedAtMs = yield* Clock.currentTimeMillis;
    const openResolvedServerConfigStream = (
      input: ServerConfigSubscriptionInput,
      /** The config that `knownConfigDigest` names, read if the host answers that it is unchanged. */
      knownBaseline?: Effect.Effect<ServerConfig | undefined>,
    ): ServerConfigSubscription => {
      // Expand compact snapshots, keybindings, profiles, and settings first, then resolve
      // provider and check-stamp deltas against this stream's own settings and provider
      // baselines so fetched catalogs never leak back in. A delta with no baseline
      // entry recovers once on the same socket with a full subscription without delta flags.
      const resolvedInput = withSessionConfigDefaults(input);
      const subscribeOnce = (
        requestInput: ServerConfigSubscriptionInput,
        canFallbackToFull: boolean,
        unchangedBaseline: Effect.Effect<ServerConfig | undefined> | undefined,
      ): ServerConfigSubscription =>
        Stream.unwrap(
          Effect.sync(() => {
            let wireProviders: ReadonlyArray<ServerProvider> = [];
            let wireSettings: ServerConfig["settings"] | undefined;
            let needsFullFallback = false;
            const resolved = protocolClient[WS_METHODS.subscribeServerConfig](
              withWireSubscriptionDefaults(requestInput),
            ).pipe(
              Stream.mapEffect((wireEvent): Effect.Effect<ServerConfigStreamEvent> => {
                if (wireEvent.type !== "snapshotUnchanged" || unchangedBaseline === undefined) {
                  return Effect.succeed(wireEvent);
                }
                return Effect.map(unchangedBaseline, (baseline) =>
                  baseline === undefined
                    ? wireEvent
                    : {
                        version: 1,
                        type: "snapshot",
                        config: expandSnapshotUnchangedConfig(baseline, wireEvent),
                      },
                );
              }),
              Stream.map((wireEvent): ServerConfigStreamEvent | null => {
                if (wireEvent.type === "snapshotUnchanged") {
                  if (canFallbackToFull) {
                    needsFullFallback = true;
                    return null;
                  }
                  return wireEvent;
                }
                const expanded = expandServerConfigStreamEvent(
                  wireEvent,
                  wireSettings === undefined ? undefined : { settings: wireSettings },
                );
                if (expanded.type === "snapshot") {
                  wireProviders = expanded.config.providers;
                  wireSettings = expanded.config.settings;
                  return expanded;
                }
                if (expanded.type === "settingsUpdated") {
                  wireSettings = expanded.payload.settings;
                  return expanded;
                }
                if (expanded.type === "providerStatuses") {
                  wireProviders = expanded.payload.providers;
                  return expanded;
                }
                if (expanded.type === "providerStatusDeltas") {
                  const rebuilt = applyServerProviderDeltas(
                    wireProviders,
                    expanded.payload.providers,
                  );
                  if (canFallbackToFull && rebuilt.length < expanded.payload.providers.length) {
                    needsFullFallback = true;
                    return null;
                  }
                  wireProviders = rebuilt;
                  return {
                    version: 1,
                    type: "providerStatuses",
                    payload: { providers: rebuilt },
                  };
                }
                if (expanded.type === "checkStampsUpdated") {
                  const providerStamps = expanded.payload.providers;
                  if (providerStamps !== undefined && providerStamps.length > 0) {
                    const knownProviders = new Set(
                      wireProviders.map((provider) => provider.instanceId),
                    );
                    if (
                      canFallbackToFull &&
                      providerStamps.some((stamp) => !knownProviders.has(stamp.instanceId))
                    ) {
                      needsFullFallback = true;
                      return null;
                    }
                    wireProviders = applyServerProviderCheckStamps(wireProviders, providerStamps);
                  }
                  // Coder: no usage-limit source stamps (#41291 cut).
                  return expanded;
                }
                return expanded;
              }),
              Stream.takeWhile((event): event is ServerConfigStreamEvent => event !== null),
            );
            return Stream.concat(
              resolved,
              Stream.suspend(() =>
                needsFullFallback
                  ? subscribeOnce(withoutDeltaOptions(requestInput), false, undefined)
                  : Stream.empty,
              ),
            );
          }),
        );
      return subscribeOnce(
        resolvedInput,
        resolvedInput.providerStatusDeltas === true ||
          resolvedInput.checkStampDeltas === true ||
          resolvedInput.knownConfigDigest !== undefined,
        knownBaseline,
      );
    };
    const serverConfigSource = Stream.unwrap(
      Effect.gen(function* () {
        const known = knownConfigFiber && (yield* Fiber.join(knownConfigFiber));
        configRequestedAtMs = yield* Clock.currentTimeMillis;
        if (known === undefined) return openResolvedServerConfigStream(serverConfigInput);
        return openResolvedServerConfigStream(
          { ...serverConfigInput, knownConfigDigest: known.digest },
          known.load.pipe(
            Effect.map(Option.getOrUndefined),
            // The host sends nothing of what the digest stands for, so a config that this app could
            // not read all of, or another environment's, does not answer for it.
            Effect.map((config) =>
              config?.environment.environmentId === connection.environmentId &&
              serverConfigDigest(config) === known.digest
                ? config
                : undefined,
            ),
            Effect.orElseSucceed(() => undefined),
          ),
        );
      }),
    ).pipe(
      Stream.runForEach((event) =>
        Effect.gen(function* () {
          const isInitialConfig =
            event.type === "snapshot" && !Deferred.isDoneUnsafe(initialConfigDeferred);
          // Coder: no RpcSessionOptions, so no onInitialConfig hook (#46295 serves mobile).
          const buffered = yield* Ref.modify(serverConfigState, (current) => {
            const projection = applyServerConfigProjection(
              Option.map(current, (state) => state.projection),
              event,
            );
            if (Option.isNone(projection)) {
              return [Option.none<BufferedServerConfigEvent>(), current] as const;
            }
            const previous = Option.getOrUndefined(current);
            const next = {
              projection: projection.value,
              revision: Option.match(current, {
                onNone: () => 1,
                onSome: (state) => state.revision + 1,
              }),
              themesEvent:
                event.type === "environmentThemesUpdated" ? event : previous?.themesEvent,
            } satisfies ServerConfigReplayState;
            return [
              Option.some({ event, replay: next, revision: next.revision }),
              Option.some(next),
            ] as const;
          });
          const latestConfig = Option.getOrUndefined(buffered)?.replay.projection.config;
          if (latestConfig?.environment.environmentId === connection.environmentId) {
            keepConfig?.(latestConfig);
          }
          // Config subscribers wait for readiness and replay the first snapshot from the ref.
          if (!isInitialConfig && Option.isSome(buffered)) {
            yield* PubSub.publish(serverConfigUpdates, buffered.value);
          }
          if (event.type === "snapshot") {
            // Later snapshots may repeat the first one's serverTime. Record
            // before readiness so the first timers already use its clock.
            if (isInitialConfig) {
              const { serverTime } = event.config;
              recordServerClock(connection.environmentId, {
                serverTimeMs: serverTime === undefined ? undefined : Date.parse(serverTime),
                requestedAtMs: configRequestedAtMs,
                receivedAtMs: yield* Clock.currentTimeMillis,
              });
            }
            yield* Deferred.succeed(initialConfigDeferred, event.config);
          }
        }),
      ),
      // An unreadable first snapshot means the versions are incompatible. A later
      // unreadable update ends the session, and the reconnect's snapshot decides.
      Effect.catchDefect((defect) =>
        Schema.isSchemaError(defect)
          ? Effect.logWarning("Server configuration failed to decode.", {
              environmentId: connection.environmentId,
              issue: defect.message,
            }).pipe(
              Effect.andThen(
                Effect.fail(
                  Deferred.isDoneUnsafe(initialConfigDeferred)
                    ? new ConnectionTransientErrorClass({
                        reason: "remote-unavailable",
                        ...translatableDetail(
                          msg`${{ host: connection.label }} sent a server configuration update this client could not read.`,
                        ),
                      })
                    : new ConnectionBlockedError({
                        reason: "unsupported",
                        ...translatableDetail(
                          msg`${{ host: connection.label }} sent an incompatible server configuration.`,
                          msg("Update the client and server to compatible versions."),
                        ),
                      }),
                ),
              ),
            )
          : Effect.die(defect),
      ),
      Effect.onExit((exit) => {
        if (Exit.isSuccess(exit) || (Cause.hasInterruptsOnly(exit.cause) && !closingSession)) {
          return Effect.all([
            Deferred.succeed(serverConfigExit, undefined),
            Deferred.fail(configSubscriptionClosed, configSubscriptionEndedError),
          ]).pipe(Effect.asVoid);
        }
        if (Cause.hasInterruptsOnly(exit.cause)) {
          return Effect.void;
        }
        return Effect.all([
          Deferred.failCause(serverConfigExit, exit.cause),
          Deferred.failCause(configSubscriptionClosed, Cause.map(exit.cause, mapRpcError)),
        ]).pipe(Effect.asVoid);
      }),
    );
    yield* serverConfigSource.pipe(Effect.forkScoped);
    // Finalizers run in reverse, so this is set before the fork above is interrupted.
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        closingSession = true;
      }),
    );
    const initialConfig = Effect.raceFirst(
      Deferred.await(initialConfigDeferred),
      Deferred.await(serverConfigExit).pipe(
        Effect.mapError(mapRpcError),
        Effect.flatMap(() => Effect.fail(configSubscriptionEndedError)),
      ),
    ).pipe(
      Effect.filterOrFail(
        (config) => config.environment.environmentId === connection.environmentId,
        (config) =>
          new ConnectionBlockedError({
            reason: "configuration",
            detail: `Connected environment ${config.environment.environmentId} does not match ${connection.environmentId}.`,
          }),
      ),
      Effect.withSpan("environment.initialSync"),
    );
    const serverConfigEvents = Stream.unwrap(
      Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(serverConfigUpdates);
        const snapshot = yield* Ref.get(serverConfigState);
        if (Option.isNone(snapshot)) {
          return Stream.empty;
        }
        const updates = Stream.fromSubscription(subscription).pipe(
          Stream.filter((buffered) => buffered.revision > snapshot.value.revision),
          Stream.mapAccum(
            () => snapshot.value.revision,
            (revision, buffered) => [
              buffered.revision,
              buffered.revision === revision + 1
                ? [buffered.event]
                : serverConfigReplayEvents(buffered.replay),
            ],
          ),
        );
        const terminal = Stream.fromEffect(Deferred.await(serverConfigExit)).pipe(Stream.drain);
        return Stream.concat(
          Stream.fromIterable(serverConfigReplayEvents(snapshot.value)),
          Stream.merge(updates, terminal, { haltStrategy: "either" }),
        );
      }),
    ).pipe(
      Stream.catchCause((cause) => {
        if (Cause.hasInterruptsOnly(cause)) {
          return Stream.failCause(
            Cause.fromReasons<never>(cause.reasons.filter(Cause.isInterruptReason)),
          );
        }
        return Stream.fail(
          new RpcClientError.RpcClientError({
            reason: new RpcClientError.RpcClientDefect({
              message: `${connection.label} config subscription failed.`,
              cause,
            }),
          }),
        );
      }),
    );
    const validatedInitialConfig = initialConfig.pipe(
      Effect.mapError(
        (cause) =>
          new RpcClientError.RpcClientError({
            reason: new RpcClientError.RpcClientDefect({
              message: `${connection.label} config subscription failed.`,
              cause,
            }),
          }),
      ),
    );
    const subscribeServerConfig = (input: ServerConfigSubscriptionInput = serverConfigInput) => {
      const wireInput = normalizedSubscriptionInput(input);
      return Stream.unwrap(
        validatedInitialConfig.pipe(
          Effect.as(
            Equal.equals(wireInput, sessionWireSubscriptionInput)
              ? serverConfigEvents
              : openResolvedServerConfigStream(input),
          ),
        ),
      );
    };
    const probe = initialConfig.pipe(
      Effect.flatMap(() =>
        Effect.gen(function* () {
          const requestedAtMs = yield* Clock.currentTimeMillis;
          const result = yield* protocolClient[WS_METHODS.serverProbe]({}).pipe(
            Effect.mapError(mapRpcError),
          );
          if (result.serverTime !== undefined) {
            recordServerClock(connection.environmentId, {
              serverTimeMs: Date.parse(result.serverTime),
              requestedAtMs,
              receivedAtMs: yield* Clock.currentTimeMillis,
            });
          }
        }),
      ),
      Effect.withSpan("clientRuntime.connection.rpcSession.probe"),
    );
    return {
      client: protocolClient,
      initialConfig,
      subscribeServerConfig,
      ready: initialConfig.pipe(Effect.asVoid),
      // The supervisor keeps the original cause. Shared durable consumers
      // need a transport-shaped failure so they wait for its replacement.
      probe,
      socketOpened,
      inboundFrames: Effect.sync(() => inboundFrames),
      awaitingReply: Effect.sync(() => awaitingReply.isOpen()),
      awaitRequest: awaitingReply.await,
      // The config stream also fails on disconnect, and only it can report a decode failure.
      closed: Deferred.await(configSubscriptionClosed),
    } satisfies RpcSession;
  });

  return RpcSessionFactory.of({ connect });
});

export const layer = Layer.effect(RpcSessionFactory, make);
