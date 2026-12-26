import * as ClientState from "@t3tools/client-runtime/state/client-state";
import { Connection } from "@t3tools/client-runtime/connection";
import { ClientCapabilities } from "@t3tools/client-runtime/platform";
import { ThreadHistoryController } from "@t3tools/client-runtime/state/threads";
import * as Layer from "effect/Layer";
import * as Atom from "effect/reactivity/Atom";

import { runtimeContextLayer } from "../lib/runtime";
import { connectionPlatformLayer } from "./platform";

const providedConnectionPlatformLayer = connectionPlatformLayer.pipe(
  Layer.provide(runtimeContextLayer),
);

// Coder: thread and shell snapshots load over helper stdio, so the only loader service is
// history paging. Merge-request diffs use the `pullRequests.diff` RPC.
const snapshotLoaderLayer = Layer.mergeAll(
  ThreadHistoryController.layer,
  Layer.succeed(ClientCapabilities.TimelineHistoryGaps, true),
);

type ConnectionLayerSource =
  | typeof ClientState.layer
  | typeof Connection.layer
  | typeof snapshotLoaderLayer
  | typeof runtimeContextLayer
  | typeof connectionPlatformLayer;

const providedClientConnectionLayer = ClientState.layer.pipe(
  Layer.provideMerge(snapshotLoaderLayer),
  Layer.provideMerge(Connection.layer),
  Layer.provideMerge(Layer.mergeAll(runtimeContextLayer, providedConnectionPlatformLayer)),
);

const connectionLayer = providedClientConnectionLayer;

export const connectionAtomRuntime: Atom.AtomRuntime<
  Layer.Success<ConnectionLayerSource>,
  Layer.Error<ConnectionLayerSource>
> = Atom.runtime(connectionLayer);
