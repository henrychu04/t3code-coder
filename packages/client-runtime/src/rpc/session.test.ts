import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  SERVER_SETTINGS_DEFAULTS_DIGEST,
  ServerConfig,
  type ServerConfig as ServerConfigType,
  ServerConfigStreamEvent,
  type ServerConfigStreamEvent as ServerConfigStreamEventType,
  ServerProvider,
  WS_METHODS,
  compactProviderModelCapabilities,
  diffServerSettingsWire,
  encodeSparseServerSettings,
} from "@t3tools/contracts";
import {
  DEFAULT_RESOLVED_KEYBINDINGS,
  KEYBINDINGS_DEFAULTS_DIGEST,
  compileResolvedKeybindingsConfig,
} from "@t3tools/shared/keybindings";
import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as Socket from "effect/socket/Socket";

import {
  ConnectionTarget,
  ConnectionTransientError,
  type PreparedConnection,
} from "../connection/model.ts";
import * as RpcSession from "./session.ts";

type SocketEventType = "open" | "message" | "close" | "error";
type SocketEvent = {
  readonly code?: number;
  readonly data?: unknown;
  readonly reason?: string;
  readonly type: SocketEventType;
};
type SocketListener = (event: SocketEvent) => void;

class TestWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;

  readyState = TestWebSocket.CONNECTING;
  readonly sent: string[] = [];
  readonly url: string;
  readonly sentChanges: Queue.Queue<void>;
  private readonly listeners = new Map<SocketEventType, Set<SocketListener>>();

  constructor(url: string, sentChanges: Queue.Queue<void>) {
    this.url = url;
    this.sentChanges = sentChanges;
  }

  addEventListener(type: SocketEventType, listener: SocketListener) {
    const listeners = this.listeners.get(type) ?? new Set<SocketListener>();
    listeners.add(listener);
    this.listeners.set(type, listeners);
  }

  removeEventListener(type: SocketEventType, listener: SocketListener) {
    this.listeners.get(type)?.delete(listener);
  }

  send(data: string) {
    this.sent.push(data);
    Queue.offerUnsafe(this.sentChanges, undefined);
  }

  close(code = 1000, reason = "") {
    if (this.readyState === TestWebSocket.CLOSED) return;
    this.readyState = TestWebSocket.CLOSED;
    this.emit("close", { code, reason, type: "close" });
  }

  open() {
    this.readyState = TestWebSocket.OPEN;
    this.emit("open", { type: "open" });
  }

  serverMessage(data: string) {
    this.emit("message", { data, type: "message" });
  }

  private emit(type: SocketEventType, event: SocketEvent) {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
}

const TARGET = new ConnectionTarget({
  environmentId: EnvironmentId.make("environment-1"),
  label: "Test environment",
  httpBaseUrl: "https://environment.example.test",
  wsBaseUrl: "wss://environment.example.test",
});

const PREPARED: PreparedConnection = {
  environmentId: TARGET.environmentId,
  label: TARGET.label,
  httpBaseUrl: TARGET.httpBaseUrl,
  socketUrl: "wss://environment.example.test/ws?wsTicket=test",
  target: TARGET,
};

const SERVER_CONFIG: ServerConfigType = {
  environment: {
    environmentId: TARGET.environmentId,
    label: TARGET.label,
    platform: { os: "linux", arch: "x64" },
    serverVersion: "0.0.0-test",
    capabilities: { repositoryIdentity: true, connectionProbe: true },
  },
  cwd: "/tmp/workspace",
  keybindingsConfigPath: "/tmp/workspace/keybindings.json",
  keybindings: [],
  issues: [],
  providers: [],
  settings: DEFAULT_SERVER_SETTINGS,
};

const RpcRequest = Schema.TaggedStruct("Request", {
  id: Schema.Union([Schema.String, Schema.Number]),
  payload: Schema.Unknown,
  tag: Schema.String,
});
const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const isPing = Schema.is(Schema.TaggedStruct("Ping", {}));
const isRpcRequest = Schema.is(RpcRequest);
const encodeJson = Schema.encodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const encodeServerConfig = Schema.encodeSync(ServerConfig);
const encodeServerConfigStreamEvent = Schema.encodeSync(ServerConfigStreamEvent);
const ENCODED_SERVER_CONFIG = encodeServerConfig(SERVER_CONFIG);
const PROVIDER = Schema.decodeSync(ServerProvider)({
  instanceId: "codex",
  driver: "codex",
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-04-10T00:00:00.000Z",
  models: [{ slug: "gpt", name: "GPT", isCustom: false, capabilities: null }],
  slashCommands: [{ name: "compact" }],
});

const makeFactory = Effect.fn("TestRpcSessionFactory.make")(function* () {
  const sentChanges = yield* Queue.unbounded<void>();
  const sockets = Object.assign([] as TestWebSocket[], { changes: yield* Queue.unbounded<void>() });
  const layerConstructor = Layer.succeed(Socket.WebSocketConstructor, (url) => {
    const socket = new TestWebSocket(url, sentChanges);
    sockets.push(socket);
    Queue.offerUnsafe(sockets.changes, undefined);
    return socket as unknown as globalThis.WebSocket;
  });
  const factory = yield* RpcSession.RpcSessionFactory.pipe(
    Effect.provide(RpcSession.layer.pipe(Layer.provide(layerConstructor))),
  );
  return { factory, sockets };
});

const awaitSocket = Effect.fn("TestRpcSessionFactory.awaitSocket")(function* (
  sockets: ReadonlyArray<TestWebSocket> & { readonly changes: Queue.Queue<void> },
  index = 0,
) {
  for (;;) {
    const socket = sockets[index];
    if (socket) return socket;
    yield* Queue.take(sockets.changes);
  }
});

const awaitRequest = Effect.fn("TestRpcSessionFactory.awaitRequest")(function* (
  socket: TestWebSocket,
  index = 0,
) {
  for (;;) {
    const request = socket.sent.map((message) => decodeJson(message)).filter(isRpcRequest)[index];
    if (request) return request;
    yield* Queue.take(socket.sentChanges);
  }
});

const completeInitialConfig = Effect.fn("TestRpcSessionFactory.completeInitialConfig")(function* (
  socket: TestWebSocket,
  config: unknown = ENCODED_SERVER_CONFIG,
  payload: unknown = { environmentThemes: true, modelCapabilityProfiles: true },
) {
  const request = yield* awaitRequest(socket);
  expect(request).toMatchObject({
    _tag: "Request",
    tag: WS_METHODS.subscribeServerConfig,
    payload,
  });
  socket.serverMessage(
    encodeJson({
      _tag: "Chunk",
      requestId: request.id,
      values: [{ version: 1, type: "snapshot", config }],
    }),
  );
});

const publishConfigEvents = Effect.fn("TestRpcSessionFactory.publishConfigEvents")(function* (
  socket: TestWebSocket,
  events: ReadonlyArray<ServerConfigStreamEventType>,
) {
  const request = yield* awaitRequest(socket);
  socket.serverMessage(
    encodeJson({
      _tag: "Chunk",
      requestId: request.id,
      values: events.map((event) => encodeServerConfigStreamEvent(event)),
    }),
  );
});

describe("RpcSessionFactory", () => {
  it.effect.each([
    { established: false, closedWith: { _tag: "ConnectionBlockedError", reason: "unsupported" } },
    {
      established: true,
      closedWith: { _tag: "ConnectionTransientError", reason: "remote-unavailable" },
    },
  ])(
    "ends the session when config fails to decode, after readiness=$established",
    ({ established, closedWith }) =>
      Effect.gen(function* () {
        const { factory, sockets } = yield* makeFactory();
        const session = yield* factory.connect(PREPARED);
        const ready = yield* session.ready.pipe(Effect.exit, Effect.forkChild);
        const socket = yield* awaitSocket(sockets);
        socket.open();
        if (established) {
          yield* completeInitialConfig(socket);
          yield* Fiber.join(ready);
          yield* completeInitialConfig(socket, { ...ENCODED_SERVER_CONFIG, cwd: 42 });
        } else {
          yield* completeInitialConfig(socket, { ...ENCODED_SERVER_CONFIG, cwd: 42 });
          expect(yield* Fiber.join(ready)).toMatchObject({
            _tag: "Failure",
            cause: { reasons: [{ _tag: "Fail", error: { reason: "unsupported" } }] },
          });
        }

        // Coder: connection errors carry no `hop` or `via` (one gateway route).
        expect(yield* Effect.flip(session.closed)).toMatchObject(closedWith);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "fails readiness with the disconnect when the socket closes before its first config",
    () =>
      Effect.gen(function* () {
        const { factory, sockets } = yield* makeFactory();
        const session = yield* factory.connect(PREPARED);
        const ready = yield* Effect.forkChild(Effect.flip(session.ready));
        const socket = yield* awaitSocket(sockets);
        socket.open();
        yield* awaitRequest(socket);
        socket.close(1012, "service restart");

        for (const error of [yield* Fiber.join(ready), yield* Effect.flip(session.closed)]) {
          expect(error).toMatchObject({
            _tag: "ConnectionTransientError",
            reason: "transport",
            detail: "Test environment disconnected.",
          });
        }
      }).pipe(Effect.scoped),
  );

  it.effect("uses one config subscription for initial sync", () =>
    Effect.gen(function* () {
      const { factory, sockets } = yield* makeFactory();
      const session = yield* factory.connect(PREPARED);
      const readyFiber = yield* Effect.forkChild(session.ready);
      const socket = yield* awaitSocket(sockets);
      socket.open();
      yield* completeInitialConfig(socket);
      yield* Fiber.join(readyFiber);

      expect(yield* session.initialConfig).toEqual(SERVER_CONFIG);
      expect(
        socket.sent
          .map((message) => decodeJson(message))
          .filter(isRpcRequest)
          .map((request) => request.tag),
      ).toEqual([WS_METHODS.subscribeServerConfig]);
    }),
  );

  it.effect("ends a stream at once when its socket closes", () =>
    Effect.gen(function* () {
      const { factory, sockets } = yield* makeFactory();
      const session = yield* factory.connect(PREPARED);
      const readyFiber = yield* Effect.forkChild(session.ready);
      const socket = yield* awaitSocket(sockets);
      socket.open();
      yield* completeInitialConfig(socket);
      yield* Fiber.join(readyFiber);
      // Like the supervisor: the closed session interrupts its streams, and a
      // stream interrupt must not wait for a socket that is gone.
      const ended = yield* Effect.forkChild(
        Effect.raceFirst(
          Effect.flip(session.closed),
          session.client[WS_METHODS.subscribeServerLifecycle]({}).pipe(
            Stream.runDrain,
            Effect.andThen(Effect.never),
          ),
        ),
      );
      yield* awaitRequest(socket, 1);
      socket.close(1006);
      yield* TestClock.adjust("999 millis");

      expect(ended.pollUnsafe()).toBeDefined();
      // A request made after the close still fails instead of waiting forever.
      const lateProbe = yield* Effect.forkChild(session.probe);
      yield* TestClock.adjust("999 millis");
      expect(lateProbe.pollUnsafe()?._tag).toBe("Failure");
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
  );

  it.effect("replays current config and broadcasts updates to every subscriber", () =>
    Effect.gen(function* () {
      const { factory, sockets } = yield* makeFactory();
      const session = yield* factory.connect(PREPARED);
      const readyFiber = yield* Effect.forkChild(session.ready);
      const socket = yield* awaitSocket(sockets);
      socket.open();
      yield* completeInitialConfig(socket);
      yield* Fiber.join(readyFiber);

      const collectTwo = session
        .subscribeServerConfig(RpcSession.SESSION_SERVER_CONFIG_INPUT)
        .pipe(Stream.take(2), Stream.runCollect);
      const firstSubscriber = yield* Effect.forkChild(collectTwo);
      const secondSubscriber = yield* Effect.forkChild(collectTwo);
      yield* Effect.yieldNow;

      const shortcut = {
        key: "k",
        metaKey: false,
        ctrlKey: false,
        shiftKey: false,
        altKey: false,
        modKey: true,
      };
      const request = yield* awaitRequest(socket);
      socket.serverMessage(
        encodeJson({
          _tag: "Chunk",
          requestId: request.id,
          values: [
            {
              version: 1,
              type: "keybindingsUpdated",
              payload: {
                keybindings: [{ command: "terminal.toggle", shortcut }],
                issues: [],
              },
            },
          ],
        }),
      );

      const firstEvents = Array.from(yield* Fiber.join(firstSubscriber));
      const secondEvents = Array.from(yield* Fiber.join(secondSubscriber));
      expect(firstEvents.map((event) => event.type)).toEqual(["snapshot", "keybindingsUpdated"]);
      expect(secondEvents).toEqual(firstEvents);
      expect(socket.sent.map((message) => decodeJson(message)).filter(isRpcRequest)).toHaveLength(
        1,
      );

      const replay = yield* session
        .subscribeServerConfig(RpcSession.SESSION_SERVER_CONFIG_INPUT)
        .pipe(Stream.runHead);
      expect(replay).toMatchObject({
        _tag: "Some",
        value: {
          type: "snapshot",
          config: { keybindings: [{ command: "terminal.toggle", shortcut }] },
        },
      });
    }),
  );
  it.effect("rejects a server config for a different environment", () =>
    Effect.gen(function* () {
      const { factory, sockets } = yield* makeFactory();
      const session = yield* factory.connect(PREPARED);
      const readyFiber = yield* Effect.forkChild(Effect.flip(session.ready));
      const configFiber = yield* session
        .subscribeServerConfig(RpcSession.SESSION_SERVER_CONFIG_INPUT)
        .pipe(Stream.runHead, Effect.flip, Effect.forkChild);
      const socket = yield* awaitSocket(sockets);
      socket.open();
      yield* completeInitialConfig(socket, {
        ...ENCODED_SERVER_CONFIG,
        environment: {
          ...ENCODED_SERVER_CONFIG.environment,
          environmentId: "environment-2",
        },
      });

      const error = yield* Fiber.join(readyFiber);
      expect(error).toMatchObject({
        reason: "configuration",
        message: "Connected environment environment-2 does not match environment-1.",
      });
      expect((yield* Fiber.join(configFiber))._tag).toBe("RpcClientError");
    }),
  );
  it.effect("replays themes separately from the config snapshot to later consumers", () =>
    Effect.gen(function* () {
      const { factory, sockets } = yield* makeFactory();
      const session = yield* factory.connect(PREPARED);
      const readyFiber = yield* Effect.forkChild(session.ready);
      const socket = yield* awaitSocket(sockets);
      socket.open();
      yield* completeInitialConfig(socket, {
        ...ENCODED_SERVER_CONFIG,
        environment: {
          ...ENCODED_SERVER_CONFIG.environment,
          capabilities: {
            ...ENCODED_SERVER_CONFIG.environment.capabilities,
            environmentThemes: true,
          },
        },
      });
      yield* Fiber.join(readyFiber);
      const eventsFiber = yield* session
        .subscribeServerConfig(RpcSession.SESSION_SERVER_CONFIG_INPUT)
        .pipe(Stream.take(2), Stream.runCollect, Effect.forkChild);
      yield* Effect.yieldNow;
      const request = yield* awaitRequest(socket);
      const themes = [
        { id: "night", name: "Night", appearance: "dark", canvas: "#111111", accent: "#ff8800" },
      ];
      socket.serverMessage(
        encodeJson({
          _tag: "Chunk",
          requestId: request.id,
          values: [{ version: 1, type: "environmentThemesUpdated", payload: { themes } }],
        }),
      );
      const first = yield* Fiber.join(eventsFiber);
      expect(first.map((event) => event.type)).toEqual(["snapshot", "environmentThemesUpdated"]);
      const replay = yield* session
        .subscribeServerConfig(RpcSession.SESSION_SERVER_CONFIG_INPUT)
        .pipe(Stream.take(2), Stream.runCollect);
      expect(replay.map((event) => event.type)).toEqual(["snapshot", "environmentThemesUpdated"]);
      if (replay[0]?.type === "snapshot")
        expect(replay[0].config.environmentThemes).toBeUndefined();
      expect(replay[1]).toEqual({
        version: 1,
        type: "environmentThemesUpdated",
        payload: { themes },
      });
      expect(socket.sent.map((message) => decodeJson(message)).filter(isRpcRequest)).toHaveLength(
        1,
      );
    }),
  );
  // Coder: the direct case only; there is no relay connection target.
  it.effect("counts every inbound frame, including ones that answer no request", () =>
    Effect.gen(function* () {
      const { factory, sockets } = yield* makeFactory();
      const session = yield* factory.connect(PREPARED);
      const readyFiber = yield* Effect.forkChild(session.ready);
      const socket = yield* awaitSocket(sockets);
      socket.open();
      yield* completeInitialConfig(socket);
      yield* Fiber.join(readyFiber);
      const before = yield* session.inboundFrames;

      socket.serverMessage(encodeJson({ _tag: "Pong" }));

      expect(yield* session.inboundFrames).toBe(before + 1);
    }),
  );

  it.effect("awaits a reply from a request until the next inbound frame", () =>
    Effect.gen(function* () {
      const { factory, sockets } = yield* makeFactory();
      const session = yield* factory.connect(PREPARED);
      const readyFiber = yield* Effect.forkChild(session.ready);
      const socket = yield* awaitSocket(sockets);
      socket.open();
      yield* completeInitialConfig(socket);
      yield* Fiber.join(readyFiber);
      expect(yield* session.awaitingReply).toBe(false);

      yield* Effect.forkChild(session.probe);
      yield* awaitRequest(socket, 1);
      expect(yield* session.awaitingReply).toBe(true);

      socket.serverMessage(encodeJson({ _tag: "Pong" }));
      expect(yield* session.awaitingReply).toBe(false);
    }),
  );

  it.effect("closes the session when the server interrupts the config stream", () =>
    Effect.gen(function* () {
      const { factory, sockets } = yield* makeFactory();
      const session = yield* factory.connect(PREPARED);
      const readyFiber = yield* Effect.forkChild(session.ready);
      const socket = yield* awaitSocket(sockets);
      socket.open();
      yield* completeInitialConfig(socket);
      yield* Fiber.join(readyFiber);

      const closedFiber = yield* Effect.forkChild(Effect.flip(session.closed));
      const request = yield* awaitRequest(socket);
      socket.serverMessage(
        encodeJson({
          _tag: "Exit",
          requestId: request.id,
          exit: { _tag: "Failure", cause: [{ _tag: "Interrupt", fiberId: null }] },
        }),
      );

      expect(yield* Fiber.join(closedFiber)).toMatchObject({
        reason: "remote-unavailable",
        detail: "Test environment config subscription ended.",
      });
    }),
  );

  it.effect(
    "suppresses client Ping frames during active traffic while preserving idle pings and timeout",
    () =>
      Effect.gen(function* () {
        const { factory, sockets } = yield* makeFactory();
        const session = yield* factory.connect(PREPARED);
        const readyFiber = yield* Effect.forkChild(session.ready);
        const closedFiber = yield* Effect.forkChild(Effect.flip(session.closed));
        const socket = yield* awaitSocket(sockets);
        socket.open();
        yield* completeInitialConfig(socket);
        yield* Fiber.join(readyFiber);
        yield* TestClock.adjust(0);

        const sentPings = () => socket.sent.filter((frame) => frame === '{"_tag":"Ping"}');
        for (let tick = 0; tick < 5; tick++) {
          yield* TestClock.adjust("4 seconds");
          socket.serverMessage(encodeJson({ _tag: "Pong" }));
          yield* TestClock.adjust(0);
        }
        expect(sentPings()).toHaveLength(0);

        yield* TestClock.adjust("5 seconds");
        expect(sentPings()).toHaveLength(1);
        socket.serverMessage(encodeJson({ _tag: "Pong" }));
        yield* TestClock.adjust(0);
        expect(closedFiber.pollUnsafe()).toBeUndefined();

        yield* TestClock.adjust("15 seconds");
        expect(yield* Fiber.join(closedFiber)).toMatchObject({
          _tag: "ConnectionTransientError",
          reason: "transport",
          detail:
            "Test environment stopped responding for 15s. It may be overloaded, asleep, or off the network.",
        });
      }),
  );


  // Coder: upstream's config-compaction and tracing cases, on the fork's fixed session input
  // (`SESSION_SERVER_CONFIG_INPUT`), so the factory takes no options and subscribers pass none.
  // Not carried: Ack-window and discoveryDeltas cases (cut), per-target environmentThemes and
  // usage-limit source cases (no such options), the large-snapshot download case (socket frame
  // parts are cut), and the timer-throttling idle-ping case (needs a `pingInterval` option).
  it.effect("preserves RPC tracing fields on outgoing requests inside an active span", () =>
    Effect.gen(function* () {
      const { factory, sockets } = yield* makeFactory();
      const session = yield* factory.connect(PREPARED);
      const readyFiber = yield* Effect.forkChild(session.ready);
      const socket = yield* awaitSocket(sockets);
      socket.open();
      yield* completeInitialConfig(socket);
      yield* Fiber.join(readyFiber);

      const probeFiber = yield* session.probe.pipe(
        Effect.withSpan("test.caller"),
        Effect.forkChild,
      );
      const probeRequest = yield* awaitRequest(socket, 1);
      socket.serverMessage(
        encodeJson({
          _tag: "Exit",
          requestId: probeRequest.id,
          exit: { _tag: "Success", value: {} },
        }),
      );
      yield* Fiber.join(probeFiber);

      const rawRequests = socket.sent
        .map((message) => decodeJson(message))
        .filter(
          (message): message is Record<string, unknown> =>
            typeof message === "object" &&
            message !== null &&
            "_tag" in message &&
            message._tag === "Request",
        );
      expect(rawRequests).toHaveLength(2);
      const probeRaw = rawRequests[1];
      expect(typeof probeRaw?.traceId).toBe("string");
      expect(typeof probeRaw?.spanId).toBe("string");
      expect(typeof probeRaw?.sampled).toBe("boolean");
    }),
  );

  const COMPACT_TEST_PROVIDER: ServerConfigType["providers"][number] = {
    instanceId: ProviderInstanceId.make("codex"),
    driver: ProviderDriverKind.make("codex"),
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-04-10T00:00:00.000Z",
    models: [{ slug: "gpt-a", name: "GPT A", isCustom: false, capabilities: null }],
    slashCommands: [],
    skills: [],
  };

  it.effect(
    "expands compactSnapshot, modelCapabilityProfiles, settingsPatched, and keybinding overrides transparently",
    () =>
      Effect.gen(function* () {
        const sharedDescriptors = [
          {
            id: "effort",
            label: "Effort",
            type: "select" as const,
            currentValue: "high",
            options: [
              { id: "low", label: "Low" },
              { id: "high", label: "High", isDefault: true },
            ],
          },
        ];
        const fullProviders = [
          {
            ...COMPACT_TEST_PROVIDER,
            models: [
              {
                slug: "gpt-a",
                name: "GPT A",
                isCustom: false,
                capabilities: { optionDescriptors: sharedDescriptors },
              },
              {
                slug: "gpt-b",
                name: "GPT B",
                isCustom: false,
                capabilities: { optionDescriptors: sharedDescriptors },
              },
            ],
          },
        ];
        const compacted = compactProviderModelCapabilities(fullProviders);
        const initialSettings = {
          ...DEFAULT_SERVER_SETTINGS,
          idleCompaction: "onReturn" as const,
        };
        const { factory, sockets } = yield* makeFactory();
        const session = yield* factory.connect(PREPARED);
        const readyFiber = yield* Effect.forkChild(session.ready);
        const socket = yield* awaitSocket(sockets);
        socket.open();

        const request = yield* awaitRequest(socket);
        expect(request).toMatchObject({
          _tag: "Request",
          tag: WS_METHODS.subscribeServerConfig,
          payload: {
            keybindingsOverridesOnly: true,
            keybindingsDefaultsDigest: KEYBINDINGS_DEFAULTS_DIGEST,
            modelCapabilityProfiles: true,
            sparseSettings: true,
            settingsDefaultsDigest: SERVER_SETTINGS_DEFAULTS_DIGEST,
            workspaceSnapshotsOnDemand: true,
          },
        });
        const { settings: _omitted, ...baseServerConfig } = SERVER_CONFIG;
        socket.serverMessage(
          encodeJson({
            _tag: "Chunk",
            requestId: request.id,
            values: [
              encodeServerConfigStreamEvent({
                version: 1,
                type: "compactSnapshot",
                config: {
                  ...baseServerConfig,
                  keybindingsOverridesOnly: true,
                  providers: compacted.providers,
                  ...(compacted.modelCapabilityProfiles === undefined
                    ? {}
                    : { modelCapabilityProfiles: compacted.modelCapabilityProfiles }),
                  sparseSettings: encodeSparseServerSettings(initialSettings),
                },
              }),
            ],
          }),
        );
        yield* Fiber.join(readyFiber);

        const initial = yield* session.initialConfig;
        expect(initial.keybindings).toEqual(DEFAULT_RESOLVED_KEYBINDINGS);
        expect(initial.providers).toEqual(fullProviders);
        expect(initial.settings).toEqual(initialSettings);

        const nextSettings = { ...initialSettings, defaultAutoPull: true };
        const overrideRule = compileResolvedKeybindingsConfig([
          { key: "mod+alt+k", command: "terminal.toggle" },
        ]);
        const subscribed = yield* Deferred.make<void>();
        const eventsFiber = yield* session
          .subscribeServerConfig()
          .pipe(
            Stream.tap(() => Deferred.succeed(subscribed, undefined)),
            Stream.take(3),
            Stream.runCollect,
            Effect.forkChild,
          );
        yield* Deferred.await(subscribed);

        yield* publishConfigEvents(socket, [
          {
            version: 1,
            type: "settingsPatched",
            payload: diffServerSettingsWire(initialSettings, nextSettings),
          },
          {
            version: 1,
            type: "keybindingsUpdated",
            payload: { keybindings: overrideRule, issues: [], overridesOnly: true },
          },
        ]);

        const received = Array.from(yield* Fiber.join(eventsFiber));
        expect(socket.sent.map((message) => decodeJson(message)).filter(isRpcRequest)).toHaveLength(
          1,
        );
        expect(received[0]?.type).toBe("snapshot");
        expect(received[1]?.type).toBe("settingsUpdated");
        if (received[1]?.type === "settingsUpdated") {
          expect(received[1].payload.settings).toEqual(nextSettings);
        }
        expect(received[2]?.type).toBe("keybindingsUpdated");
        if (received[2]?.type === "keybindingsUpdated") {
          expect(received[2].payload.keybindings).toHaveLength(DEFAULT_RESOLVED_KEYBINDINGS.length);
          expect(
            received[2].payload.keybindings.filter((rule) => rule.command === "terminal.toggle"),
          ).toEqual(overrideRule);
        }
      }),
  );

  it.effect("stays compatible with an older server that ignores compact opt-in flags", () =>
    Effect.gen(function* () {
      const { factory, sockets } = yield* makeFactory();
      const session = yield* factory.connect(PREPARED);
      const readyFiber = yield* Effect.forkChild(session.ready);
      const socket = yield* awaitSocket(sockets);
      socket.open();

      yield* completeInitialConfig(
        socket,
        {
          ...ENCODED_SERVER_CONFIG,
          keybindings: DEFAULT_RESOLVED_KEYBINDINGS,
        },
        {
          keybindingsOverridesOnly: true,
          keybindingsDefaultsDigest: KEYBINDINGS_DEFAULTS_DIGEST,
          modelCapabilityProfiles: true,
          sparseSettings: true,
          settingsDefaultsDigest: SERVER_SETTINGS_DEFAULTS_DIGEST,
          workspaceSnapshotsOnDemand: true,
        },
      );
      yield* Fiber.join(readyFiber);

      const initial = yield* session.initialConfig;
      expect(initial.keybindings).toEqual(DEFAULT_RESOLVED_KEYBINDINGS);
      expect(initial.settings).toEqual(DEFAULT_SERVER_SETTINGS);
    }),
  );

  it.effect(
    "preserves server-owned keybindings and settings verbatim when server falls back on digest mismatch",
    () =>
      Effect.gen(function* () {
        const serverCustomDefaultRules = compileResolvedKeybindingsConfig([
          { key: "mod+shift+b", command: "sidebar.toggle" },
        ]);
        const serverSettings = {
          ...DEFAULT_SERVER_SETTINGS,
          defaultAutoPull: true,
        };
        const { factory, sockets } = yield* makeFactory();
        const session = yield* factory.connect(PREPARED);
        const readyFiber = yield* Effect.forkChild(session.ready);
        const socket = yield* awaitSocket(sockets);
        socket.open();

        yield* completeInitialConfig(
          socket,
          encodeServerConfig({
            ...SERVER_CONFIG,
            keybindings: serverCustomDefaultRules,
            settings: serverSettings,
          }),
          {
            keybindingsOverridesOnly: true,
            keybindingsDefaultsDigest: KEYBINDINGS_DEFAULTS_DIGEST,
            modelCapabilityProfiles: true,
            sparseSettings: true,
            settingsDefaultsDigest: SERVER_SETTINGS_DEFAULTS_DIGEST,
            workspaceSnapshotsOnDemand: true,
          },
        );
        yield* Fiber.join(readyFiber);

        const initial = yield* session.initialConfig;
        expect(initial.keybindings).toEqual(serverCustomDefaultRules);
        expect(initial.settings).toEqual(serverSettings);
      }),
  );

  it.effect(
    "recovers on the same socket without provider deltas while keeping compact config when a delta misses its baseline",
    () =>
      Effect.gen(function* () {
        const { factory, sockets } = yield* makeFactory();
        const session = yield* factory.connect(PREPARED);
        const readyFiber = yield* Effect.forkChild(session.ready);
        const socket = yield* awaitSocket(sockets);
        socket.open();

        const firstRequest = yield* awaitRequest(socket);
        expect(firstRequest).toMatchObject({
          _tag: "Request",
          tag: WS_METHODS.subscribeServerConfig,
          payload: {
            keybindingsOverridesOnly: true,
            keybindingsDefaultsDigest: KEYBINDINGS_DEFAULTS_DIGEST,
            modelCapabilityProfiles: true,
            sparseSettings: true,
            settingsDefaultsDigest: SERVER_SETTINGS_DEFAULTS_DIGEST,
            providerStatusDeltas: true,
            workspaceSnapshotsOnDemand: true,
          },
        });
        const { settings: _omitted, ...baseServerConfig } = SERVER_CONFIG;
        socket.serverMessage(
          encodeJson({
            _tag: "Chunk",
            requestId: firstRequest.id,
            values: [
              encodeServerConfigStreamEvent({
                version: 1,
                type: "compactSnapshot",
                config: {
                  ...baseServerConfig,
                  keybindingsOverridesOnly: true,
                  providers: [],
                  sparseSettings: encodeSparseServerSettings(DEFAULT_SERVER_SETTINGS),
                },
              }),
            ],
          }),
        );
        yield* Fiber.join(readyFiber);

        const subscribed = yield* Deferred.make<void>();
        const eventsFiber = yield* session
          .subscribeServerConfig()
          .pipe(
            Stream.tap(() => Deferred.succeed(subscribed, undefined)),
            Stream.take(2),
            Stream.runCollect,
            Effect.forkChild,
          );
        yield* Deferred.await(subscribed);

        // Delta omits `models` for a provider never sent in the baseline -> single same-socket fallback.
        const { models: _missingModels, ...missingBaselineDelta } = COMPACT_TEST_PROVIDER;
        socket.serverMessage(
          encodeJson({
            _tag: "Chunk",
            requestId: firstRequest.id,
            values: [
              {
                version: 1,
                type: "providerStatusDeltas",
                payload: { providers: [missingBaselineDelta] },
              },
            ],
          }),
        );

        const fallbackRequest = yield* awaitRequest(socket, 1);
        expect(fallbackRequest).toMatchObject({
          _tag: "Request",
          tag: WS_METHODS.subscribeServerConfig,
          payload: {
            keybindingsOverridesOnly: true,
            keybindingsDefaultsDigest: KEYBINDINGS_DEFAULTS_DIGEST,
            modelCapabilityProfiles: true,
            sparseSettings: true,
            settingsDefaultsDigest: SERVER_SETTINGS_DEFAULTS_DIGEST,
            workspaceSnapshotsOnDemand: true,
          },
        });
        expect(
          (fallbackRequest.payload as Record<string, unknown>).providerStatusDeltas,
        ).toBeUndefined();

        socket.serverMessage(
          encodeJson({
            _tag: "Chunk",
            requestId: fallbackRequest.id,
            values: [
              encodeServerConfigStreamEvent({
                version: 1,
                type: "compactSnapshot",
                config: {
                  ...baseServerConfig,
                  keybindingsOverridesOnly: true,
                  providers: [COMPACT_TEST_PROVIDER],
                  sparseSettings: encodeSparseServerSettings(DEFAULT_SERVER_SETTINGS),
                },
              }),
            ],
          }),
        );

        const received = Array.from(yield* Fiber.join(eventsFiber));
        expect(received[1]?.type).toBe("snapshot");
        if (received[1]?.type === "snapshot") {
          expect(received[1].config.providers).toEqual([COMPACT_TEST_PROVIDER]);
        }
      }),
  );

  it.effect(
    "recovers once on the same socket without delta flags when a provider or check-stamp delta misses its baseline",
    () =>
      Effect.gen(function* () {
        const { factory, sockets } = yield* makeFactory();
        const session = yield* factory.connect(PREPARED);
        const readyFiber = yield* Effect.forkChild(session.ready);
        const socket = yield* awaitSocket(sockets);
        socket.open();

        const firstRequest = yield* awaitRequest(socket, 0);
        expect(firstRequest.tag).toBe(WS_METHODS.subscribeServerConfig);
        expect(firstRequest.payload).toMatchObject({
          providerStatusDeltas: true,
          modelCapabilityProfiles: true,
          checkStampDeltas: true,
        });
        socket.serverMessage(
          encodeJson({
            _tag: "Chunk",
            requestId: firstRequest.id,
            values: [
              {
                version: 1,
                type: "snapshot",
                config: encodeServerConfig({ ...SERVER_CONFIG, providers: [] }),
              },
            ],
          }),
        );
        yield* Fiber.join(readyFiber);

        const received: Array<ServerConfigStreamEventType> = [];
        const recovered =
          yield* Deferred.make<
            Extract<
              ServerConfigStreamEventType,
              { readonly type: "snapshot" }
            >["config"]["providers"]
          >();
        const subscriber = yield* session
          .subscribeServerConfig()
          .pipe(
            Stream.runForEach((event) =>
              Effect.sync(() => {
                received.push(event);
              }).pipe(
                Effect.andThen(
                  event.type === "snapshot" && event.config.providers.length === 1
                    ? Deferred.succeed(recovered, event.config.providers).pipe(Effect.asVoid)
                    : Effect.void,
                ),
              ),
            ),
            Effect.forkChild,
          );

        // Send a checkStampsUpdated referencing a provider never present in the wire baseline.
        socket.serverMessage(
          encodeJson({
            _tag: "Chunk",
            requestId: firstRequest.id,
            values: [
              {
                version: 1,
                type: "checkStampsUpdated",
                payload: {
                  providers: [
                    {
                      instanceId: PROVIDER.instanceId,
                      checkedAt: "2026-04-10T00:05:00.000Z",
                    },
                  ],
                },
              },
            ],
          }),
        );

        for (;;) {
          const interrupted = socket.sent
            .map((message) => decodeJson(message))
            .some(
              (frame) =>
                typeof frame === "object" &&
                frame !== null &&
                (frame as { _tag?: unknown; requestId?: unknown })._tag === "Interrupt" &&
                (frame as { _tag?: unknown; requestId?: unknown }).requestId === firstRequest.id,
            );
          if (interrupted) break;
          yield* Queue.take(socket.sentChanges);
        }
        socket.serverMessage(
          encodeJson({
            _tag: "Exit",
            requestId: firstRequest.id,
            exit: { _tag: "Success", value: undefined },
          }),
        );

        const replacementRequest = yield* awaitRequest(socket, 1);
        expect(replacementRequest.tag).toBe(WS_METHODS.subscribeServerConfig);
        expect(replacementRequest.payload).toMatchObject({ modelCapabilityProfiles: true });
        expect(replacementRequest.payload).not.toHaveProperty("providerStatusDeltas");
        expect(replacementRequest.payload).not.toHaveProperty("checkStampDeltas");

        socket.serverMessage(
          encodeJson({
            _tag: "Chunk",
            requestId: replacementRequest.id,
            values: [
              {
                version: 1,
                type: "snapshot",
                config: encodeServerConfig({ ...SERVER_CONFIG, providers: [PROVIDER] }),
              },
            ],
          }),
        );
        const recoveredProviders = yield* Deferred.await(recovered);
        yield* Fiber.interrupt(subscriber);
        expect(recoveredProviders.map((provider) => provider.instanceId)).toEqual([
          PROVIDER.instanceId,
        ]);
        expect(received.map((event) => event.type)).toEqual(["snapshot", "snapshot"]);
      }),
  );
});
