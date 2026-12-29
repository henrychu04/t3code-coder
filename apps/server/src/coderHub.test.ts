import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CODER_HUB_INVOKE_METHOD,
  CODER_HUB_RECEIVE_METHOD,
  CODER_HUB_TRANSFER_CHUNK_BYTES,
  CODER_HUB_TRANSFER_MAX_BYTES,
  type CoderHubCallOutcome,
  type CoderHubReceiveOutcome,
  type CoderHubRequest,
} from "@t3tools/coder-cli/rpc";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as AssetSigner from "./assets/AssetSigner.ts";
import * as PendingUploadOwners from "./assets/PendingUploadOwners.ts";
import * as CoderHub from "./coderHub.ts";
import { CODER_ENVIRONMENT_CAPABILITIES, CoderEnvironment } from "./coderEnvironment.ts";
import * as ServerConfig from "./config.ts";
import { FileBridgeToolFailure } from "./mcp/bridge/FileBridge.ts";
import * as T3ToolDispatch from "./mcp/bridge/T3ToolDispatch.ts";
import type * as McpInvocationContext from "./mcp/McpInvocationContext.ts";
import * as ServerSettings from "./serverSettings.ts";

const target = EnvironmentId.make("environment:box");
const limits = { runtimeMode: "auto-accept-edits", interactionMode: "default" } as const;

/** Subscribes as the gateway does, keeping the subscription open, and hands out its requests. */
const subscribe = (hub: CoderHub.CoderHub["Service"]) =>
  Effect.gen(function* () {
    const received = yield* Queue.unbounded<CoderHubRequest>();
    yield* hub.outbox.pipe(
      Stream.runForEach((request) => Queue.offer(received, request)),
      Effect.forkChild,
    );
    yield* Effect.yieldNow.pipe(Effect.repeat({ times: 20 }));
    return received;
  });

it.effect("fails a call when no gateway subscribes within the first wait", () =>
  Effect.gen(function* () {
    const hub = yield* CoderHub.CoderHub;
    const call = yield* hub
      .call({ environmentId: target, tool: "t3_thread_read", arguments: {}, limits })
      .pipe(Effect.flip, Effect.forkChild);
    yield* TestClock.adjust(CoderHub.CODER_HUB_FIRST_GATEWAY_WAIT);
    assert.strictEqual(yield* Fiber.join(call), CoderHub.noGateway);
  }).pipe(Effect.provide(CoderHub.layer)),
);

it.effect("sends a call through the outbox and returns the gateway's answer", () =>
  Effect.gen(function* () {
    const hub = yield* CoderHub.CoderHub;
    const gateway = yield* subscribe(hub);
    const call = yield* hub
      .call({ environmentId: target, tool: "t3_thread_read", arguments: { a: 1 }, limits })
      .pipe(Effect.forkChild);
    const sent = yield* Queue.take(gateway);
    const links = yield* hub.listLinks.pipe(Effect.forkChild);
    const listed = yield* Queue.take(gateway);
    assert.deepStrictEqual(sent, {
      _tag: "Call",
      id: sent.id,
      environmentId: target,
      tool: "t3_thread_read",
      arguments: { a: 1 },
      limits,
    });
    assert.strictEqual(listed._tag, "ListLinks");
    const outcome: CoderHubCallOutcome = { _tag: "Success", value: { ok: true } };
    yield* hub.reply({ _tag: "Call", id: sent.id, outcome });
    yield* hub.reply({
      _tag: "ListLinks",
      id: listed.id,
      links: [{ environmentId: target, label: "box", access: "read-only", connected: true }],
    });
    assert.deepStrictEqual(yield* Fiber.join(call), outcome);
    assert.deepStrictEqual(yield* Fiber.join(links), [
      { environmentId: target, label: "box", access: "read-only", connected: true },
    ]);
  }).pipe(Effect.provide(CoderHub.layer)),
);

it.effect("fails what the previous subscriber left unanswered when the gateway resubscribes", () =>
  Effect.gen(function* () {
    const hub = yield* CoderHub.CoderHub;
    const first = yield* subscribe(hub);
    const call = yield* hub
      .call({ environmentId: target, tool: "t3_thread_read", arguments: {}, limits })
      .pipe(Effect.flip, Effect.forkChild);
    assert.strictEqual((yield* Queue.take(first))._tag, "Call");
    yield* subscribe(hub);
    assert.strictEqual(yield* Fiber.join(call), CoderHub.noGateway);
  }).pipe(Effect.provide(CoderHub.layer)),
);

it.effect("gives up on an unanswered call after the timeout", () =>
  Effect.gen(function* () {
    const hub = yield* CoderHub.CoderHub;
    const gateway = yield* subscribe(hub);
    const call = yield* hub
      .call({ environmentId: target, tool: "t3_thread_read", arguments: {}, limits })
      .pipe(Effect.flip, Effect.forkChild);
    yield* Queue.take(gateway);
    yield* TestClock.adjust(CoderHub.CODER_HUB_CALL_TIMEOUT);
    const failure = yield* Fiber.join(call);
    assert.strictEqual(failure.code, "orchestration_error");
    assert.notStrictEqual(failure, CoderHub.noGateway);
  }).pipe(Effect.provide(CoderHub.layer)),
);

it.effect("lends a transfer's bytes to the gateway in chunks until it answers", () =>
  Effect.gen(function* () {
    const hub = yield* CoderHub.CoderHub;
    const gateway = yield* subscribe(hub);
    const bytes = new Uint8Array(CODER_HUB_TRANSFER_CHUNK_BYTES * 2 + 5).map((_, i) => i % 251);
    let recorded: string | undefined;
    const transfer = yield* hub
      .transfer({
        environmentId: target,
        name: "a.bundle",
        mimeType: "application/x-git-bundle",
        bytes,
        beforeSend: (id) =>
          Effect.sync(() => {
            recorded = id;
          }),
      })
      .pipe(Effect.forkChild);
    const sent = yield* Queue.take(gateway);
    assert.deepStrictEqual(sent, {
      _tag: "Transfer",
      id: sent.id,
      environmentId: target,
      upload: {
        name: "a.bundle",
        mimeType: "application/x-git-bundle",
        sizeBytes: bytes.byteLength,
      },
    });
    const chunks = yield* Stream.runCollect(hub.transferRead(sent.id, "pending-1"));
    assert.strictEqual(recorded, "pending-1");
    assert.strictEqual(chunks.length, 3);
    assert.deepStrictEqual(
      new Uint8Array(Buffer.concat(chunks.map((chunk) => Buffer.from(chunk.dataBase64, "base64")))),
      bytes,
    );
    yield* hub.reply({
      _tag: "Transfer",
      id: sent.id,
      outcome: { _tag: "Success", value: { attachmentId: "pending-1" } },
    });
    assert.strictEqual(yield* Fiber.join(transfer), "pending-1");
    // Answered, so the bytes are gone.
    assert.strictEqual(
      (yield* Stream.runCollect(hub.transferRead(sent.id, "pending-1"))).length,
      0,
    );
  }).pipe(Effect.provide(CoderHub.layer)),
);

it.effect("sends no bytes if recording the replacement attachment fails", () =>
  Effect.gen(function* () {
    const hub = yield* CoderHub.CoderHub;
    const gateway = yield* subscribe(hub);
    const failure = new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "Cannot save.",
    });
    const transfer = yield* hub
      .transfer({
        environmentId: target,
        name: "a.bundle",
        mimeType: "application/x-git-bundle",
        bytes: new Uint8Array(3),
        beforeSend: () => Effect.fail(failure),
      })
      .pipe(Effect.flip, Effect.forkChild);
    const sent = yield* Queue.take(gateway);
    let chunks = 0;
    const refused = yield* hub.transferRead(sent.id, "replacement").pipe(
      Stream.runForEach(() =>
        Effect.sync(() => {
          chunks += 1;
        }),
      ),
      Effect.flip,
    );
    assert.deepStrictEqual(refused, failure);
    assert.strictEqual(chunks, 0);
    yield* hub.reply({ _tag: "Transfer", id: sent.id, outcome: { _tag: "Failure", failure } });
    assert.deepStrictEqual(yield* Fiber.join(transfer), failure);
  }).pipe(Effect.provide(CoderHub.layer)),
);

it.effect("refuses an empty or oversized transfer before asking the gateway", () =>
  Effect.gen(function* () {
    const hub = yield* CoderHub.CoderHub;
    const gateway = yield* subscribe(hub);
    for (const size of [0, CODER_HUB_TRANSFER_MAX_BYTES + 1]) {
      const failure = yield* hub
        .transfer({
          environmentId: target,
          name: "a",
          mimeType: "application/x-git-bundle",
          bytes: new Uint8Array(size),
        })
        .pipe(Effect.flip);
      assert.strictEqual(failure.code, "orchestration_error");
    }
    assert.strictEqual(yield* Queue.size(gateway), 0);
  }).pipe(Effect.provide(CoderHub.layer)),
);

it.effect("passes the gateway's refusal of a transfer back to the caller", () =>
  Effect.gen(function* () {
    const hub = yield* CoderHub.CoderHub;
    const gateway = yield* subscribe(hub);
    const transfer = yield* hub
      .transfer({
        environmentId: target,
        name: "a",
        mimeType: "application/x-git-bundle",
        bytes: new Uint8Array(3),
      })
      .pipe(Effect.flip, Effect.forkChild);
    const sent = yield* Queue.take(gateway);
    const failure = new OrchestratorMcpFailure({ code: "capability_denied", message: "No link." });
    yield* hub.reply({ _tag: "Transfer", id: sent.id, outcome: { _tag: "Failure", failure } });
    assert.deepStrictEqual(yield* Fiber.join(transfer), failure);
  }).pipe(Effect.provide(CoderHub.layer)),
);

const here = EnvironmentId.make("environment:here");

/** The hub handlers over a fake tool binding that records each call's scope. */
const invokeWith = (options: {
  readonly bound: boolean;
  readonly answer?: Effect.Effect<unknown, FileBridgeToolFailure>;
}) =>
  Effect.gen(function* () {
    const scopes: Array<McpInvocationContext.McpInvocationScope> = [];
    const tools = yield* T3ToolDispatch.T3ToolDispatch;
    if (options.bound) {
      yield* tools.bind({
        catalog: [],
        dispatch: () => Effect.die("unused dispatch"),
        invoke: (scope, request) => {
          scopes.push(scope);
          return options.answer ?? Effect.succeed({ tool: request.tool, params: request.params });
        },
      });
    }
    const handlers = yield* CoderHub.makeHandlers;
    const receive = (access: "read-only" | "approval-required") =>
      (
        handlers[CODER_HUB_RECEIVE_METHOD] as (
          payload: unknown,
        ) => Effect.Effect<CoderHubReceiveOutcome>
      )({
        link: { id: "laptop-to-box", label: "laptop", access },
        upload: { name: "a.bundle", mimeType: "application/x-git-bundle", sizeBytes: 3 },
      });
    const outcome = yield* (
      handlers[CODER_HUB_INVOKE_METHOD] as (payload: unknown) => Effect.Effect<CoderHubCallOutcome>
    )({
      link: { id: "laptop-to-box", label: "laptop", access: "approval-required" },
      tool: "t3_thread_read",
      arguments: { threadId: "thread-1" },
      sender: {
        environmentId: EnvironmentId.make("environment:laptop"),
        threadId: ThreadId.make("caller"),
        title: "Caller",
      },
      limits,
    });
    return { outcome, scopes, receive };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        CoderHub.layer,
        T3ToolDispatch.layer,
        PendingUploadOwners.layer,
        Layer.mock(AssetSigner.AssetSigner)({ sign: () => Effect.succeed("signature") }),
        ServerConfig.layerTest(process.cwd(), { prefix: "t3-coder-hub-" }).pipe(
          Layer.provide(NodeServices.layer),
        ),
        ServerSettings.layerTest({}),
        Layer.succeed(
          CoderEnvironment,
          CoderEnvironment.of({
            descriptor: {
              environmentId: here,
              label: "Box",
              platform: { os: "linux", arch: "x64" },
              serverVersion: "0.0.0",
              capabilities: CODER_ENVIRONMENT_CAPABILITIES,
            },
          }),
        ),
      ),
    ),
  );

it.effect("runs an invoked tool as the link's caller, capped by the calling agent's modes", () =>
  Effect.gen(function* () {
    const { outcome, scopes } = yield* invokeWith({ bound: true });
    assert.deepStrictEqual(outcome, {
      _tag: "Success",
      value: { tool: "t3_thread_read", params: { threadId: "thread-1" } },
    });
    const [scope] = scopes;
    assert.strictEqual(scope?.environmentId, here);
    assert.strictEqual(scope?.thread, undefined);
    // As upstream's `/mcp` scopes a linked environment's OAuth session.
    assert.deepStrictEqual(scope?.client, {
      sessionId: "coder-link:laptop-to-box",
      label: "laptop",
      access: "approval-required",
      linked: true,
      narrowedTo: limits,
      senderThread: {
        environmentId: EnvironmentId.make("environment:laptop"),
        threadId: ThreadId.make("caller"),
        title: "Caller",
        receiverLabel: "Box",
      },
    });
    assert.deepStrictEqual(
      [...(scope?.capabilities ?? [])],
      ["orchestration", "worktree", "pull-requests"],
    );
  }),
);

it.effect("asks the caller to retry while the tools are still starting", () =>
  Effect.gen(function* () {
    const { outcome } = yield* invokeWith({ bound: false });
    assert.strictEqual(outcome._tag, "Failure");
    if (outcome._tag === "Failure") {
      assert.strictEqual(outcome.failure.code, "orchestration_error");
    }
  }),
);

it.effect("passes the tool's own failure back, and names any other one", () =>
  Effect.gen(function* () {
    const declared = new OrchestratorMcpFailure({
      code: "thread_not_found",
      message: "No such thread.",
    });
    const passed = yield* invokeWith({
      bound: true,
      answer: Effect.fail(
        new FileBridgeToolFailure({
          value: { _tag: "OrchestratorMcpFailure", code: declared.code, message: declared.message },
        }),
      ),
    });
    assert.strictEqual(passed.outcome._tag, "Failure");
    if (passed.outcome._tag === "Failure") {
      assert.strictEqual(passed.outcome.failure.code, "thread_not_found");
      assert.strictEqual(passed.outcome.failure.message, "No such thread.");
    }
    const other = yield* invokeWith({
      bound: true,
      answer: Effect.fail(
        new FileBridgeToolFailure({ value: { error: "UnknownTool", message: "Unknown T3 tool." } }),
      ),
    });
    assert.strictEqual(other.outcome._tag, "Failure");
    if (other.outcome._tag === "Failure") {
      assert.strictEqual(other.outcome.failure.code, "orchestration_error");
      assert.strictEqual(other.outcome.failure.message, "Unknown T3 tool.");
    }
  }),
);

it.effect("accepts a transfer over a link with an upload URL, unless the link is read-only", () =>
  Effect.gen(function* () {
    const { receive } = yield* invokeWith({ bound: true });
    const accepted = yield* receive("approval-required");
    assert.strictEqual(accepted._tag, "Success");
    if (accepted._tag === "Success") {
      assert.match(accepted.relativeUrl, /^\/api\/attachments\/upload\/[\w.-]+\.signature$/);
      assert.isNotEmpty(accepted.attachmentId);
    }
    const readOnly = yield* receive("read-only");
    assert.strictEqual(readOnly._tag, "Failure");
    if (readOnly._tag === "Failure") assert.strictEqual(readOnly.failure.code, "capability_denied");
  }),
);
