import "vite-plus/test/config";
import { defineConfig } from "vite-plus";
import * as NodeURL from "node:url";

const TEST_EXCLUDE = [
  "**/.repos/**",
  "**/.t3/**",
  "**/node_modules/**",
  "**/dist/**",
  "**/dist-electron/**",
  "**/.{idea,git,cache,output,temp}/**",
];

// Coder: no per-package test projects. Packages run their own suites (apps/server through
// vite.coder.config.ts, which replaces upstream's apps/server/vite.config.ts), and desktop and
// mobile are not carried.

const RESTRICTED_IMPORT_PATHS = [
  {
    name: "react-native",
    importNames: ["FlatList"],
    message:
      "Use LegendList from @legendapp/list/react-native, with renderScrollComponent={NativeScrollView} in a screen. Pass whatever renderItem reads through extraData: rows only re-render when their item or extraData changes.",
  },
  {
    name: "@t3tools/client-runtime",
    message:
      "Import from an explicit @t3tools/client-runtime/* subpath. The package has no root export.",
  },
  {
    name: "@pierre/diffs/react",
    importNames: ["CodeView"],
    message: "Use StyledDiffCodeView so web diff surfaces share styling and virtualized geometry.",
  },
  {
    name: "react-native-screens",
    importNames: ["ScrollViewMarker"],
    message:
      "Use NativeScrollViewMarker or NativeScrollView (src/native/NativeScrollViewMarker.tsx): they carry the header's scroll-edge blur under the Duo's vertical bar.",
  },
  {
    name: "react-native",
    importNames: ["RefreshControl"],
    message:
      "Use RefreshControl from src/components/ui/RefreshControl: Android bottom sheets own the pull at the top, so it steps aside there.",
  },
];

const RESTRICTED_UI_VARIANT_PATTERNS = [
  {
    group: ["**/components/ui/*", "**/ui/*", "./ui/*"],
    importNames: ["buttonVariants", "toggleVariants", "badgeVariants", "selectTriggerVariants"],
    message:
      "Render the components/ui export instead of borrowing its class recipe (render={<Button …/>}, SelectButton, ToggleGroup).",
  },
];

const RESTRICTED_PULL_REQUEST_GLYPH_IMPORTS = {
  name: "lucide-react",
  importNames: [
    "GitMerge",
    "GitMergeIcon",
    "GitPullRequest",
    "GitPullRequestIcon",
    "GitPullRequestArrow",
    "GitPullRequestArrowIcon",
    "GitPullRequestClosed",
    "GitPullRequestClosedIcon",
    "GitPullRequestDraft",
    "GitPullRequestDraftIcon",
    "GitPullRequestCreate",
    "GitPullRequestCreateIcon",
    "GitPullRequestCreateArrow",
    "GitPullRequestCreateArrowIcon",
  ],
  message:
    "Pick a glyph by meaning from PullRequestGlyph in apps/web/src/components/pullRequest/pullRequestIcons.tsx so every surface draws the same pull request the same way.",
};

// Coder: no remote task cache or cached test tasks; infra/task-cache and
// scripts/lib/cached-tests.ts are not carried.

// Every Effect diagnostic is listed: an unlisted one runs at its upstream default.
const EFFECT_RULES = {
  "effecttsgo/abort-controller-in-effect": "error",
  "effecttsgo/acquire-release-disposable": "error",
  "effecttsgo/all-of-map-to-for-each": "error",
  "effecttsgo/any-unknown-in-error-context": "error",
  "effecttsgo/api-stability-leak": "off",
  "effecttsgo/async-function": "off",
  "effecttsgo/catch-all-tag-dispatch-to-catch-tag": "error",
  "effecttsgo/catch-all-to-map-error": "error",
  "effecttsgo/catch-chain-to-first-success-of": "error",
  "effecttsgo/catch-conditional-refail-to-catch-if": "error",
  "effecttsgo/catch-die-to-or-die": "error",
  "effecttsgo/catch-if-tag-to-catch-tag": "error",
  "effecttsgo/catch-refail-to-tap-error": "error",
  "effecttsgo/catch-tag-to-catch-reason": "error",
  "effecttsgo/catch-to-ignore": "error",
  "effecttsgo/catch-to-or-else-succeed": "error",
  "effecttsgo/catch-unfailable-effect": "error",
  "effecttsgo/class-self-mismatch": "error",
  "effecttsgo/crypto-random-uuid": "error",
  "effecttsgo/crypto-random-uuid-in-effect": "error",
  "effecttsgo/deterministic-keys": "error",
  "effecttsgo/duplicate-package": "error",
  "effecttsgo/effect-do-notation": "off",
  "effecttsgo/effect-fn-iife": "error",
  "effecttsgo/effect-fn-implicit-any": "error",
  "effecttsgo/effect-fn-opportunity": "error",
  "effecttsgo/effect-gen-uses-adapter": "error",
  "effecttsgo/effect-in-failure": "error",
  "effecttsgo/effect-in-void-success": "error",
  "effecttsgo/effect-map-flatten": "error",
  "effecttsgo/effect-map-void": "error",
  "effecttsgo/effect-sleep-zero-to-yield-now": "error",
  "effecttsgo/effect-succeed-with-undefined": "error",
  "effecttsgo/effect-succeed-with-void": "error",
  "effecttsgo/effect-try-without-catch": "error",
  "effecttsgo/error-payload-shadows-name": "error",
  "effecttsgo/experimental-api-usage": "off",
  "effecttsgo/extends-native-error": "error",
  "effecttsgo/fail-cause-to-constructor": "error",
  "effecttsgo/flat-map-conditional-to-filter-or-fail": "error",
  "effecttsgo/flat-map-identity-to-flatten": "error",
  "effecttsgo/flat-map-ignored-param-to-and-then": "error",
  "effecttsgo/flat-map-map-to-zip-with": "error",
  "effecttsgo/flat-map-provide-service-to-provide-service-effect": "error",
  "effecttsgo/flat-map-to-map": "error",
  "effecttsgo/flat-map-to-tap": "error",
  "effecttsgo/floating-effect": "error",
  "effecttsgo/floating-effect-in-vitest": "error",
  "effecttsgo/for-loop-push-to-for-each": "error",
  "effecttsgo/generic-effect-services": "error",
  "effecttsgo/global-console": "error",
  "effecttsgo/global-console-in-effect": "error",
  "effecttsgo/global-date": "error",
  "effecttsgo/global-date-in-effect": "error",
  "effecttsgo/global-error-in-effect-catch": "error",
  "effecttsgo/global-error-in-effect-failure": "error",
  "effecttsgo/global-fetch": "error",
  "effecttsgo/global-fetch-in-effect": "error",
  "effecttsgo/global-json": "off",
  "effecttsgo/global-json-in-effect": "error",
  "effecttsgo/global-random": "error",
  "effecttsgo/global-random-in-effect": "error",
  "effecttsgo/global-timers": "error",
  "effecttsgo/global-timers-in-effect": "error",
  "effecttsgo/instance-of-schema": "error",
  "effecttsgo/layer-merge-all-with-dependencies": "error",
  "effecttsgo/lazy-effect": "off",
  "effecttsgo/lazy-promise-in-effect-sync": "error",
  "effecttsgo/leaking-requirements": "error",
  "effecttsgo/manual-metric-tap-to-track": "error",
  "effecttsgo/map-const-to-as": "error",
  "effecttsgo/map-map-error-to-map-both": "off",
  "effecttsgo/map-some-catch-no-such-element": "error",
  "effecttsgo/map-some-to-as-some": "error",
  "effecttsgo/match-boolean-to-is-success": "error",
  "effecttsgo/match-effect-to-map-both": "error",
  "effecttsgo/match-effect-to-match": "error",
  "effecttsgo/match-to-result-or-option": "error",
  "effecttsgo/missed-pipeable-opportunity": "off",
  "effecttsgo/missing-concurrency-option": "off",
  "effecttsgo/missing-effect-context": "error",
  "effecttsgo/missing-effect-error": "error",
  "effecttsgo/missing-effect-service-dependency": "error",
  "effecttsgo/missing-layer-context": "error",
  "effecttsgo/missing-pipeable-signature": "off",
  "effecttsgo/missing-return-yield-star": "error",
  "effecttsgo/missing-star-in-yield-effect-gen": "error",
  "effecttsgo/multiple-catch-tag": "error",
  "effecttsgo/multiple-effect-provide": "error",
  "effecttsgo/nested-effect-gen-yield": "error",
  "effecttsgo/new-promise": "off",
  "effecttsgo/new-schema-class": "off",
  "effecttsgo/node-builtin-import": "error",
  "effecttsgo/non-object-effect-service-type": "error",
  "effecttsgo/obsolete-match-import": "error",
  "effecttsgo/obsolete-schema-import": "error",
  "effecttsgo/on-exit-failure-to-on-error": "error",
  "effecttsgo/option-match-to-from-option": "error",
  "effecttsgo/outdated-api": "error",
  "effecttsgo/overridden-schema-constructor": "error",
  "effecttsgo/prefer-barrel-import": "off",
  "effecttsgo/prefer-effect-array": "off",
  "effecttsgo/prefer-effect-number": "off",
  "effecttsgo/prefer-effect-record": "off",
  "effecttsgo/prefer-effect-string": "off",
  "effecttsgo/prefer-namespace-import": "off",
  "effecttsgo/prefer-schema-over-json": "off",
  "effecttsgo/prefer-schema-tagged-error": "error",
  "effecttsgo/prefer-schema-type-property": "error",
  "effecttsgo/prefer-succeed-some-or-none": "error",
  "effecttsgo/prefer-typed-schema-decoder": "error",
  "effecttsgo/prefer-unsafe-constructor": "error",
  "effecttsgo/process-env": "off",
  "effecttsgo/process-env-in-effect": "error",
  "effecttsgo/promise-all-in-effect": "error",
  "effecttsgo/promise-in-effect-success": "error",
  "effecttsgo/promise-race-in-effect": "error",
  "effecttsgo/provide-layer-succeed-to-provide-service": "error",
  "effecttsgo/provide-merge-all-to-array": "off",
  "effecttsgo/race-first-with-sleep-to-timeout": "error",
  "effecttsgo/redundant-map-error": "error",
  "effecttsgo/redundant-or-die": "error",
  "effecttsgo/redundant-schema-tag-identifier": "error",
  "effecttsgo/result-match-to-from-result": "error",
  "effecttsgo/return-effect-in-gen": "off",
  "effecttsgo/run-effect-inside-effect": "error",
  "effecttsgo/run-of-exit-to-run-exit": "error",
  "effecttsgo/schema-class-missing-brand": "off",
  "effecttsgo/schema-class-object-literal": "error",
  "effecttsgo/schema-literal-non-finite": "error",
  "effecttsgo/schema-number": "off",
  "effecttsgo/schema-opaque-instance-member": "error",
  "effecttsgo/schema-struct-with-tag": "error",
  "effecttsgo/schema-sync": "off",
  "effecttsgo/schema-sync-in-effect": "error",
  "effecttsgo/schema-union-of-literals": "off",
  "effecttsgo/scope-in-layer-effect": "error",
  "effecttsgo/service-not-as-class": "off",
  "effecttsgo/sql-tagged-row-type-to-sql-schema": "off",
  "effecttsgo/strict-boolean-expressions": "off",
  "effecttsgo/strict-effect-provide": "off",
  "effecttsgo/suspend-fail-to-fail-sync": "error",
  "effecttsgo/sync-to-succeed": "error",
  "effecttsgo/timeout-catch-tag-to-timeout-or-else": "error",
  "effecttsgo/try-catch-in-effect-gen": "error",
  "effecttsgo/type-union-to-schema-union": "off",
  "effecttsgo/unknown-in-effect-catch": "error",
  "effecttsgo/unnecessary-arrow-block": "off",
  "effecttsgo/unnecessary-effect-gen": "error",
  "effecttsgo/unnecessary-fail-yieldable-error": "error",
  "effecttsgo/unnecessary-pipe": "error",
  "effecttsgo/unnecessary-pipe-chain": "error",
  "effecttsgo/unnecessary-typeof-type": "error",
  "effecttsgo/unsafe-effect-type-assertion": "error",
  "effecttsgo/unstable-api-usage": "off",
  "effecttsgo/yield-in-call-argument": "off",
} as const;

export default defineConfig({
  resolve: {
    alias: {
      "~": NodeURL.fileURLToPath(new URL("./apps/web/src", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    // Fixture subprocesses must not inherit the outer task runner’s cache policy.
    env: { VP_REMOTE_CACHE: "off", VP_REMOTE_CACHE_URL: "" },
    include: ["**/*.{test,spec,story}.?(c|m)[jt]s?(x)"],
    exclude: TEST_EXCLUDE,
    hookTimeout: 60_000,
    testTimeout: 60_000,
    allowOnly: !process.env.CI,
    // Flaky tests are fixed, not retried.
    retry: 0,
    fakeTimers: {
      toFake: [
        "setTimeout",
        "clearTimeout",
        "setInterval",
        "clearInterval",
        "setImmediate",
        "clearImmediate",
        "Date",
        "performance",
        "requestAnimationFrame",
        "cancelAnimationFrame",
        "requestIdleCallback",
        "cancelIdleCallback",
      ],
    },
    setupFiles: [
      // Coder: upstream's apps/server/vite.config.ts loads this; vite.coder.config.ts extends this file.
      NodeURL.fileURLToPath(
        new URL("./apps/server/src/testUtils/gitConfig.setup.ts", import.meta.url),
      ),
      NodeURL.fileURLToPath(
        new URL("./packages/shared/src/testing/longTempDir.ts", import.meta.url),
      ),
      NodeURL.fileURLToPath(
        new URL("./packages/shared/src/testing/providerEnv.ts", import.meta.url),
      ),
      NodeURL.fileURLToPath(new URL("./packages/shared/src/testing/gitEnv.ts", import.meta.url)),
      NodeURL.fileURLToPath(new URL("./packages/shared/src/testing/i18n.ts", import.meta.url)),
    ],
  },
  staged: {
    // In order, so lint reads the formatted file. CI lint failures cost a full round trip.
    "*": ["vp fmt --no-error-on-unmatched-pattern", "node scripts/lint-staged.ts"],
  },
  fmt: {
    ignorePatterns: [
      ".repos/**",
      "infra/task-cache/vendor/**",
      // Macroscope requires one glob per line; Markdown formatting corrupts it.
      ".macroscope/ignore.md",
      ".alchemy",
      "dist",
      "dist-electron",
      "node_modules",
      "pnpm-lock.yaml",
      "*.tsbuildinfo",
      "**/routeTree.gen.ts",
      "**/*.graphql.ts",
      "packages/source-control-github/schema/**",
      "apps/server/schema/**",
      "apps/mobile/android/**",
      "apps/mobile/ios/**",
      "apps/mobile/uniwind-types.d.ts",
      // Vendored and generated C.
      "apps/mobile/modules/t3-highlights/Vendor/**",
      "apps/mobile/modules/t3-highlights/cpp/generated/**",
      "apps/mobile/modules/t3-highlights/nitrogen/generated/**",
      "apps/mobile-nitro/Modules/T3Highlights/lexer/Vendor/**",
      "apps/mobile-nitro/Modules/T3Highlights/lexer/generated/**",
      "*.icon/**",
    ],
    sortPackageJson: {},
    overrides: [
      {
        files: [".devcontainer/devcontainer.json"],
        options: {
          trailingComma: "none",
        },
      },
      {
        // Short messages on one line. Collapsing also undoes the indentation `gt generate` writes.
        files: ["apps/*/src/i18n/translations/*.json"],
        options: {
          printWidth: 320,
          objectWrap: "collapse",
        },
      },
    ],
  },
  lint: {
    ignorePatterns: [
      ".repos",
      ".repos/**",
      "infra/task-cache/vendor/**",
      "dist",
      "dist-electron",
      "node_modules",
      "pnpm-lock.yaml",
      "*.tsbuildinfo",
      "**/routeTree.gen.ts",
      "**/*.graphql.ts",
      "packages/source-control-github/schema/**",
      "apps/server/schema/**",
      "apps/mobile/android/**",
      "apps/mobile/ios/**",
      "apps/mobile/uniwind-types.d.ts",
    ],
    plugins: [
      "eslint",
      "oxc",
      "react",
      "unicorn",
      "typescript",
      // Coder: `effect-tsgo --tsrs-lint vp` supplies both the Effect plugin and the bundled linter.
      "effecttsgo" as never,
    ],
    // Coder: oxlint-plugin-t3code and @shadcn/lint are not carried, so their t3code/* and
    // shadcn/* rules, and the overrides that set only those, are cut.
    // A rule is an error or it is off: warnings fail nothing, so nobody fixes them.
    categories: {
      correctness: "error",
      suspicious: "error",
      perf: "error",
    },
    rules: {
      "oxc/no-accumulating-spread": "error",
      // Off: every report in this repo was deliberate code, not a mistake.
      "eslint/no-extend-native": "off",
      "eslint/no-misleading-character-class": "off",
      "eslint/no-unmodified-loop-condition": "off",
      "oxc/no-this-in-exported-function": "off",
      "react/preserve-manual-memoization": "off",
      "typescript/no-generated-empty-object-type": "off",
      "eslint/no-control-regex": "off",
      "typescript/no-this-alias": "off",
      "unicorn/prefer-add-event-listener": "off",
      "unicorn/prefer-string-starts-ends-with": "off",
      "unicorn/prefer-set-has": "off",
      "unicorn/prefer-array-find": "off",
      "unicorn/no-new-array": "off",
      "unicorn/no-array-reverse": "off",
      "react/no-object-type-as-default-prop": "off",
      "react/jsx-no-constructed-context-values": "off",
      "react/memo-dependencies": "error",
      "react/purity": "error",
      "react/refs": "error",
      "react/exhaustive-effect-dependencies": "error",
      "react/set-state-in-effect": "error",
      "react/immutability": "error",
      "react/no-array-index-key": "error",
      "react/no-unstable-nested-components": "error",
      "react/static-components": "error",
      "react/capitalized-calls": "error",
      "typescript/no-extraneous-class": "error",
      "eslint/no-empty-pattern": "error",
      "eslint/no-new": "error",
      "unicorn/no-useless-spread": "error",
      "eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrorsIgnorePattern: "^_" },
      ],
      "eslint/no-unsafe-optional-chaining": "error",
      "eslint/no-unneeded-ternary": "error",
      "unicorn/no-useless-fallback-in-spread": "error",
      "unicorn/require-module-specifiers": "error",
      "unicorn/no-array-sort": "off",
      "unicorn/consistent-function-scoping": "off",
      "oxc/no-map-spread": "off",
      "react-in-jsx-scope": "off",
      "react-hooks/exhaustive-deps": "off",
      "eslint/no-shadow": "off",
      "eslint/no-await-in-loop": "off",
      "eslint/no-underscore-dangle": "off",
      "typescript/consistent-return": "off",
      "typescript/no-base-to-string": "off",
      "typescript/no-duplicate-type-constituents": "off",
      "typescript/no-floating-promises": "off",
      "typescript/no-implied-eval": "off",
      "typescript/no-meaningless-void-operator": "off",
      "typescript/no-misused-spread": "off",
      "typescript/no-unsafe-class-instance-assignment": "off",
      "typescript/no-redundant-type-constituents": "off",
      "typescript/no-unnecessary-boolean-literal-compare": "off",
      "typescript/no-unnecessary-type-conversion": "off",
      "typescript/no-unnecessary-type-arguments": "off",
      "typescript/no-unnecessary-type-assertion": "off",
      "typescript/no-unnecessary-type-parameters": "off",
      "typescript/no-unsafe-type-assertion": "off",
      "typescript/await-thenable": "off",
      "typescript/require-array-sort-compare": "off",
      "typescript/restrict-template-expressions": "off",
      "typescript/unbound-method": "off",
      "eslint/no-restricted-imports": [
        "error",
        { paths: [...RESTRICTED_IMPORT_PATHS, RESTRICTED_PULL_REQUEST_GLYPH_IMPORTS] },
      ],
      ...EFFECT_RULES,
    },
    overrides: [
      {
        files: [
          "**/*.{test,spec,testkit}.{ts,tsx}",
          "**/{test,tests,testkit,testing,fixtures}/**",
          "packages/provider-testing/**",
        ],
        rules: { "effecttsgo/effect-fn-opportunity": "off" },
      },
      {
        files: ["**/*.test.{ts,tsx}"],
        rules: { "effecttsgo/global-json-in-effect": "off" },
      },
      {
        // Plain JavaScript is outside the Effect tsconfig.
        files: ["**/*.{js,cjs,mjs,jsx}"],
        rules: Object.fromEntries(Object.keys(EFFECT_RULES).map((rule) => [rule, "off" as const])),
      },
      {
        // The client has no Effect platform layer to supply these.
        files: ["apps/web/**", "packages/terminal-ghostty/**"],
        rules: {
          "effecttsgo/global-console": "off",
          "effecttsgo/global-date": "off",
          "effecttsgo/global-fetch": "off",
          "effecttsgo/global-random": "off",
          "effecttsgo/global-timers": "off",
        },
      },
      {
        files: ["apps/web/src/**"],
        excludeFiles: ["apps/web/src/components/ui/**"],
        rules: {
          "eslint/no-restricted-imports": [
            "error",
            {
              paths: [...RESTRICTED_IMPORT_PATHS, RESTRICTED_PULL_REQUEST_GLYPH_IMPORTS],
              patterns: RESTRICTED_UI_VARIANT_PATTERNS,
            },
          ],
        },
      },
      {
        files: ["apps/web/src/components/pullRequest/pullRequestIcons.tsx"],
        rules: { "eslint/no-restricted-imports": ["error", { paths: RESTRICTED_IMPORT_PATHS }] },
      },
      {
        // The server and every client load a forge's shared definition, so a UI runtime
        // imported there would break the server; client-only forge code goes in `src/client/`.
        files: ["packages/source-control-*/src/shared/**"],
        rules: {
          "eslint/no-restricted-imports": [
            "error",
            {
              paths: [...RESTRICTED_IMPORT_PATHS, RESTRICTED_PULL_REQUEST_GLYPH_IMPORTS],
              patterns: [
                {
                  group: [
                    "react",
                    "react/*",
                    "react-*",
                    "expo",
                    "expo-*",
                    "lucide-react",
                    "@t3tools/client-runtime",
                    "@t3tools/client-runtime/*",
                    "../client/*",
                    "../server/*",
                    "../../client/*",
                    "../../server/*",
                    "../../../client/*",
                    "../../../server/*",
                    "@t3tools/source-control-*/client/*",
                    "@t3tools/source-control-*/server/*",
                  ],
                  message:
                    "Shared forge definitions load on the server and every client; keep UI and server code out.",
                },
              ],
            },
          ],
        },
      },
      {
        // The Worker evaluates everything it imports at startup, under Cloudflare's CPU limit.
        files: ["infra/relay/src/**"],
        rules: {
          "eslint/no-restricted-imports": [
            "error",
            {
              paths: [
                ...RESTRICTED_IMPORT_PATHS,
                RESTRICTED_PULL_REQUEST_GLYPH_IMPORTS,
                {
                  name: "@t3tools/contracts",
                  message:
                    "The full contracts package slows Worker startup; import a subpath such as @t3tools/contracts/relay.",
                },
              ],
            },
          ],
        },
      },
      {
        files: ["apps/server/src/**", "packages/source-control-*/src/server/**"],
        rules: {
          "eslint/no-restricted-imports": [
            "error",
            {
              paths: [...RESTRICTED_IMPORT_PATHS, RESTRICTED_PULL_REQUEST_GLYPH_IMPORTS],
              patterns: [
                {
                  group: [
                    "@t3tools/source-control-*/client/*",
                    "../client/*",
                    "../../client/*",
                    "../../../client/*",
                  ],
                  message:
                    "A forge's client entry is UI-only; the server reads its `shared/definition`.",
                },
              ],
            },
          ],
        },
      },
      {
        // React Compiler owns memoization; upstream rules do not ban redundant useMemo/useCallback.
        files: ["apps/web/src/**/*.{ts,tsx}"],
        rules: {
          "react/exhaustive-effect-dependencies": "error",
          "react/globals": "error",
          "react/hooks": "error",
          "react/immutability": "error",
          // The compiler memoizes context values; this rule would ask for useMemo.
          "react/jsx-no-constructed-context-values": "off",
          "react/memo-dependencies": "error",
          "react/preserve-manual-memoization": "error",
          // Render-time clock reads use @t3tools/client-runtime/clock or state seeded with the
          // time; any other read carries a suppression that says why. oxlint also flags time reads
          // inside event handlers (oxc#27309); those suppressions cite it.
          "react/purity": "error",
          "react/refs": "error",
          "react/set-state-in-effect": "error",
          "react/set-state-in-render": "error",
          "react/static-components": "error",
          "react/unsupported-syntax": "error",
        },
      },
    ],
    options: {
      // Coder: upstream's suppressions of the uncarried t3code/* rules stay verbatim, and oxlint
      // would report each as unused.
      reportUnusedDisableDirectives: "off",
      typeAware: true,
      typeCheck: true,
    },
  },
});
