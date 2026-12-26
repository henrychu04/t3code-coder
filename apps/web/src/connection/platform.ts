// Coder: connections come only from configured Coder workspaces through the loopback gateway.
// Upstream's primary/bearer/relay/desktop/SSH registrations, descriptor fetches, and pairing are
// absent; removing a workspace from the Coder config clears its drafts and cached data.
import { PlatformConnectionSource, Persistence } from "@t3tools/client-runtime/platform";
import {
  ConnectionRegistration,
  ConnectionTarget,
  Connectivity,
  Wakeups,
} from "@t3tools/client-runtime/connection";
import { clearIssueCommentDraftsEnvironment } from "@t3tools/client-runtime/state/issues";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import { clearComposerDraftsEnvironment } from "../composerDraftStore";
import {
  readCoderWorkspaceEnvironments,
  subscribeCoderWorkspaceEnvironmentRemovals,
  subscribeCoderWorkspaceEnvironments,
} from "../coder/environmentStore";
import { appAtomRegistry } from "../rpc/atomRegistry";
import * as ConnectionStorage from "./storage";
import { browserThreadTriageOutboxStore } from "./threadTriageOutboxStore";

const connectivityLayer = Connectivity.layer({
  status: Effect.succeed("online"),
  changes: Stream.empty,
});

const wakeupsLayer = Wakeups.layer({
  changes: Stream.callback<"application-active">((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const listener = () => {
          if (document.visibilityState === "visible") {
            Queue.offerUnsafe(queue, "application-active");
          }
        };
        document.addEventListener("visibilitychange", listener);
        return listener;
      }),
      (listener) =>
        Effect.sync(() => {
          document.removeEventListener("visibilitychange", listener);
        }),
    ).pipe(Effect.asVoid),
  ),
});

const platformConnectionSourceLayer = Layer.effect(
  PlatformConnectionSource.PlatformConnectionSource,
  Effect.sync(() => {
    const registrations = () =>
      readCoderWorkspaceEnvironments().map(({ workspaceId, descriptor }) => {
        const socketUrl = new URL(window.location.origin);
        socketUrl.protocol = socketUrl.protocol === "https:" ? "wss:" : "ws:";
        socketUrl.pathname = `/api/workspaces/${encodeURIComponent(workspaceId)}/rpc`;
        return new ConnectionRegistration({
          target: new ConnectionTarget({
            environmentId: descriptor.environmentId,
            label: descriptor.label,
            // Coder: the workspace's gateway path, under which its signed asset URLs resolve.
            httpBaseUrl: new URL(
              `/api/workspaces/${encodeURIComponent(workspaceId)}/`,
              window.location.origin,
            ).toString(),
            wsBaseUrl: socketUrl.toString(),
          }),
        });
      });
    return PlatformConnectionSource.PlatformConnectionSource.of({
      registrations: Stream.callback<ReadonlyArray<ConnectionRegistration>>((queue) =>
        Effect.acquireRelease(
          Effect.sync(() => {
            Queue.offerUnsafe(queue, registrations());
            return subscribeCoderWorkspaceEnvironments(() => {
              Queue.offerUnsafe(queue, registrations());
            });
          }),
          (unsubscribe) => Effect.sync(unsubscribe),
        ).pipe(Effect.asVoid),
      ),
      removedEnvironmentIds: Stream.callback<EnvironmentId>((queue) =>
        Effect.acquireRelease(
          Effect.sync(() =>
            subscribeCoderWorkspaceEnvironmentRemovals((environmentId) => {
              Queue.offerUnsafe(queue, environmentId);
            }),
          ),
          (unsubscribe) => Effect.sync(unsubscribe),
        ).pipe(Effect.asVoid),
      ),
    });
  }),
);

const environmentOwnedDataCleanupLayer = Layer.succeed(
  Persistence.EnvironmentOwnedDataCleanup,
  Persistence.EnvironmentOwnedDataCleanup.of({
    clear: Effect.fn("Persistence.EnvironmentOwnedDataCleanup.clear")(function (environmentId) {
      return Effect.sync(() => {
        clearComposerDraftsEnvironment(environmentId);
        clearIssueCommentDraftsEnvironment(appAtomRegistry, environmentId);
      }).pipe(
        Effect.andThen(
          Effect.ignore(browserThreadTriageOutboxStore.clearEnvironment(environmentId)),
        ),
      );
    }),
  }),
);

type ConnectionPlatformLayerSource =
  | typeof ConnectionStorage.layer
  | typeof connectivityLayer
  | typeof wakeupsLayer
  | typeof platformConnectionSourceLayer
  | typeof environmentOwnedDataCleanupLayer;

export const connectionPlatformLayer: Layer.Layer<
  Layer.Success<ConnectionPlatformLayerSource>,
  Layer.Error<ConnectionPlatformLayerSource>,
  Layer.Services<ConnectionPlatformLayerSource>
> = Layer.mergeAll(
  ConnectionStorage.layer,
  connectivityLayer,
  wakeupsLayer,
  platformConnectionSourceLayer,
  environmentOwnedDataCleanupLayer,
);
