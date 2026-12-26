// Coder: VCS polling is already scoped to browser subscription demand. With no
// client activity leases or host power monitor, scope, opportunistic, and host work are
// always allowed; the workspace server runs only while the gateway holds its helper.
import type { BackgroundScope } from "@t3tools/contracts/background";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

export class BackgroundPolicy extends Context.Service<
  BackgroundPolicy,
  {
    readonly shouldRunScopeWork: (scope: BackgroundScope) => Effect.Effect<boolean>;
    readonly shouldRunOpportunisticWork: Effect.Effect<boolean>;
    /** Host power and lock state only, for server-owned work that no client lease asks for. */
    readonly shouldRunHostWork: Effect.Effect<boolean>;
  }
>()("t3/background/BackgroundPolicy") {}

const shouldRunScopeWork: BackgroundPolicy["Service"]["shouldRunScopeWork"] = Effect.fn(
  "BackgroundPolicy.shouldRunScopeWork",
)(() => Effect.succeed(true));

export const layer = Layer.succeed(BackgroundPolicy, {
  shouldRunScopeWork,
  shouldRunOpportunisticWork: Effect.succeed(true),
  shouldRunHostWork: Effect.succeed(true),
});
