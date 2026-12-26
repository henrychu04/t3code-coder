import type { CoderHelperConnection } from "@t3tools/coder-cli/helperConnection";
import {
  CODER_HUB_RECEIVE_METHOD,
  CODER_HUB_TRANSFER_READ_METHOD,
  type CoderHubCallOutcome,
  CoderHubReceiveOutcome,
  type CoderHubTransferUpload,
} from "@t3tools/coder-cli/rpc";
import type {
  CoderServeAssetInput,
  CoderWriteRequestBodyInput,
} from "@t3tools/contracts/coderAssets";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { callHelper } from "./assetProxy.ts";

const decodeReceive = Schema.decodeUnknownSync(CoderHubReceiveOutcome);

let nextTransferRequestId = 0;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const failed = (message: string): CoderHubCallOutcome => ({
  _tag: "Failure",
  failure: new OrchestratorMcpFailure({ code: "orchestration_error", message }),
});

export interface HubTransferInput {
  /** The workspace that asked; its open `Transfer` request's id names the bytes there. */
  readonly source: CoderHelperConnection;
  readonly target: CoderHelperConnection;
  readonly transferId: string;
  readonly upload: CoderHubTransferUpload;
  readonly link: { readonly id: string; readonly label: string; readonly access: string };
  readonly targetName: string;
  /** Aborted when either helper goes away; in-flight reads and the upload are interrupted. */
  readonly signal: AbortSignal;
}

/**
 * Coder: carries one file between two workspace helpers the gateway holds. The target mints an
 * attachment upload URL (`coder.hub.receive`) and runs upstream's upload route for it
 * (`coder.serveAsset`); the gateway reads the source's bytes (`coder.hub.transferRead`) one chunk
 * at a time and writes each to the route (`coder.writeRequestBody`) before acknowledging the
 * next, so at most one chunk is in gateway memory and nothing is staged on disk. Settles with
 * the pending attachment's id there, or the failure the source's agent sees.
 */
export async function transferBetweenHelpers(
  input: HubTransferInput,
): Promise<CoderHubCallOutcome> {
  const { source, target, upload, targetName, signal } = input;
  if (signal.aborted) return failed(`Workspace ${targetName} disconnected.`);

  let received: CoderHubReceiveOutcome;
  let onReceiveAbort = () => {};
  try {
    const aborted = new Promise<"aborted">((resolve) => {
      onReceiveAbort = () => resolve("aborted");
      signal.addEventListener("abort", onReceiveAbort, { once: true });
    });
    const exit = await Promise.race([
      callHelper(target, CODER_HUB_RECEIVE_METHOD, { link: input.link, upload }),
      aborted,
    ]);
    if (exit === "aborted") return failed(`Workspace ${targetName} disconnected.`);
    if (exit._tag !== "Success") throw new Error("receive failed");
    received = decodeReceive(exit.value);
  } catch {
    return failed(`Workspace ${targetName} could not accept the file.`);
  } finally {
    signal.removeEventListener("abort", onReceiveAbort);
  }
  if (received._tag === "Failure") return { _tag: "Failure", failure: received.failure };
  const { attachmentId, relativeUrl } = received;

  const uploadId = `gateway-transfer:${String(nextTransferRequestId++)}`;
  const readId = `gateway-transfer:${String(nextTransferRequestId++)}`;
  const bodyId = `gateway-transfer-body:${String(nextTransferRequestId++)}`;
  const send = (connection: CoderHelperConnection, message: unknown) =>
    void Effect.runPromiseExit(connection.sendRpc(message));

  return new Promise<CoderHubCallOutcome>((resolve) => {
    let settled = false;
    let status: number | undefined;
    let sent = 0;
    let reading: Promise<void> = Promise.resolve();

    const settle = (outcome: CoderHubCallOutcome) => {
      if (settled) return;
      settled = true;
      unsubscribeTarget();
      unsubscribeSource();
      signal.removeEventListener("abort", onAbort);
      resolve(outcome);
    };
    const fail = (message: string) => {
      send(source, { _tag: "Interrupt", requestId: readId });
      send(target, { _tag: "Interrupt", requestId: uploadId });
      settle(failed(message));
    };
    const onAbort = () => fail(`Workspace ${targetName} disconnected before the file arrived.`);
    signal.addEventListener("abort", onAbort);

    const writeBody = async (dataBase64: string, done: boolean) => {
      const body: CoderWriteRequestBodyInput = { bodyId, dataBase64, done };
      const exit = await callHelper(target, WS_METHODS.coderWriteRequestBody, body);
      if (exit._tag !== "Success") throw new Error("The workspace refused the file.");
    };

    // The upload route's answer: 204 once the whole file is stored as a pending attachment.
    const unsubscribeTarget = target.onRpcMessage((message) => {
      if (!isRecord(message) || message.requestId !== uploadId) return;
      if (message._tag === "Chunk" && Array.isArray(message.values)) {
        for (const value of message.values) {
          if (isRecord(value) && value._tag === "head" && typeof value.status === "number") {
            status = value.status;
          }
        }
        send(target, { _tag: "Ack", requestId: uploadId });
      } else if (message._tag === "Exit") {
        const exit = message.exit;
        if (isRecord(exit) && exit._tag === "Success" && status === 204) {
          settle({ _tag: "Success", value: { attachmentId } });
        } else {
          fail(
            `Workspace ${targetName} refused the file${status === undefined ? "" : ` (HTTP ${status})`}.`,
          );
        }
      }
    });

    // A chunk is checked as it arrives, not once the queue reaches it: a source that sends
    // before its ack or past the declared size fails the transfer before anything piles up here.
    let awaitingAck = false;
    const unsubscribeSource = source.onRpcMessage((message) => {
      if (!isRecord(message) || message.requestId !== readId || settled) return;
      if (message._tag === "Chunk") {
        const values: ReadonlyArray<unknown> = Array.isArray(message.values) ? message.values : [];
        if (
          awaitingAck ||
          !Array.isArray(message.values) ||
          !values.every((value) => isRecord(value) && typeof value.dataBase64 === "string")
        ) {
          fail(`The file could not be carried to workspace ${targetName}.`);
          return;
        }
        for (const value of values as ReadonlyArray<{ readonly dataBase64: string }>) {
          sent += Buffer.byteLength(value.dataBase64, "base64");
        }
        if (sent > upload.sizeBytes) {
          fail(`The file could not be carried to workspace ${targetName}.`);
          return;
        }
        awaitingAck = true;
      }
      reading = reading.then(async () => {
        if (settled) return;
        try {
          if (message._tag === "Chunk" && Array.isArray(message.values)) {
            for (const value of message.values as ReadonlyArray<{ readonly dataBase64: string }>) {
              await writeBody(value.dataBase64, false);
              if (settled) return;
            }
            awaitingAck = false;
            send(source, { _tag: "Ack", requestId: readId });
          } else if (message._tag === "Exit") {
            const exit = message.exit;
            if (!isRecord(exit) || exit._tag !== "Success" || sent !== upload.sizeBytes) {
              throw new Error("The file could not be read in full.");
            }
            await writeBody("", true);
          }
        } catch {
          fail(`The file could not be carried to workspace ${targetName}.`);
        }
      });
    });

    const uploadRequest: CoderServeAssetInput = {
      method: "POST",
      path: relativeUrl,
      contentType: upload.mimeType,
      contentLength: upload.sizeBytes,
      bodyId,
    };
    send(target, {
      _tag: "Request",
      id: uploadId,
      tag: WS_METHODS.coderServeAsset,
      payload: uploadRequest,
      headers: [],
    });
    send(source, {
      _tag: "Request",
      id: readId,
      tag: CODER_HUB_TRANSFER_READ_METHOD,
      payload: { id: input.transferId, attachmentId },
      headers: [],
    });
    if (signal.aborted) onAbort();
  });
}
