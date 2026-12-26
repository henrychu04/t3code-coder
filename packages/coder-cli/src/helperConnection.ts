// oxlint-disable effecttsgo/global-timers -- Coder: negotiation and stderr-report timers run in Node stream callbacks.
// oxlint-disable effecttsgo/global-json-in-effect -- Coder: encodes RPC frames for the helper's newline-delimited stdio.
// oxlint-disable effecttsgo/node-builtin-import -- This module adapts Node child processes to Effect.
import {
  spawn,
  type ChildProcessWithoutNullStreams,
  type SpawnOptionsWithoutStdio,
} from "node:child_process";
import { StringDecoder } from "node:string_decoder";

import type { ExecutionEnvironmentDescriptor } from "@t3tools/contracts/environment";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { ServerConfig } from "@t3tools/contracts/server";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";

import {
  REMOTE_HELPER_INSTALL_REQUIRED_SENTINEL,
  REMOTE_PREFLIGHT_FAILED_PREFIX,
  type CoderInvocation,
} from "./command.ts";
import { terminateChildProcess } from "./processTermination.ts";
import {
  CODER_HELPER_INFO_METHOD,
  CODER_HELPER_PROTOCOL_VERSION,
  CODER_HELPER_SHUTDOWN_METHOD,
  CODER_RPC_FRAME_MAX_BYTES,
  CoderHelperInfo,
} from "./rpc.ts";

const MAX_HELPER_LINE_BYTES = CODER_RPC_FRAME_MAX_BYTES;
const MAX_HELPER_ERROR_BYTES = 32 * 1024;
const MAX_HELPER_PREAMBLE_BYTES = 32 * 1024;
const PREAMBLE_TAIL_CHARS = 2 * 1024;
const DEFAULT_NEGOTIATION_TIMEOUT_MS = 60_000;
// The first connection may provision Node.js through Nix before the helper is ready.
const DEFAULT_PREFLIGHT_TIMEOUT_MS = 5 * 60_000;
const PREFLIGHT_TIMEOUT_MESSAGE =
  "Coder workspace preflight timed out. Check that the workspace is running. On first connection, its configured nixpkgs and Nix substituters must be reachable.";
const DEFAULT_TERMINATION_GRACE_MS = 5_000;
const NEGOTIATION_TIMEOUT_MESSAGE = "Timed out while negotiating with the Coder workspace helper.";
// A helper that fails to start prints a multi-line report and exits; wait this long for the rest.
const STARTUP_FAILURE_GRACE_MS = 1_000;
const STARTUP_FAILURE_REPORT_CHARS = 8 * 1024;
const STARTUP_FAILURE_MESSAGE_CHARS = 500;
const LOG_HEADER = /^\[[\d:.]+\] [A-Z]+ \(#\d+\): /;

/**
 * A helper that fails to start reports its error on stdout: Effect's runMain logs it outside the
 * helper's LogToStderr setting, and the launch discards stderr. Keeps the first line and the
 * innermost `[cause]:` line of that report.
 */
function summarizeHelperStartupFailure(report: string): string {
  const lines = report.split("\n").map((line) => line.trim());
  const first = (lines.find((line) => line.length > 0) ?? "").replace(LOG_HEADER, "");
  const cause = lines
    .findLast((line) => line.startsWith("[cause]:"))
    ?.slice("[cause]:".length)
    .trim();
  return `Coder helper failed to start: ${first}${cause === undefined || cause.length === 0 ? "" : ` (${cause})`}`.slice(
    0,
    STARTUP_FAILURE_MESSAGE_CHARS,
  );
}

// oxlint-disable-next-line effecttsgo/extends-native-error -- Coder: native error the gateway matches with instanceof and renders by message at the HTTP boundary.
export class CoderHelperConnectionError extends Error {
  readonly _tag = "CoderHelperConnectionError";

  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "CoderHelperConnectionError";
  }
}

/** The workspace's installed helper is missing or differs from this gateway's bundle. */
export class CoderHelperInstallRequiredError extends CoderHelperConnectionError {
  readonly installRequired = true;

  constructor() {
    super("The workspace helper must be installed before it can start.");
    this.name = "CoderHelperInstallRequiredError";
  }
}

export interface CoderHelperExit {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly expected: boolean;
  readonly reason?: string;
}

export interface CoderHelperConnection {
  readonly info: CoderHelperInfo & { readonly environment: ExecutionEnvironmentDescriptor };
  readonly closed: Effect.Effect<CoderHelperExit>;
  readonly sendRpc: (message: unknown) => Effect.Effect<void, CoderHelperConnectionError>;
  /** Whether the helper's stdin has more queued than its buffer allows; see `drained`. */
  readonly needsDrain: () => boolean;
  /**
   * Resolves once the helper's stdin has drained, immediately when nothing is queued. Callers that
   * forward a stream of requests wait on it so a slow helper pushes back instead of buffering.
   */
  readonly drained: Effect.Effect<void>;
  readonly onRpcMessage: (listener: (message: unknown) => void) => () => void;
  readonly close: Effect.Effect<void>;
  /** Bytes written to and read from this helper's stdio, for the connection diagnostics. */
  readonly traffic?: () => CoderHelperTraffic;
}

export interface CoderHelperTraffic {
  readonly sentBytes: number;
  readonly receivedBytes: number;
}

function parseServerConfigResponse(value: unknown): ServerConfig {
  if (
    !Predicate.isObject(value) ||
    value._tag !== "Exit" ||
    value.requestId !== "gateway-config" ||
    !Predicate.isObject(value.exit) ||
    value.exit._tag !== "Success"
  ) {
    throw new Error("Coder helper returned an invalid server configuration response.");
  }
  return Schema.decodeUnknownSync(ServerConfig)(value.exit.value);
}

type SpawnCoderProcess = (
  executable: string,
  args: readonly string[],
  options: SpawnOptionsWithoutStdio,
) => ChildProcessWithoutNullStreams;

interface ManagedCoderProcess {
  readonly child: ChildProcessWithoutNullStreams;
  readonly exit: Deferred.Deferred<{
    readonly code: number | null;
    readonly signal: NodeJS.Signals | null;
    readonly error?: Error;
  }>;
  closeRequested: boolean;
  /** The helper answered negotiation, so it serves the shutdown request. */
  negotiated: boolean;
  unexpectedExitReason: string | undefined;
  stderr: string;
}

export function isExpectedCoderHelperExit(
  code: number | null,
  signal: NodeJS.Signals | null,
  closeRequested: boolean,
): boolean {
  return (
    closeRequested || code === 0 || code === 130 || signal === "SIGINT" || signal === "SIGTERM"
  );
}

function parseInfoResponse(value: unknown): CoderHelperInfo {
  if (
    !Predicate.isObject(value) ||
    value._tag !== "Exit" ||
    value.requestId !== "gateway-info" ||
    !Predicate.isObject(value.exit)
  ) {
    throw new Error("Coder helper returned an invalid negotiation response.");
  }
  if (value.exit._tag !== "Success") {
    throw new Error("Coder helper rejected protocol negotiation.");
  }
  return Schema.decodeUnknownSync(CoderHelperInfo)(value.exit.value);
}

const SHUTDOWN_REQUEST = `${JSON.stringify({
  _tag: "Request",
  id: "gateway-shutdown",
  tag: CODER_HELPER_SHUTDOWN_METHOD,
  payload: {},
  headers: [],
})}\n`;

const terminateCoderProcess = (
  process: ManagedCoderProcess,
  terminationGraceMs: number,
): Effect.Effect<void> =>
  Effect.suspend(() => {
    process.closeRequested = true;
    if (Deferred.isDoneUnsafe(process.exit)) return Effect.void;
    const { stdin } = process.child;
    const endStdin = (line?: string) => {
      try {
        if (line !== undefined && !stdin.destroyed && !stdin.writableEnded) stdin.write(line);
        stdin.end();
      } catch {
        /* Signals follow. */
      }
    };
    // A negotiated helper is asked to exit, so `coder ssh` ends its session itself; before that,
    // or once stdin can no longer carry the request, only signals stop the launch.
    const canRequestExit = process.negotiated && !stdin.destroyed && !stdin.writableEnded;
    if (!canRequestExit) endStdin();
    return terminateChildProcess({
      child: process.child,
      exit: process.exit,
      graceMs: terminationGraceMs,
      ...(canRequestExit ? { requestExit: () => endStdin(SHUTDOWN_REQUEST) } : {}),
    });
  });

function acquireCoderProcess(
  invocation: CoderInvocation,
  spawnProcess: SpawnCoderProcess,
  environment: NodeJS.ProcessEnv | undefined,
  terminationGraceMs: number,
): Effect.Effect<ManagedCoderProcess, CoderHelperConnectionError, Scope.Scope> {
  return Effect.acquireRelease(
    Effect.gen(function* () {
      const exit = yield* Deferred.make<{
        readonly code: number | null;
        readonly signal: NodeJS.Signals | null;
        readonly error?: Error;
      }>();
      return yield* Effect.try({
        try: () => {
          const child = spawnProcess(invocation.executable, invocation.args, {
            shell: false,
            stdio: ["pipe", "pipe", "pipe"],
            windowsHide: true,
            ...(environment === undefined ? {} : { env: environment }),
          });
          const process: ManagedCoderProcess = {
            child,
            exit,
            closeRequested: false,
            negotiated: false,
            unexpectedExitReason: undefined,
            stderr: "",
          };
          child.once("exit", (code, signal) => {
            Deferred.doneUnsafe(process.exit, Effect.succeed({ code, signal }));
          });
          child.on("error", (error) => {
            if (child.pid === undefined) {
              Deferred.doneUnsafe(
                process.exit,
                Effect.succeed({ code: null, signal: null, error }),
              );
            }
          });
          child.stderr.on("data", (chunk: Buffer) => {
            if (process.stderr.length >= MAX_HELPER_ERROR_BYTES) return;
            process.stderr += chunk
              .toString("utf8")
              .slice(0, MAX_HELPER_ERROR_BYTES - process.stderr.length);
          });
          return process;
        },
        catch: (cause) =>
          new CoderHelperConnectionError("Coder workspace helper could not start.", { cause }),
      });
    }),
    (process) => terminateCoderProcess(process, terminationGraceMs),
  );
}

export function connectCoderHelper(
  invocation: CoderInvocation,
  options?: {
    readonly environment?: NodeJS.ProcessEnv;
    readonly negotiationTimeoutMs?: number;
    /** Time allowed before the ready sentinel, which covers the workspace preflight. */
    readonly preflightTimeoutMs?: number;
    /** Called once the launch prints the ready sentinel, after the workspace preflight. */
    readonly onReady?: () => void;
    readonly readySentinel?: string;
    readonly spawnProcess?: SpawnCoderProcess;
    readonly terminationGraceMs?: number;
    /** Aborting before negotiation completes stops the child and fails the connection. */
    readonly signal?: AbortSignal;
  },
): Effect.Effect<CoderHelperConnection, CoderHelperConnectionError, Scope.Scope> {
  return Effect.gen(function* () {
    const terminationGraceMs = options?.terminationGraceMs ?? DEFAULT_TERMINATION_GRACE_MS;
    const process = yield* acquireCoderProcess(
      invocation,
      options?.spawnProcess ?? spawn,
      options?.environment,
      terminationGraceMs,
    );
    const { child } = process;
    const rpcListeners = new Set<(message: unknown) => void>();
    const negotiationTimeoutMs = options?.negotiationTimeoutMs ?? DEFAULT_NEGOTIATION_TIMEOUT_MS;
    const runFork = yield* FiberSet.makeRuntime<never, void, never>();

    const connection = yield* Effect.callback<CoderHelperConnection, CoderHelperConnectionError>(
      (resume) => {
        const decoder = new StringDecoder("utf8");
        let sentBytes = 0;
        let receivedBytes = 0;
        let stdout = "";
        let stdoutBytes = 0;
        let settled = false;
        let negotiated = false;
        let ready = options?.readySentinel === undefined;
        let preambleBytes = 0;
        let preambleTail = "";
        let helperInfo: CoderHelperInfo | undefined;
        // Set once a pre-negotiation line is not JSON: the helper's startup failure report.
        let startupFailureReport: string | undefined;
        const startupFailureMessage = () =>
          summarizeHelperStartupFailure(`${startupFailureReport ?? ""}${stdout}`);

        let negotiationTimer: ReturnType<typeof setTimeout> | undefined;
        const cleanupNegotiation = () => {
          if (negotiationTimer !== undefined) clearTimeout(negotiationTimer);
          negotiationTimer = undefined;
          child.off("error", onError);
          child.off("exit", onEarlyExit);
          options?.signal?.removeEventListener("abort", onAbort);
        };
        const fail = (cause: unknown) => {
          if (settled) return;
          settled = true;
          cleanupNegotiation();
          resume(
            Effect.fail(
              cause instanceof CoderHelperConnectionError
                ? cause
                : new CoderHelperConnectionError(
                    cause instanceof Error
                      ? cause.message
                      : "Coder workspace helper negotiation failed.",
                    { cause },
                  ),
            ),
          );
        };
        const terminateForFailure = (reason: string, cause?: unknown): void => {
          if (process.closeRequested) return;
          if (negotiated) {
            process.unexpectedExitReason = reason;
          } else {
            fail(cause ?? new Error(reason));
          }
          runFork(terminateCoderProcess(process, terminationGraceMs));
        };
        const onError = (cause: Error) => fail(cause);
        const onAbort = () => terminateForFailure("Coder workspace connection was cancelled.");
        const startTimer = (timeoutMs: number, message: string) => {
          if (negotiationTimer !== undefined) clearTimeout(negotiationTimer);
          negotiationTimer = setTimeout(() => {
            negotiationTimer = undefined;
            terminateForFailure(message);
          }, timeoutMs);
        };
        const onEarlyExit = (code: number | null, signal: NodeJS.Signals | null) => {
          const report = () => {
            if (!ready) {
              // Coder's own failures (and login-shell errors) print before the ready sentinel.
              const detail = [
                `${preambleTail}${stdout.slice(0, PREAMBLE_TAIL_CHARS)}`.trim(),
                process.stderr.trim(),
              ]
                .filter((value) => value.length > 0)
                .join("\n");
              fail(
                new Error(
                  `Coder workspace preflight exited with code ${String(code)} (${String(signal)}).${detail.length === 0 ? "" : ` ${detail}`}`,
                ),
              );
              return;
            }
            if (startupFailureReport !== undefined) {
              fail(new Error(startupFailureMessage()));
              return;
            }
            const detail = process.stderr.trim();
            fail(
              new Error(
                `Coder workspace helper exited before negotiation completed (code ${String(code)}, signal ${String(signal)}).${detail.length === 0 ? "" : ` ${detail}`}`,
              ),
            );
          };
          // Output written just before exit can still be in the pipe; read it first.
          if (child.stdout.readableEnded) {
            report();
            return;
          }
          const timer = setTimeout(report, 200);
          child.stdout.once("end", () => {
            clearTimeout(timer);
            report();
          });
        };
        const writeInfoRequest = () => {
          child.stdin.write(
            `${JSON.stringify({
              _tag: "Request",
              id: "gateway-info",
              tag: CODER_HELPER_INFO_METHOD,
              payload: { protocolVersion: CODER_HELPER_PROTOCOL_VERSION },
              headers: [],
            })}\n`,
          );
        };
        const onStdout = (chunk: Buffer) => {
          // Only the new text can hold a newline, and the byte count is kept incrementally, so a
          // large frame arriving in many chunks costs linear time.
          const scanFrom = stdout.length;
          stdout += decoder.write(chunk);
          stdoutBytes += chunk.byteLength;
          receivedBytes += chunk.byteLength;
          let newline = stdout.indexOf("\n", scanFrom);
          while (newline !== -1) {
            const line = stdout.slice(0, newline);
            stdout = stdout.slice(newline + 1);
            const lineBytes = Buffer.byteLength(line, "utf8") + 1;
            stdoutBytes = Math.max(0, stdoutBytes - lineBytes);
            if (lineBytes > MAX_HELPER_LINE_BYTES) {
              terminateForFailure(
                negotiated
                  ? "Coder helper emitted an oversized RPC message."
                  : "Coder helper negotiation response is too large.",
              );
              return;
            }
            if (!ready) {
              preambleBytes += lineBytes;
              if (preambleBytes > MAX_HELPER_PREAMBLE_BYTES) {
                terminateForFailure("Coder helper readiness preamble is too large.");
                return;
              }
              const preambleLine = line.trim();
              if (preambleLine.startsWith(REMOTE_PREFLIGHT_FAILED_PREFIX)) {
                terminateForFailure(
                  preambleLine.slice(REMOTE_PREFLIGHT_FAILED_PREFIX.length).slice(0, 500),
                );
                return;
              }
              if (preambleLine === REMOTE_HELPER_INSTALL_REQUIRED_SENTINEL) {
                terminateForFailure(
                  "The workspace helper must be installed before it can start.",
                  new CoderHelperInstallRequiredError(),
                );
                return;
              }
              if (line.trimEnd() !== options?.readySentinel) {
                preambleTail = `${preambleTail}${preambleLine}\n`.slice(-PREAMBLE_TAIL_CHARS);
              }
              if (line.trimEnd() === options?.readySentinel) {
                ready = true;
                options?.onReady?.();
                startTimer(negotiationTimeoutMs, NEGOTIATION_TIMEOUT_MESSAGE);
                writeInfoRequest();
              }
              newline = stdout.indexOf("\n");
              continue;
            }
            if (startupFailureReport !== undefined) {
              startupFailureReport = `${startupFailureReport}${line}\n`.slice(
                0,
                STARTUP_FAILURE_REPORT_CHARS,
              );
              newline = stdout.indexOf("\n");
              continue;
            }
            let message: unknown;
            try {
              message = JSON.parse(line) as unknown;
            } catch (cause) {
              if (negotiated) {
                terminateForFailure("Coder helper emitted a malformed RPC message.", cause);
                return;
              }
              // Read the rest of the report until the helper exits or the grace period ends.
              startupFailureReport = `${line}\n`;
              if (negotiationTimer !== undefined) clearTimeout(negotiationTimer);
              negotiationTimer = setTimeout(() => {
                negotiationTimer = undefined;
                terminateForFailure(startupFailureMessage());
              }, STARTUP_FAILURE_GRACE_MS);
              newline = stdout.indexOf("\n");
              continue;
            }
            if (!negotiated) {
              try {
                if (helperInfo === undefined) {
                  helperInfo = parseInfoResponse(message);
                  child.stdin.write(
                    `${JSON.stringify({
                      _tag: "Request",
                      id: "gateway-config",
                      tag: WS_METHODS.serverGetConfig,
                      payload: {},
                      headers: [],
                    })}\n`,
                  );
                  newline = stdout.indexOf("\n");
                  continue;
                }
                const serverConfig = parseServerConfigResponse(message);
                negotiated = true;
                process.negotiated = true;
                settled = true;
                cleanupNegotiation();
                resume(
                  Effect.succeed({
                    info: { ...helperInfo, environment: serverConfig.environment },
                    closed: Deferred.await(process.exit).pipe(
                      Effect.map(({ code, signal }) => ({
                        code,
                        signal,
                        expected:
                          process.unexpectedExitReason === undefined &&
                          isExpectedCoderHelperExit(code, signal, process.closeRequested),
                        ...(process.unexpectedExitReason === undefined
                          ? {}
                          : { reason: process.unexpectedExitReason }),
                      })),
                    ),
                    sendRpc: (rpcMessage) =>
                      Effect.try({
                        try: () => {
                          if (
                            process.closeRequested ||
                            child.stdin.destroyed ||
                            child.stdin.writableEnded
                          ) {
                            throw new Error("Coder workspace helper is disconnected.");
                          }
                          const encoded = JSON.stringify(rpcMessage);
                          const encodedBytes = Buffer.byteLength(encoded, "utf8");
                          if (encodedBytes > MAX_HELPER_LINE_BYTES) {
                            throw new Error("Coder helper RPC request is too large.");
                          }
                          child.stdin.write(`${encoded}\n`);
                          sentBytes += encodedBytes + 1;
                        },
                        catch: (cause) =>
                          new CoderHelperConnectionError(
                            cause instanceof Error
                              ? cause.message
                              : "Coder helper RPC request failed.",
                            { cause },
                          ),
                      }),
                    needsDrain: () =>
                      child.stdin.writableNeedDrain &&
                      !child.stdin.destroyed &&
                      !child.stdin.writableEnded,
                    drained: Effect.callback<void>((resumeWritable) => {
                      if (
                        !child.stdin.writableNeedDrain ||
                        child.stdin.destroyed ||
                        child.stdin.writableEnded
                      ) {
                        resumeWritable(Effect.void);
                        return;
                      }
                      const done = () => {
                        child.stdin.off("drain", done);
                        child.stdin.off("close", done);
                        child.stdin.off("error", done);
                        resumeWritable(Effect.void);
                      };
                      child.stdin.once("drain", done);
                      child.stdin.once("close", done);
                      child.stdin.once("error", done);
                      return Effect.sync(() => {
                        child.stdin.off("drain", done);
                        child.stdin.off("close", done);
                        child.stdin.off("error", done);
                      });
                    }),
                    onRpcMessage: (listener) => {
                      rpcListeners.add(listener);
                      return () => rpcListeners.delete(listener);
                    },
                    close: terminateCoderProcess(process, terminationGraceMs),
                    traffic: () => ({ sentBytes, receivedBytes }),
                  }),
                );
              } catch (cause) {
                terminateForFailure(
                  "Coder helper returned an invalid negotiation response.",
                  cause,
                );
                return;
              }
            } else {
              for (const listener of rpcListeners) {
                try {
                  listener(message);
                } catch {
                  // A consumer failure must not be misclassified as malformed helper RPC.
                }
              }
            }
            newline = stdout.indexOf("\n");
          }
          if (stdoutBytes > MAX_HELPER_LINE_BYTES) {
            terminateForFailure(
              negotiated
                ? "Coder helper emitted an oversized RPC message."
                : "Coder helper negotiation response is too large.",
            );
          }
        };
        const onStdinError = (cause: Error) => {
          terminateForFailure("Coder workspace helper stdin failed.", cause);
        };

        child.once("error", onError);
        child.once("exit", onEarlyExit);
        child.stdin.on("error", onStdinError);
        child.stdout.on("data", onStdout);
        if (options?.signal?.aborted) {
          onAbort();
        } else {
          options?.signal?.addEventListener("abort", onAbort, { once: true });
        }
        if (settled) {
          // Already cancelled: the abort failed the connection and is stopping the child.
        } else if (ready) {
          startTimer(negotiationTimeoutMs, NEGOTIATION_TIMEOUT_MESSAGE);
          writeInfoRequest();
        } else {
          startTimer(
            options?.preflightTimeoutMs ?? DEFAULT_PREFLIGHT_TIMEOUT_MS,
            PREFLIGHT_TIMEOUT_MESSAGE,
          );
        }

        return Effect.sync(() => {
          cleanupNegotiation();
          child.stdin.off("error", onStdinError);
          child.stdout.off("data", onStdout);
        });
      },
    );

    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        rpcListeners.clear();
        child.stdout.removeAllListeners("data");
        child.stderr.removeAllListeners("data");
        child.stdin.removeAllListeners("error");
      }),
    );
    return connection;
  });
}
