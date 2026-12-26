/**
 * Upstream's credential registry for provider sessions.
 *
 * Coder: MCP is disabled for both providers and the helper opens no listener, so a credential is
 * a private workspace file bridge (`bridge/FileBridge.ts`) instead of an HTTP bearer token. The
 * registry keeps upstream's lifecycle: the provider session manager issues one credential per
 * thread and session, reuses it across turns, and revokes it when the session is released, the
 * thread is archived or deleted, or the helper stops. Revoking a credential closes its bridge.
 * A thread's bridge directory keeps one name across sessions, so the command in its history stays
 * valid; the manager revokes the thread's old credential before issuing the next.
 *
 * @module mcp/McpSessionRegistry
 */
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Coder: a synchronous name hash for the bridge directory.
import * as NodeCrypto from "node:crypto";

import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SynchronizedRef from "effect/SynchronizedRef";

import * as CoderEnvironment from "../coderEnvironment.ts";
import { createFileBridge, type FileBridge } from "./bridge/FileBridge.ts";
import * as T3ToolDispatch from "./bridge/T3ToolDispatch.ts";
import type * as McpInvocationContext from "./McpInvocationContext.ts";
import type * as McpProviderSession from "@t3tools/provider-core/server/mcpSession";
import { routineSpan } from "@t3tools/shared/observability";

export interface McpCredentialRequest {
  readonly threadId: ThreadId;
  readonly providerInstanceId: ProviderInstanceId;
  readonly browserToolsAvailable?: boolean;
  readonly capabilities?: ReadonlySet<McpInvocationContext.McpCapability>;
  readonly subagent?: boolean;
}

export interface McpIssuedCredential {
  readonly config: McpProviderSession.McpProviderSessionConfig;
}

export interface McpSessionRegistryShape {
  readonly issue: (request: McpCredentialRequest) => Effect.Effect<McpIssuedCredential>;
  readonly resolve: (
    rawToken: string,
  ) => Effect.Effect<McpInvocationContext.McpThreadInvocationScope | undefined>;
  readonly touch: (threadId: ThreadId) => Effect.Effect<void>;
  readonly revokeProviderSession: (providerSessionId: string) => Effect.Effect<void>;
  readonly revokeThread: (threadId: ThreadId) => Effect.Effect<void>;
  readonly revokeAll: Effect.Effect<void>;
}

export class McpSessionRegistry extends Context.Service<
  McpSessionRegistry,
  McpSessionRegistryShape
>()("t3/mcp/McpSessionRegistry") {}

interface AliveMark {
  readonly wallMs: number;
  readonly monotonicMs: number;
}

interface CredentialRecord {
  readonly scope: McpInvocationContext.McpThreadInvocationScope;
  readonly bridge: FileBridge | undefined;
  readonly lastAlive: AliveMark;
  /** Set when a request finds the token idle; only `touch` clears it, whatever the clocks do. */
  readonly expired: boolean;
}

/**
 * Idle credentials stop resolving. As upstream's, records stay until explicit revocation: a
 * trusted provider turn can refresh the credential its subprocess still holds; tool calls cannot.
 */
const DEFAULT_LIVENESS_WINDOW_MS = 24 * 60 * 60 * 1_000;

/** Plain paths stay unquoted so the command is also a usable permission-rule prefix. */
const shellWord = (value: string) =>
  /^[A-Za-z0-9@%+=:,./_-]+$/u.test(value) ? value : "'" + value.replaceAll("'", "'\\''") + "'";

/**
 * Thread ids are free-form, so the directory name is a hash. The environment id keeps two servers
 * in one workspace apart; both ids persist, so the name survives helper restarts.
 */
const bridgeName = (environmentId: string, threadId: string) =>
  `t3-tools-${NodeCrypto.createHash("sha256").update(`${environmentId}\0${threadId}`).digest("hex").slice(0, 20)}`;

/** Coder: a bridge directory could not be created; the session runs without T3 tools. */
class T3ToolBridgeUnavailableError extends Schema.TaggedError<T3ToolBridgeUnavailableError>()(
  "T3ToolBridgeUnavailableError",
  { cause: Schema.Defect() },
) {}

// The larger elapsed reading wins: stepping the wall clock back cannot extend a token,
// and wall time that passes while the host sleeps still counts.
const idleMs = (since: AliveMark, now: AliveMark): number =>
  Math.max(now.wallMs - since.wallMs, now.monotonicMs - since.monotonicMs);

const latestAliveMark = (previous: AliveMark, next: AliveMark): AliveMark => ({
  wallMs: next.wallMs,
  monotonicMs: Math.max(previous.monotonicMs, next.monotonicMs),
});

const makeWithOptions = Effect.fn("McpSessionRegistry.make")(function* (
  options: { readonly livenessWindowMs?: number; readonly bridgeParent?: string } = {},
) {
  const random = yield* SecureRandom.SecureRandom;
  const environment = yield* CoderEnvironment.CoderEnvironment;
  const tools = yield* T3ToolDispatch.T3ToolDispatch;
  const environmentId = environment.descriptor.environmentId;
  const currentAliveMark: Effect.Effect<AliveMark> = Effect.all({
    wallMs: Clock.currentTimeMillis,
    monotonicMs: Clock.monotonicTimeNanos.pipe(Effect.map((nanos) => Number(nanos / 1_000_000n))),
  });
  const livenessWindowMs = options.livenessWindowMs ?? DEFAULT_LIVENESS_WINDOW_MS;
  // Keyed by the credential token, the bridge's identity in its config.
  const state = yield* SynchronizedRef.make<ReadonlyMap<string, CredentialRecord>>(new Map());

  // Coder: a thread's next bridge reuses its directory name, so it waits for these to finish.
  // Revocations outside the provider session manager's lock can still be closing one.
  const closingByThread = new Map<string, Promise<void>>();

  const startClose = (record: CredentialRecord) => {
    const threadId = record.scope.thread.threadId;
    const previous = closingByThread.get(threadId);
    const closing: Promise<void> = Promise.allSettled([previous, record.bridge?.close()]).then(
      () => {
        if (closingByThread.get(threadId) === closing) closingByThread.delete(threadId);
      },
    );
    closingByThread.set(threadId, closing);
    return closing;
  };

  /** Removes matching records and starts closing their bridges, then waits outside the lock. */
  const revokeWhere = (predicate: (record: CredentialRecord) => boolean): Effect.Effect<void> =>
    SynchronizedRef.modifyEffect(state, (records) =>
      Effect.sync((): readonly [Array<Promise<void>>, ReadonlyMap<string, CredentialRecord>] => {
        const removed = [...records.values()].filter(predicate);
        if (removed.length === 0) return [[], records];
        return [
          removed.map(startClose),
          new Map([...records].filter(([, record]) => !predicate(record))),
        ];
      }),
    ).pipe(
      // oxlint-disable-next-line effecttsgo/promise-all-in-effect -- Coder: every bridge close has already started
      Effect.flatMap((closing) => Effect.promise(() => Promise.all(closing))),
      Effect.asVoid,
    );

  const issue: McpSessionRegistryShape["issue"] = Effect.fn("McpSessionRegistry.issue")(
    function* (request) {
      const issuedAlive = yield* currentAliveMark;
      const providerSessionId = yield* random.uuidV4();
      const token = yield* random.uuidV4();
      const scope: McpInvocationContext.McpThreadInvocationScope = {
        environmentId,
        requestNamespace: providerSessionId,
        thread: {
          threadId: ThreadId.make(request.threadId),
          providerSessionId,
          providerInstanceId: ProviderInstanceId.make(request.providerInstanceId),
          subagent: request.subagent === true,
        },
        client: undefined,
        // Upstream's scope, so credential reuse sees the capabilities it compares. Preview and
        // device tools are not bridged, so those capabilities grant nothing here.
        capabilities: new Set<McpInvocationContext.McpCapability>([
          "orchestration",
          "worktree",
          "pull-requests",
          "issues",
          ...(request.capabilities ??
            ((request.browserToolsAvailable ?? true) ? (["preview"] as const) : [])),
        ]),
        issuedAt: issuedAlive.wallMs,
      };
      // Startup binds the toolkits before any provider session opens; until then, no tools.
      const binding = yield* tools.binding;
      const context = yield* Effect.context<never>();
      const runPromise = Effect.runPromiseWith(context);
      const runSync = Effect.runSyncWith(context);
      const bridge =
        binding === undefined
          ? undefined
          : yield* Effect.tryPromise({
              try: async () => {
                await closingByThread.get(scope.thread.threadId);
                return createFileBridge(
                  (call, signal) => runPromise(tools.dispatch(scope, call), { signal }),
                  {
                    catalog: binding.catalog,
                    name: bridgeName(environmentId, scope.thread.threadId),
                    onPublished: (call) => runSync(tools.published(scope, call)),
                    ...(options.bridgeParent === undefined ? {} : { parent: options.bridgeParent }),
                  },
                );
              },
              catch: (cause) => new T3ToolBridgeUnavailableError({ cause }),
            }).pipe(
              // Upstream's issue cannot fail; a turn without T3 tools still runs.
              Effect.catch(() =>
                Effect.logWarning("T3 tools unavailable for this session").pipe(
                  Effect.as(undefined),
                ),
              ),
            );
      yield* SynchronizedRef.update(state, (records) =>
        new Map(records).set(token, { scope, bridge, lastAlive: issuedAlive, expired: false }),
      );
      return {
        config: {
          environmentId,
          threadId: scope.thread.threadId,
          providerSessionId,
          providerInstanceId: scope.thread.providerInstanceId,
          endpoint: bridge?.directory ?? "",
          authorizationHeader: `Bearer ${token}`,
          browserToolsAvailable: scope.capabilities.has("preview"),
          capabilities: scope.capabilities,
          ...(bridge === undefined
            ? {}
            : { toolCommand: `${shellWord(process.execPath)} ${shellWord(bridge.script)}` }),
        },
      };
    },
  );

  const resolve: McpSessionRegistryShape["resolve"] = Effect.fn("McpSessionRegistry.resolve", {
    attributes: routineSpan,
  })(function* (rawToken) {
    if (rawToken.length === 0) return undefined;
    return yield* SynchronizedRef.modifyEffect(state, (records) =>
      Effect.gen(function* () {
        const record = records.get(rawToken);
        if (record === undefined || record.expired) return [undefined, records] as const;
        const alive = yield* currentAliveMark;
        if (idleMs(record.lastAlive, alive) > livenessWindowMs) {
          return [undefined, new Map(records).set(rawToken, { ...record, expired: true })] as const;
        }
        return [
          record.scope,
          new Map(records).set(rawToken, {
            ...record,
            lastAlive: latestAliveMark(record.lastAlive, alive),
          }),
        ] as const;
      }),
    );
  });

  const touch: McpSessionRegistryShape["touch"] = Effect.fn("McpSessionRegistry.touch")(
    function* (threadId) {
      yield* SynchronizedRef.updateEffect(state, (records) =>
        Effect.gen(function* () {
          const alive = yield* currentAliveMark;
          return new Map(
            [...records].map(([token, record]) => [
              token,
              record.scope.thread.threadId === threadId
                ? { ...record, lastAlive: latestAliveMark(record.lastAlive, alive), expired: false }
                : record,
            ]),
          );
        }),
      );
    },
  );

  const revokeAll = revokeWhere(() => true);
  yield* Effect.addFinalizer(() => revokeAll);

  return McpSessionRegistry.of({
    issue,
    resolve,
    touch,
    revokeProviderSession: Effect.fn("McpSessionRegistry.revokeProviderSession")(
      function* (providerSessionId) {
        yield* revokeWhere((record) => record.scope.thread.providerSessionId === providerSessionId);
      },
    ),
    revokeThread: Effect.fn("McpSessionRegistry.revokeThread")(function* (threadId) {
      yield* revokeWhere((record) => record.scope.thread.threadId === threadId);
    }),
    revokeAll,
  });
});

let activeMcpSessionRegistry: McpSessionRegistryShape | undefined;

const make = Effect.acquireRelease(
  makeWithOptions().pipe(
    Effect.tap((registry) =>
      Effect.sync(() => {
        activeMcpSessionRegistry = registry;
      }),
    ),
  ),
  (registry) =>
    Effect.sync(() => {
      if (activeMcpSessionRegistry === registry) {
        activeMcpSessionRegistry = undefined;
      }
    }),
);

export const layer = Layer.effect(McpSessionRegistry, make);

export const touchActiveMcpThread = (threadId: ThreadId): Effect.Effect<void> =>
  activeMcpSessionRegistry ? activeMcpSessionRegistry.touch(threadId) : Effect.void;

export const __testing = {
  make: makeWithOptions,
};
