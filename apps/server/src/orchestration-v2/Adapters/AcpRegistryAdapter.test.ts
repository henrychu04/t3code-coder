import { assert, describe, it } from "@effect/vitest";
import {
  EnvironmentId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderSessionId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ProviderUserInputAnswers, RuntimeMode } from "@t3tools/contracts/providerPolicy";
import * as AcpRegistryRuntimeCoordinator from "@t3tools/provider-acp-registry/server/AcpRegistryRuntimeCoordinator";
import * as AcpRegistrySupport from "@t3tools/provider-acp-registry/server/AcpRegistrySupport";
import { AcpRegistryDriver } from "@t3tools/provider-acp-registry/server/driver";
import {
  ACP_REGISTRY_PROVIDER,
  makeAcpRegistryAdapter,
  type AcpRegistryAvailableCommands,
  type AcpRegistryLiveConfiguration,
} from "@t3tools/provider-acp-registry/testing";
import * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";
import { ACP_SESSION_MODE_OPTION_ID } from "@t3tools/provider-acp/server/sessionConfig";
import {
  acpRequestError,
  defaultAcpInitializeResult,
  makeFakeAcpRuntime,
  type FakeAcpRuntimeAttachment,
  type FakeAcpRuntimeController,
  type FakeAcpRuntimeOptions,
} from "@t3tools/provider-acp/testing";
import { makeProviderFailure } from "@t3tools/provider-core/server/failure";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import type { ProviderContinuationRequest } from "@t3tools/provider-core/server/ProviderContinuationRequests";
import * as AdapterHarness from "@t3tools/provider-testing/adapterHarness";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as TestClock from "effect/testing/TestClock";
import type * as EffectAcpSchema from "effect-acp/compat";
import type * as EffectAcpProtocol from "effect-acp/protocol";

import { BUILT_IN_DRIVERS } from "../../provider/builtInDrivers.ts";
import * as DocumentText from "../../provider/DocumentText.ts";

const decodeRegistrySettings = Schema.decodeUnknownEffect(AcpRegistryDriver.configSchema);
const layerTest = Layer.mergeAll(DocumentText.layer, AcpRegistrySupport.layerFromHost).pipe(
  Layer.provideMerge(AdapterHarness.testLayer()),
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

const makeTestRegistryCatalog = (
  resolve: AcpRegistrySupport.AcpRegistryCatalog["Service"]["resolve"],
): Layer.Layer<AcpRegistrySupport.AcpRegistryCatalog> =>
  Layer.succeed(
    AcpRegistrySupport.AcpRegistryCatalog,
    AcpRegistrySupport.AcpRegistryCatalog.of({
      inspect: () => Effect.die("unexpected catalog.inspect"),
      resolve,
    }),
  );

const layerInjectedCatalog = makeTestRegistryCatalog(() => Effect.die("the runtime is injected"));
const ROOT = "claude-session";
const END_TURN = { stopReason: "end_turn" as const };
const CLAUDE_V2_INIT = defaultAcpInitializeResult({
  protocolVersion: 2,
  agentInfo: { name: "@agentclientprotocol/claude-agent-acp", version: "0.90.0" },
  agentCapabilities: { loadSession: true },
});

const selectOpt = (
  id: string,
  category: string,
  currentValue: string,
  values: ReadonlyArray<string>,
): EffectAcpSchema.SessionConfigOption => ({
  id,
  name: id,
  category,
  type: "select",
  currentValue,
  options: values.map((value) => ({ value, name: value })),
});

const toSessionUpdate = (update: Record<string, unknown>): EffectAcpSchema.SessionUpdate =>
  (update.sessionUpdate === "subagent_update" || update.sessionUpdate === "session_message"
    ? { sessionUpdate: "_t3_unknown", originalSessionUpdate: update.sessionUpdate, raw: update }
    : update) as unknown as EffectAcpSchema.SessionUpdate;

const u = {
  chunk: (text: string, messageId?: string) => ({
    sessionUpdate: "agent_message_chunk",
    ...(messageId ? { messageId } : {}),
    content: { type: "text", text },
  }),
  user: (messageId: string, text: string) => ({
    sessionUpdate: "user_message",
    messageId,
    content: [{ type: "text", text }],
  }),
  tool: (toolCallId: string, fields: Record<string, unknown>) => ({
    sessionUpdate: "tool_call_update",
    toolCallId,
    ...fields,
  }),
  toolCall: (toolCallId: string, fields: Record<string, unknown>) => ({
    sessionUpdate: "tool_call",
    toolCallId,
    ...fields,
  }),
  toolChunk: (toolCallId: string, text: string) => ({
    sessionUpdate: "tool_call_content_chunk",
    toolCallId,
    content: { type: "content", content: { type: "text", text } },
  }),
  bash: (id: string, command: string, extra?: Record<string, unknown>) => ({
    sessionUpdate: "tool_call_update",
    toolCallId: id,
    name: "Bash",
    title: command,
    kind: "execute",
    status: "in_progress",
    rawInput: { command },
    ...extra,
  }),
  read: (id: string, filePath = "package.json", status = "in_progress") => ({
    sessionUpdate: "tool_call_update",
    toolCallId: id,
    name: "Read",
    title: `Read ${filePath}`,
    kind: "read",
    status,
    rawInput: { file_path: filePath },
  }),
  child: (
    sessionId: string,
    state?: string | Record<string, unknown>,
    extra?: Record<string, unknown>,
  ) => ({
    sessionUpdate: "subagent_update",
    sessionId,
    ...(typeof state === "string" ? { state: { state } } : state ? { state } : {}),
    ...extra,
  }),
  msg: (id: string, sender: string, recipient: string, text = id) => ({
    sessionUpdate: "session_message",
    messageId: id,
    senderSessionId: sender,
    recipientSessionId: recipient,
    content: [{ type: "text", text }],
  }),
  state: (state: string, extra?: Record<string, unknown>) => ({
    sessionUpdate: "state_update",
    state,
    ...extra,
  }),
  idle: (stopReason = "end_turn", extra?: Record<string, unknown>) => ({
    sessionUpdate: "state_update",
    state: "idle",
    stopReason,
    ...extra,
  }),
  info: (title: string, extra?: Record<string, unknown>) => ({
    sessionUpdate: "session_info_update",
    title,
    ...extra,
  }),
  usage: (
    used: number,
    size: number,
    cost?: { readonly amount: number; readonly currency: string },
  ) => ({
    sessionUpdate: "usage_update",
    used,
    size,
    ...(cost ? { cost } : {}),
  }),
  term: (terminalId: string, fields: Record<string, unknown>) => ({
    sessionUpdate: "terminal_update",
    terminalId,
    ...fields,
  }),
  termChunk: (terminalId: string, text: string) => ({
    sessionUpdate: "terminal_output_chunk",
    terminalId,
    data: Buffer.from(text).toString("base64"),
  }),
};

type TargetedUpdate = readonly [string, Record<string, unknown>];
type EmitItem = Record<string, unknown> | TargetedUpdate;
const isTargeted = (item: EmitItem): item is TargetedUpdate => Array.isArray(item);

const emit = (ctrl: FakeAcpRuntimeController, ...items: ReadonlyArray<EmitItem>) =>
  Effect.forEach(
    items,
    (item) =>
      isTargeted(item)
        ? ctrl.emitSessionUpdate(toSessionUpdate(item[1]), item[0])
        : ctrl.emitSessionUpdate(toSessionUpdate(item)),
    { discard: true },
  );

const emitPrompt =
  (...items: ReadonlyArray<EmitItem>) =>
  (_p: unknown, _o: unknown, ctrl: FakeAcpRuntimeController) =>
    emit(ctrl, ...items).pipe(Effect.as(END_TURN));

const claudeAccept = (n: number): ReadonlyArray<EmitItem> => [
  u.user(`user-${n}`, "test prompt"),
  u.state("running"),
];

const claudeChild = (isAsync = true): ReadonlyArray<EmitItem> => [
  u.tool("agent-1", {
    name: "Agent",
    title: "Review",
    kind: "think",
    status: "in_progress",
    rawInput: {
      prompt: "Review the code",
      description: "Review",
      ...(isAsync ? { run_in_background: true } : {}),
    },
  }),
  u.child("child-1", "running"),
  ["child-1", u.msg("agent-1", ROOT, "child-1", "Review the code")],
  ...(isAsync
    ? [
        u.tool("agent-1", {
          status: "completed",
          _meta: { claudeCode: { toolResponse: { isAsync: true } } },
        }),
      ]
    : []),
];

interface OpenRegistryHarnessOptions {
  readonly settings?: string | Record<string, unknown>;
  readonly environment?: NodeJS.ProcessEnv;
  readonly runtime?:
    | FakeAcpRuntimeOptions
    | ((index: number, input: FakeAcpRuntimeAttachment) => FakeAcpRuntimeOptions);
  readonly continuationEnabled?: boolean;
  readonly runtimeMode?: RuntimeMode;
  readonly modelSelection?: ModelSelection;
  readonly storedModel?: string;
  readonly storedOptions?: ReadonlyArray<{ readonly id: string; readonly value: string }>;
  readonly liveConfiguration?: AcpRegistryLiveConfiguration;
  readonly instanceId?: ProviderInstanceId;
  readonly threadId?: ThreadId;
  readonly cwd?: string;
  readonly ensureThread?: boolean;
}

const openRegistryHarness = Effect.fn("openRegistryHarness")(function* (
  options: OpenRegistryHarnessOptions = {},
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const cwd = options.cwd ?? (yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-acp-reg-" }));
  const instanceId = options.instanceId ?? ProviderInstanceId.make("acp-registry-test");
  const threadId = options.threadId ?? ThreadId.make("thread-acp-registry-test");
  const settings = yield* decodeRegistrySettings(
    options.settings === undefined
      ? { agentId: "claude-acp" }
      : typeof options.settings === "string"
        ? { agentId: options.settings }
        : options.settings,
  );

  const offers: Array<ProviderContinuationRequest> = [];
  const offered = yield* Queue.unbounded<void>();
  const continuationRequests = {
    offer: (request: ProviderContinuationRequest) =>
      Effect.sync(() => {
        offers.push(request);
      }).pipe(Effect.andThen(Queue.offer(offered, undefined)), Effect.asVoid),
  };

  let published: AcpRegistryLiveConfiguration | undefined;
  const coordinatorLayer = Layer.effect(
    AcpRegistryRuntimeCoordinator.AcpRegistryRuntimeCoordinator,
    Effect.gen(function* () {
      const base = yield* AcpRegistryRuntimeCoordinator.AcpRegistryRuntimeCoordinator;
      if (options.liveConfiguration !== undefined) {
        yield* base.publishLiveConfiguration(instanceId, options.liveConfiguration);
      }
      return AcpRegistryRuntimeCoordinator.AcpRegistryRuntimeCoordinator.of({
        ...base,
        publishLiveConfiguration: (targetId, config) =>
          base.publishLiveConfiguration(targetId, config).pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                published = config;
              }),
            ),
          ),
      });
    }),
  ).pipe(Layer.provide(AcpRegistryRuntimeCoordinator.layer));

  const controllers: Array<FakeAcpRuntimeController> = [];
  let retiredRuntimes = 0;
  let spawnCount = 0;

  const adapter = yield* makeAcpRegistryAdapter({
    instanceId,
    settings,
    environment: options.environment ?? {},
    ...(options.continuationEnabled === false ? {} : { continuationRequests }),
    makeRuntime: (runtimeInput) =>
      Effect.gen(function* () {
        const index = spawnCount++;
        const opts =
          typeof options.runtime === "function"
            ? options.runtime(index, runtimeInput)
            : (options.runtime ?? {});
        const fake = yield* makeFakeAcpRuntime({
          sessionId: ROOT,
          initializeResult: CLAUDE_V2_INIT,
          ...opts,
        });
        controllers.push(fake.controller);
        yield* Effect.addFinalizer(() =>
          fake.controller.close().pipe(
            Effect.andThen(
              Effect.sync(() => {
                retiredRuntimes += 1;
              }),
            ),
          ),
        );
        return fake.attach(runtimeInput);
      }),
  }).pipe(Effect.provide(coordinatorLayer));

  const modelSelection: ModelSelection = options.modelSelection ?? {
    instanceId,
    model: options.storedModel ?? "default",
    ...(options.storedOptions === undefined ? {} : { options: options.storedOptions }),
  };

  const harness = yield* AdapterHarness.open(adapter, {
    threadId,
    providerSessionId: ProviderSessionId.make("session-acp-registry-test"),
    modelSelection,
    runtimeMode: options.runtimeMode ?? "approval-required",
    cwd,
  });
  const thread = options.ensureThread === false ? undefined : yield* harness.ensureThread();

  const awaitMarker = (title: string, target?: FakeAcpRuntimeController) =>
    emit(target ?? controllers.at(-1)!, u.info(title)).pipe(
      Effect.andThen(
        harness.awaitEventOf(
          "provider_thread.updated",
          (e) => e.providerThread.nativeMetadata?.title === title,
          `marker ${title}`,
        ),
      ),
    );

  return {
    adapter,
    harness,
    thread: thread!,
    cwd,
    instanceId,
    threadId,
    modelSelection,
    controller: () => controllers.at(-1)!,
    spawnCount: () => spawnCount,
    retiredRuntimes: () => retiredRuntimes,
    offers,
    offered,
    latestPublished: () => published,
    awaitMarker,
    continuation: { createdBy: "agent" as const, creationSource: "provider" as const },
  };
});

// Coder: the agent-specific cases (agy, Hermes, Copilot, Claude, Devin) and the MCP transport case are
// not carried: Kilo Code is the only ACP agent, and T3 tools reach it over the file bridge.
describe("AcpRegistryAdapter", () => {
  it("is registered as the Kilo Code driver with schema defaults", () => {
    assert.isTrue(BUILT_IN_DRIVERS.some((driver) => driver.driverKind === ACP_REGISTRY_PROVIDER));
    assert.equal(AcpRegistryDriver.driverKind, ACP_REGISTRY_PROVIDER);
    assert.deepEqual(AcpRegistryDriver.defaultConfig(), {
      commandArgs: ["acp"],
      enabled: false,
      commandPath: "kilo",
      customModels: [],
    });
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
      const adapter = yield* makeAcpRegistryAdapter({
        instanceId,
        settings: yield* decodeRegistrySettings({}),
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
      }).pipe(Effect.provide(layerInjectedCatalog));
      yield* adapter.openSession({
        threadId: ThreadId.make("thread-acp-registry-capabilities"),
        providerSessionId: ProviderSessionId.make("provider-session-capabilities"),
        modelSelection: { instanceId, model: "default" },
        runtimePolicy: ProviderAdapter.ProviderAdapterRuntimePolicy.make({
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
        makeAcpRegistryAdapter({
          instanceId,
          settings: yield* decodeRegistrySettings({}),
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
      const runtimePolicy = ProviderAdapter.ProviderAdapterRuntimePolicy.make({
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
      const settings = yield* decodeRegistrySettings({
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
      const adapter = yield* makeAcpRegistryAdapter({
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
      const runtimePolicy = ProviderAdapter.ProviderAdapterRuntimePolicy.make({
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
      const adapter = yield* makeAcpRegistryAdapter({
        instanceId,
        settings: yield* decodeRegistrySettings({
          commandPath: process.execPath,
          commandArgs: [mockAgentPath],
        }),
        environment: { T3_ACP_SESSION_LIFECYCLE: "1", T3_ACP_REQUIRE_AUTH: "1" },
      }).pipe(Effect.provideService(AcpRegistrySupport.AcpRegistryCatalog, resolver));
      const runtimePolicy = ProviderAdapter.ProviderAdapterRuntimePolicy.make({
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
      const adapter = yield* makeAcpRegistryAdapter({
        instanceId,
        settings: yield* decodeRegistrySettings({}),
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
      }).pipe(Effect.provide(layerInjectedCatalog));
      const runtimePolicy = ProviderAdapter.ProviderAdapterRuntimePolicy.make({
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

  describe("the agent's own pickers", () => {
    const modelOpt = (
      id: string,
      currentValue: string,
      grouped = false,
      values: ReadonlyArray<string> = [grouped ? "default" : "auto"],
    ): EffectAcpSchema.SessionConfigOption => ({
      id,
      name: "Model",
      category: "model",
      type: "select",
      currentValue,
      options: grouped
        ? [
            {
              groupId: "models",
              name: "Models",
              options: values.map((v) => ({ value: v, name: v })),
            },
          ]
        : values.map((v) => ({ value: v, name: v })),
    });

    const openPicks = Effect.fn("openPicks")(function* (input: {
      readonly agentId?: string;
      readonly customModels?: ReadonlyArray<string>;
      readonly runtime?: FakeAcpRuntimeOptions;
      readonly storedModel?: string;
      readonly storedModePick?: string;
      readonly storedOptions?: ReadonlyArray<{ readonly id: string; readonly value: string }>;
      readonly liveConfiguration?: AcpRegistryLiveConfiguration;
      readonly turnModels?: ReadonlyArray<string>;
      readonly rejectedModel?: string;
    }) {
      const configurations: Array<AcpRegistryLiveConfiguration | undefined> = [];
      let controller: FakeAcpRuntimeController | undefined;
      let modelChanges: ReadonlyArray<unknown> = [];
      yield* Effect.gen(function* () {
        const reg = yield* openRegistryHarness({
          settings: {
            agentId: input.agentId ?? "fixture-agent",
            authMethodId: "test",
            customModels: input.customModels ?? [],
          },
          storedModel: input.storedModel ?? "default",
          ...(input.storedOptions !== undefined
            ? { storedOptions: input.storedOptions }
            : input.storedModePick !== undefined
              ? { storedOptions: [{ id: ACP_SESSION_MODE_OPTION_ID, value: input.storedModePick }] }
              : {}),
          ...(input.liveConfiguration === undefined
            ? {}
            : { liveConfiguration: input.liveConfiguration }),
          runtime: {
            sessionId: "agent-session",
            initializeResult: defaultAcpInitializeResult({
              protocolVersion: 1,
              agentCapabilities: { loadSession: false },
              authMethods: [{ id: "test", name: "Test" }],
            }),
            onPrompt: () => Effect.succeed(END_TURN),
            ...input.runtime,
          },
          ensureThread: input.turnModels !== undefined,
        });
        controller = reg.controller();
        configurations.push(reg.latestPublished());
        if (input.turnModels === undefined) return;
        let current = reg.modelSelection;
        for (const model of input.turnModels) {
          const target: ModelSelection = { instanceId: reg.instanceId, model };
          const plan = yield* reg.adapter.planSelectionTransition({
            current,
            target,
            sessionCapabilities: reg.harness.capabilities,
          });
          assert.equal(plan.type, "apply_on_next_turn");
          const { terminal } = yield* reg.thread.turn("test prompt", { modelSelection: target });
          assert.equal(terminal.status, "completed", terminal.failure?.message);
          configurations.push(reg.latestPublished());
          current = target;
        }
        modelChanges = reg.harness
          .eventsOf("thread_model_selection.updated")
          .flatMap((e) => (e.modelChange === undefined ? [] : [e.modelChange]));
      }).pipe(
        Effect.match({
          onFailure: (error) => {
            assert.isDefined(input.rejectedModel, `unexpected failure: ${String(error)}`);
            assert.equal(
              makeProviderFailure({ cause: error }).message,
              `The agent did not accept the model "${input.rejectedModel}". Choose another model for this provider, then retry.`,
            );
          },
          onSuccess: () => assert.isUndefined(input.rejectedModel),
        }),
        Effect.scoped,
      );
      return { configurations, controller: controller!, modelChanges };
    });

    it.effect.each([
      {
        label: "session/set_mode",
        runtime: {
          modes: {
            currentModeId: "default",
            availableModes: ["default", "autoEdit"].map((id) => ({ id, name: id })),
          },
        },
        pick: "autoEdit",
        assertWrites: (c: FakeAcpRuntimeController) =>
          assert.deepEqual(c.modeWrites(), ["autoEdit"]),
      },
      {
        label: "a mode config option under its own id",
        runtime: { configOptions: [selectOpt("permission-mode", "mode", "ask", ["ask", "auto"])] },
        pick: "auto",
        assertWrites: (c: FakeAcpRuntimeController) =>
          assert.deepEqual(c.configWrites(), [{ configId: "permission-mode", value: "auto" }]),
      },
    ])("switches modes via $label", ({ runtime, pick, assertWrites }) =>
      openPicks({ runtime, storedModePick: pick }).pipe(
        Effect.tap(({ controller }) => Effect.sync(() => assertWrites(controller))),
        Effect.provide(layerTest),
      ),
    );

    // Cline 3.0.76: model catalog follows the provider option.
    it.effect("applies the selected provider before checking the model it offers", () =>
      Effect.gen(function* () {
        const provOpt = (v: string) =>
          selectOpt("provider", "_provider", v, ["cline", "cline-pass"]);
        const passModel = "cline-pass/deepseek-v4.1-flash-1017";
        const freeModel = "cline-free/nemotron-3.5-super-vl";
        const passCatalog = [passModel, freeModel];
        const { controller } = yield* openPicks({
          runtime: {
            configOptions: [provOpt("cline"), selectOpt("model", "model", freeModel, [freeModel])],
            onSetConfigOption: (configId, value) =>
              Effect.succeed({
                configOptions:
                  configId === "provider"
                    ? [provOpt(String(value)), selectOpt("model", "model", freeModel, passCatalog)]
                    : [
                        provOpt("cline-pass"),
                        selectOpt("model", "model", String(value), passCatalog),
                      ],
              }),
          },
          storedModel: passModel,
          storedOptions: [{ id: "provider", value: "cline-pass" }],
        });
        assert.deepEqual(controller.configWrites(), [
          { configId: "provider", value: "cline-pass" },
          { configId: "model", value: passModel },
        ]);
      }).pipe(Effect.provide(layerTest)),
    );

    it.effect(
      "discovers session models and switches through live model configuration changes",
      () =>
        Effect.gen(function* () {
          const flat = (v: string) => modelOpt("live-model", v);
          const grouped = (v: string) => modelOpt("replacement-model", v, true);
          let turn = 0;
          const { configurations, controller } = yield* openPicks({
            runtime: {
              models: {
                currentModelId: "hermes",
                availableModels: ["hermes", "auto", "default"].map((modelId) => ({
                  modelId,
                  name: modelId,
                })),
              },
              onSetConfigOption: (id, value) =>
                Effect.succeed({
                  configOptions: [
                    id === "live-model" ? flat(String(value)) : grouped(String(value)),
                  ],
                }),
              onPrompt: Effect.fn("pickers.onPrompt")(function* (_p, _o, ctrl) {
                const updates: Record<
                  number,
                  ReadonlyArray<EffectAcpSchema.SessionConfigOption>
                > = {
                  5: [flat("hermes")],
                  7: [grouped("auto")],
                  9: [],
                };
                const next = updates[++turn];
                if (next)
                  yield* ctrl.emitSessionUpdate({
                    sessionUpdate: "config_option_update",
                    configOptions: next,
                  });
                return END_TURN;
              }),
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
          });
          assert.deepEqual(controller.modelWrites(), [
            "default",
            "hermes",
            "custom-model",
            "auto",
            "default",
            "hermes",
            "hermes",
          ]);
          assert.deepEqual(controller.configWrites(), [
            { configId: "live-model", value: "custom-model" },
            { configId: "live-model", value: "auto" },
            { configId: "replacement-model", value: "custom-model" },
            { configId: "replacement-model", value: "default" },
          ]);
          assert.deepEqual(
            configurations.map((c) => [c?.models.map((m) => m.id), c?.currentModelId]),
            [
              [["hermes", "auto", "default"], "default"],
              [[], "hermes"],
              [[], null],
              [[], "auto"],
              [[], "default"],
              [["auto"], null],
              [[], null],
              [["default"], null],
              [[], null],
              [["hermes", "auto", "default"], "default"],
              [[], "hermes"],
            ],
          );
        }).pipe(Effect.provide(layerTest)),
    );

    it.effect.each(["config", "legacy"] as const)(
      "keeps the current model when a %s catalog omits it",
      (catalog) =>
        Effect.gen(function* () {
          const model = "current";
          const { controller } = yield* openPicks({
            storedModel: model,
            turnModels: [model, model],
            runtime:
              catalog === "legacy"
                ? { models: { currentModelId: model, availableModels: [] } }
                : {
                    configOptions: [modelOpt("model", model, false, [model])],
                    onPrompt: (_p, _o, ctrl) =>
                      ctrl
                        .emitSessionUpdate({
                          sessionUpdate: "config_option_update",
                          configOptions: [modelOpt("model", model, false, [])],
                        })
                        .pipe(Effect.as(END_TURN)),
                  },
          });
          assert.lengthOf(controller.prompts(), 2);
          assert.isEmpty([...controller.configWrites(), ...controller.modelWrites()]);
        }).pipe(Effect.provide(layerTest)),
    );

    it.effect.each(["initial", "changed"] as const)(
      "checks %s against the last picker model after the agent withdraws the picker",
      (next) =>
        Effect.gen(function* () {
          const { controller } = yield* openPicks({
            storedModel: "initial",
            turnModels: ["initial", next],
            ...(next === "initial" ? { rejectedModel: next } : {}),
            runtime: {
              models: { currentModelId: "initial", availableModels: [] },
              onPrompt: Effect.fn("pickers.onPrompt")(function* (_p, _o, ctrl) {
                for (const configOptions of [[modelOpt("model", "changed")], []]) {
                  yield* ctrl.emitSessionUpdate({
                    sessionUpdate: "config_option_update",
                    configOptions,
                  });
                }
                return END_TURN;
              }),
            },
          });
          assert.lengthOf(controller.prompts(), next === "initial" ? 1 : 2);
        }).pipe(Effect.provide(layerTest)),
    );

    it.effect.each(["config", "legacy", "updated-config"] as const)(
      "rejects an unavailable explicit model in a %s catalog before inference",
      (catalog) => {
        const duringTurn = catalog === "updated-config";
        const model = duringTurn ? "hermes" : "missing";
        return openPicks({
          runtime: {
            ...(catalog === "legacy"
              ? {
                  models: {
                    currentModelId: "other",
                    availableModels: [{ modelId: "other", name: "Other" }],
                  },
                }
              : { configOptions: [modelOpt("model", "hermes", false, ["hermes"])] }),
            ...(duringTurn
              ? {
                  onPrompt: (_p, _o, ctrl) =>
                    ctrl
                      .emitSessionUpdate({
                        sessionUpdate: "config_option_update",
                        configOptions: [modelOpt("model", "other", false, ["other"])],
                      })
                      .pipe(Effect.as(END_TURN)),
                }
              : {}),
          },
          storedModel: model,
          ...(duringTurn ? { turnModels: [model, model] } : {}),
          rejectedModel: model,
        }).pipe(Effect.provide(layerTest));
      },
    );

    // regression: #19519 models come from session model state, not a hardcoded list
    it.effect("keeps unadvertised default and auto selections agent-controlled", () =>
      Effect.gen(function* () {
        let turn = 0;
        const { configurations, controller, modelChanges } = yield* openPicks({
          runtime: {
            models: {
              currentModelId: "hermes",
              availableModels: ["hermes", "other"].map((modelId) => ({ modelId, name: modelId })),
            },
            onPrompt: Effect.fn("unadvertised.onPrompt")(function* (_p, _o, ctrl) {
              if (++turn === 3)
                yield* ctrl.emitSessionUpdate({
                  sessionUpdate: "config_option_update",
                  configOptions: [modelOpt("live-model", "other", false, ["other"])],
                });
              else if (turn === 6)
                yield* ctrl.emitSessionUpdate({
                  sessionUpdate: "config_option_update",
                  configOptions: [modelOpt("replacement-model", "other", true, ["other"])],
                });
              return END_TURN;
            }),
          },
          storedModel: "default",
          turnModels: ["auto", "default", "other", "default", "auto", "default", "auto"],
        });
        assert.deepEqual(controller.modelWrites(), ["other"]);
        assert.deepEqual(controller.configWrites(), []);
        assert.deepEqual(
          configurations.map((c) => c?.currentModelId),
          ["hermes", "hermes", "hermes", "other", "other", "other", "other", "other"],
        );
        assert.deepEqual(modelChanges, []);
      }).pipe(Effect.provide(layerTest)),
    );
  });

  // regression: #52414 standard v2 subagent sessions render whatever the executable is named
  it.effect.each([
    { frames: "Claude's Agent tool plus v2 subagent frames", withAgentTool: true },
    { frames: "only v2 subagent frames", withAgentTool: false },
  ])("shows a subagent a local v2 agent announces with $frames", ({ withAgentTool }) =>
    Effect.gen(function* () {
      const reg = yield* openRegistryHarness({
        settings: { source: "local", commandPath: "/opt/bin/qoder-acp" },
        runtime: {
          onPrompt: emitPrompt(
            ...claudeAccept(1),
            ...(withAgentTool ? [claudeChild()[0]!] : []),
            u.child("child-1", "running", { title: "Review", description: "general-purpose" }),
            ["child-1", u.msg("agent-1", ROOT, "child-1", "Review the code")],
            u.child("child-1", { state: "idle", stopReason: "end_turn" }),
            ...(withAgentTool ? [u.tool("agent-1", { status: "completed" })] : []),
            u.idle(),
          ),
        },
      });
      yield* reg.thread.turn("test prompt");
      assert.equal(reg.harness.subagents().at(-1)?.status, "completed");
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("keeps a v2 child announced without a state in one subagent with its tools", () =>
    Effect.gen(function* () {
      const reg = yield* openRegistryHarness({
        settings: { source: "local", commandPath: "/opt/bin/qoder-acp" },
        runtime: {
          onPrompt: emitPrompt(
            ...claudeAccept(1),
            u.child("child-1", undefined, { title: "Review" }),
            u.child("child-2", undefined, { title: "Never starts" }),
            u.msg("outgoing-1", ROOT, "child-1", "Review the code"),
            ["child-1", u.msg("delegate-1", ROOT, "child-1", "Review the code")],
            ["child-1", u.read("read-1")],
            ["child-1", u.tool("read-1", { status: "completed" })],
            u.child("child-1", { state: "idle", stopReason: "end_turn" }),
            u.idle(),
          ),
        },
      });
      yield* reg.thread.turn("test prompt");
      const subagents = reg.harness.subagents();
      assert.lengthOf(subagents, 1);
      assert.equal(subagents[0]?.status, "completed");
      assert.equal(subagents[0]?.title, "Review");
      const tool = reg.harness
        .turnItems()
        .find((i) => i.type === "dynamic_tool" && i.nativeItemRef?.nativeId?.endsWith("read-1"));
      assert.equal(tool?.threadId, subagents[0]?.childThreadId);
      assert.isFalse(yield* reg.harness.session.hasPendingBackgroundWork!);
    }).pipe(Effect.provide(layerTest)),
  );

  // regression: #68776 a child announced while the parent is idle stayed hidden until the next prompt
  it.effect("shows a v2 child announced after a failed turn without failing its continuation", () =>
    Effect.gen(function* () {
      const reg = yield* openRegistryHarness({
        settings: { source: "local", commandPath: "/opt/bin/qoder-acp" },
        runtime: {
          onPrompt: emitPrompt(
            ...claudeAccept(1),
            u.child("build", "running", { title: "Build" }),
            ["build", u.msg("build-work", ROOT, "build")],
            u.idle("error", {
              error: { message: "Earlier turn failed" },
              background: [{ type: "session", sessionId: "build" }],
            }),
          ),
        },
      });
      assert.equal((yield* reg.thread.turn("test prompt")).terminal.status, "failed");
      yield* emit(
        reg.controller(),
        u.child("late", "running", { title: "Late" }),
        ["late", u.msg("late-work", ROOT, "late")],
        ["late", u.read("read-late")],
      );
      yield* Queue.take(reg.offered);
      const { terminal } = yield* reg.thread.turn("test prompt", reg.continuation);
      assert.equal(terminal.status, "completed");
      const late = reg.harness.subagents().find((s) => s.title === "Late");
      assert.equal(late?.status, "running");
      const awaitLateTool = (status: "running" | "completed") =>
        reg.harness.awaitEventOf(
          "turn_item.updated",
          ({ turnItem }) =>
            turnItem.type === "dynamic_tool" &&
            turnItem.threadId === late?.childThreadId &&
            turnItem.status === status,
        );
      yield* awaitLateTool("running");
      yield* emit(reg.controller(), ["late", u.tool("read-late", { status: "completed" })]);
      yield* awaitLateTool("completed");
    }).pipe(Effect.provide(layerTest)),
  );

  // regression: #52414 claude-agent-acp 0.116 publishes each session_message on both sessions
  it.effect("completes a v2 subagent whose reply is also published on the parent session", () =>
    Effect.gen(function* () {
      const reg = yield* openRegistryHarness({
        settings: { source: "local", commandPath: "/opt/bin/qoder-acp" },
        runtime: {
          onPrompt: emitPrompt(
            ...claudeAccept(1),
            u.child("child-1", "running", {
              title: "Read package name",
              description: "general-purpose",
            }),
            ["child-1", u.state("running")],
            u.msg("delegate", ROOT, "child-1"),
            ["child-1", u.msg("delegate", ROOT, "child-1")],
            ["child-1", u.read("read-1", "package.json", "pending")],
            ["child-1", u.tool("read-1", { status: "completed" })],
            ["child-1", u.msg("reply", "child-1", ROOT)],
            u.msg("reply", "child-1", ROOT),
            u.child("child-1", "idle"),
            ["child-1", u.idle()],
            u.chunk("Done.", "root-reply"),
            u.idle(),
          ),
        },
      });
      yield* reg.thread.turn("test prompt");
      const subagents = reg.harness.subagents();
      assert.lengthOf(subagents, 1);
      assert.equal(subagents[0]?.status, "completed");
      assert.isFalse(yield* reg.harness.session.hasPendingBackgroundWork!);
      assert.isFalse(
        reg.harness
          .turnItems()
          .some(
            (i) =>
              i.type === "dynamic_tool" && i.toolName === "Unsupported ACP update: session_message",
          ),
      );
    }).pipe(Effect.provide(layerTest)),
  );

  // regression: #54448 ACP v2 lists background work in the state_update `background` snapshot
  it.effect("keeps a terminal the agent lists as background work pending after idle", () =>
    Effect.gen(function* () {
      const listed = [{ type: "terminal", terminalId: "term-1" }];
      const reg = yield* openRegistryHarness({
        settings: { source: "local", commandPath: "/opt/bin/local-acp" },
        runtime: {
          onPrompt: emitPrompt(
            ...claudeAccept(1),
            u.state("running", { background: [] }),
            u.bash("call-1", "sleep 60", {
              title: "Run sleep 60",
              rawInput: { command: "sleep 60", run_in_background: true },
            }),
            u.term("term-1", { command: "sleep 60" }),
            u.tool("call-1", {
              status: "completed",
              content: [{ type: "terminal", terminalId: "term-1" }],
            }),
            u.state("running", { background: listed }),
            u.chunk("Launched.", "reply-1"),
            u.idle("end_turn", { background: listed }),
          ),
        },
      });
      assert.equal((yield* reg.thread.turn("test prompt")).terminal.status, "completed");
      assert.isTrue(
        (reg.harness.eventsOf("provider_thread.updated").at(-1)?.providerThread
          .pendingBackgroundTasks?.length ?? 0) > 0,
      );
      assert.isTrue(yield* reg.harness.session.hasPendingBackgroundWork!);
      const stored = reg.thread.currentProviderThread();
      yield* emit(
        reg.controller(),
        u.term("term-1", { exitStatus: { exitCode: 0 } }),
        u.idle("end_turn", { background: [] }),
      );
      const cleared = yield* reg.harness.awaitEventOf(
        "provider_thread.updated",
        (e) => e.providerThread.pendingBackgroundTasks?.length === 0,
      );
      assert.isUndefined(cleared.sessionScoped);
      assert.equal(cleared.providerThread.status, "idle");
      assert.isFalse(yield* reg.harness.session.hasPendingBackgroundWork!);

      // The next run can start before the server has stored the roster without the terminal.
      const resumed = yield* reg.harness.session.resumeThread({ providerThread: stored });
      assert.deepEqual(resumed.pendingBackgroundTasks, []);
      const seen = new Set(reg.harness.events());
      yield* reg.thread.startTurn("next prompt", { providerThread: stored });
      const started = yield* reg.harness.awaitEventOf(
        "provider_thread.updated",
        (e) => !seen.has(e),
      );
      assert.deepEqual(started.providerThread.pendingBackgroundTasks, []);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("lists nothing after a Stop restarts the agent, whatever the server still lists", () =>
    Effect.gen(function* () {
      const reg = yield* openRegistryHarness({
        settings: { source: "local", commandPath: "/opt/bin/local-acp" },
        runtime: {
          onPrompt: emitPrompt(
            ...claudeAccept(1),
            u.term("term-1", { command: "sleep 60" }),
            u.idle("end_turn", { background: [{ type: "terminal", terminalId: "term-1" }] }),
          ),
        },
      });
      const listed = [{ taskId: "ended", kind: "command" as const }];
      const { turn } = yield* reg.thread.turn("test prompt", {
        providerThread: { ...reg.thread.currentProviderThread(), pendingBackgroundTasks: listed },
      });
      const [started] = reg.harness.eventsOf("provider_thread.updated");
      assert.deepEqual(started?.providerThread.pendingBackgroundTasks, []);

      const stored = reg.thread.currentProviderThread();
      assert.lengthOf(stored.pendingBackgroundTasks ?? [], 1);
      yield* turn.interrupt({ requestRuntimeRestart: true });
      const resumed = yield* reg.harness.session.resumeThread({ providerThread: stored });
      assert.deepEqual(resumed.pendingBackgroundTasks, []);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("clears a listed terminal the agent drops right after the turn ends", () =>
    Effect.gen(function* () {
      const reg = yield* openRegistryHarness({
        settings: { source: "local", commandPath: "/opt/bin/local-acp" },
        runtime: {
          onPrompt: emitPrompt(
            ...claudeAccept(1),
            u.term("term-1", { command: "sleep 60" }),
            u.idle("end_turn", { background: [{ type: "terminal", terminalId: "term-1" }] }),
            u.idle("end_turn", { background: [] }),
          ),
        },
      });
      yield* reg.thread.startTurn("test prompt");
      yield* reg.harness.awaitEventOf(
        "provider_thread.updated",
        (e) => e.providerThread.pendingBackgroundTasks?.length === 0,
      );
      const [closing, terminal, cleared] = reg.harness
        .events()
        .filter((e) => e.type === "provider_thread.updated" || e.type === "turn.terminal")
        .slice(-3);
      assert.deepEqual(
        closing?.type === "provider_thread.updated"
          ? closing.providerThread.pendingBackgroundTasks
          : [],
        [{ taskId: "term-1", kind: "command", description: "sleep 60" }],
      );
      assert.equal(terminal?.type, "turn.terminal");
      assert.equal(cleared?.type, "provider_thread.updated");
      if (cleared?.type === "provider_thread.updated") {
        assert.isUndefined(cleared.sessionScoped);
        assert.equal(cleared.providerThread.status, "idle");
      }
      assert.isFalse(yield* reg.harness.session.hasPendingBackgroundWork!);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("does not take a nested child's reply on its parent as new work for the parent", () =>
    Effect.gen(function* () {
      const reg = yield* openRegistryHarness({
        settings: { source: "local", commandPath: "/opt/bin/qoder-acp" },
        runtime: {
          onPrompt: emitPrompt(
            ...claudeAccept(1),
            u.child("parent", "running", { title: "Plan" }),
            ["parent", u.msg("plan-work", ROOT, "parent")],
            ["parent", u.child("nested", "running")],
            ["nested", u.msg("nested-work", "parent", "nested")],
            ["parent", u.msg("nested-reply", "nested", "parent")],
            ["parent", u.child("nested", "idle")],
            u.child("parent", "idle"),
            u.idle(),
          ),
        },
      });
      yield* reg.thread.turn("test prompt");
      assert.equal(reg.harness.subagents().at(-1)?.status, "completed");
      assert.isFalse(
        reg.harness.eventsOf("message.updated").some((e) => e.message.text === "nested-reply"),
      );
    }).pipe(Effect.provide(layerTest)),
  );

  // regression: #66169 a follow-up to an agent that stayed busy kept the turn running until Stop
  it.effect("ends a turn whose agent keeps rejecting its prompt as busy", () =>
    Effect.gen(function* () {
      let promptCalls = 0;
      const rejected = yield* Deferred.make<void>();
      const reg = yield* openRegistryHarness({
        settings: { source: "local", commandPath: "/opt/bin/omp", commandArgs: ["acp"] },
        runtime: {
          initializeResult: defaultAcpInitializeResult({ protocolVersion: 1 }),
          onPrompt: () =>
            ++promptCalls === 1
              ? Effect.succeed(END_TURN)
              : Deferred.succeed(rejected, undefined).pipe(
                  Effect.andThen(
                    Effect.fail(
                      acpRequestError({
                        code: -32603,
                        message:
                          "Agent is already processing. Use steer() or followUp() to queue messages, or wait for completion.",
                      }),
                    ),
                  ),
                ),
        },
      });
      assert.equal((yield* reg.thread.turn("turn 1")).terminal.status, "completed");
      const t2 = yield* reg.thread.startTurn("turn 2");
      yield* Deferred.await(rejected);
      const ended = yield* t2.awaitTerminal().pipe(Effect.forkScoped);
      yield* TestClock.adjust("1 hour");
      assert.isDefined(
        ended.pollUnsafe(),
        `still running after ${promptCalls - 1} busy rejections`,
      );
      assert.equal((yield* Fiber.join(ended)).status, "failed");
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("delivers a follow-up to an agent that stays busy but keeps reporting output", () =>
    Effect.gen(function* () {
      let promptCalls = 0;
      let busy = true;
      const rejected = yield* Deferred.make<void>();
      const reg = yield* openRegistryHarness({
        settings: { source: "local", commandPath: "/opt/bin/omp", commandArgs: ["acp"] },
        runtime: {
          initializeResult: defaultAcpInitializeResult({ protocolVersion: 1 }),
          onPrompt: () =>
            ++promptCalls === 1 || !busy
              ? Effect.succeed(END_TURN)
              : Deferred.succeed(rejected, undefined).pipe(
                  Effect.andThen(
                    Effect.fail(
                      acpRequestError({ code: -32603, message: "Agent is already processing." }),
                    ),
                  ),
                ),
        },
      });
      assert.equal((yield* reg.thread.turn("turn 1")).terminal.status, "completed");
      const t2 = yield* reg.thread.startTurn("turn 2");
      yield* Deferred.await(rejected);
      yield* TestClock.adjust("10 minutes");
      yield* emit(reg.controller(), u.chunk("Still working."));
      yield* TestClock.adjust("10 minutes");
      busy = false;
      yield* TestClock.adjust("1 second");
      assert.equal((yield* t2.awaitTerminal()).status, "completed");
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("keeps the reset time when an ACP agent rejects a prompt for exceeding quota", () =>
    Effect.gen(function* () {
      const reg = yield* openRegistryHarness({
        settings: "test-agent",
        runtime: {
          initializeResult: defaultAcpInitializeResult({ protocolVersion: 1 }),
          onPrompt: () =>
            Effect.fail(
              acpRequestError({
                code: -32003,
                message: "Weekly limit reached",
                data: { resetsAt: "2026-10-09T09:00:00Z" },
              }),
            ),
        },
      });
      const { terminal } = yield* reg.thread.turn("test prompt");
      assert.equal(terminal.status, "failed");
      assert.deepEqual(terminal.failure, {
        class: "usage_limit",
        code: "-32003",
        message: "Weekly limit reached",
        retryable: null,
        resetAt: "2026-10-09T09:00:00.000Z",
      });
    }).pipe(Effect.provide(layerTest)),
  );

  // regression: #43335 optional skip. Coder: the OMP and Droid form rows are not carried.
  describe("registry elicitation forms", () => {
    type FormSchema = Extract<
      EffectAcpSchema.CreateElicitationRequest,
      { readonly mode: "form" }
    >["requestedSchema"];
    const qOpt = (label: string, value = label, description = label) => ({
      label,
      value,
      description,
    });
    it.effect.each([
      {
        scenario: "Devin allowOther choice accepts a typed answer",
        settings: {},
        meta: { "cognition.ai/allowOther": true },
        schema: {
          type: "object",
          properties: {
            q0: {
              type: "string",
              title: "Fruit",
              description: "Which fruit?",
              oneOf: [
                { const: "Apple", title: "Apple" },
                { const: "Banana", title: "Banana" },
              ],
            },
          },
          required: ["q0"],
        },
        questions: [
          {
            id: "q0",
            header: "Fruit",
            question: "Which fruit?",
            options: [qOpt("Apple"), qOpt("Banana")],
          },
        ],
        answers: { q0: "Mango" } as ProviderUserInputAnswers,
        expected: { action: "accept", content: { q0: "Mango" } },
      },
      {
        scenario: "reopening a runtime allocates fresh question item and node ids",
        settings: {},
        reopenRuntime: true,
        schema: { type: "object", properties: { name: { type: "string" } } },
        questions: [
          {
            id: "name",
            header: "Question 1",
            question: "Your answer?",
            options: [],
            required: false,
          },
        ],
        answers: { name: "Ada" } as ProviderUserInputAnswers,
        expected: { action: "accept", content: { name: "Ada" } },
      },
    ])("handles $scenario", (fixture) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;

        const dir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-reg-elicit-" });
        const runOnce = (ordinal: number) =>
          Effect.gen(function* () {
            let reply: unknown;
            const reg = yield* openRegistryHarness({
              settings: fixture.settings,
              continuationEnabled: false,
              cwd: dir,
              runtime: {
                sessionId: "elicit-session",
                initializeResult: defaultAcpInitializeResult({
                  protocolVersion: 1,
                  agentCapabilities: {},
                }),
                onPrompt: Effect.fn("elicit.onPrompt")(function* (_p, _o, ctrl) {
                  reply = yield* ctrl.requestElicitation({
                    mode: "form",
                    sessionId: "elicit-session",
                    message: "Your answer?",
                    requestedSchema: fixture.schema as FormSchema,
                    ...("meta" in fixture ? { _meta: fixture.meta } : {}),
                  });
                  return END_TURN;
                }),
              },
            });
            const turn = yield* reg.thread.startTurn("test prompt", {
              runOrdinal: ordinal,
              providerTurnOrdinal: ordinal,
            });
            const itemEvent = yield* reg.harness.awaitEventOf(
              "turn_item.updated",
              (e) => e.turnItem.type === "user_input_request",
            );
            if (itemEvent.turnItem.type !== "user_input_request") return yield* Effect.die("bad");
            assert.deepEqual(itemEvent.turnItem.questions, fixture.questions);
            yield* turn.respond({
              requestId: itemEvent.turnItem.requestId,
              answers: fixture.answers,
            });
            assert.equal((yield* turn.awaitTerminal()).status, "completed");
            assert.deepEqual(reply, fixture.expected);
            return {
              nativeSessionId: reg.thread.currentProviderThread().nativeThreadRef?.nativeId,
              itemId: itemEvent.turnItem.id,
              nodeId: itemEvent.turnItem.nodeId,
            };
          }).pipe(Effect.scoped);

        const first = yield* runOnce(1);
        if ("reopenRuntime" in fixture && fixture.reopenRuntime) {
          const reopened = yield* runOnce(2);
          assert.deepEqual(
            [first.nativeSessionId, reopened.nativeSessionId],
            ["elicit-session", "elicit-session"],
          );
          assert.notEqual(reopened.itemId, first.itemId);
          assert.notEqual(reopened.nodeId, first.nodeId);
        }
      }).pipe(Effect.provide(layerTest)),
    );
  });

  it.effect(
    "records per-turn PromptResponse.usage for any local ACP agent without an allowlist",
    () =>
      Effect.gen(function* () {
        let promptOrdinal = 0;
        const responses = [
          {
            ...END_TURN,
            usage: {
              inputTokens: 1_200,
              outputTokens: 80,
              totalTokens: 1_280,
              cachedReadTokens: 1_000,
              cachedWriteTokens: 50,
              thoughtTokens: 20,
            },
          },
          END_TURN,
        ];
        const reg = yield* openRegistryHarness({
          settings: {
            source: "local",
            commandPath: "custom-acp-agent",
            commandArgs: ["--acp"],
          },
          continuationEnabled: false,
          runtime: {
            initializeResult: defaultAcpInitializeResult({
              protocolVersion: 1,
              agentInfo: { name: "custom-acp-agent", version: "1.0.0" },
              agentCapabilities: {},
            }),
            onPrompt: () => {
              const response = responses[promptOrdinal++];
              return response === undefined
                ? Effect.die("Unexpected prompt")
                : Effect.succeed(response);
            },
          },
        });
        const turnUsage = Effect.fn("turnUsage")(function* (text: string) {
          const { turn } = yield* reg.thread.turn(text);
          const id = yield* turn.providerTurnId;
          return (
            reg.harness
              .eventsOf("provider_turn.updated")
              .find((e) => e.providerTurn.id === id && e.providerTurn.status === "completed")
              ?.providerTurn.turnTokenUsage ?? null
          );
        });

        assert.deepEqual(yield* turnUsage("turn with usage"), {
          usageScope: "main_agent",
          usageStatus: "complete",
          hasSubagents: false,
          inputTokens: 1_200,
          outputTokens: 80,
          cachedInputTokens: 1_000,
          cacheCreationTokens: 50,
          reasoningTokens: 20,
        });
        assert.deepEqual(yield* turnUsage("turn without usage"), {
          usageScope: "main_agent",
          usageStatus: "unavailable",
          hasSubagents: false,
        });
      }).pipe(Effect.provide(layerTest)),
  );

  it.effect(
    "records ACP v2 state_update idle usage once regardless of prompt-response ordering",
    () =>
      Effect.gen(function* () {
        const firstUsage = {
          inputTokens: 900,
          outputTokens: 60,
          totalTokens: 960,
          cachedReadTokens: 700,
          cachedWriteTokens: 40,
          thoughtTokens: 15,
        };
        const secondUsage = {
          inputTokens: 500,
          outputTokens: 30,
          totalTokens: 530,
        };
        let promptOrdinal = 0;
        const secondPromptReturned = yield* Deferred.make<void>();
        const reg = yield* openRegistryHarness({
          settings: {
            source: "local",
            commandPath: "custom-acp-v2-agent",
            commandArgs: ["--acp"],
          },
          runtime: {
            initializeResult: CLAUDE_V2_INIT,
            onPrompt: (_p, _o, ctrl) => {
              const ordinal = ++promptOrdinal;
              if (ordinal === 1) {
                // Idle notification arrives before onPrompt resolves (and carries matching usage).
                return emit(
                  ctrl,
                  ...claudeAccept(1),
                  u.chunk("first reply"),
                  u.idle("end_turn", { usage: firstUsage }),
                ).pipe(Effect.as({ ...END_TURN, usage: firstUsage }));
              }
              if (ordinal === 2) {
                // onPrompt resolves with usage before the matching idle notification settles the turn.
                return emit(ctrl, ...claudeAccept(2), u.chunk("second reply")).pipe(
                  Effect.andThen(Deferred.succeed(secondPromptReturned, undefined)),
                  Effect.as({ ...END_TURN, usage: secondUsage }),
                );
              }
              return emit(
                ctrl,
                ...claudeAccept(3),
                u.chunk("third reply"),
                u.idle("end_turn"),
              ).pipe(Effect.as(END_TURN));
            },
          },
        });

        const readTurnUsage = (id: string | undefined) =>
          reg.harness
            .eventsOf("provider_turn.updated")
            .find((e) => e.providerTurn.id === id && e.providerTurn.status === "completed")
            ?.providerTurn.turnTokenUsage ?? null;

        const first = yield* reg.thread.turn("v2 idle before prompt return");
        assert.deepEqual(readTurnUsage(yield* first.turn.providerTurnId), {
          usageScope: "main_agent",
          usageStatus: "complete",
          hasSubagents: false,
          inputTokens: 900,
          outputTokens: 60,
          cachedInputTokens: 700,
          cacheCreationTokens: 40,
          reasoningTokens: 15,
        });

        const secondTurn = yield* reg.thread.startTurn("v2 prompt return before idle", {
          runOrdinal: 2,
          providerTurnOrdinal: 2,
        });
        yield* Deferred.await(secondPromptReturned);
        // Yield so followPrompt's Effect.tap runs before the idle notification arrives.
        yield* Effect.yieldNow;
        yield* emit(reg.controller(), u.idle("end_turn", { usage: secondUsage }));
        assert.equal((yield* secondTurn.awaitTerminal()).status, "completed");
        assert.deepEqual(readTurnUsage(yield* secondTurn.providerTurnId), {
          usageScope: "main_agent",
          usageStatus: "complete",
          hasSubagents: false,
          inputTokens: 500,
          outputTokens: 30,
        });

        const third = yield* reg.thread.turn("v2 idle without usage", {
          runOrdinal: 3,
          providerTurnOrdinal: 3,
        });
        assert.deepEqual(readTurnUsage(yield* third.turn.providerTurnId), {
          usageScope: "main_agent",
          usageStatus: "unavailable",
          hasSubagents: false,
        });

        yield* emit(
          reg.controller(),
          u.chunk("wake reply"),
          u.idle("end_turn", { usage: secondUsage }),
        );
        yield* Queue.take(reg.offered);
        const wake = yield* reg.thread.turn("v2 continuation", {
          ...reg.continuation,
          runOrdinal: 4,
          providerTurnOrdinal: 4,
        });
        assert.deepEqual(readTurnUsage(yield* wake.turn.providerTurnId), {
          usageScope: "main_agent",
          usageStatus: "complete",
          hasSubagents: false,
          inputTokens: 500,
          outputTokens: 30,
        });
      }).pipe(Effect.provide(layerTest)),
  );
});
