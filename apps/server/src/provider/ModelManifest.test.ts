import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import * as ModelManifest from "./ModelManifest.ts";

// Coder: the helper serves only the bundled manifest; upstream's fetch and cache tests are omitted.
describe("ModelManifest bundled layer", () => {
  it.effect("serves the bundled manifest without a refresh source", () =>
    Effect.gen(function* () {
      const service = yield* ModelManifest.ModelManifest;
      assert.deepStrictEqual(yield* service.current, ModelManifest.BUNDLED_MODEL_MANIFEST);
      assert.deepStrictEqual(yield* service.forceRefresh, ModelManifest.BUNDLED_MODEL_MANIFEST);
    }).pipe(Effect.provide(ModelManifest.layerBundled)),
  );
});
