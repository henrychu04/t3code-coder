import * as NodeURL from "node:url";
import { defineConfig } from "vite-plus";
import base from "./vite.config.ts";

// Supported workspace behavior across all retained server suites.
export default defineConfig({
  ...base,
  test: {
    ...base.test,
    // Every retained server suite exercises supported workspace behavior.
    // Upstream-only surfaces have been removed from this fork, so no exclusions are needed.
    // The ACP mock and replay agents under scripts/ carry their own suite.
    include: [
      "apps/server/src/**/*.{test,story}.ts",
      "apps/server/{replays,stories,testkit}/**/*.{test,story}.ts",
      "apps/server/scripts/**/*.test.ts",
    ],
    // As upstream's apps/server/vite.config.ts: git-heavy server tests (a ref snapshot test takes
    // about 15 s alone) need more than the root config's 60 s under the parallel pass.
    hookTimeout: 120_000,
    testTimeout: 120_000,
    setupFiles: [
      ...(base.test?.setupFiles ?? []),
      NodeURL.fileURLToPath(
        new URL("./apps/server/src/testUtils/gitConfig.setup.ts", import.meta.url),
      ),
      NodeURL.fileURLToPath(
        new URL("./apps/server/src/testUtils/darwinTempDir.setup.ts", import.meta.url),
      ),
    ],
  },
});
