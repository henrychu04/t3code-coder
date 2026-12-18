import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Option from "effect/Option";
import type { AcpRegistryAvailableCommands } from "@t3tools/provider-acp-registry/testing";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  EnvironmentId,
  MessageId,
  type ModelSelection,
  NodeId,
  ProjectId,
  ProviderInstanceId,
  ProviderSessionId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as Schema from "effect/Schema";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as EffectAcpErrors from "effect-acp/errors";
import type * as EffectAcpProtocol from "effect-acp/protocol";

import { makeProviderFailure } from "@t3tools/provider-core/server/failure";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import type { ProviderReplayGate } from "@t3tools/provider-testing/replayGate";
import type { ProviderContinuationRequest } from "@t3tools/provider-core/server/ProviderContinuationRequests";
import * as ServerSettings from "../../serverSettings.ts";
import type { AcpRegistryLiveConfiguration } from "@t3tools/provider-acp-registry/testing";
import * as AcpRegistrySupport from "@t3tools/provider-acp-registry/server/AcpRegistrySupport";
import * as AcpRegistryRuntimeCoordinator from "@t3tools/provider-acp-registry/server/AcpRegistryRuntimeCoordinator";
import { ACP_SESSION_MODE_OPTION_ID } from "@t3tools/provider-acp/server/sessionConfig";
import * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import {
  decodeAcpReplayTranscript,
  makeAcpReplayCompletenessAssertion,
  makeAcpReplayRuntime,
  makeTurnInput,
} from "./AcpAdapterV2.testkit.ts";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { BUILT_IN_DRIVERS } from "../../provider/builtInDrivers.ts";
import { AcpRegistryAdapterV2Driver } from "@t3tools/provider-acp-registry/server";
import {
  ACP_REGISTRY_PROVIDER,
  makeAcpRegistryAdapterV2,
} from "@t3tools/provider-acp-registry/testing";

const decodeAcpRegistryAdapterSettings = Schema.decodeUnknownEffect(
  AcpRegistryAdapterV2Driver.configSchema,
);

const layerHost = TestProviderHost.layer().pipe(
  Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const decodeUnknownJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

function rawProtocolRequest(
  event: EffectAcpProtocol.AcpProtocolLogEvent,
): { readonly method?: unknown; readonly params?: unknown } | undefined {
  if (event.stage !== "raw" || typeof event.payload !== "string") return undefined;
  for (const line of event.payload.split("\n")) {
    const decoded = Option.getOrUndefined(decodeUnknownJson(line.trim()));
    if (typeof decoded === "object" && decoded !== null && "method" in decoded) return decoded;
  }
  return undefined;
}

const layerInjectedRuntimeCatalog = Layer.mock(AcpRegistrySupport.AcpRegistryCatalog)({
  resolve: () => Effect.die("the runtime is injected"),
});

const layerTest = Layer.mergeAll(
  NodeServices.layer,
  NodeCrypto.layer,
  IdAllocator.layer,
  McpProviderSessions.layer,
  layerHost,
  ServerSettings.layerTest(),
);

const CLAUDE_ROOT_SESSION = "claude-session";

/** Replay frames of Claude Agent (claude-agent-acp 0.90.0) on ACP v2. */
const claudeFrames = {
  open: [
    { type: "expect_outbound", frame: { kind: "request", method: "initialize", params: "<any>" } },
    {
      type: "emit_inbound",
      frame: {
        kind: "response",
        method: "initialize",
        result: {
          protocolVersion: 2,
          info: { name: "@agentclientprotocol/claude-agent-acp", version: "0.90.0" },
          capabilities: { session: {} },
          authMethods: [],
        },
      },
    },
    { type: "expect_outbound", frame: { kind: "request", method: "session/new", params: "<any>" } },
    {
      type: "emit_inbound",
      frame: {
        kind: "response",
        method: "session/new",
        result: { sessionId: CLAUDE_ROOT_SESSION },
      },
    },
  ],
  update: (sessionId: string, sessionUpdate: Record<string, unknown>) => ({
    type: "emit_inbound",
    frame: {
      kind: "notification",
      method: "session/update",
      params: { sessionId, update: sessionUpdate },
    },
  }),
  childState: (parent: string, child: string, state: string) =>
    claudeFrames.update(parent, {
      sessionUpdate: "subagent_update",
      sessionId: child,
      state: { state },
    }),
  /** A prompt Claude takes in and works on. */
  prompt: (ordinal: number) => [
    {
      type: "expect_outbound",
      frame: { kind: "request", method: "session/prompt", params: "<any>" },
    },
    claudeFrames.update(CLAUDE_ROOT_SESSION, {
      sessionUpdate: "user_message",
      messageId: `user-${ordinal}`,
      content: [{ type: "text", text: "test prompt" }],
    }),
    {
      type: "emit_inbound",
      frame: {
        kind: "response",
        method: "session/prompt",
        result: { messageId: `user-${ordinal}` },
      },
    },
    claudeFrames.update(CLAUDE_ROOT_SESSION, { sessionUpdate: "state_update", state: "running" }),
  ],
  idle: (stopReason: string) =>
    claudeFrames.update(CLAUDE_ROOT_SESSION, {
      sessionUpdate: "state_update",
      state: "idle",
      stopReason,
    }),
  closeRequest: {
    type: "expect_outbound",
    frame: {
      kind: "request",
      method: "session/close",
      params: { sessionId: CLAUDE_ROOT_SESSION },
    },
  },
  closed: {
    type: "emit_inbound",
    frame: { kind: "response", method: "session/close", result: {} },
  },
};

const openClaudeReplaySession = Effect.fn("openClaudeReplaySession")(function* (
  entries: ReadonlyArray<unknown>,
  replayGate?: ProviderReplayGate,
  continuationEnabled = true,
  agentId: string | Record<string, unknown> = "claude-acp",
  replacementEntries?: ReadonlyArray<unknown>,
  runtimeMode: "approval-required" | "full-access" = "approval-required",
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const replayDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-claude-lifecycle-" });
  const scriptPath = yield* path.fromFileUrl(
    new URL("../../../scripts/acp-replay-agent.ts", import.meta.url),
  );
  const makeReplay = Effect.fn("openClaudeReplaySession.makeReplay")(function* (
    entries: ReadonlyArray<unknown>,
    name: string,
  ) {
    const transcript = yield* decodeAcpReplayTranscript(
      {
        provider: ACP_REGISTRY_PROVIDER,
        protocol: "acp.ndjson-jsonrpc",
        version: "1",
        scenario: name,
        entries: entries as never,
      },
      ACP_REGISTRY_PROVIDER,
    );
    return makeAcpReplayRuntime({
      transcript,
      statusPath: path.join(replayDir, `${name}.json`),
      scriptPath,
      childProcessSpawner,
      fileSystem,
      ...(replayGate === undefined ? {} : { replayGate }),
    });
  });
  const offers: Array<ProviderContinuationRequest> = [];
  const offered = yield* Queue.unbounded<void>();
  const continuationRequests = {
    offer: (request: ProviderContinuationRequest) =>
      Effect.sync(() => {
        offers.push(request);
      }).pipe(Effect.andThen(Queue.offer(offered, undefined)), Effect.asVoid),
  };
  const instanceId = ProviderInstanceId.make("claude-lifecycle");
  const outgoing = yield* Queue.unbounded<unknown>();
  let onTermination: NonNullable<
    AcpSessionRuntime.AcpSessionRuntimeOptions["onTermination"]
  > = () => Effect.die("Runtime has not started");
  const replayRuntime = yield* makeReplay(entries, "claude-lifecycle");
  const replacementRuntime =
    replacementEntries === undefined
      ? replayRuntime
      : yield* makeReplay(replacementEntries, "replacement");
  let started = false;
  let retiredRuntimes = 0;
  const adapterOptions = {
    instanceId,
    settings: yield* decodeAcpRegistryAdapterSettings(
      typeof agentId === "string" ? { agentId } : agentId,
    ),
    environment: {},
    ...(continuationEnabled ? { continuationRequests } : {}),
    makeRuntime: (runtimeInput: Parameters<typeof replayRuntime>[0]) => {
      onTermination = runtimeInput.onTermination;
      const replay = started ? replacementRuntime : replayRuntime;
      started = true;
      return replay({
        ...runtimeInput,
        protocolLogging: {
          logIncoming: false,
          logOutgoing: true,
          logger: (event) =>
            event.stage === "raw" && typeof event.payload === "string"
              ? Queue.offer(outgoing, JSON.parse(event.payload)).pipe(Effect.asVoid)
              : Effect.void,
        },
      }).pipe(
        Effect.tap(() =>
          Effect.addFinalizer(() =>
            Effect.sync(() => {
              retiredRuntimes += 1;
            }),
          ),
        ),
      );
    },
  };
  const adapter = yield* makeAcpRegistryAdapterV2(adapterOptions).pipe(
    Effect.provide(layerInjectedRuntimeCatalog),
  );
  const threadId = ThreadId.make("thread-claude-lifecycle");
  const modelSelection = { instanceId, model: "default" } as const;
  const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
    runtimeMode,
    interactionMode: "default",
    cwd: replayDir,
  });
  const runtime = yield* adapter.openSession({
    threadId,
    providerSessionId: ProviderSessionId.make("session-claude-lifecycle"),
    modelSelection,
    runtimePolicy,
  });
  yield* Effect.addFinalizer(() => Effect.sync(() => replayGate?.releaseAll()));
  if (continuationEnabled && agentId === "claude-acp") {
    assert.isDefined(
      runtime.hasPendingBackgroundWork,
      "Claude ACP v2 must report background work after foreground idle",
    );
  }
  const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
  yield* runtime.events.pipe(
    Stream.runForEach((event) => Queue.offer(events, event)),
    Effect.forkScoped,
  );
  const providerThread = yield* runtime.ensureThread({ threadId, modelSelection, runtimePolicy });
  const now = yield* DateTime.now;
  const turnInput = (
    ordinal: number,
    options: { readonly continuation?: boolean } = {},
  ): ProviderAdapter.ProviderAdapterV2TurnInput => ({
    appThread: {
      createdBy: "user",
      creationSource: "web",
      id: threadId,
      projectId: ProjectId.make(`project-claude-lifecycle`),
      title: "Claude Agent",
      providerInstanceId: instanceId,
      modelSelection,
      runtimeMode,
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: providerThread.id,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
      forkedFrom: null,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
    },
    threadId,
    runId: RunId.make(`run-claude-lifecycle-${ordinal}`),
    runOrdinal: ordinal,
    providerTurnOrdinal: ordinal,
    attemptId: RunAttemptId.make(`attempt-claude-lifecycle-${ordinal}`),
    rootNodeId: NodeId.make(`node-claude-lifecycle-${ordinal}`),
    providerThread,
    message: {
      ...(options.continuation === true
        ? { createdBy: "agent" as const, creationSource: "provider" as const }
        : { createdBy: "user" as const, creationSource: "web" as const }),
      messageId: MessageId.make(`message-claude-lifecycle-${ordinal}`),
      text: "test prompt",
      attachments: [],
    },
    modelSelection,
    runtimePolicy,
  });
  const until = (predicate: (event: ProviderAdapter.ProviderAdapterV2Event) => boolean) =>
    Effect.gen(function* () {
      const seen: Array<ProviderAdapter.ProviderAdapterV2Event> = [];
      while (true) {
        const event = yield* Queue.take(events);
        seen.push(event);
        if (predicate(event)) return seen;
      }
    });
  const throughMarker = (title: string) =>
    until(
      (event) =>
        event.type === "provider_thread.updated" &&
        event.providerThread.nativeMetadata?.title === title,
    );
  const terminal = until((event) => event.type === "turn.terminal").pipe(
    Effect.map((seen) => {
      const event = seen.at(-1)!;
      if (event.type !== "turn.terminal") throw new Error("Missing terminal");
      return event;
    }),
  );
  return {
    runtime,
    providerThread,
    turnInput,
    until,
    throughMarker,
    terminal,
    offers,
    offered,
    outgoing,
    retiredRuntimes: () => retiredRuntimes,
    terminate: () =>
      onTermination(
        new EffectAcpErrors.AcpTransportError({
          detail: "Injected fixture process exit",
          cause: "test",
        }),
      ),
  };
});

const claudeMarker = (title: string) =>
  claudeFrames.update(CLAUDE_ROOT_SESSION, {
    sessionUpdate: "session_info_update",
    title,
  });
const claudeChild = [
  claudeFrames.update(CLAUDE_ROOT_SESSION, {
    sessionUpdate: "tool_call_update",
    toolCallId: "agent-1",
    name: "Agent",
    title: "Review",
    kind: "think",
    status: "in_progress",
    rawInput: { prompt: "Review the code", description: "Review", run_in_background: true },
  }),
  claudeFrames.childState(CLAUDE_ROOT_SESSION, "child-1", "running"),
  claudeFrames.update("child-1", {
    sessionUpdate: "session_message",
    messageId: "agent-1",
    senderSessionId: CLAUDE_ROOT_SESSION,
    recipientSessionId: "child-1",
    content: [{ type: "text", text: "Review the code" }],
  }),
  claudeFrames.update(CLAUDE_ROOT_SESSION, {
    sessionUpdate: "tool_call_update",
    toolCallId: "agent-1",
    status: "completed",
    _meta: { claudeCode: { toolResponse: { isAsync: true } } },
  }),
];

describe("AcpRegistryAdapterV2", () => {
  it("is registered as the Kilo Code driver with schema defaults", () => {
    assert.isTrue(BUILT_IN_DRIVERS.some((driver) => driver.driverKind === ACP_REGISTRY_PROVIDER));
    assert.equal(AcpRegistryAdapterV2Driver.driverKind, ACP_REGISTRY_PROVIDER);
    assert.deepEqual(AcpRegistryAdapterV2Driver.defaultConfig(), {
      commandArgs: ["acp"],
      enabled: false,
      commandPath: "kilo",
      customModels: [],
    });
  });

  describe("the agent's own pickers", () => {
    type Frame = Record<string, unknown>;
    const outbound = (method: string, params: unknown = "<any>"): Frame => ({
      type: "expect_outbound",
      frame: { kind: "request", method, params },
    });
    const answer = (method: string, result: unknown): Frame => ({
      type: "emit_inbound",
      frame: { kind: "response", method, result },
    });
    const permissionModeOption = (currentValue: string) => ({
      id: "permission-mode",
      name: "Permission mode",
      category: "mode",
      type: "select",
      currentValue,
      options: ["ask", "auto"].map((value) => ({ value, name: value })),
    });

    const openWithStoredPicks = Effect.fn("openWithStoredPicks")(function* (input: {
      readonly setup: unknown;
      readonly pickFrames: ReadonlyArray<Frame>;
      readonly customModels?: ReadonlyArray<string>;
      readonly storedModel?: string;
      readonly storedModePick?: string;
      readonly turnModels?: ReadonlyArray<string>;
      readonly rejectedModel?: string;
      readonly storedOptions?: ReadonlyArray<{ readonly id: string; readonly value: string }>;
      readonly failsConfiguration?: boolean;
      readonly liveConfiguration?: AcpRegistryLiveConfiguration;
    }) {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      // Scope release gives the replay agent at most a second to exit, so the status
      // read below waits for the agent itself instead of racing its last write.
      const agentExits: Array<Effect.Effect<void>> = [];
      const childProcessSpawner = ChildProcessSpawner.make((command) =>
        spawner
          .spawn(command)
          .pipe(
            Effect.tap((handle) =>
              Effect.sync(() => agentExits.push(Effect.ignore(handle.exitCode))),
            ),
          ),
      );
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const replayDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-acp-registry-stored-picks-",
      });
      const statusPath = path.join(replayDir, "status.json");
      const transcript = yield* decodeAcpReplayTranscript(
        {
          provider: ACP_REGISTRY_PROVIDER,
          protocol: "acp.ndjson-jsonrpc",
          version: "1",
          scenario: "stored-picks",
          entries: [
            outbound("initialize"),
            answer("initialize", {
              protocolVersion: 1,
              agentCapabilities: { loadSession: false },
              authMethods: [{ id: "test", name: "Test" }],
            }),
            outbound("session/new"),
            answer("session/new", { sessionId: "agent-session", ...(input.setup as object) }),
            ...input.pickFrames,
          ] as never,
        },
        ACP_REGISTRY_PROVIDER,
      );
      const instanceId = ProviderInstanceId.make("acp-registry-stored-picks");
      let published: AcpRegistryLiveConfiguration | undefined;
      const adapter = yield* makeAcpRegistryAdapterV2({
        instanceId,
        settings: yield* decodeAcpRegistryAdapterSettings({
          customModels: input.customModels ?? [],
        }),
        environment: {},
        makeRuntime: makeAcpReplayRuntime({
          customModels: input.customModels,
          transcript,
          statusPath,
          scriptPath: yield* path.fromFileUrl(
            new URL("../../../scripts/acp-replay-agent.ts", import.meta.url),
          ),
          childProcessSpawner,
          fileSystem,
        }),
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            layerInjectedRuntimeCatalog,
            Layer.mock(AcpRegistryRuntimeCoordinator.AcpRegistryRuntimeCoordinator)({
              withForegroundStartup: (_startupKey, effect) => effect,
              getLiveConfiguration: () =>
                Effect.sync(() => Option.fromUndefinedOr(published ?? input.liveConfiguration)),
              publishLiveConfiguration: (_instanceId, configuration) =>
                Effect.sync(() => {
                  published = configuration;
                }),
            }),
          ),
        ),
      );
      const threadId = ThreadId.make("thread-acp-registry-stored-picks");
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "approval-required",
        interactionMode: "default",
        cwd: replayDir,
      });
      const stored: ModelSelection = {
        instanceId,
        model: input.storedModel ?? "default",
        ...(input.storedModePick === undefined
          ? {}
          : { options: [{ id: ACP_SESSION_MODE_OPTION_ID, value: input.storedModePick }] }),
        ...(input.storedOptions === undefined ? {} : { options: input.storedOptions }),
      };
      const configurations: Array<AcpRegistryLiveConfiguration | undefined> = [];
      yield* Effect.gen(function* () {
        const runtime = yield* adapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make("provider-session-stored-picks"),
          modelSelection: stored,
          runtimePolicy,
        });
        configurations.push(published);
        if (input.turnModels === undefined) return;
        const providerThread = yield* runtime.ensureThread({
          threadId,
          modelSelection: stored,
          runtimePolicy,
        });
        const now = yield* DateTime.now;
        let current = stored;
        for (const [index, model] of input.turnModels.entries()) {
          const target: ModelSelection = { instanceId, model };
          const plan = yield* adapter.planSelectionTransition({
            current,
            target,
            sessionCapabilities: runtime.providerSession.capabilities,
          });
          assert.equal(plan.type, "apply_on_next_turn");
          yield* runtime.startTurn(
            makeTurnInput({
              threadId,
              providerThread,
              instanceId,
              runtimePolicy,
              now,
              ordinal: index + 1,
              modelSelection: target,
            }),
          );
          yield* runtime.events.pipe(
            Stream.takeUntil((event) => event.type === "turn.terminal"),
            Stream.runForEach((event) =>
              Effect.sync(() => {
                if (event.type === "turn.terminal") {
                  assert.equal(event.status, "completed", event.failure?.message);
                }
              }),
            ),
          );
          configurations.push(published);
          current = target;
        }
      }).pipe(
        Effect.match({
          onFailure: (error) => {
            if (input.failsConfiguration === true) return;
            assert.isDefined(input.rejectedModel);
            assert.equal(
              makeProviderFailure({ cause: error }).message,
              `The agent did not accept the model "${input.rejectedModel}". Choose another model for this provider, then retry.`,
            );
          },
          onSuccess: () => {
            assert.isUndefined(input.rejectedModel);
            assert.notEqual(input.failsConfiguration, true, "configuration should have failed");
          },
        }),
        Effect.scoped,
      );
      yield* Effect.all(agentExits, { discard: true });
      yield* makeAcpReplayCompletenessAssertion(fileSystem, statusPath, transcript);
      return { configurations };
    });

    it.effect("switches an agent that only advertises modes with session/set_mode", () =>
      openWithStoredPicks({
        setup: {
          modes: {
            currentModeId: "default",
            availableModes: ["default", "autoEdit"].map((id) => ({ id, name: id })),
          },
        },
        pickFrames: [
          outbound("session/set_mode", { sessionId: "agent-session", modeId: "autoEdit" }),
          answer("session/set_mode", {}),
        ],
        storedModePick: "autoEdit",
      }).pipe(Effect.provide(layerTest)),
    );

    it.effect("switches a mode config option under its own id", () =>
      openWithStoredPicks({
        setup: { configOptions: [permissionModeOption("ask")] },
        pickFrames: [
          outbound("session/set_config_option", {
            sessionId: "agent-session",
            configId: "permission-mode",
            value: "auto",
          }),
          answer("session/set_config_option", { configOptions: [permissionModeOption("auto")] }),
        ],
        storedModePick: "auto",
      }).pipe(Effect.provide(layerTest)),
    );

    // Cline 3.0.76: the model catalog follows the provider option, so a ClinePass
    // model is offered only after provider=cline-pass is applied.
    it.effect("applies the selected provider before checking the model it offers", () => {
      const providerOption = (currentValue: string) => ({
        id: "provider",
        name: "Provider",
        category: "_provider",
        type: "select",
        currentValue,
        options: ["cline", "cline-pass"].map((value) => ({ value, name: value })),
      });
      const clineModelOption = (currentValue: string, values: ReadonlyArray<string>) => ({
        id: "model",
        name: "Model",
        category: "model",
        type: "select",
        currentValue,
        options: values.map((value) => ({ value, name: value })),
      });
      const passModel = "cline-pass/deepseek-v4.1-flash-1017";
      const freeModel = "cline-free/nemotron-3.5-super-vl";
      const passCatalog = [passModel, freeModel];
      return openWithStoredPicks({
        setup: {
          configOptions: [providerOption("cline"), clineModelOption(freeModel, [freeModel])],
        },
        storedModel: passModel,
        storedOptions: [{ id: "provider", value: "cline-pass" }],
        pickFrames: [
          outbound("session/set_config_option", {
            sessionId: "agent-session",
            configId: "provider",
            value: "cline-pass",
          }),
          answer("session/set_config_option", {
            configOptions: [providerOption("cline-pass"), clineModelOption(freeModel, passCatalog)],
          }),
          outbound("session/set_config_option", {
            sessionId: "agent-session",
            configId: "model",
            value: passModel,
          }),
          answer("session/set_config_option", {
            configOptions: [providerOption("cline-pass"), clineModelOption(passModel, passCatalog)],
          }),
        ],
      }).pipe(Effect.provide(layerTest));
    });

    const modelOption = (id: string, currentValue: string, grouped = false) => ({
      id,
      name: "Model",
      category: "model",
      type: "select",
      currentValue,
      options: grouped
        ? [{ group: "models", name: "Models", options: [{ value: "default", name: "Default" }] }]
        : [{ value: "auto", name: "Auto" }],
    });
    const configOptionUpdate = (configOptions: ReadonlyArray<unknown>): Frame => ({
      type: "emit_inbound",
      frame: {
        kind: "notification",
        method: "session/update",
        params: {
          sessionId: "agent-session",
          update: { sessionUpdate: "config_option_update", configOptions },
        },
      },
    });
    const prompt = (...updates: ReadonlyArray<Frame>): ReadonlyArray<Frame> => [
      outbound("session/prompt"),
      ...updates,
      answer("session/prompt", { stopReason: "end_turn" }),
    ];
    const setModel = (modelId: string): ReadonlyArray<Frame> => [
      outbound("session/set_model", { sessionId: "agent-session", modelId }),
      answer("session/set_model", {}),
    ];

    it.effect(
      "discovers session models and switches through live model configuration changes",
      () =>
        Effect.gen(function* () {
          const flatOption = (current: string) => modelOption("live-model", current);
          const groupedOption = (current: string) =>
            modelOption("replacement-model", current, true);
          const { configurations } = yield* openWithStoredPicks({
            setup: {
              models: {
                currentModelId: "hermes",
                availableModels: ["hermes", "auto", "default"].map((modelId) => ({
                  modelId,
                  name: modelId,
                })),
              },
            },
            customModels: ["custom-model"],
            storedModel: "default",
            turnModels: [
              "hermes",
              "custom-model",
              "auto",
              "default",
              "hermes",
              "custom-model",
              "auto",
              "custom-model",
              "default",
              "hermes",
            ],
            pickFrames: [
              ...setModel("default"),
              ...setModel("hermes"),
              ...prompt(),
              ...setModel("custom-model"),
              ...prompt(),
              ...setModel("auto"),
              ...prompt(),
              ...setModel("default"),
              ...prompt(),
              ...setModel("hermes"),
              ...prompt(configOptionUpdate([flatOption("hermes")])),
              outbound("session/set_config_option", {
                sessionId: "agent-session",
                configId: "live-model",
                value: "custom-model",
              }),
              answer("session/set_config_option", { configOptions: [flatOption("custom-model")] }),
              ...prompt(),
              outbound("session/set_config_option", {
                sessionId: "agent-session",
                configId: "live-model",
                value: "auto",
              }),
              answer("session/set_config_option", { configOptions: [flatOption("auto")] }),
              ...prompt(configOptionUpdate([groupedOption("auto")])),
              outbound("session/set_config_option", {
                sessionId: "agent-session",
                configId: "replacement-model",
                value: "custom-model",
              }),
              answer("session/set_config_option", {
                configOptions: [groupedOption("custom-model")],
              }),
              ...prompt(),
              outbound("session/set_config_option", {
                sessionId: "agent-session",
                configId: "replacement-model",
                value: "default",
              }),
              answer("session/set_config_option", { configOptions: [groupedOption("default")] }),
              ...prompt(configOptionUpdate([])),
              ...setModel("hermes"),
              ...prompt(),
            ],
          });
          assert.deepEqual(
            configurations.map((configuration) => ({
              models: configuration?.models.map((model) => model.id),
              current: configuration?.currentModelId,
            })),
            [
              { models: ["hermes", "auto", "default"], current: "default" },
              { models: [], current: "hermes" },
              { models: [], current: null },
              { models: [], current: "auto" },
              { models: [], current: "default" },
              { models: ["auto"], current: null },
              { models: [], current: null },
              { models: ["default"], current: null },
              { models: [], current: null },
              { models: ["hermes", "auto", "default"], current: "default" },
              { models: [], current: "hermes" },
            ],
          );
        }).pipe(Effect.provide(layerTest)),
    );

    // Coder: upstream's Copilot case (#35199) is not carried; Copilot's flavor is cut.

    it.effect.each([
      "config",
      "legacy",
      "updated-config",
      "removed-config",
      "configuration-update",
      "unavailable-before-configuration",
    ] as const)(
      "rejects an unavailable explicit model in a %s catalog before inference",
      (catalog) => {
        const duringTurn = catalog === "updated-config" || catalog === "removed-config";
        const duringConfiguration = catalog === "configuration-update";
        const changesOptions =
          duringConfiguration || catalog === "unavailable-before-configuration";
        const model = duringTurn || duringConfiguration ? "hermes" : "missing";
        const restrictedOption = {
          ...modelOption("model", "other"),
          options: [{ value: "other", name: "Other" }],
        };
        return openWithStoredPicks({
          setup: {
            ...(catalog === "legacy" || catalog === "removed-config"
              ? {
                  models: {
                    currentModelId: "other",
                    availableModels: [{ modelId: "other", name: "Other" }],
                  },
                }
              : {}),
            configOptions:
              catalog === "legacy"
                ? []
                : [
                    {
                      ...modelOption("model", "hermes"),
                      options: [{ value: "hermes", name: "Hermes" }],
                    },
                    ...(changesOptions ? [permissionModeOption("ask")] : []),
                  ],
          },
          storedModel: model,
          ...(duringTurn ? { turnModels: [model, model] } : {}),
          ...(changesOptions ? { storedModePick: "auto" } : {}),
          rejectedModel: model,
          pickFrames: duringTurn
            ? prompt(configOptionUpdate(catalog === "removed-config" ? [] : [restrictedOption]))
            : duringConfiguration
              ? [
                  outbound("session/set_config_option", {
                    sessionId: "agent-session",
                    configId: "permission-mode",
                    value: "auto",
                  }),
                  answer("session/set_config_option", {
                    configOptions: [restrictedOption, permissionModeOption("auto")],
                  }),
                ]
              : [],
        }).pipe(Effect.provide(layerTest));
      },
    );

    // regression: #19519 models come from session model state, not a hardcoded list
    it.effect("keeps unadvertised default and auto selections agent-controlled", () =>
      Effect.gen(function* () {
        const { configurations } = yield* openWithStoredPicks({
          setup: {
            models: {
              currentModelId: "hermes",
              availableModels: ["hermes", "other"].map((modelId) => ({ modelId, name: modelId })),
            },
          },
          storedModel: "default",
          turnModels: ["auto", "default", "other", "default", "auto", "default", "auto"],
          pickFrames: [
            ...prompt(),
            ...prompt(),
            ...setModel("other"),
            ...prompt(
              configOptionUpdate([
                {
                  ...modelOption("live-model", "other"),
                  options: [{ value: "other", name: "Other" }],
                },
              ]),
            ),
            ...prompt(),
            ...prompt(),
            ...prompt(
              configOptionUpdate([
                {
                  ...modelOption("replacement-model", "other", true),
                  options: [
                    {
                      group: "models",
                      name: "Models",
                      options: [{ value: "other", name: "Other" }],
                    },
                  ],
                },
              ]),
            ),
            ...prompt(),
          ],
        });
        assert.deepEqual(
          configurations.map((configuration) => configuration?.currentModelId),
          ["hermes", "hermes", "hermes", "other", "other", "other", "other", "other"],
        );
      }).pipe(Effect.provide(layerTest)),
    );
  });

  // Coder: Devin's client terminals are not carried; Kilo Code gets neither client fs nor terminals.
  it.effect("offers Kilo Code no client terminals or client fs", () =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const path = yield* Path.Path;
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      let clientCapabilities: unknown;
      const instanceId = ProviderInstanceId.make("acp-registry-capabilities");
      const adapter = yield* makeAcpRegistryAdapterV2({
        instanceId,
        settings: yield* decodeAcpRegistryAdapterSettings({}),
        environment: {},
        makeRuntime: (input) =>
          Effect.gen(function* () {
            clientCapabilities = input.clientCapabilities;
            const { processEnvironment: _processEnvironment, ...runtimeInput } = input;
            const context = yield* Layer.build(
              AcpSessionRuntime.layer({
                ...runtimeInput,
                spawn: {
                  command: process.execPath,
                  args: [mockAgentPath],
                  cwd: input.cwd,
                  env: { T3_ACP_SESSION_LIFECYCLE: "1" },
                },
                authMethodId: "test",
              }).pipe(
                Layer.provide(
                  Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, childProcessSpawner),
                ),
              ),
            );
            return yield* Effect.service(AcpSessionRuntime.AcpSessionRuntime).pipe(
              Effect.provide(context),
            );
          }),
      }).pipe(Effect.provide(layerInjectedRuntimeCatalog));
      yield* adapter.openSession({
        threadId: ThreadId.make("thread-acp-registry-capabilities"),
        providerSessionId: ProviderSessionId.make("provider-session-capabilities"),
        modelSelection: { instanceId, model: "default" },
        runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: process.cwd(),
        }),
      });

      assert.deepInclude(clientCapabilities, {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
      });
    }).pipe(Effect.provide(layerTest)),
  );

  // Coder: no MCP endpoint reaches the agent (T3 tools use the file bridge), so only the thread id
  // is checked, with the fork's local-command settings.
  it.effect("the agent process env names the thread it serves", () =>
    Effect.gen(function* () {
      const mockAgentPath = yield* (yield* Path.Path).fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      const instanceId = ProviderInstanceId.make("acp-registry-thread-env");
      const threadId = ThreadId.make("thread-acp-registry-thread-env");
      yield* (yield* McpProviderSessions.McpProviderSessions).set({
        environmentId: EnvironmentId.make("environment-acp-registry-thread-env"),
        threadId,
        providerSessionId: "mcp-session-acp-registry-thread-env",
        providerInstanceId: instanceId,
        endpoint: "/tmp/t3-tools-thread-env",
        authorizationHeader: "",
        browserToolsAvailable: false,
      });
      // Several agents can run from one directory at once; the spawn env is how
      // a process the agent starts (an MCP server, a shell tool) finds its own
      // T3 thread, the same way Claude and Codex sessions do.
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const spawnEnvironments: Array<Record<string, unknown> | undefined> = [];
      const capturingSpawner = ChildProcessSpawner.make((command) =>
        Effect.sync(() => {
          if (command._tag === "StandardCommand") spawnEnvironments.push(command.options.env);
        }).pipe(Effect.andThen(spawner.spawn(command))),
      );
      const withCapturedSpawns = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        effect.pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, capturingSpawner),
        );
      const adapter = yield* withCapturedSpawns(
        makeAcpRegistryAdapterV2({
          instanceId,
          settings: yield* decodeAcpRegistryAdapterSettings({}),
          environment: {},
        }).pipe(
          Effect.provide(
            Layer.mock(AcpRegistrySupport.AcpRegistryCatalog)({
              resolve: () =>
                Effect.succeed({
                  distribution: "local" as const,
                  spawn: {
                    command: process.execPath,
                    args: [mockAgentPath],
                    env: { T3_ACP_SESSION_LIFECYCLE: "1" },
                  },
                }),
            }),
          ),
        ),
      );
      const modelSelection = { instanceId, model: "default" } as const;
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
      });
      const runtime = yield* withCapturedSpawns(
        adapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make("provider-session-acp-registry-thread-env"),
          modelSelection,
          runtimePolicy,
        }),
      );
      yield* withCapturedSpawns(runtime.ensureThread({ threadId, modelSelection, runtimePolicy }));
      const agentEnvironment = spawnEnvironments.find(
        (environment) => environment?.T3_ACP_SESSION_LIFECYCLE === "1",
      );
      assert.isDefined(agentEnvironment, "the agent itself must have been spawned");
      assert.equal(agentEnvironment?.T3CODE_THREAD_ID, "thread-acp-registry-thread-env");
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect("opens a real ACP child process resolved from the local command", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      const resolver = yield* AcpRegistrySupport.makeAcpRegistryCatalog();
      const settings = yield* decodeAcpRegistryAdapterSettings({
        commandPath: process.execPath,
        commandArgs: [mockAgentPath],
      });
      let startupActive = false;
      let startupCount = 0;
      const instanceId = ProviderInstanceId.make("acp-registry-fixture");
      const commandsPublished = yield* Deferred.make<{
        readonly instanceId: ProviderInstanceId;
        readonly commands: AcpRegistryAvailableCommands;
      }>();
      const configurationPublished = yield* Deferred.make<AcpRegistryLiveConfiguration>();
      const adapter = yield* makeAcpRegistryAdapterV2({
        instanceId,
        settings,
        environment: {
          T3_ACP_SESSION_LIFECYCLE: "1",
          T3_ACP_COMMAND_ADVERTISEMENT_DELAY_MS: "750",
        },
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.mock(AcpRegistryRuntimeCoordinator.AcpRegistryRuntimeCoordinator)({
              withForegroundStartup: (agentId, effect) =>
                Effect.acquireUseRelease(
                  Effect.sync(() => {
                    assert.equal(agentId, `local:${instanceId}`);
                    startupActive = true;
                    startupCount += 1;
                  }),
                  () => effect,
                  () =>
                    Effect.sync(() => {
                      startupActive = false;
                    }),
                ),
              runBackgroundProbe: (_agentId, effect) => effect.pipe(Effect.asSome),
              clearAvailableCommands: () => Effect.void,
              publishAvailableCommands: (publishedInstanceId, commands) =>
                Deferred.succeed(commandsPublished, {
                  instanceId: publishedInstanceId,
                  commands,
                }).pipe(Effect.asVoid),
              getAvailableCommands: () => Effect.succeedNone,
              watchAvailableCommands: () => Effect.never,
              clearLiveConfiguration: () => Effect.void,
              publishLiveConfiguration: (_publishedInstanceId, configuration) =>
                Deferred.succeed(configurationPublished, configuration).pipe(Effect.asVoid),
              getLiveConfiguration: () => Effect.succeedNone,
              watchLiveConfiguration: () => Effect.never,
            }),
            Layer.mock(AcpRegistrySupport.AcpRegistryCatalog)({
              resolve: (configuredSettings, cwd, environment) =>
                Effect.sync(() => assert.isTrue(startupActive)).pipe(
                  Effect.andThen(resolver.resolve(configuredSettings, cwd, environment)),
                ),
            }),
          ),
        ),
      );
      const threadId = ThreadId.make("thread-acp-registry-fixture");
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
      });
      const modelSelection = { instanceId, model: "default" } as const;
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("provider-session-acp-registry-fixture"),
        modelSelection,
        runtimePolicy,
      });
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy,
      });

      assert.equal(runtime.providerSession.driver, "acpRegistry");
      assert.equal(startupCount, 1);
      assert.isFalse(startupActive);
      assert.equal(providerThread.nativeThreadRef?.nativeId, "mock-session-1");
      assert.equal(providerThread.nativeMetadata?.itemIdentityVersion, 2);
      assert.isTrue(runtime.providerSession.capabilities.threads.canReadThreadSnapshot);
      assert.isTrue(runtime.providerSession.capabilities.threads.canForkThread);
      assert.deepEqual(yield* Deferred.await(commandsPublished), {
        instanceId,
        commands: {
          slashCommands: [
            {
              name: "review",
              description: "Review the current changes",
              input: { hint: "focus" },
            },
          ],
          skills: [
            {
              name: "workspace-skill",
              description: "Run the workspace skill",
              path: "acp://skill/workspace-skill",
              scope: "agent",
              enabled: true,
            },
          ],
        },
      });
      const configuration = yield* Deferred.await(configurationPublished);
      assert.equal(configuration.currentModelId, "default");
      assert.deepInclude(configuration.models[0], {
        id: "default",
        name: "Auto",
        description: null,
      });
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  // Coder: T3 starts no agent sign-in. When Kilo Code reports that authentication is required,
  // the session fails instead of calling ACP `authenticate` with an agent-managed method.
  it.effect("fails an unauthenticated session instead of signing in", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      const resolver = yield* AcpRegistrySupport.makeAcpRegistryCatalog();
      const instanceId = ProviderInstanceId.make("acp-registry-auth-required");
      const threadId = ThreadId.make("thread-acp-registry-auth-required");
      const adapter = yield* makeAcpRegistryAdapterV2({
        instanceId,
        settings: yield* decodeAcpRegistryAdapterSettings({
          commandPath: process.execPath,
          commandArgs: [mockAgentPath],
        }),
        environment: { T3_ACP_SESSION_LIFECYCLE: "1", T3_ACP_REQUIRE_AUTH: "1" },
      }).pipe(Effect.provideService(AcpRegistrySupport.AcpRegistryCatalog, resolver));
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
      });
      const modelSelection = { instanceId, model: "default" } as const;
      const result = yield* Effect.gen(function* () {
        const runtime = yield* adapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make("provider-session-acp-registry-auth-required"),
          modelSelection,
          runtimePolicy,
        });
        return yield* runtime.ensureThread({ threadId, modelSelection, runtimePolicy });
      }).pipe(Effect.result);

      // The mock agent accepts `authenticate`, so a session that signed in would have opened.
      // It must instead fail on `session/new` with the agent's auth-required error.
      assert.isTrue(result._tag === "Failure", "an auth-required session must not sign in");
      if (result._tag !== "Failure") return;
      assert.equal(result.failure._tag, "ProviderAdapterOpenSessionError");
      assert.deepInclude(result.failure.cause as object, {
        _tag: "AcpRequestError",
        code: -32000,
        method: "session/new",
      });
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  // Coder: T3 tools reach Kilo Code over the workspace file bridge. No MCP server is attached to
  // its session, and the first prompt names the thread's bridge command.
  it.live("describes the workspace file bridge instead of attaching an MCP server", () =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const path = yield* Path.Path;
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      const protocolEvents = yield* Queue.unbounded<EffectAcpProtocol.AcpProtocolLogEvent>();
      const instanceId = ProviderInstanceId.make("acp-registry-file-bridge");
      const threadId = ThreadId.make("thread-acp-registry-file-bridge");
      const toolCommand = "/usr/bin/node /tmp/t3-tools-bridge/t3.mjs";
      yield* (yield* McpProviderSessions.McpProviderSessions).set({
        environmentId: EnvironmentId.make("environment-acp-registry-file-bridge"),
        threadId,
        providerSessionId: "mcp-session-acp-registry-file-bridge",
        providerInstanceId: instanceId,
        endpoint: "/tmp/t3-tools-bridge",
        authorizationHeader: "",
        browserToolsAvailable: false,
        toolCommand,
      });
      let mcpServers: ReadonlyArray<unknown> | undefined;
      const adapter = yield* makeAcpRegistryAdapterV2({
        instanceId,
        settings: yield* decodeAcpRegistryAdapterSettings({}),
        environment: {},
        makeRuntime: (input) =>
          Effect.gen(function* () {
            mcpServers = input.mcpServers;
            const { processEnvironment: _processEnvironment, ...runtimeInput } = input;
            const context = yield* Layer.build(
              AcpSessionRuntime.layer({
                ...runtimeInput,
                spawn: {
                  command: process.execPath,
                  args: [mockAgentPath],
                  cwd: input.cwd,
                  env: { T3_ACP_SESSION_LIFECYCLE: "1" },
                },
                authMethodId: "test",
                // The adapter logs nothing by default (#29100), so this runtime logs its frames.
                protocolLogging: {
                  ...runtimeInput.protocolLogging,
                  logOutgoing: true,
                  logger: (event) => Queue.offer(protocolEvents, event).pipe(Effect.asVoid),
                },
              }).pipe(
                Layer.provide(
                  Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, childProcessSpawner),
                ),
              ),
            );
            return yield* Effect.service(AcpSessionRuntime.AcpSessionRuntime).pipe(
              Effect.provide(context),
            );
          }),
      }).pipe(Effect.provide(layerInjectedRuntimeCatalog));
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
      });
      const modelSelection = { instanceId, model: "default" } as const;
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("provider-session-acp-registry-file-bridge"),
        modelSelection,
        runtimePolicy,
      });
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy,
      });
      const now = yield* DateTime.now;
      yield* runtime.startTurn({
        appThread: {
          createdBy: "user",
          creationSource: "web",
          id: threadId,
          projectId: ProjectId.make("project-acp-registry-file-bridge"),
          title: "Kilo file bridge",
          providerInstanceId: instanceId,
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          activeProviderThreadId: providerThread.id,
          lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
          forkedFrom: null,
          createdAt: now,
          updatedAt: now,
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          lastVisitedAt: null,
          deletedAt: null,
        },
        threadId,
        runId: RunId.make("run-acp-registry-file-bridge"),
        runOrdinal: 1,
        providerTurnOrdinal: 1,
        attemptId: RunAttemptId.make("attempt-acp-registry-file-bridge"),
        rootNodeId: NodeId.make("node-acp-registry-file-bridge"),
        providerThread,
        message: {
          createdBy: "user",
          creationSource: "web",
          messageId: MessageId.make("message-acp-registry-file-bridge"),
          text: "List the T3 tools.",
          attachments: [],
        },
        modelSelection,
        runtimePolicy,
      });
      yield* runtime.events.pipe(
        Stream.takeUntil((event) => event.type === "turn.terminal"),
        Stream.runDrain,
      );
      let prompt: unknown;
      while (prompt === undefined) {
        const event = yield* Queue.take(protocolEvents);
        const request = event.direction === "outgoing" ? rawProtocolRequest(event) : undefined;
        if (request?.method === "session/prompt") prompt = request.params;
      }

      assert.deepEqual(mcpServers, []);
      const text = JSON.stringify(prompt);
      assert.include(text, `Run \`${toolCommand} <tool> '<json params>'\``);
      assert.include(text, "T3 Code interaction mode: Default");
      assert.notInclude(text, "t3-code` MCP server");
      assert.notInclude(text, "preview_");
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  // Coder: upstream's Copilot lost-session restart cases (#26651) are not carried; the adapter has
  // no Copilot flavor.

  // regression: #52414 standard v2 subagent sessions render whatever the executable is named
  it.effect.each([
    { frames: "Claude's Agent tool plus v2 subagent frames", withAgentTool: true },
    { frames: "only v2 subagent frames", withAgentTool: false },
  ])("shows a subagent a local v2 agent announces with $frames", ({ withAgentTool }) =>
    Effect.gen(function* () {
      const { update } = claudeFrames;
      const session = yield* openClaudeReplaySession(
        [
          ...claudeFrames.open,
          ...claudeFrames.prompt(1),
          ...(withAgentTool ? [claudeChild[0]!] : []),
          update(CLAUDE_ROOT_SESSION, {
            sessionUpdate: "subagent_update",
            sessionId: "child-1",
            title: "Review",
            description: "general-purpose",
            state: { state: "running" },
          }),
          update("child-1", {
            sessionUpdate: "session_message",
            messageId: "agent-1",
            senderSessionId: CLAUDE_ROOT_SESSION,
            recipientSessionId: "child-1",
            content: [{ type: "text", text: "Review the code" }],
          }),
          update(CLAUDE_ROOT_SESSION, {
            sessionUpdate: "subagent_update",
            sessionId: "child-1",
            state: { state: "idle", stopReason: "end_turn" },
          }),
          ...(withAgentTool
            ? [
                update(CLAUDE_ROOT_SESSION, {
                  sessionUpdate: "tool_call_update",
                  toolCallId: "agent-1",
                  status: "completed",
                }),
              ]
            : []),
          claudeFrames.idle("end_turn"),
        ],
        undefined,
        true,
        { source: "local", commandPath: "/opt/bin/qoder-acp" },
      );
      yield* session.runtime.startTurn(session.turnInput(1));
      const events = yield* session.until((event) => event.type === "turn.terminal");
      const child = events.findLast((event) => event.type === "subagent.updated");
      if (child?.type !== "subagent.updated") throw new Error("Missing subagent card");
      assert.equal(child.subagent.status, "completed");
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("keeps a v2 child announced without a state in one subagent with its tools", () =>
    Effect.gen(function* () {
      const { update } = claudeFrames;
      const session = yield* openClaudeReplaySession(
        [
          ...claudeFrames.open,
          ...claudeFrames.prompt(1),
          update(CLAUDE_ROOT_SESSION, {
            sessionUpdate: "subagent_update",
            sessionId: "child-1",
            title: "Review",
          }),
          update(CLAUDE_ROOT_SESSION, {
            sessionUpdate: "subagent_update",
            sessionId: "child-2",
            title: "Never starts",
          }),
          update(CLAUDE_ROOT_SESSION, {
            sessionUpdate: "session_message",
            messageId: "outgoing-1",
            senderSessionId: CLAUDE_ROOT_SESSION,
            recipientSessionId: "child-1",
            content: [{ type: "text", text: "Review the code" }],
          }),
          update("child-1", {
            sessionUpdate: "session_message",
            messageId: "delegate-1",
            senderSessionId: CLAUDE_ROOT_SESSION,
            recipientSessionId: "child-1",
            content: [{ type: "text", text: "Review the code" }],
          }),
          update("child-1", {
            sessionUpdate: "tool_call_update",
            toolCallId: "read-1",
            name: "Read",
            title: "Read package.json",
            kind: "read",
            status: "in_progress",
            rawInput: { file_path: "package.json" },
          }),
          update("child-1", {
            sessionUpdate: "tool_call_update",
            toolCallId: "read-1",
            status: "completed",
          }),
          update(CLAUDE_ROOT_SESSION, {
            sessionUpdate: "subagent_update",
            sessionId: "child-1",
            state: { state: "idle", stopReason: "end_turn" },
          }),
          claudeFrames.idle("end_turn"),
        ],
        undefined,
        true,
        { source: "local", commandPath: "/opt/bin/qoder-acp" },
      );
      yield* session.runtime.startTurn(session.turnInput(1));
      const events = yield* session.until((event) => event.type === "turn.terminal");
      const child = events.findLast((event) => event.type === "subagent.updated");
      if (child?.type !== "subagent.updated") throw new Error("Missing subagent card");
      assert.equal(child.subagent.status, "completed");
      assert.equal(child.subagent.title, "Review");
      const cards = new Set(
        events.flatMap((event) => (event.type === "subagent.updated" ? [event.subagent.id] : [])),
      );
      assert.equal(cards.size, 1);
      const tool = events.findLast(
        (event) =>
          event.type === "turn_item.updated" &&
          event.turnItem.type === "dynamic_tool" &&
          event.turnItem.nativeItemRef?.nativeId?.endsWith("read-1") === true,
      );
      if (tool?.type !== "turn_item.updated") throw new Error("Missing child tool");
      assert.equal(tool.turnItem.threadId, child.subagent.childThreadId);
      assert.isFalse(yield* session.runtime.hasPendingBackgroundWork!);
    }).pipe(Effect.provide(layerTest)),
  );

  // regression: #52414 claude-agent-acp 0.116 publishes each session_message on both sessions
  it.effect("completes a v2 subagent whose reply is also published on the parent session", () =>
    Effect.gen(function* () {
      const { update } = claudeFrames;
      const message = (sessionId: string, messageId: string, from: string, to: string) =>
        update(sessionId, {
          sessionUpdate: "session_message",
          messageId,
          senderSessionId: from,
          recipientSessionId: to,
          content: [{ type: "text", text: messageId }],
        });
      const session = yield* openClaudeReplaySession(
        [
          ...claudeFrames.open,
          ...claudeFrames.prompt(1),
          update(CLAUDE_ROOT_SESSION, {
            sessionUpdate: "subagent_update",
            sessionId: "child-1",
            title: "Read package name",
            description: "general-purpose",
            state: { state: "running" },
          }),
          update("child-1", { sessionUpdate: "state_update", state: "running" }),
          message(CLAUDE_ROOT_SESSION, "delegate", CLAUDE_ROOT_SESSION, "child-1"),
          message("child-1", "delegate", CLAUDE_ROOT_SESSION, "child-1"),
          update("child-1", {
            sessionUpdate: "tool_call_update",
            toolCallId: "read-1",
            name: "Read",
            title: "Read package.json",
            kind: "read",
            status: "pending",
            rawInput: { file_path: "package.json" },
          }),
          update("child-1", {
            sessionUpdate: "tool_call_update",
            toolCallId: "read-1",
            status: "completed",
          }),
          message("child-1", "reply", "child-1", CLAUDE_ROOT_SESSION),
          message(CLAUDE_ROOT_SESSION, "reply", "child-1", CLAUDE_ROOT_SESSION),
          claudeFrames.childState(CLAUDE_ROOT_SESSION, "child-1", "idle"),
          update("child-1", {
            sessionUpdate: "state_update",
            state: "idle",
            stopReason: "end_turn",
          }),
          update(CLAUDE_ROOT_SESSION, {
            sessionUpdate: "agent_message_chunk",
            messageId: "root-reply",
            content: { type: "text", text: "Done." },
          }),
          claudeFrames.idle("end_turn"),
        ],
        undefined,
        true,
        { source: "local", commandPath: "/opt/bin/qoder-acp" },
      );
      yield* session.runtime.startTurn(session.turnInput(1));
      const events = yield* session.until((event) => event.type === "turn.terminal");
      const terminal = events.at(-1);
      if (terminal?.type !== "turn.terminal") throw new Error("Missing root terminal");
      const cards = events.flatMap((event) => (event.type === "subagent.updated" ? [event] : []));
      assert.deepEqual([...new Set(cards.map((event) => event.subagent.id))].length, 1);
      assert.equal(cards.at(-1)?.subagent.status, "completed");
      assert.isFalse(yield* session.runtime.hasPendingBackgroundWork!);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("does not take a nested child's reply on its parent as new work for the parent", () =>
    Effect.gen(function* () {
      const { update, childState } = claudeFrames;
      const message = (sessionId: string, messageId: string, from: string, to: string) =>
        update(sessionId, {
          sessionUpdate: "session_message",
          messageId,
          senderSessionId: from,
          recipientSessionId: to,
          content: [{ type: "text", text: messageId }],
        });
      const session = yield* openClaudeReplaySession(
        [
          ...claudeFrames.open,
          ...claudeFrames.prompt(1),
          update(CLAUDE_ROOT_SESSION, {
            sessionUpdate: "subagent_update",
            sessionId: "parent",
            title: "Plan",
            state: { state: "running" },
          }),
          message("parent", "plan-work", CLAUDE_ROOT_SESSION, "parent"),
          childState("parent", "nested", "running"),
          message("nested", "nested-work", "parent", "nested"),
          message("parent", "nested-reply", "nested", "parent"),
          childState("parent", "nested", "idle"),
          childState(CLAUDE_ROOT_SESSION, "parent", "idle"),
          claudeFrames.idle("end_turn"),
        ],
        undefined,
        true,
        { source: "local", commandPath: "/opt/bin/qoder-acp" },
      );
      yield* session.runtime.startTurn(session.turnInput(1));
      const events = yield* session.until((event) => event.type === "turn.terminal");
      const card = events.findLast((event) => event.type === "subagent.updated");
      if (card?.type !== "subagent.updated") throw new Error("Missing subagent card");
      assert.equal(card.subagent.status, "completed");
      assert.isFalse(
        events.some(
          (event) => event.type === "message.updated" && event.message.text === "nested-reply",
        ),
        "a reply to the parent is not a prompt for it",
      );
    }).pipe(Effect.provide(layerTest)),
  );
});
