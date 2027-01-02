// Coder: the helper's runtime layer. It composes the layers `server.ts` carries from upstream with
// the Coder provider, orchestration, startup, and RPC wiring that replace upstream's HTTP server.
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ModelManifest from "./provider/ModelManifest.ts";
import * as DocumentText from "./provider/DocumentText.ts";
import * as ProviderMaintenanceRunner from "./provider/providerMaintenanceRunner.ts";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as ThreadCommandExecutor from "./orchestration-v2/ThreadCommandExecutor.ts";
import * as StorageCleanup from "./storageCleanup.ts";
import * as DatabaseStorage from "./persistence/DatabaseStorage.ts";
import * as DelegatedTaskQuestionReactor from "./orchestration-v2/DelegatedTaskQuestionReactor.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as ProjectionMaintenance from "./orchestration-v2/ProjectionMaintenance.ts";
import * as EnvironmentTheme from "./environmentTheme.ts";
import * as PullRequestSyncReactor from "./orchestration-v2/PullRequestSyncReactor.ts";
import { DEFAULT_AUTOMATIC_GIT_FETCH_INTERVAL } from "@t3tools/contracts/settings";
import { isAgentMcpServerOff } from "@t3tools/shared/agentTools";
import * as Duration from "effect/Duration";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as CheckpointDiffQuery from "./checkpointing/CheckpointDiffQuery.ts";
import * as CoderEnvironment from "./coderEnvironment.ts";
import * as BackgroundPolicy from "./background/BackgroundPolicy.ts";
import * as SourceControlDiscovery from "./sourceControl/SourceControlDiscovery.ts";
import * as Keybindings from "./keybindings.ts";
import { layerConfig as SqlitePersistenceLayerLive } from "./persistence/Sqlite.ts";
import * as ManagedProjectFolders from "./project/ManagedProjectFolders.ts";
import * as ProjectEnrichmentService from "./project/ProjectEnrichmentService.ts";
import * as ProjectFaviconResolver from "./project/ProjectFaviconResolver.ts";
import * as T3ProjectFileLoader from "./project/T3ProjectFileLoader.ts";
import * as AgentScopeLive from "./process/agentScope.ts";
import * as ProcessLauncher from "./process/ProcessLauncher.ts";
import * as SpawnWorker from "./process/SpawnWorker.ts";
import * as ProviderInstanceRegistryHydration from "./provider/ProviderInstanceRegistryHydration.ts";
import * as ProviderInstallationGate from "./provider/ProviderInstallationGate.ts";
import * as AcpRegistrySessions from "./provider/AcpRegistrySessions.ts";
import * as AcpRegistryRuntimeCoordinator from "@t3tools/provider-acp-registry/server/AcpRegistryRuntimeCoordinator";
import * as ProviderRegistryLayer from "./provider/ProviderRegistry.ts";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import * as ProviderLatestVersions from "@t3tools/provider-core/server/ProviderLatestVersions";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ServerSettings from "./serverSettings.ts";
import * as ServerLifecycleEvents from "./serverLifecycleEvents.ts";
import * as ProjectAutoPull from "./vcs/projectAutoPull.ts";
import * as VcsAutomaticFetchInterval from "./vcs/VcsAutomaticFetchInterval.ts";
import * as WorkspacePaths from "./workspace/WorkspacePaths.ts";
import { ServerActivation } from "./serverActivation.ts";
import * as CoderRuntimeStartup from "./serverRuntimeStartup.ts";
import * as CoderWs from "./ws.ts";
import * as VcsProcess from "./vcs/VcsProcess.ts";
import * as AgentMcpServers from "./mcp/AgentMcpServers.ts";
import * as McpServerIcons from "./mcp/McpServerIcons.ts";
import * as McpSessionRegistry from "./mcp/McpSessionRegistry.ts";
import * as T3ToolBridge from "./mcp/bridge/T3ToolBridge.ts";
import * as T3ToolDispatch from "./mcp/bridge/T3ToolDispatch.ts";
import * as ProviderAdapterRegistry from "./orchestration-v2/ProviderAdapterRegistry.ts";
import * as Orchestrator from "./orchestration-v2/Orchestrator.ts";
import * as HostTimeZone from "./scheduling/HostTimeZone.ts";
import * as RuntimeLayer from "./orchestration-v2/runtimeLayer.ts";
import * as AgentPullRequestEnds from "./orchestration-v2/AgentPullRequestEnds.ts";
import * as PullRequestWatchReactor from "./orchestration-v2/PullRequestWatchReactor.ts";
import * as PullRequestReviewGuides from "./persistence/PullRequestReviewGuides.ts";
import * as PullRequestReviewGuideService from "./pullRequest/PullRequestReviewGuideService.ts";
import * as ProjectSettingsOverrideSweep from "./provider/ProjectSettingsOverrideSweep.ts";
import * as EffectWorker from "./orchestration-v2/EffectWorker.ts";
import * as LegacyV1ThreadImporter from "./orchestration-v2/legacy/LegacyV1ThreadImporter.ts";
import * as ProjectStore from "./orchestration-v2/ProjectStore.ts";
import * as ProjectionStoreV2 from "./orchestration-v2/ProjectionStore.ts";
import * as CoderHub from "./coderHub.ts";
import * as HandoffGit from "./peer/handoff/HandoffGit.ts";
import * as HandoffImport from "./peer/handoff/HandoffImport.ts";
import * as ThreadHandoff from "./peer/handoff/ThreadHandoff.ts";
import * as PeerForwarding from "./peer/PeerForwarding.ts";
import * as PeerLinks from "./peer/PeerLinks.ts";
import * as PeerMcpClient from "./peer/PeerMcpClient.ts";
import * as LaunchNotices from "./mcp/LaunchNotices.ts";
import * as RemoteDelegation from "./peer/RemoteDelegation.ts";
import * as ProviderRuntimeRecovery from "./orchestration-v2/ProviderRuntimeRecoveryService.ts";
import * as ProviderSessionManager from "./orchestration-v2/ProviderSessionManager.ts";
import * as RunFinalizationService from "./orchestration-v2/RunFinalizationService.ts";
import * as ThreadSearch from "./orchestration-v2/ThreadSearch.ts";
import * as PendingSettleScripts from "./orchestration-v2/PendingSettleScripts.ts";
import * as ThreadViewers from "./orchestration-v2/ThreadViewers.ts";
import * as WorkspacePreviewRevisions from "./assets/WorkspacePreviewRevisions.ts";
import * as MilestoneHub from "./milestones/MilestoneHub.ts";
import * as OrchestrationMilestones from "./milestones/OrchestrationMilestones.ts";
import * as WorkflowForge from "./workflows/WorkflowForge.ts";
import * as LayoutCommandApprovalWrites from "./workspace/LayoutCommandApprovalWrites.ts";
import {
  layerBackgroundCompactionWorker,
  layerCheckpointStore,
  layerGitWorkflow,
  layerIdleCompactionWorker,
  layerIssueService,
  layerPortScanner,
  layerPullRequestService,
  layerRepositoryIdentityResolver,
  layerServerSettings,
  layerSourceControlProviderRegistry,
  layerTaskFolders,
  layerTerminal,
  layerThreadIssueService,
  layerThreadPullRequestWorker,
  layerThreadSettlementWorker,
  layerVcs,
  layerWorkspaceEntries,
  layerWorkspaceFileSystem,
  layerWorkspaceFolders,
} from "./server.ts";

// Coder: no diagnostic provider event log files, so drivers get upstream's no-op loggers.
const CoderProviderEventLoggersLive = Layer.succeed(
  ProviderEventLoggers.ProviderEventLoggers,
  ProviderEventLoggers.NoOpProviderEventLoggers,
);

// Drivers read the bundled manifest through upstream's `ModelCatalog` port.
const CoderModelCatalogLive = ModelManifest.layerModelCatalog.pipe(
  Layer.provideMerge(ModelManifest.layerBundled),
);

const CoderProviderSupportLive = Layer.mergeAll(
  CoderProviderEventLoggersLive,
  CoderModelCatalogLive,
  ProviderLatestVersions.layer,
  McpProviderSessions.layer,
);

const CoderProviderInstancesLive = ProviderInstanceRegistryHydration.layer.pipe(
  Layer.provide(CoderProviderSupportLive),
  // Coder: the demand-only background policy; provider update checks use fetch.
  Layer.provide(BackgroundPolicy.layer),
  Layer.provide(FetchHttpClient.layer),
  Layer.provideMerge(layerServerSettings),
);

// The registry reads provider latest versions to settle update state (#18723).
const CoderProviderRegistryLive = ProviderRegistryLayer.layer.pipe(
  Layer.provide(CoderProviderSupportLive),
);

const CoderSourceControlDiscoveryLive = SourceControlDiscovery.layer.pipe(
  Layer.provideMerge(layerSourceControlProviderRegistry),
);

// Coder: no provider turn analytics are recorded (`ProviderTurnAnalytics` keeps its no-op default).
const CoderOrchestrationRuntimeLive = RuntimeLayer.layerProduction.pipe(
  // As upstream: durable workflows read issues and merge requests through the same services.
  Layer.provide(
    WorkflowForge.layer.pipe(
      Layer.provide(layerIssueService),
      Layer.provide(layerPullRequestService),
      Layer.provide(RuntimeLayer.layerProjectService),
    ),
  ),
  Layer.provide(layerTaskFolders),
  // Coder: workflow steps on a linked workspace go through the gateway hub, as the runtime's
  // peer links do (`peer/PeerMcpClient.ts`); the layer is memoized with the one below.
  Layer.provide(CoderHub.layer),
  Layer.provide(layerCheckpointStore),
  Layer.provide(layerGitWorkflow),
  Layer.provide(
    RunFinalizationService.layerObserver.pipe(
      Layer.provide(ProjectionStoreV2.layer),
      Layer.provide(layerPullRequestService),
      Layer.provide(RuntimeLayer.layerProjectService),
    ),
  ),
);

const CoderOrchestrationApplicationLive = CheckpointDiffQuery.layer.pipe(
  Layer.provideMerge(layerCheckpointStore),
  Layer.provideMerge(CoderOrchestrationRuntimeLive),
);

const PullRequestSyncWorkerLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const service = yield* PullRequestSyncReactor.PullRequestSyncReactor;
    yield* service.start();
  }),
).pipe(
  Layer.provideMerge(PullRequestSyncReactor.layer),
  Layer.provide(layerPullRequestService),
  Layer.provide(ProjectionStoreV2.layer),
);

// Agents watching a merge request are woken when its checks, reviews, or conflicts need them.
const PullRequestWatchWorkerLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const service = yield* PullRequestWatchReactor.PullRequestWatchReactor;
    yield* service.start();
  }),
).pipe(
  Layer.provide(PullRequestWatchReactor.layer),
  Layer.provide(AgentPullRequestEnds.layer),
  Layer.provide(layerPullRequestService),
  Layer.provide(ProjectionStoreV2.layer),
);

// A delegated task's question wakes its parent agent, as upstream.
const DelegatedTaskQuestionWorkerLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const service = yield* DelegatedTaskQuestionReactor.DelegatedTaskQuestionReactor;
    yield* service.start();
  }),
).pipe(Layer.provide(DelegatedTaskQuestionReactor.layer), Layer.provide(ProjectionStoreV2.layer));

// Thread, guest, and merge request watch milestones, as upstream; durable workflows read them.
// Startup starts them after recovery.
const OrchestrationMilestonesLive = OrchestrationMilestones.layer.pipe(
  Layer.provide(ProjectionStoreV2.layer),
);

// Review guides read through the same merge-request service as every other surface, and are
// shared by the RPC handlers and the T3 tools.
const PullRequestReviewGuideLive = PullRequestReviewGuideService.layer.pipe(
  Layer.provide(PullRequestReviewGuides.layer),
  Layer.provide(layerPullRequestService),
);

/** Coder: resolved once startup recovery ends, as upstream's server activation is. */
class CoderRecovered extends Context.Service<CoderRecovered, Deferred.Deferred<void>>()(
  "t3/coderServer/CoderRecovered",
) {}
const layerCoderRecovered = Layer.effect(CoderRecovered, Deferred.make<void>());

// Coder: upstream's linked-environment forwarding and delegated tasks, over the gateway hub
// instead of HTTP `/mcp` (`coderHub.ts`, `peer/PeerMcpClient.ts`, `peer/PeerLinks.ts`).
const CoderLinkedWorkspacesLive = Layer.mergeAll(
  RemoteDelegation.layer.pipe(Layer.provide(ProjectionStoreV2.layer)),
  // As upstream: what t3_thread_launch owes its caller when the launch ends. Stored notices wait
  // for recovery, which would cancel the run a notice starts after its row is gone.
  LaunchNotices.layer.pipe(
    Layer.provide(Layer.effect(ServerActivation, Effect.map(CoderRecovered, Deferred.await))),
  ),
  // As upstream: moving a thread to a linked workspace, from Settings, menus and agents, and
  // applying one moved here (t3_thread_import). Its bundle goes through the hub's transfer.
  Layer.merge(
    ThreadHandoff.layer.pipe(Layer.provide(ProjectionStoreV2.layer)),
    HandoffImport.layer,
  ).pipe(Layer.provideMerge(HandoffGit.layer)),
).pipe(
  Layer.provideMerge(PeerForwarding.layer),
  Layer.provideMerge(PeerMcpClient.layer),
  Layer.provideMerge(PeerLinks.layer),
  Layer.provideMerge(CoderHub.layer),
  Layer.provideMerge(layerCoderRecovered),
);

const CoderRuntimeCoreLive = Layer.mergeAll(
  layerThreadSettlementWorker,
  layerIdleCompactionWorker,
  layerThreadPullRequestWorker,
  PullRequestSyncWorkerLive,
  PullRequestWatchWorkerLive,
  DelegatedTaskQuestionWorkerLive,
  OrchestrationMilestonesLive,
  layerPullRequestService,
  PullRequestReviewGuideLive,
  // As upstream's routes: one issue service for the RPC handlers and the bridged issue tools,
  // and one thread issue service that serves link calls and refreshes snapshots.
  layerIssueService,
  layerThreadIssueService,
  CoderLinkedWorkspacesLive,
  // As upstream: catches project provider overrides left behind by a project deleted before
  // ProjectService.delete cleared them, or by a cleanup write that failed.
  Layer.effectDiscard(ProjectSettingsOverrideSweep.sweep),
  // As upstream: a removed or disabled agent MCP server won't start again to report recovery.
  Layer.effectDiscard(
    Effect.gen(function* () {
      const settings = yield* ServerSettings.ServerSettingsService;
      const sessions = yield* McpProviderSessions.McpProviderSessions;
      const changes = yield* settings.subscribeChanges;
      let previous = yield* settings.getSettings.pipe(Effect.orElseSucceed(() => undefined));
      yield* changes.pipe(
        Stream.runForEach((current) => {
          const before = previous;
          previous = current;
          return sessions.clearStartupFailures(({ name, definedBy, projectId }) => {
            if (definedBy === "agent") return isAgentMcpServerOff(current, name);
            if (before === undefined) return false;
            const config = (value: typeof current) =>
              projectId === null
                ? value.mcpServers[name]
                : value.projectSettingsOverrides[projectId]?.mcpServers?.[name];
            return JSON.stringify(config(before)) !== JSON.stringify(config(current));
          });
        }),
        Effect.forkScoped,
      );
    }),
  ),
).pipe(
  Layer.provideMerge(CoderOrchestrationApplicationLive),
  // One hub, which the feeders above and the workflow store inside the runtime publish to.
  Layer.provideMerge(MilestoneHub.layer),
  Layer.provideMerge(Layer.merge(layerTaskFolders, LayoutCommandApprovalWrites.layer)),
  Layer.provideMerge(RuntimeLayer.layerEventInfrastructure),
  // Settlement registers queued settle scripts in PendingSettleScripts; storage cleanup reads them.
  Layer.provideMerge(
    Layer.mergeAll(ProjectStore.layer, ThreadSearch.layer, PendingSettleScripts.layer),
  ),
  Layer.provideMerge(layerServerSettings),
  Layer.provideMerge(Keybindings.layer),
  Layer.provideMerge(layerVcs),
  Layer.provideMerge(CoderSourceControlDiscoveryLive),
  Layer.provideMerge(layerTerminal),
  Layer.provideMerge(WorkspacePaths.layer),
  Layer.provideMerge(layerWorkspaceEntries),
  Layer.provideMerge(layerWorkspaceFileSystem),
  Layer.provideMerge(layerWorkspaceFolders),
);

const CoderRuntimeDependenciesLive = CoderRuntimeCoreLive.pipe(
  Layer.provideMerge(ProjectEnrichmentService.layer),
  // As upstream: the asset route and project enrichment share one favicon resolver.
  Layer.provideMerge(
    ProjectFaviconResolver.layer.pipe(
      Layer.provide(WorkspacePaths.layer),
      Layer.provide(T3ProjectFileLoader.layer),
    ),
  ),
  // As upstream: hosts refine an identity no remote parser recognised (GitLab confirms a
  // self-hosted host through its `glab` login).
  Layer.provideMerge(layerRepositoryIdentityResolver),
  // As upstream's `layerBackground`: periodic merge request discovery asks the (always-allow)
  // background policy before each sweep.
  Layer.provideMerge(BackgroundPolicy.layer),
  // As upstream: ThreadViewers is the same layer the event sink uses (memoized, so thread
  // subscriptions and provider batch ranking share it), and the asset route reads unchanged file
  // preview revisions (#39736).
  Layer.provideMerge(Layer.merge(ThreadViewers.layer, WorkspacePreviewRevisions.layer)),
  // Linked-workspace forwarding and the hub name this workspace by upstream's identity service,
  // which this layer also provides.
  Layer.provideMerge(CoderEnvironment.layer),
  Layer.provideMerge(ServerLifecycleEvents.layer),
  // Coder: credentials are workspace file bridges that carry upstream's T3 toolkits.
  Layer.provideMerge(McpSessionRegistry.layer.pipe(Layer.provide(CoderEnvironment.layer))),
  // As upstream: the Tools page lists the agents' own servers and HTTP servers' icons.
  Layer.provideMerge(
    Layer.mergeAll(
      AgentMcpServers.layer.pipe(Layer.provide(layerServerSettings)),
      McpServerIcons.layer,
      T3ToolDispatch.layer,
    ),
  ),
  Layer.provideMerge(CoderProviderSupportLive),
  Layer.provideMerge(
    ProviderMaintenanceRunner.layer.pipe(
      Layer.provide(CoderProviderSupportLive),
      Layer.provide(FetchHttpClient.layer),
      Layer.provide(CoderProviderRegistryLive),
    ),
  ),
  Layer.provideMerge(CoderProviderRegistryLive),
  Layer.provideMerge(CoderProviderInstancesLive),
  // As upstream: one gate for the server, below hydration so the Claude adapter sees it.
  Layer.provideMerge(ProviderInstallationGate.layer),
  // Provider hydration builds the Claude runner, which reports agents to the same scanner the
  // terminal layer and the RPC handlers share.
  Layer.provideMerge(layerPortScanner),
  // Coder: the RPC layer serializes Kilo Code native session imports through the ACP Registry
  // runtime coordinator. Upstream provides it with the registry catalog
  // (`AcpRegistrySupport.layerFromHost`), which the RPC layer does not use.
  Layer.provideMerge(AcpRegistryRuntimeCoordinator.layer),
  Layer.provideMerge(ModelManifest.layerBundled),
  // As upstream (last in its runtime dependencies): GitVcsDriver.layer is memoized and reads the
  // fetch interval once, so the interval sits below every layer that builds the driver (#33845).
  Layer.provideMerge(VcsAutomaticFetchInterval.layer.pipe(Layer.provide(layerServerSettings))),
  Layer.provideMerge(SqlitePersistenceLayerLive),
  // As upstream's runtime: every source control driver is built with an HTTP client, though
  // GitLab's reads go through `glab`.
  Layer.provideMerge(FetchHttpClient.layer),
);

// Coder: workspace startup completes before the RPC layer is built, replacing upstream's
// startup command queue and its HTTP listener, browser, relay, and heartbeat phases.
const CoderRuntimeStartupLive = Layer.effect(
  CoderRuntimeStartup.CoderRuntimeStartup,
  Effect.gen(function* () {
    const keybindings = yield* Keybindings.Keybindings;
    const settings = yield* ServerSettings.ServerSettingsService;
    const legacyV1ThreadImporter = yield* LegacyV1ThreadImporter.LegacyV1ThreadImporter;
    const providerRuntimeRecovery = yield* ProviderRuntimeRecovery.ProviderRuntimeRecoveryService;
    const providerSessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
    const lifecycleEvents = yield* ServerLifecycleEvents.ServerLifecycleEvents;
    const projectStore = yield* ProjectStore.ProjectStoreV2;
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const milestones = yield* OrchestrationMilestones.OrchestrationMilestones;
    const managedFolders = yield* ManagedProjectFolders.ManagedProjectFolders;
    const t3Tools = yield* T3ToolDispatch.T3ToolDispatch;
    const remoteDelegation = yield* RemoteDelegation.RemoteDelegation;
    const threadHandoff = yield* ThreadHandoff.ThreadHandoff;
    const runtimeScope = yield* Scope.make("sequential");
    const effectWorkerContext =
      yield* Effect.context<Effect.Services<typeof EffectWorker.runDaemon>>();

    yield* Effect.addFinalizer(() =>
      Effect.gen(function* () {
        yield* Scope.close(runtimeScope, Exit.void);
        yield* providerRuntimeRecovery.prepareForShutdown.pipe(
          Effect.ensuring(providerSessions.shutdown),
        );
        yield* providerRuntimeRecovery.reconcile("shutdown");
      }).pipe(Effect.ignoreCause({ log: true })),
    );
    yield* keybindings.start.pipe(Effect.ignoreCause({ log: true }));
    yield* settings.start.pipe(Effect.ignoreCause({ log: true }));

    const legacyMigrationThreadCount = yield* legacyV1ThreadImporter.pendingThreadCount;
    if (legacyMigrationThreadCount > 0) {
      yield* lifecycleEvents.publish({
        version: 1,
        type: "legacyThreadMigration",
        payload: { status: "running", totalThreadCount: legacyMigrationThreadCount },
      });
    }
    yield* legacyV1ThreadImporter.reconcileShells;
    // Coder: bind agents' T3 tools before recovery or the effect worker can open a session.
    yield* t3Tools.bind(
      yield* T3ToolBridge.makeBinding.pipe(
        // As upstream provides its MCP server's toolkits.
        Effect.provide(ProviderAdapterRegistry.layerFromProviderInstanceRegistry),
        Scope.provide(runtimeScope),
      ),
    );
    yield* providerRuntimeRecovery.recover;
    // Settles delegated tasks whose runs recovery just terminalized, as upstream's startup does.
    yield* orchestrator.recoverDelegatedTasks;
    // As upstream's startup: recovery's events are not news, and no command is accepted yet.
    yield* milestones.start().pipe(Scope.provide(runtimeScope));
    yield* Deferred.succeed(yield* CoderRecovered, undefined);
    // Follows delegated tasks running in linked workspaces, including after a restart, as
    // upstream's routes layer does.
    yield* remoteDelegation.start().pipe(Scope.provide(runtimeScope));
    // As upstream's routes layer: runs moves that waited for a turn to end, and settles any a
    // restart cut short.
    yield* threadHandoff.start_().pipe(Scope.provide(runtimeScope));
    // As upstream's startup: recovery can rebind a thread to the folder it was launched with, and
    // the worker starts turns.
    yield* managedFolders.relocateScratchProject;
    const effectWorker: Fiber.Fiber<void, never> = yield* EffectWorker.runDaemon.pipe(
      Effect.provide(effectWorkerContext),
      Effect.forkIn(runtimeScope),
    );
    yield* Effect.addFinalizer(() => Fiber.interrupt(effectWorker).pipe(Effect.ignore));
    const automaticFetchInterval = yield* VcsAutomaticFetchInterval.VcsAutomaticFetchInterval;
    const backgroundPolicy = yield* BackgroundPolicy.BackgroundPolicy;
    const autoPullRoots: ProjectAutoPull.AutoPullPacing["roots"] = new Map();
    const autoPullEnabledProjects = Effect.gen(function* () {
      const projects = yield* projectStore.listShells();
      const interval = yield* automaticFetchInterval;
      yield* ProjectAutoPull.autoPullProjects(projects, yield* settings.getSettings, {
        interval: Duration.isZero(interval) ? DEFAULT_AUTOMATIC_GIT_FETCH_INTERVAL : interval,
        roots: autoPullRoots,
      });
    }).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Failed to load projects for automatic pull", { cause }),
      ),
    );
    // As upstream's startup (#43077): status subscriptions only poll roots someone views, so
    // unviewed roots are pulled on the fetch interval here, after the first pull, off the
    // startup path.
    const autoPullOnFetchInterval = Effect.gen(function* () {
      const interval = yield* automaticFetchInterval;
      yield* Effect.sleep(
        Duration.isZero(interval) ? DEFAULT_AUTOMATIC_GIT_FETCH_INTERVAL : interval,
      );
      if (!Duration.isZero(interval) && (yield* backgroundPolicy.shouldRunHostWork)) {
        yield* autoPullEnabledProjects;
      }
    }).pipe(Effect.forever);
    yield* autoPullEnabledProjects.pipe(
      Effect.andThen(autoPullOnFetchInterval),
      Effect.forkIn(runtimeScope),
    );
    yield* legacyV1ThreadImporter.importPendingTranscripts.pipe(
      Effect.andThen(
        legacyMigrationThreadCount > 0
          ? lifecycleEvents.publish({
              version: 1,
              type: "legacyThreadMigration",
              payload: { status: "complete", totalThreadCount: legacyMigrationThreadCount },
            })
          : Effect.void,
      ),
      Effect.ignoreCause({ log: true }),
      Effect.forkIn(runtimeScope),
    );

    return CoderRuntimeStartup.CoderRuntimeStartup.of({});
  }),
);

// Coder: upstream provides this only when its desktop app or background service starts the server
// again. The helper runs this after the repair (`withReclaimOnExit` in
// `apps/coder-helper/src/helper.ts`) and exits with its normal SIGTERM shutdown, as
// `coder.helper.shutdown` does; the browser's reconnect then makes the gateway start a fresh
// helper, as after any helper exit.
const layerServerRestart = Layer.succeed(
  DatabaseStorage.ServerRestart,
  Effect.sync(() => void process.kill(process.pid, "SIGTERM")),
);

export const makeCoderRuntimeLayer = () => {
  const runtimeStartup = CoderRuntimeStartupLive.pipe(
    Layer.provideMerge(CoderRuntimeDependenciesLive),
  );
  // Coder: storage cleanup starts once workspace startup completes, where upstream parks it
  // until server activation.
  const startedRuntime = Layer.mergeAll(
    HostTimeZone.layer,
    // As upstream: discards unused forks before runtime shutdown closes the provider connections.
    layerBackgroundCompactionWorker,
    StorageCleanup.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          ProjectionStoreV2.layer,
          ThreadCommandExecutor.layer,
          RuntimeLayer.layerEventSink,
          IdAllocator.layer,
        ),
      ),
    ),
    // Background history compaction and space reclaim, as upstream (see DatabaseStorage.ts).
    DatabaseStorage.layer.pipe(
      Layer.provide(ProjectionMaintenance.layer),
      Layer.provide(layerServerRestart),
    ),
  ).pipe(Layer.provideMerge(runtimeStartup));
  const services = Layer.mergeAll(
    startedRuntime,
    CoderRuntimeDependenciesLive,
    EnvironmentTheme.layer,
  ).pipe(
    Layer.provideMerge(VcsProcess.layer),
    // Every agent and terminal spawn reads this, so it sits below everything.
    Layer.provideMerge(AgentScopeLive.layer),
    // As upstream's platform services: attachment uploads, agent attachments, and the project
    // toolkit read office documents' extracted text; Node's crypto backs random ids and digests;
    // every spawn above goes through upstream's process launcher on Linux (#31488), over its
    // non-blocking spawner (#36327).
    Layer.provideMerge(
      DocumentText.layer.pipe(
        Layer.provideMerge(ProcessLauncher.layerServer),
        Layer.provideMerge(NodeCrypto.layer),
        // As upstream's `layerSpawner`: worker-thread spawns where Linux has no GNU `env -C`
        // (#32260); Node's own spawner elsewhere.
        Layer.provideMerge(SpawnWorker.layerServer),
      ),
    ),
  );
  // Upstream provides the ACP session service beside its WS layer; the helper RPC layer takes it
  // here.
  const rpcServices = AcpRegistrySessions.layer.pipe(Layer.provideMerge(services));

  // Coder: the gateway hub methods (helper protocol v3) share the runtime's CoderHub.
  return Layer.mergeAll(CoderWs.layer, CoderHub.handlersLayer).pipe(Layer.provide(rpcServices));
};
