/**
 * Coder: the workspace helper's side of the gateway hub (helper protocol v3).
 *
 * Upstream links two T3 Code servers over HTTP `/mcp`. Here the laptop gateway holds every
 * workspace's helper connection, so a call bound for another workspace goes out through this
 * outbox: the gateway subscribes to it (`coder.hub.outbox`), runs the call on the other
 * workspace's helper (`coder.hub.invoke`), and answers here (`coder.hub.reply`). A transfer
 * (helper protocol v5) carries a file the same way: the gateway reads it from here
 * (`coder.hub.transferRead`) and posts it to the other workspace's attachment upload route
 * (`coder.hub.receive`, then `coder.serveAsset`). Nothing listens and nothing leaves the workspace
 * except this helper's stdio.
 *
 * @module coderHub
 */
import {
  CODER_HUB_INVOKE_METHOD,
  CODER_HUB_OUTBOX_METHOD,
  CODER_HUB_RECEIVE_METHOD,
  CODER_HUB_REPLY_METHOD,
  CODER_HUB_TRANSFER_CHUNK_BYTES,
  CODER_HUB_TRANSFER_MAX_BYTES,
  CODER_HUB_TRANSFER_READ_METHOD,
  type CoderHubCallLimits,
  type CoderHubCallOutcome,
  type CoderHubLink,
  type CoderHubReceiveOutcome,
  type CoderHubReply,
  type CoderHubRequest,
  CoderHubRpcGroup,
  type CoderHubTransferUpload,
} from "@t3tools/coder-cli/rpc";
import {
  type EnvironmentId,
  type OrchestrationV2LinkedSender,
  OrchestratorMcpFailure,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as AssetSigner from "./assets/AssetSigner.ts";
import { issueAttachmentUploadUrl } from "./assets/AttachmentUpload.ts";
import * as PendingUploadOwners from "./assets/PendingUploadOwners.ts";
import * as ServerConfig from "./config.ts";
import { ServerEnvironmentIdentity } from "./coderEnvironment.ts";
import { T3ToolDispatch } from "./mcp/bridge/T3ToolDispatch.ts";
import type * as McpInvocationContext from "./mcp/McpInvocationContext.ts";
import * as ServerSettings from "./serverSettings.ts";

/** How long one call waits for the gateway's answer; forwarded waits go in 50 s pieces. */
export const CODER_HUB_CALL_TIMEOUT = Duration.minutes(2);

/** How long a transfer waits for the gateway's answer: up to `CODER_HUB_TRANSFER_MAX_BYTES` over two `coder ssh` sessions. */
export const CODER_HUB_TRANSFER_TIMEOUT = Duration.minutes(10);

/**
 * How long a request made before the gateway's first subscription waits for it: startup work
 * (upstream's handoff sweep, delegation follow-up) runs before the gateway has subscribed.
 */
export const CODER_HUB_FIRST_GATEWAY_WAIT = Duration.seconds(30);

/** The gateway's answer before it is matched to a request kind. */
type Pending = Deferred.Deferred<CoderHubReply, OrchestratorMcpFailure>;

const hubFailure = (message: string) =>
  new OrchestratorMcpFailure({ code: "orchestration_error", message });

export const noGateway = hubFailure(
  "This workspace cannot reach other workspaces: T3 Coder's gateway is not routing between them.",
);
const shuttingDown = hubFailure("This workspace is shutting down.");
const timedOut = hubFailure("The other workspace did not answer in time.");

export class CoderHub extends Context.Service<
  CoderHub,
  {
    /**
     * The gateway's subscription. A new one replaces the previous, whose stream ends and whose
     * unanswered requests fail.
     */
    readonly outbox: Stream.Stream<CoderHubRequest>;
    /** The gateway's answer to an outbox request; an unknown id is ignored. */
    readonly reply: (reply: CoderHubReply) => Effect.Effect<void>;
    /** Runs `tool` in another workspace and returns its outcome there. */
    readonly call: (input: {
      readonly environmentId: EnvironmentId;
      readonly tool: string;
      readonly arguments: Record<string, unknown>;
      readonly limits: CoderHubCallLimits;
      readonly sender?: OrchestrationV2LinkedSender;
    }) => Effect.Effect<CoderHubCallOutcome, OrchestratorMcpFailure>;
    /** The gateway's link rules from this workspace. */
    readonly listLinks: Effect.Effect<ReadonlyArray<CoderHubLink>, OrchestratorMcpFailure>;
    /**
     * Stores `bytes` in another workspace as a pending attachment and returns its id there.
     * The gateway reads the bytes from here with `transferRead` while the request is open.
     */
    readonly transfer: (input: {
      readonly environmentId: EnvironmentId;
      readonly name: string;
      readonly mimeType: CoderHubTransferUpload["mimeType"];
      readonly bytes: Uint8Array;
    }) => Effect.Effect<string, OrchestratorMcpFailure>;
    /** An open transfer's bytes, in chunks of `CODER_HUB_TRANSFER_CHUNK_BYTES`; empty once it closed. */
    readonly transferRead: (id: string) => Stream.Stream<{ readonly dataBase64: string }>;
  }
>()("t3/coderHub") {}

interface Subscriber {
  readonly generation: number;
  readonly queue: Queue.Queue<CoderHubRequest, Cause.Done>;
  readonly pending: Set<string>;
}

export const make = Effect.gen(function* () {
  const subscriber = yield* Ref.make<Subscriber | undefined>(undefined);
  const firstSubscriber = yield* Deferred.make<void>();
  const pending = new Map<string, Pending>();
  // Open transfers' bytes by request id, held only while the gateway may read them.
  const transfers = new Map<string, Uint8Array>();
  let nextGeneration = 0;
  let nextId = 0;
  let closed = false;

  const failPending = (ids: Iterable<string>, failure: OrchestratorMcpFailure) =>
    Effect.forEach(
      Array.from(ids),
      (id) => {
        const deferred = pending.get(id);
        pending.delete(id);
        return deferred === undefined ? Effect.void : Deferred.fail(deferred, failure);
      },
      { discard: true },
    );

  yield* Effect.addFinalizer(() =>
    Effect.gen(function* () {
      closed = true;
      const current = yield* Ref.getAndSet(subscriber, undefined);
      if (current !== undefined) yield* Queue.end(current.queue);
      yield* failPending(pending.keys(), shuttingDown);
    }),
  );

  const outbox: CoderHub["Service"]["outbox"] = Stream.unwrap(
    Effect.gen(function* () {
      const queue = yield* Queue.unbounded<CoderHubRequest, Cause.Done>();
      const own: Subscriber = { generation: nextGeneration++, queue, pending: new Set() };
      const previous = yield* Ref.getAndSet(subscriber, own);
      yield* Deferred.succeed(firstSubscriber, undefined);
      if (previous !== undefined) {
        yield* Queue.end(previous.queue);
        yield* failPending(previous.pending, noGateway);
      }
      yield* Effect.addFinalizer(() =>
        Ref.modify(subscriber, (current) =>
          current?.generation === own.generation
            ? ([true, undefined] as const)
            : ([false, current] as const),
        ).pipe(
          Effect.flatMap((wasCurrent) =>
            wasCurrent
              ? Queue.end(queue).pipe(Effect.andThen(failPending(own.pending, noGateway)))
              : Effect.void,
          ),
        ),
      );
      return Stream.fromQueue(queue);
    }),
  );

  /** Sends a request to the gateway and waits for its answer. */
  const request = <A>(
    build: (id: string) => CoderHubRequest,
    read: (reply: CoderHubReply) => A | undefined,
    options: { readonly timeout?: Duration.Duration; readonly bytes?: Uint8Array } = {},
  ): Effect.Effect<A, OrchestratorMcpFailure> =>
    Effect.gen(function* () {
      if (closed) return yield* shuttingDown;
      yield* Deferred.await(firstSubscriber).pipe(
        Effect.timeoutOption(CODER_HUB_FIRST_GATEWAY_WAIT),
      );
      if (closed) return yield* shuttingDown;
      const current = yield* Ref.get(subscriber);
      if (current === undefined) return yield* noGateway;
      const id = `hub:${String(nextId++)}`;
      const deferred = yield* Deferred.make<CoderHubReply, OrchestratorMcpFailure>();
      pending.set(id, deferred);
      current.pending.add(id);
      if (options.bytes !== undefined) transfers.set(id, options.bytes);
      const answer = yield* Queue.offer(current.queue, build(id)).pipe(
        Effect.andThen(Deferred.await(deferred)),
        Effect.timeoutOrElse({
          duration: options.timeout ?? CODER_HUB_CALL_TIMEOUT,
          orElse: () => Effect.fail(timedOut),
        }),
        Effect.ensuring(
          Effect.sync(() => {
            pending.delete(id);
            current.pending.delete(id);
            transfers.delete(id);
          }),
        ),
      );
      const value = read(answer);
      if (value === undefined) {
        return yield* hubFailure("T3 Coder's gateway answered with the wrong kind of reply.");
      }
      return value;
    });

  return CoderHub.of({
    outbox,
    reply: Effect.fn("CoderHub.reply")(function* (reply) {
      const deferred = pending.get(reply.id);
      if (deferred !== undefined) yield* Deferred.succeed(deferred, reply);
    }),
    call: Effect.fn("CoderHub.call")((input) =>
      request(
        (id) => ({ _tag: "Call", id, ...input }),
        (reply) => (reply._tag === "Call" ? reply.outcome : undefined),
      ),
    ),
    listLinks: request(
      (id) => ({ _tag: "ListLinks", id }),
      (reply) => (reply._tag === "ListLinks" ? reply.links : undefined),
    ),
    transfer: Effect.fn("CoderHub.transfer")(function* (input) {
      if (input.bytes.byteLength === 0 || input.bytes.byteLength > CODER_HUB_TRANSFER_MAX_BYTES) {
        return yield* hubFailure(
          `A transfer carries 1 byte to ${CODER_HUB_TRANSFER_MAX_BYTES / 1024 / 1024} MiB; this file is ${input.bytes.byteLength} bytes.`,
        );
      }
      const outcome = yield* request(
        (id) => ({
          _tag: "Transfer",
          id,
          environmentId: input.environmentId,
          upload: { name: input.name, mimeType: input.mimeType, sizeBytes: input.bytes.byteLength },
        }),
        (reply) => (reply._tag === "Transfer" ? reply.outcome : undefined),
        { timeout: CODER_HUB_TRANSFER_TIMEOUT, bytes: input.bytes },
      );
      if (outcome._tag === "Failure") return yield* outcome.failure;
      const attachmentId = (outcome.value as { readonly attachmentId?: unknown } | null)
        ?.attachmentId;
      if (typeof attachmentId !== "string") {
        return yield* hubFailure("T3 Coder's gateway answered with the wrong kind of reply.");
      }
      return attachmentId;
    }),
    transferRead: (id) =>
      Stream.suspend(() => {
        const bytes = transfers.get(id);
        if (bytes === undefined) return Stream.empty;
        const offsets: Array<number> = [];
        for (let offset = 0; offset < bytes.byteLength; offset += CODER_HUB_TRANSFER_CHUNK_BYTES) {
          offsets.push(offset);
        }
        // Encoded as the gateway acks each one, so a single chunk is held as base64 at a time.
        return Stream.fromIterable(offsets).pipe(
          Stream.rechunk(1),
          Stream.map((offset) => ({
            dataBase64: Buffer.from(
              bytes.buffer,
              bytes.byteOffset + offset,
              Math.min(CODER_HUB_TRANSFER_CHUNK_BYTES, bytes.byteLength - offset),
            ).toString("base64"),
          })),
        );
      }),
  });
});

export const layer = Layer.effect(CoderHub, make);

const isOrchestratorMcpFailure = Schema.is(OrchestratorMcpFailure);
const decodeFailure = Schema.decodeUnknownOption(OrchestratorMcpFailure);

/** The agent-facing failure of a call that failed here, in the shape the caller decodes. */
const toCallFailure = (value: unknown): OrchestratorMcpFailure => {
  if (isOrchestratorMcpFailure(value)) return value;
  const decoded = decodeFailure(value);
  if (decoded._tag === "Some") return decoded.value;
  const message =
    typeof value === "object" && value !== null && "message" in value
      ? String(value.message)
      : "The T3 tool failed in the linked workspace.";
  return hubFailure(message);
};

/** The MCP session a link's calls run as here; its request namespace owns its uploads. */
const linkSessionId = (linkId: string) => `coder-link:${linkId}`;

/**
 * The hub methods the gateway calls. `invoke` runs a tool here as the link's caller, as upstream's
 * `/mcp` runs a linked environment's OAuth session: what it starts here carries the link as its
 * origin, its modes are capped by the calling agent's, and the Labs beta must be on here.
 */
export const makeHandlers = Effect.gen(function* () {
  const hub = yield* CoderHub;
  const tools = yield* T3ToolDispatch;
  const settings = yield* ServerSettings.ServerSettingsService;
  const environmentId = yield* ServerEnvironmentIdentity.pipe(
    Effect.flatMap((identity) => identity.getEnvironmentId),
  );
  const uploadServices = yield* Effect.context<
    ServerConfig.ServerConfig | AssetSigner.AssetSigner
  >();
  const uploadOwners = yield* PendingUploadOwners.PendingUploadOwners;

  const linkedEnvironmentsEnabled = settings.getSettings.pipe(
    Effect.map((value) => value.linkedEnvironmentsEnabled),
    Effect.orElseSucceed(() => false),
  );
  const linkedEnvironmentsOff = new OrchestratorMcpFailure({
    code: "orchestration_error",
    message:
      "The linked workspace has Linked environments turned off. Turn it on in its Settings → Labs.",
  });

  const invoke = Effect.fn("CoderHub.invoke")(function* (input: {
    readonly link: {
      readonly id: string;
      readonly label: string;
      readonly access: McpInvocationContext.McpClientCaller["access"];
    };
    readonly tool: string;
    readonly arguments: Readonly<Record<string, unknown>>;
    readonly limits: CoderHubCallLimits;
    readonly sender?: OrchestrationV2LinkedSender | undefined;
  }) {
    if (!(yield* linkedEnvironmentsEnabled)) {
      // As upstream's PeerMcpClient: not final, so a task already running here resumes once
      // the beta is on here again.
      return { _tag: "Failure", failure: linkedEnvironmentsOff } satisfies CoderHubCallOutcome;
    }
    const binding = yield* tools.binding;
    if (binding === undefined) {
      return {
        _tag: "Failure",
        failure: hubFailure("That workspace is starting. Retry shortly."),
      } satisfies CoderHubCallOutcome;
    }
    const sessionId = linkSessionId(input.link.id);
    const scope: McpInvocationContext.McpInvocationScope = {
      environmentId,
      requestNamespace: `client:${sessionId}`,
      thread: undefined,
      client: {
        sessionId,
        label: input.link.label,
        access: input.link.access,
        linked: true,
        narrowedTo: input.limits,
        // As upstream's `T3-Sender-Thread` header: read only from a linked caller.
        ...(input.sender === undefined ? {} : { senderThread: input.sender }),
      },
      capabilities: new Set<McpInvocationContext.McpCapability>([
        "orchestration",
        "worktree",
        "pull-requests",
      ]),
      issuedAt: yield* Effect.clockWith((clock) => clock.currentTimeMillis),
      linkedEnvironments: true,
    };
    return yield* binding
      .invoke(scope, { id: sessionId, tool: input.tool, params: { ...input.arguments } })
      .pipe(
        Effect.map((value): CoderHubCallOutcome => ({ _tag: "Success", value })),
        Effect.catch((error) =>
          Effect.succeed<CoderHubCallOutcome>({
            _tag: "Failure",
            failure: toCallFailure(error.value),
          }),
        ),
      );
  });

  /**
   * Accepts a file over a link, as upstream's `t3_attachment_prepare_upload` does for a linked
   * caller: a pending attachment's upload URL, which only the gateway posts to, owned by the
   * link's caller so its `t3_thread_import` can apply it (upstream #49264). A read-only link
   * moves nothing, as upstream's handoff refuses one.
   */
  const receive = Effect.fn("CoderHub.receive")(function* (input: {
    readonly link: {
      readonly id: string;
      readonly access: McpInvocationContext.McpClientCaller["access"];
    };
    readonly upload: CoderHubTransferUpload;
  }) {
    if (!(yield* linkedEnvironmentsEnabled)) {
      return { _tag: "Failure", failure: linkedEnvironmentsOff } satisfies CoderHubReceiveOutcome;
    }
    if (input.link.access === "read-only") {
      return {
        _tag: "Failure",
        failure: new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "This link is read-only, so nothing can be moved over it.",
        }),
      } satisfies CoderHubReceiveOutcome;
    }
    return yield* issueAttachmentUploadUrl({ type: "file", ...input.upload }).pipe(
      Effect.provideContext(uploadServices),
      // The owner `invoke`'s scope gives `pendingUploadOwner`, as upstream's linked caller.
      Effect.tap(({ attachmentId }) =>
        uploadOwners.record(attachmentId, `client:${linkSessionId(input.link.id)}`),
      ),
      Effect.map(({ attachmentId, relativeUrl }): CoderHubReceiveOutcome => ({
        _tag: "Success",
        attachmentId,
        relativeUrl,
      })),
      Effect.orElseSucceed((): CoderHubReceiveOutcome => ({
        _tag: "Failure",
        failure: hubFailure("The linked workspace could not accept the file."),
      })),
    );
  });

  return CoderHubRpcGroup.of({
    [CODER_HUB_OUTBOX_METHOD]: () => hub.outbox,
    [CODER_HUB_REPLY_METHOD]: (reply) => hub.reply(reply),
    [CODER_HUB_INVOKE_METHOD]: invoke,
    [CODER_HUB_TRANSFER_READ_METHOD]: ({ id }) => hub.transferRead(id),
    [CODER_HUB_RECEIVE_METHOD]: receive,
  });
});

// As upstream's handoff import provides it: one registry per runtime, shared by memoization.
export const handlersLayer = CoderHubRpcGroup.toLayer(makeHandlers).pipe(
  Layer.provide(PendingUploadOwners.layer),
);
