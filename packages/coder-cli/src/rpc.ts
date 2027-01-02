import { AuthMcpClientAccess } from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { PROVIDER_SEND_TURN_MAX_FILE_BYTES } from "@t3tools/contracts/chatAttachment";
import { CODER_RPC_FRAME_MAX_BYTES } from "@t3tools/contracts/coderAssets";
import { OrchestrationV2LinkedSender } from "@t3tools/contracts/orchestrationV2";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { ProviderInteractionMode, RuntimeMode } from "@t3tools/contracts/providerPolicy";
import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";

// Version 2 makes browser-session request isolation and synchronization
// completion part of the required gateway/helper contract. Version 3 adds the
// hub methods, which let the gateway route T3 tool calls between two
// workspaces it is connected to. Version 4 adds the shutdown request. Version 5
// adds the hub transfer methods, which carry a file between two workspaces.
// Version 6 passes the receiver's attachment id to the source before streaming.
export const CODER_HELPER_PROTOCOL_VERSION = 6;
export const CODER_HELPER_INFO_METHOD = "coder.helper.info";
/**
 * The gateway's request that the helper exit. Coder's remote PTY never delivers end-of-file, and
 * on Windows a signal force-stops `coder.exe` without closing its SSH session, so this is how the
 * gateway ends a session cleanly. Only the gateway calls it; the browser bridge refuses it.
 */
export const CODER_HELPER_SHUTDOWN_METHOD = "coder.helper.shutdown";
export const CODER_HUB_OUTBOX_METHOD = "coder.hub.outbox";
export const CODER_HUB_REPLY_METHOD = "coder.hub.reply";
export const CODER_HUB_INVOKE_METHOD = "coder.hub.invoke";
export const CODER_HUB_TRANSFER_READ_METHOD = "coder.hub.transferRead";
export const CODER_HUB_RECEIVE_METHOD = "coder.hub.receive";

export { CODER_RPC_FRAME_MAX_BYTES };

/** The largest hub transfer: the largest file the target mints an upload URL for. */
export const CODER_HUB_TRANSFER_MAX_BYTES = PROVIDER_SEND_TURN_MAX_FILE_BYTES;

/** One transfer chunk; base64-encoded it stays well under `CODER_RPC_FRAME_MAX_BYTES`. */
export const CODER_HUB_TRANSFER_CHUNK_BYTES = 1024 * 1024;

/** Only the gateway calls these; the browser bridge refuses them. */
export const CODER_HUB_METHODS: ReadonlySet<string> = new Set([
  CODER_HUB_OUTBOX_METHOD,
  CODER_HUB_REPLY_METHOD,
  CODER_HUB_INVOKE_METHOD,
  CODER_HUB_TRANSFER_READ_METHOD,
  CODER_HUB_RECEIVE_METHOD,
]);

export class CoderHelperProtocolError extends Schema.TaggedError<CoderHelperProtocolError>()(
  "CoderHelperProtocolError",
  {
    message: Schema.String,
    supportedVersion: Schema.Int,
  },
) {}

export const CoderHelperInfo = Schema.Struct({
  protocolVersion: Schema.Int,
  platform: Schema.String,
  architecture: Schema.String,
});
export type CoderHelperInfo = typeof CoderHelperInfo.Type;

export const CoderHelperInfoRpc = Rpc.make(CODER_HELPER_INFO_METHOD, {
  payload: Schema.Struct({
    protocolVersion: Schema.Int,
  }),
  success: CoderHelperInfo,
  error: CoderHelperProtocolError,
});

/** The calling agent's modes; the target workspace caps the call at the narrower of these and the link's access. */
export const CoderHubCallLimits = Schema.Struct({
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
});
export type CoderHubCallLimits = typeof CoderHubCallLimits.Type;

/** A link rule as the requesting workspace sees it. */
export const CoderHubLink = Schema.Struct({
  environmentId: EnvironmentId,
  label: Schema.String,
  access: AuthMcpClientAccess,
  /** Whether the gateway holds a helper connection to that workspace right now. */
  connected: Schema.Boolean,
});
export type CoderHubLink = typeof CoderHubLink.Type;

/** A file a transfer carries, as the target's attachment upload route takes it. */
export const CoderHubTransferUpload = Schema.Struct({
  name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(255)),
  /** Only a handoff's git bundle or No project folder moves between workspaces (AGENTS.md boundary 6). */
  mimeType: Schema.Literals(["application/x-git-bundle", "application/x-tar", "application/gzip"]),
  sizeBytes: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(1),
    Schema.isLessThanOrEqualTo(CODER_HUB_TRANSFER_MAX_BYTES),
  ),
});
export type CoderHubTransferUpload = typeof CoderHubTransferUpload.Type;

/**
 * What a helper asks the gateway for. `Call` runs a T3 tool in another
 * workspace; `ListLinks` reads the link rules from this workspace; `Transfer`
 * stores a file there as a pending attachment, which the gateway reads from
 * this helper with `coder.hub.transferRead` under the request's id.
 */
export const CoderHubRequest = Schema.Union([
  Schema.TaggedStruct("Call", {
    id: Schema.String,
    environmentId: EnvironmentId,
    tool: Schema.String,
    /** The tool's encoded parameters, without `environmentId`. */
    arguments: Schema.Record(Schema.String, Schema.Unknown),
    limits: CoderHubCallLimits,
    /** The calling thread, so what the call sends there can name it (#34721). */
    sender: Schema.optional(OrchestrationV2LinkedSender),
    /** The questions the caller already knows of, so a wait there ends on a new one (#57006). */
    questionCursor: Schema.optional(Schema.String),
  }),
  Schema.TaggedStruct("ListLinks", {
    id: Schema.String,
  }),
  Schema.TaggedStruct("Transfer", {
    id: Schema.String,
    environmentId: EnvironmentId,
    upload: CoderHubTransferUpload,
  }),
]);
export type CoderHubRequest = typeof CoderHubRequest.Type;

/** A tool call's outcome: its encoded success, or the failure the agent sees. */
export const CoderHubCallOutcome = Schema.Union([
  Schema.TaggedStruct("Success", { value: Schema.Unknown }),
  Schema.TaggedStruct("Failure", { failure: OrchestratorMcpFailure }),
]);
export type CoderHubCallOutcome = typeof CoderHubCallOutcome.Type;

export const CoderHubReply = Schema.Union([
  Schema.TaggedStruct("Call", { id: Schema.String, outcome: CoderHubCallOutcome }),
  Schema.TaggedStruct("ListLinks", {
    id: Schema.String,
    links: Schema.Array(CoderHubLink),
  }),
  /** A transfer's outcome: on success, the pending attachment's id there. */
  Schema.TaggedStruct("Transfer", { id: Schema.String, outcome: CoderHubCallOutcome }),
]);
export type CoderHubReply = typeof CoderHubReply.Type;

/**
 * The gateway holds this stream open on every connected helper: each item is
 * a request the helper's agents made of another workspace.
 */
export const CoderHubOutboxRpc = Rpc.make(CODER_HUB_OUTBOX_METHOD, {
  payload: Schema.Struct({}),
  success: CoderHubRequest,
  stream: true,
});

/** The gateway's answer to an outbox request; an unknown id is ignored. */
export const CoderHubReplyRpc = Rpc.make(CODER_HUB_REPLY_METHOD, {
  payload: CoderHubReply,
});

/**
 * Runs a T3 tool here for an agent in another workspace, as that link's
 * caller: what it starts here carries the link as its origin, and it may
 * change only that work unless the link has full access.
 */
export const CoderHubInvokeRpc = Rpc.make(CODER_HUB_INVOKE_METHOD, {
  payload: Schema.Struct({
    link: Schema.Struct({
      /** Stable for the link rule; the origin work started here carries. */
      id: Schema.String,
      /** The requesting workspace's name. */
      label: Schema.String,
      access: AuthMcpClientAccess,
    }),
    tool: Schema.String,
    arguments: Schema.Record(Schema.String, Schema.Unknown),
    limits: CoderHubCallLimits,
    sender: Schema.optional(OrchestrationV2LinkedSender),
    questionCursor: Schema.optional(Schema.String),
  }),
  success: CoderHubCallOutcome,
});

/** A transfer's bytes, read once by the gateway from the workspace that asked for it. */
export const CoderHubTransferReadRpc = Rpc.make(CODER_HUB_TRANSFER_READ_METHOD, {
  payload: Schema.Struct({ id: Schema.String, attachmentId: Schema.String }),
  error: OrchestratorMcpFailure,
  success: Schema.Struct({ dataBase64: Schema.String }),
  stream: true,
});

/** The receiving workspace's answer: where the gateway posts the file, or why it may not. */
export const CoderHubReceiveOutcome = Schema.Union([
  Schema.TaggedStruct("Success", { attachmentId: Schema.String, relativeUrl: Schema.String }),
  Schema.TaggedStruct("Failure", { failure: OrchestratorMcpFailure }),
]);
export type CoderHubReceiveOutcome = typeof CoderHubReceiveOutcome.Type;

/**
 * Accepts a transfer from another workspace over a link: mints an attachment upload URL that
 * the gateway then posts the bytes to through `coder.serveAsset`.
 */
export const CoderHubReceiveRpc = Rpc.make(CODER_HUB_RECEIVE_METHOD, {
  payload: Schema.Struct({
    link: Schema.Struct({ id: Schema.String, label: Schema.String, access: AuthMcpClientAccess }),
    upload: CoderHubTransferUpload,
  }),
  success: CoderHubReceiveOutcome,
});

/** The hub methods, served by the workspace runtime that owns the T3 tools. */
export const CoderHubRpcGroup = RpcGroup.make(
  CoderHubOutboxRpc,
  CoderHubReplyRpc,
  CoderHubInvokeRpc,
  CoderHubTransferReadRpc,
  CoderHubReceiveRpc,
);

export const CoderHelperShutdownRpc = Rpc.make(CODER_HELPER_SHUTDOWN_METHOD, {
  payload: Schema.Struct({}),
});

export const CoderHelperInfoRpcGroup = RpcGroup.make(CoderHelperInfoRpc, CoderHelperShutdownRpc);

export const CoderHelperRpcGroup = CoderHelperInfoRpcGroup.merge(CoderHubRpcGroup);
