import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { PROVIDER_SEND_TURN_MAX_FILE_BYTES } from "@t3tools/contracts/chatAttachment";
import {
  type ExecutionEnvironmentCapabilities,
  type ExecutionEnvironmentDescriptor,
  ORCHESTRATION_PROTOCOL_VERSION,
} from "@t3tools/contracts/environment";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import packageJson from "../package.json" with { type: "json" };
import * as ServerConfig from "./config.ts";

export class CoderEnvironment extends Context.Service<
  CoderEnvironment,
  { readonly descriptor: ExecutionEnvironmentDescriptor }
>()("t3/coderEnvironment") {}

// Coder: upstream's `environment/ServerEnvironment.ts` identity service and its persisted id
// (`makeIdentity`, ported as is). That module's descriptor service is not carried;
// `CoderEnvironment` builds the descriptor from this identity.
export class ServerEnvironmentIdPersistenceError extends Schema.TaggedError<ServerEnvironmentIdPersistenceError>()(
  "ServerEnvironmentIdPersistenceError",
  {
    operation: Schema.Literals(["check", "read", "write", "initialize"]),
    environmentIdPath: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    if (this.operation === "initialize") {
      return `Server environment ID file is missing or empty after initialization at '${this.environmentIdPath}'.`;
    }
    return `Server environment ID ${this.operation} failed at '${this.environmentIdPath}'.`;
  }
}

export class ServerEnvironmentIdentity extends Context.Service<
  ServerEnvironmentIdentity,
  {
    readonly getEnvironmentId: Effect.Effect<EnvironmentId>;
  }
  // oxlint-disable-next-line effecttsgo/deterministic-keys -- upstream's key for the service ThreadManagementService reads.
>()("t3/environment/ServerEnvironment/ServerEnvironmentIdentity") {}

// Coder: upstream's capabilities minus the cut surfaces in CODER_OMITTED_CAPABILITIES. Every
// key of ExecutionEnvironmentCapabilities must appear in exactly one of the two.
export const CODER_ENVIRONMENT_CAPABILITIES = {
  repositoryIdentity: true,
  connectionProbe: true,
  // Composer images and files reach the workspace through the gateway's Coder CLI transfer.
  attachmentUploads: true,
  questionAttachments: true,
  fileAttachments: { maxUploadBytes: PROVIDER_SEND_TURN_MAX_FILE_BYTES },
  pullRequests: true,
  pullRequestChecks: true,
  sideChats: true,
  inlineMessageContext: true,
  requiredWorktreeBootstrap: true,
  worktreeLaunchWithoutBaseRef: true,
  threadSettlement: true,
  threadAutoSettlement: true,
  storageCleanup: true,
  storageCleanupRun: true,
  // Settings' Reclaim restarts the helper; the browser's reconnect starts it again (coderServer.ts).
  databaseStorage: true,
  deleteOldToolCalls: true,
  settledWorktreeCleanup: true,
  threadAutoSettlementScope: true,
  commandOutputStreaming: true,
  // Settings → Tools turns an agent's own MCP server off or on by name.
  agentMcpServerUpdates: true,
  projectMcpServerEdits: true,
  projectWorktreeCleanup: true,
  worktreesDirectory: true,
  // As upstream on Linux: a worktree is prepared while a new thread's message is typed.
  fastWorktreeCheckout: true,
  createWorktreeAhead: true,
  threadRestartContinuation: true,
  projectSettingsOverrides: true,
  projectProviderInstanceOverrides: true,
  threadSnooze: true,
  threadForceStop: true,
  environmentThemes: true,
  providerWorkspaceSnapshotsOnDemand: true,
  threadPinning: true,
  threadPinReorder: true,
  threadActiveReorder: true,
  threadAutoSettleOptOut: true,
  threadTitleRegeneration: true,
  threadVisitedTracking: true,
  threadPullRequests: true,
  threadPullRequestWatch: true,
  threadPullRequestLinking: true,
  // GitLab issues through the workspace's `glab` login; the agent issue tools run over the bridge.
  issues: true,
  issueLinkedThreads: true,
  reviewFileGroups: true,
  linkedThreadRefreshes: true,
  gitLabIssueSummaries: true,
  serverResolvedCommandContext: true,
  threadStop: true,
  localServerStop: true,
  environmentIcon: true,
  projectCloneTracking: true,
  projectOrganization: true,
  threadWorkspaceMoves: true,
  threadProjectFromScratch: true,
  oneTimeSchedules: true,
  freshContext: true,
  scheduledTaskThreadModes: true,
  scheduledTaskSendMode: true,
  scheduledTaskGateScripts: true,
  vcsBranchStatus: true,
  // The helper runs on Linux without upstream's WSL path translation (`hostDrivePath.ts`).
  windowsDrivePaths: false,
  // Links are the gateway's workspace link rules; calls between workspaces go through its hub.
  peerLinks: true,
  // Labs → Thread groups; `t3_thread_group` runs over the bridge and, between workspaces, the hub.
  threadGroups: true,
  linkFence: true,
  // A handoff's bundle arrives through the gateway hub's transfer (`coderHub.ts`).
  threadImport: true,
  scratchHandoffGzip: true,
  delegationClaims: true,
  // `t3_thread_wait` names the waited run's own answer (#50798), also for a call through the hub.
  runScopedThreadWait: true,
} satisfies ExecutionEnvironmentCapabilities;

export const CODER_OMITTED_CAPABILITIES = {
  usageLimitSources: "No usage dashboard or usage-limit sources (API usage only).",
  usagePriceOverrides: "No usage dashboard.",
  usageModelAliases: "No usage dashboard.",
  pullRequestStackActions: "GitLab has no native stack actions.",
  otlpEndpointCheck: "No OpenTelemetry export settings or trace export.",
  serverSelfUpdate: "No server self-update; the gateway installs the helper from the checkout.",
  npmReleaseLookup: "No server self-update, the only reader of `server.getNpmRelease`.",
  serverInstallation: "No server self-update.",
  serverSelfUpdateProgress: "No server self-update.",
  serverUpdateThreadContinuation: "No server self-update.",
  phoneAlertHold: "No relay or phone alerts to hold.",
  agentActivityPublishing: "No relay, push notifications, or Live Activities.",
  desktopAppUpdate: "No desktop app.",
  desktopAppChannelSwitch: "No desktop app.",
  serverBrowser: "No browser preview.",
  ignoredFileListing:
    "No Add to another machine: ignored files such as .env would pass through the laptop browser.",
  ignoredFileSearch: "No Add to another machine, the only reader of ignored-file search.",
  base64FileTransfer:
    "No Add to another machine, the only sender of `encoding` on project file reads and writes.",
  serverUpdateStaging: "No server self-update or Update everything.",
  linkThreadStream:
    "Linked threads are read through the gateway hub; no peer-link thread stream (#39406) is served.",
  issueTrackerAccounts: "No standalone issue trackers or their accounts (#39179); GitLab only.",
  peerLinkPairingCodes:
    "No pairing; workspace links are the gateway's rules, so no automatic pairing code exists.",
  mcpModeLimitHeader:
    "No /mcp HTTP server; the gateway hub carries a linked call's mode limits with the call.",
  modelCatalogRefresh:
    "The model catalog is bundled (`ModelManifest.layerBundled`), so an opened picker has nothing new to fetch.",
  gitHubIssueSummaries: "GitLab is the only hosted provider.",
  triage: "No in-app triage: it clones upstream T3 Code to help file upstream issues.",
  shellThreadFamilies:
    "The browser reads no descriptor before the gateway socket opens, so it never loads the shell over HTTP first (#35071); the shell config carries these flags.",
  shellOlderSettled: "As `shellThreadFamilies`.",
  htmlPreviewTheme:
    "No html_preview (work workspaces cannot obtain a browser), the only reader of `subscribeHtmlPreviewTheme` (#45877).",
} satisfies Partial<Record<keyof ExecutionEnvironmentCapabilities, string>>;

const makeIdentity = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const serverConfig = yield* ServerConfig.ServerConfig;
  const random = yield* SecureRandom.SecureRandom;

  const readPersistedEnvironmentId = Effect.gen(function* () {
    const exists = yield* fileSystem.exists(serverConfig.environmentIdPath).pipe(
      Effect.mapError(
        (cause) =>
          new ServerEnvironmentIdPersistenceError({
            operation: "check",
            environmentIdPath: serverConfig.environmentIdPath,
            cause,
          }),
      ),
    );
    if (!exists) {
      return null;
    }

    const raw = yield* fileSystem.readFileString(serverConfig.environmentIdPath).pipe(
      Effect.map((value) => value.trim()),
      Effect.mapError(
        (cause) =>
          new ServerEnvironmentIdPersistenceError({
            operation: "read",
            environmentIdPath: serverConfig.environmentIdPath,
            cause,
          }),
      ),
    );

    return raw.length > 0 ? raw : null;
  });

  const persistEnvironmentId = Effect.fn("ServerEnvironmentIdentity.persistEnvironmentId")(
    function* (value: string, mode: "create" | "recover") {
      const destinationPath =
        mode === "recover"
          ? `${serverConfig.environmentIdPath}.recovery`
          : serverConfig.environmentIdPath;
      const tempPath = yield* fileSystem.makeTempFileScoped({
        directory: serverConfig.stateDir,
        prefix: ".environment-id-",
      });
      yield* fileSystem.writeFileString(tempPath, `${value}\n`);
      // Publish the completed file without replacing an ID created by another process.
      yield* fileSystem.link(tempPath, destinationPath).pipe(
        Effect.catchIf(
          (cause) => cause.reason._tag === "AlreadyExists",
          () => Effect.void,
        ),
      );
      if (mode === "recover") {
        // Keep the recovery ID so delayed initializers also publish the same winner.
        yield* fileSystem.remove(tempPath);
        yield* fileSystem.copyFile(destinationPath, tempPath);
        yield* fileSystem.rename(tempPath, serverConfig.environmentIdPath);
      }
    },
    Effect.scoped,
    Effect.mapError(
      (cause) =>
        new ServerEnvironmentIdPersistenceError({
          operation: "write",
          environmentIdPath: serverConfig.environmentIdPath,
          cause,
        }),
    ),
  );

  // oxlint-disable-next-line effecttsgo/nested-effect-gen-yield -- Coder: its early returns end only this block
  const environmentIdRaw = yield* Effect.gen(function* () {
    const persisted = yield* readPersistedEnvironmentId;
    if (persisted) {
      return persisted;
    }

    const generated = yield* random.uuidV4();
    yield* persistEnvironmentId(generated, "create");
    let winner = yield* readPersistedEnvironmentId;
    if (winner === null) {
      yield* persistEnvironmentId(generated, "recover");
      winner = yield* readPersistedEnvironmentId;
    }
    if (winner === null) {
      return yield* new ServerEnvironmentIdPersistenceError({
        operation: "initialize",
        environmentIdPath: serverConfig.environmentIdPath,
      });
    }
    return winner;
  });

  const environmentId = EnvironmentId.make(environmentIdRaw);
  return ServerEnvironmentIdentity.of({
    getEnvironmentId: Effect.succeed(environmentId),
  });
});

export const layerIdentity = Layer.effect(ServerEnvironmentIdentity, makeIdentity);

const platformArch = (): ExecutionEnvironmentDescriptor["platform"]["arch"] => {
  if (process.arch === "arm64" || process.arch === "x64") return process.arch;
  return "other";
};

/** The workspace descriptor; provides upstream's identity service with it, as upstream's `layer`. */
export const layer = Layer.effect(
  CoderEnvironment,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const path = yield* Path.Path;
    const environmentId = yield* (yield* ServerEnvironmentIdentity).getEnvironmentId;
    const env = yield* HostProcess.Environment;
    const configuredLabel = env.T3_CODER_WORKSPACE_LABEL?.trim();
    return CoderEnvironment.of({
      descriptor: {
        environmentId,
        label: configuredLabel || path.basename(config.cwd) || "Coder workspace",
        platform: { os: "linux", arch: platformArch() },
        serverVersion: env.T3_CODER_BUILD_VERSION?.trim() || packageJson.version,
        orchestrationProtocolVersion: ORCHESTRATION_PROTOCOL_VERSION,
        capabilities: CODER_ENVIRONMENT_CAPABILITIES,
      },
    });
  }),
).pipe(Layer.provideMerge(layerIdentity));
