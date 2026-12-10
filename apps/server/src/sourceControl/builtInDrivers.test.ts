import { assert, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { SourceControlProviderKind } from "@t3tools/contracts";
import type { SourceControlDriverInstance } from "@t3tools/source-control-core/server/driver";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import * as TestSourceControlHost from "@t3tools/source-control-testing/TestSourceControlHost";
import { fakeSourceControlDriverInstance } from "@t3tools/source-control-testing/fakeSourceControlDriver";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import { FetchHttpClient } from "effect/http";

import * as BuiltInDrivers from "./builtInDrivers.ts";
import { sourceControlDefinitions } from "./sourceControlDefinitions.ts";

const mock = vi.hoisted(() => ({
  make: undefined as
    | ((kind: string) => Effect.Effect<SourceControlDriverInstance, never, Scope.Scope>)
    | undefined,
}));
vi.mock("@t3tools/source-control-gitlab/server/driver", async () => {
  const Effect = await import("effect/Effect");
  return { driver: { make: Effect.suspend(() => mock.make!("gitlab")) } };
});

const kind = SourceControlProviderKind.make;
const layerTest = Layer.mergeAll(
  NodeServices.layer,
  FetchHttpClient.layer,
  NodeCrypto.layer,
  TestSourceControlHost.layer(),
  SourceControlRateLimit.layer,
);

function setup() {
  const built: string[] = [];
  const closed: string[] = [];
  const failing = new Set<string>();
  mock.make = (name) =>
    Effect.gen(function* () {
      if (failing.delete(name)) return yield* Effect.die(new Error(`${name} failed to load`));
      built.push(name);
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          closed.push(name);
        }),
      );
      return fakeSourceControlDriverInstance(name);
    });
  return { built, closed, failing };
}

it.effect(
  "loads selected drivers once, retries failed loads, and exposes loaded instances in order",
  () => {
    const { built, closed, failing } = setup();
    return Effect.gen(function* () {
      const scope = yield* Scope.make();
      const drivers = yield* BuiltInDrivers.make.pipe(Effect.provideService(Scope.Scope, scope));
      // Coder: GitLab is the only definition and driver, so any other kind reads as null.
      assert.deepStrictEqual(
        drivers.kinds,
        sourceControlDefinitions.definitions.map(({ kind }) => kind),
      );
      assert.deepStrictEqual(drivers.kinds, [kind("gitlab")]);
      assert.deepStrictEqual(drivers.loaded(), []);
      assert.strictEqual(yield* drivers.get(kind("github")), null);
      assert.strictEqual(yield* drivers.get(kind("missing")), null);
      assert.deepStrictEqual(built, []);
      failing.add("gitlab");
      assert.isTrue(Exit.hasDies(yield* Effect.exit(drivers.get(kind("gitlab")))));
      const [first, second] = yield* Effect.all(
        [drivers.get(kind("gitlab")), drivers.get(kind("gitlab"))],
        { concurrency: "unbounded" },
      );
      assert.ok(first);
      assert.strictEqual(first, second);
      assert.deepStrictEqual(built, ["gitlab"]);
      assert.deepStrictEqual(drivers.loaded(), [first]);
      assert.deepStrictEqual(closed, []);
      yield* Scope.close(scope, Exit.void);
      assert.deepStrictEqual(closed, ["gitlab"]);
    }).pipe(Effect.provide(layerTest));
  },
);
