import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadDetailSnapshot } from "@t3tools/contracts/orchestrationV2";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SubscriptionRef from "effect/SubscriptionRef";

import type { PreparedConnection } from "../connection/model.ts";
import type * as EnvironmentSupervisor from "../connection/supervisor.ts";

export type ThreadSnapshotHistoryMeta = {
  readonly historyCursor: string | null;
  readonly hasMoreHistory: boolean;
  readonly latestLocalTurnOrdinal?: number | null;
  readonly historyGapCursor?: string;
};

export type ThreadSnapshotLoadResult =
  | {
      readonly _tag: "present";
      readonly snapshot: OrchestrationV2ThreadDetailSnapshot;
      readonly history?: ThreadSnapshotHistoryMeta;
    }
  | { readonly _tag: "missing" }
  | { readonly _tag: "unavailable" };

export type ThreadSnapshotLoadOptions = {
  readonly deferTurns?: boolean;
  /** Ask for `historyGapCursor`; see `TimelineHistoryGaps`. */
  readonly historyGap?: boolean;
};

export class ThreadSnapshotLoader extends Context.Service<
  ThreadSnapshotLoader,
  {
    readonly load: (
      prepared: PreparedConnection,
      threadId: ThreadId,
      options?: ThreadSnapshotLoadOptions,
    ) => Effect.Effect<ThreadSnapshotLoadResult>;
  }
>()("@t3tools/client-runtime/state/threadSnapshotHttp/ThreadSnapshotLoader") {}

/**
 * Coder: bounded snapshots use the current helper stdio session instead of the
 * environment HTTP route. Any failure falls back to the socket snapshot, which
 * also reports a missing thread.
 */
export function makeThreadSnapshotLoader(
  supervisor: EnvironmentSupervisor.EnvironmentSupervisor["Service"],
): ThreadSnapshotLoader["Service"] {
  return ThreadSnapshotLoader.of({
    load: Effect.fn("ThreadSnapshotLoader.load")(function* (_prepared, threadId, options) {
      const session = yield* SubscriptionRef.get(supervisor.session);
      if (Option.isNone(session)) return { _tag: "unavailable" } as const;
      return yield* session.value.client[WS_METHODS.orchestrationGetThreadBoundedSnapshot]({
        threadId,
        deferWork: true,
        ...(options?.historyGap === undefined ? {} : { historyGap: options.historyGap }),
      }).pipe(
        Effect.map((bounded): ThreadSnapshotLoadResult => ({
          _tag: "present",
          snapshot: {
            snapshotSequence: bounded.snapshotSequence,
            projection: bounded.projection,
            latestLocalTurnOrdinal: bounded.latestLocalTurnOrdinal,
          },
          history: {
            historyCursor: bounded.historyCursor,
            hasMoreHistory: bounded.hasMoreHistory,
            latestLocalTurnOrdinal: bounded.latestLocalTurnOrdinal,
            ...(bounded.historyGapCursor === undefined
              ? {}
              : { historyGapCursor: bounded.historyGapCursor }),
          },
        })),
        Effect.catchCause(() => Effect.succeed({ _tag: "unavailable" } as const)),
      );
    }),
  });
}
