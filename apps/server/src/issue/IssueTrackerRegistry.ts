import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { IssueTrackerKind } from "@t3tools/contracts/issue";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import type { IssueTrackerApi } from "@t3tools/source-control-core/server/IssueTracker";

import * as BuiltInDrivers from "../sourceControl/builtInDrivers.ts";

export class IssueTrackerRegistry extends Context.Service<
  IssueTrackerRegistry,
  {
    /** Null for a kind with no implementation, which the service reports as unsupported. */
    readonly get: (kind: IssueTrackerKind) => Effect.Effect<IssueTrackerApi | null>;
  }
>()("t3/issue/IssueTrackerRegistry") {}

/** Exported for tests, which stand a registry up from trackers they supply themselves. */
export function fromTrackers(
  trackers: ReadonlyArray<IssueTrackerApi>,
): IssueTrackerRegistry["Service"] {
  const byKind = new Map(trackers.map((tracker) => [tracker.kind, tracker]));
  return {
    get: (kind) => Effect.succeed(byKind.get(kind) ?? null),
  };
}

// Coder: only git hosts' own trackers; Linear and other standalone trackers are cut (#19274), so
// there is no `standalone` list or `standaloneKinds`.
const make = Effect.gen(function* () {
  const drivers = yield* BuiltInDrivers.SourceControlDrivers;
  return IssueTrackerRegistry.of({
    get: Effect.fn("IssueTrackerRegistry.get")((kind) =>
      drivers
        .get(SourceControlProviderKind.make(kind))
        .pipe(Effect.map((instance) => instance?.issues ?? null)),
    ),
  });
});

export const layer = Layer.effect(IssueTrackerRegistry, make).pipe(
  Layer.provide(BuiltInDrivers.layer),
);
