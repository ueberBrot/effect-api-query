import path from "node:path";

import { strict as effectStrict } from "@effect/tsgo/oxlint-presets";
import ultraciteOxfmt from "ultracite/oxfmt";
import ultraciteAntiSlop from "ultracite/oxlint/anti-slop";
import ultraciteCore from "ultracite/oxlint/core";
import ultraciteReact from "ultracite/oxlint/react";
import ultraciteShadcn from "ultracite/oxlint/shadcn";
import ultraciteTanstack from "ultracite/oxlint/tanstack";
import ultraciteVitest from "ultracite/oxlint/vitest";
import { defineConfig } from "vite-plus";
import type { OxlintConfig } from "vite-plus/lint";
import { configDefaults } from "vite-plus/test/config";

import { compilerExecutable, currentCompiler } from "./scripts/compiler.mts";
import tsconfig from "./tsconfig.json" with { type: "json" };

const tsrs = `tsrs@${currentCompiler.engineVersion}`;
const tsrsLint = `--tsrs-lint=${currentCompiler.engineVersion}`;

const ignoredPaths = [".agents/**"];

const unstableApiFiles = tsconfig.compilerOptions.plugins
  .flatMap((plugin) => plugin.overrides)
  .filter(
    (override) => override.options.diagnosticSeverity.unstableApiUsage === "off"
  )
  .flatMap((override) => override.include);

const testFiles = ["tests/**/*.test.{ts,tsx}", "examples/**/*.test.{ts,tsx}"];

const sharedWorkerTests = [
  "tests/core/array-sharing.oracle.test.ts",
  "tests/core/builtin-sharing.oracle.test.ts",
  "tests/core/cache-filter.oracle.test.ts",
  "tests/core/cache-recipes.test.ts",
  "tests/core/canonical-key.oracle.test.ts",
  "tests/core/configure-utils-composition.test.ts",
  "tests/core/configure-utils.test.ts",
  "tests/core/container-sharing.oracle.test.ts",
  "tests/core/contract-hydration.test.ts",
  "tests/core/contract-reuse.test.ts",
  "tests/core/custom-prefix.oracle.test.ts",
  "tests/core/decoded-sharing.test.ts",
  "tests/core/effect-scalar-sharing.oracle.test.ts",
  "tests/core/graph-sharing.oracle.test.ts",
  "tests/core/hydration-codec.oracle.test.ts",
  "tests/core/hydration-schemas.test.ts",
  "tests/core/hydration-snapshot.oracle.test.ts",
  "tests/core/hydration-snapshot.test.ts",
  "tests/core/hydration-views.oracle.test.ts",
  "tests/core/input-ownership.oracle.test.ts",
  "tests/core/interceptor.test.ts",
  "tests/core/layer-rebuild-conformance.test.ts",
  "tests/core/layer-setup.test.ts",
  "tests/core/lazy-leaves-and-unified-keys.test.ts",
  "tests/core/live-query-commands.test.ts",
  "tests/core/metadata-sharing.oracle.test.ts",
  "tests/core/mutation-execution.oracle.test.ts",
  "tests/core/mutation-streams.oracle.test.ts",
  "tests/core/mutation-targets.oracle.test.ts",
  "tests/core/optimistic-writes-recipe.test.ts",
  "tests/core/query-effects-cache.oracle.test.ts",
  "tests/core/query-effects-fetch.oracle.test.ts",
  "tests/core/query-effects-service.oracle.test.ts",
  "tests/core/query-effects-snapshot.oracle.test.ts",
  "tests/core/query-effects-waiters.oracle.test.ts",
  "tests/core/query-effects.test.ts",
  "tests/core/query-events.test.ts",
  "tests/core/query-owner-conformance.test.ts",
  "tests/core/query-owner-runner.oracle.test.ts",
  "tests/core/query-owner.oracle.test.ts",
  "tests/core/query-owner.test.ts",
  "tests/core/query-prefix-index.test.ts",
  "tests/core/query-usability.test.ts",
  "tests/core/reactivity-invalidation-conformance.test.ts",
  "tests/core/reactivity-invalidation.test.ts",
  "tests/core/reactivity-lifecycle.oracle.test.ts",
  "tests/core/reactivity-refetch.oracle.test.ts",
  "tests/core/reactivity-routing.oracle.test.ts",
  "tests/core/record-sharing.oracle.test.ts",
  "tests/core/sharing-limits.oracle.test.ts",
  "tests/core/sharing-policy.oracle.test.ts",
  "tests/core/stream-entry.oracle.test.ts",
  "tests/core/stream-history.test.ts",
  "tests/core/stream-lifecycle.oracle.test.ts",
  "tests/core/stream-policies.test.ts",
  "tests/core/stream-policy.oracle.test.ts",
  "tests/core/stream-publication-deadline.test.ts",
  "tests/core/stream-publication-live-coalescing.test.ts",
  "tests/core/stream-publication-scope.test.ts",
  "tests/core/stream-publication.oracle.test.ts",
  "tests/core/stream-publication.test.ts",
  "tests/core/stream-query-entry.test.ts",
  "tests/core/stream-recovery.test.ts",
  "tests/core/stream-refetch-conformance.test.ts",
  "tests/core/stream-snapshot-refetch.oracle.test.ts",
  "tests/core/stream-window.oracle.test.ts",
  "tests/core/streamed-query-stale-time.test.ts",
  "tests/core/to-stream.test.ts",
  "tests/core/view-prefix.oracle.test.ts",
  "tests/http/cached-views.test.ts",
  "tests/http/execution.test.ts",
  "tests/http/hydration.test.ts",
  "tests/http/live-query.test.ts",
  "tests/http/metadata-options.test.ts",
  "tests/http/metadata.oracle.test.ts",
  "tests/http/multipart-filter.oracle.test.ts",
  "tests/http/ndjson-query.test.ts",
  "tests/http/query-options.test.ts",
  "tests/http/retry-after.test.ts",
  "tests/http/semantic-keys.test.ts",
  "tests/http/structural-sharing.test.ts",
  "tests/http/transport-cancellation.test.ts",
  "tests/http/utility-path.oracle.test.ts",
  "tests/rpc/create-utils-configuration.test.ts",
  "tests/rpc/create-utils-execution.test.ts",
  "tests/rpc/create-utils-keys.test.ts",
  "tests/rpc/create-utils-request-options.test.ts",
  "tests/rpc/create-utils-server-local.test.ts",
  "tests/rpc/create-utils-stream-cache.test.ts",
  "tests/rpc/create-utils-structural-sharing.test.ts",
  "tests/rpc/create-utils-websocket.test.ts",
  "tests/rpc/create-utils.test.ts",
  "tests/rpc/request-routing.oracle.test.ts",
  "tests/rpc/utility-configuration.oracle.test.ts",
];

const globalPatches = [
  "doMock",
  "mock",
  "setSystemTime",
  "spyOn",
  "stubEnv",
  "stubGlobal",
  "useFakeTimers",
];

const effectTestBlocks = [
  "it.effect",
  "it.live",
  "it.effect.each",
  "it.live.each",
];

const propertyTestBlocks = ["it.prop", "it.effect.prop"];

const installEnv = [
  "*_PROXY",
  "*_proxy",
  "NPM_CONFIG_*",
  "npm_config_*",
  "PNPM_CONFIG_*",
  "pnpm_config_*",
  "NODE_EXTRA_CA_CERTS",
  "SSL_CERT_*",
];

const consumerCheckInputs = [
  ".node-version",
  "dist/**",
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "scripts/compiler.mts",
  "scripts/lib/**",
];

const applicationBuildTasks = ["vite-react-build", "tanstack-start-build"];

const peerImports = [
  "effect",
  "@tanstack/query-core",
  "react",
  "react/jsx-runtime",
  "@tanstack/react-query",
];

const effectBarrels = {
  regex: "^(effect|@effect/platform-node)(/[a-z][a-z-]*)?$",
  caseSensitive: true,
  message:
    'Import the module itself, for example `import * as Effect from "effect/Effect"`. A barrel loads every module behind it.',
};

const vitestPreset: OxlintConfig = {
  ...ultraciteVitest,
  overrides: (ultraciteVitest.overrides ?? []).map((override) => ({
    ...override,
    files: testFiles,
    rules: {
      ...override.rules,
      "vitest/expect-expect": [
        "error",
        { additionalTestBlockFunctions: effectTestBlocks },
      ],
      "vitest/no-standalone-expect": [
        "error",
        {
          additionalTestBlockFunctions: [
            ...effectTestBlocks,
            ...propertyTestBlocks,
          ],
        },
      ],
      "vitest/prefer-strict-boolean-matchers": "error",
      "vitest/prefer-to-be-truthy": "off",
      "vitest/prefer-to-be-falsy": "off",
    },
  })),
};

export default defineConfig({
  fmt: {
    ...ultraciteOxfmt,
    ignorePatterns: [...(ultraciteOxfmt.ignorePatterns ?? []), ...ignoredPaths],
    sortImports: {
      ...ultraciteOxfmt.sortImports,
      customGroups: [
        {
          groupName: "effect-api-query",
          elementNamePattern: ["#effect-api-query", "#effect-api-query/**"],
        },
      ],
      groups: [
        "builtin",
        "external",
        "effect-api-query",
        ["internal", "subpath"],
        ["parent", "sibling", "index"],
        "style",
        "unknown",
      ],
    },
  },
  lint: {
    categories: { correctness: "error", perf: "error", pedantic: "error" },
    extends: [
      ultraciteCore,
      ultraciteTanstack,
      ultraciteAntiSlop,
      effectStrict,
      vitestPreset,
    ],
    jsPlugins: [
      ...ultraciteAntiSlop.jsPlugins,
      ...ultraciteShadcn.jsPlugins,
      {
        name: "repo",
        specifier: path.resolve("scripts/oxlint-no-comments.mts"),
      },
    ],
    settings: {
      shadcn: {
        componentImports: ["(?:^|/)components/"],
      },
    },
    ignorePatterns: [
      ...(ultraciteCore.ignorePatterns ?? []),
      ...ignoredPaths,
      ".deepsec/**",
      "tests/types/**",
      "tests/framework-consumers/**",
    ],
    options: {
      reportUnusedDisableDirectives: "error",
      typeAware: true,
      typeCheck: true,
    },
    rules: {
      "eslint/no-restricted-imports": ["error", { patterns: [effectBarrels] }],
      "typescript/consistent-type-assertions": [
        "error",
        { assertionStyle: "never" },
      ],
      "repo/no-comments": "error",
    },
    overrides: [
      {
        files: [
          "src/**/*.{ts,tsx}",
          "examples/**/src/**/*.{ts,tsx}",
          "examples/shared/**/*.ts",
          "scripts/**/*.mts",
        ],
        rules: {
          "eslint/require-await": "off",
          "typescript/require-await": "error",
          "typescript/return-await": [
            "error",
            "error-handling-correctness-only",
          ],
        },
      },
      {
        files: [
          "examples/contracts/src/client.ts",
          "examples/server/src/**/*.ts",
          "scripts/measure-construction.mts",
          "scripts/measure-streams.mts",
        ],
        rules: {
          "eslint/func-names": ["error", "always", { generators: "never" }],
        },
      },
      {
        files: [
          "src/core/container-sharing.ts",
          "src/core/contract-hydration.ts",
          "src/core/decoded-sharing.ts",
          "src/core/metadata-query.ts",
          "src/core/operation.ts",
          "src/core/reactivity-invalidation.ts",
          "src/core/utility-tree.ts",
        ],
        rules: { "anti-slop/no-unknown-parameters": "off" },
      },
      {
        files: [
          "src/core/configure-utils.ts",
          "src/core/container-sharing.ts",
          "src/core/decoded-sharing.ts",
          "src/core/inference.ts",
          "src/core/operation.ts",
        ],
        rules: { "anti-slop/no-unknown-returns": "off" },
      },
      {
        files: [
          "src/core/container-sharing.ts",
          "src/core/contract-hydration.ts",
        ],
        rules: { "anti-slop/no-unsafe-dictionary-type": "off" },
      },
      {
        files: ["src/core/types.ts", "src/http/types.ts"],
        rules: { "typescript/consistent-type-definitions": "off" },
      },
      {
        files: [
          "src/core/types.ts",
          "src/core/inference.ts",
          "src/http/types.ts",
        ],
        rules: { "typescript/no-invalid-void-type": "off" },
      },
      {
        files: ["src/rpc/types.ts"],
        rules: { "typescript/no-generated-empty-object-type": "off" },
      },
      {
        files: ["examples/tanstack-start/**/*.{ts,tsx}"],
        rules: {
          "eslint/no-restricted-imports": [
            "error",
            {
              patterns: [
                effectBarrels,
                {
                  group: ["**/vite-react/src/**"],
                  message:
                    "Import shared implementation from @effect-api-query/shared.",
                },
              ],
            },
          ],
        },
      },
      {
        files: ["examples/vite-react/**/*.{ts,tsx}"],
        rules: {
          "eslint/no-restricted-imports": [
            "error",
            {
              patterns: [
                effectBarrels,
                {
                  group: ["**/tanstack-start/src/**"],
                  message:
                    "Import shared implementation from @effect-api-query/shared.",
                },
              ],
            },
          ],
        },
      },
      {
        ...ultraciteReact,
        files: [
          "src/react/**/*.{ts,tsx}",
          "tests/**/*.test.tsx",
          "examples/**/*.{ts,tsx}",
        ],
      },
      {
        files: ["examples/**/*.{ts,tsx}"],
        rules: ultraciteShadcn.rules ?? {},
      },
      {
        files: sharedWorkerTests,
        rules: {
          "eslint/no-restricted-properties": [
            "error",
            ...globalPatches.map((property) => ({
              object: "vi",
              property,
              message:
                "This file shares a worker with other test files. Remove it from sharedWorkerTests in vite.config.ts first.",
            })),
          ],
        },
      },
      {
        files: unstableApiFiles,
        rules: { "effecttsgo/unstable-api-usage": "off" },
      },
    ],
  },
  test:
    process.env["ORACLE_GAPS_STATE"] === undefined
      ? {
          fileParallelism: true,
          projects: [
            {
              extends: true,
              test: {
                name: "isolated",
                include: testFiles,
                exclude: [...configDefaults.exclude, ...sharedWorkerTests],
              },
            },
            {
              extends: true,
              test: {
                name: "shared-worker",
                include: sharedWorkerTests,
                isolate: false,
              },
            },
          ],
          expect: { poll: { timeout: 10_000 } },
          setupFiles: [
            "tests/setup/arbitrary-seed.ts",
            "tests/setup/testing-library.ts",
          ],
          testTimeout: 20_000,
        }
      : { include: ["tests/**/*.oracle.test.ts"] },
  pack: {
    attw: {
      level: "error",
      profile: "esm-only",
    },
    deps: {
      onlyImport: peerImports,
    },
    dts: {
      generator: "tsgo",
      tsconfig: "tsconfig.declarations.json",
      tsgo: {
        path: compilerExecutable(),
      },
    },
    entry: {
      index: "src/index.ts",
      advanced: "src/advanced.ts",
      react: "src/react/index.tsx",
    },
    publint: {
      level: "error",
      strict: true,
    },
    sourcemap: true,
    target: "es2022",
    unused: {
      level: "error",
    },
  },
  run: {
    tasks: {
      check: {
        command: `effect-tsgo ${tsrsLint} vp check`,
        dependsOn: ["pack", "docs-sync", "repository-check"],
        cache: {
          output: [],
        },
      },
      "repository-check": {
        command: "node scripts/check-workflow.mts",
        cache: false,
      },
      "deepsec:scan": {
        command: "pnpm exec deepsec scan && pnpm exec deepsec process",
        cwd: ".deepsec",
        cache: false,
      },
      "deepsec:status": {
        command: "pnpm exec deepsec status",
        cwd: ".deepsec",
        cache: false,
      },
      "deepsec:revalidate": {
        command: "pnpm exec deepsec revalidate",
        cwd: ".deepsec",
        cache: false,
      },
      "deepsec:export": {
        command:
          "pnpm exec deepsec export --format md-dir --out data/effect-api-query/reports/findings",
        cwd: ".deepsec",
        cache: false,
      },
      "deepsec:export-confirmed": {
        command:
          "pnpm exec deepsec export --only-true-positive --format md-dir --out data/effect-api-query/reports/confirmed-findings",
        cwd: ".deepsec",
        cache: false,
      },
      "toolchain-check": {
        command: "node scripts/check-toolchain.mts",
        cache: false,
      },
      "effect-check": {
        command: `effect-tsgo ${tsrs} --project tsconfig.json`,
        dependsOn: ["pack"],
        cache: {
          output: [],
        },
      },
      pack: {
        command: "vp pack",
        cache: {
          input: [{ auto: true }, "!dist/**"],
          output: ["dist/**"],
        },
      },
      "skills-check": {
        command: "intent validate skills --check",
        cache: false,
      },
      "skills-maintenance-check": {
        command: "sh scripts/check-skills.sh",
        cache: false,
      },
      spec: {
        command: ["spock fmt --check", "spock check --quiet"],
        cache: false,
      },
      semguard: {
        command: "semguard check --no-server",
        cache: false,
      },
      fallow: {
        command: [
          "fallow dead-code --no-cache --include-entry-exports",
          "fallow dead-code --no-cache --production",
          "fallow dupes --no-cache",
          "fallow health --no-cache --hotspots --file-scores --min-score 75",
        ],
        cache: false,
      },
      test: {
        command: "vp test",
        dependsOn: ["pack", "api-types"],
        cache: {
          env: ["ARBITRARY_SEED"],
          output: [],
        },
      },
      "test:changed": {
        command: "vp test run --since-last-run",
        dependsOn: ["pack"],
        cache: false,
      },
      "construction-baseline": {
        command:
          "node --import vite-plus/register scripts/measure-construction.mts",
        cache: false,
      },
      "framework-types": {
        command: "node scripts/check-framework-consumers.mts",
        dependsOn: ["pack"],
        cache: {
          input: [
            ...consumerCheckInputs,
            "scripts/check-framework-consumers.mts",
            "tests/framework-consumers/**",
            "!tests/framework-consumers/node_modules/**",
          ],
          output: [],
          untrackedEnv: installEnv,
        },
      },
      "effect-compatibility": {
        command: "node scripts/check-effect-compatibility.mts",
        dependsOn: ["pack"],
        cache: {
          env: ["ARBITRARY_SEED"],
          input: [
            ...consumerCheckInputs,
            "scripts/check-effect-compatibility.mts",
            "tsconfig.json",
            "apps/docs/package.json",
            "examples/**",
            "tests/**",
            "!**/node_modules/**",
            "!examples/*/dist/**",
            "!examples/**/.vite/**",
            "!tests/framework-consumers/**",
            "!tests/tooling/**",
          ],
          output: [],
          untrackedEnv: installEnv,
        },
      },
      "type-baseline": {
        command: "node scripts/measure-types.mts",
        dependsOn: ["pack"],
        cache: false,
      },
      "bundle-baseline": {
        command: "node scripts/measure-bundles.mts",
        dependsOn: ["pack"],
        cache: false,
      },
      "stream-baseline": {
        command: "node scripts/measure-streams.mts",
        dependsOn: ["pack"],
        cache: false,
      },
      "api-types": {
        command: [
          `effect-tsgo ${tsrs} --project tests/types/tsconfig.json`,
          "node node_modules/typescript/bin/tsc --project tests/types/tsconfig.json",
          `effect-tsgo ${tsrs} --project tests/types/tsconfig.declaration.json`,
          "node node_modules/typescript/bin/tsc --project tests/types/tsconfig.declaration.json",
        ],
        dependsOn: ["pack"],
        cache: { output: [] },
      },
      e2e: {
        command: "playwright test",
        cache: false,
        dependsOn: applicationBuildTasks,
      },
      "e2e:chromium": {
        command: "playwright test --project=chromium",
        cache: false,
        dependsOn: applicationBuildTasks,
      },
      "e2e:firefox": {
        command: "playwright test --project=firefox",
        cache: false,
        dependsOn: applicationBuildTasks,
      },
      "e2e:webkit": {
        command: "playwright test --project=webkit",
        cache: false,
        dependsOn: applicationBuildTasks,
      },
      quality: {
        command: [
          "vp run check",
          "vp run effect-check",
          "vp run toolchain-check",
          "vp run fallow",
          "vp run semguard",
          "vp run spec",
          "vp run test",
          "vp run framework-types",
        ],
      },
      server: {
        command: "vp run --filter @effect-api-query/server dev",
        cache: false,
      },
      "vite-react-dev": {
        command:
          "vp run --parallel --log labeled --filter @effect-api-query/server --filter @effect-api-query/vite-react dev",
        cache: false,
        dependsOn: ["pack"],
      },
      "vite-react-build": {
        command: "vp run --filter @effect-api-query/vite-react build",
        dependsOn: ["pack"],
        cache: {
          input: [{ auto: true }, "!examples/vite-react/dist/**"],
          output: ["examples/vite-react/dist/**"],
        },
      },
      "vite-react-preview": {
        command: "vp -C examples/vite-react preview",
        cache: false,
        dependsOn: ["vite-react-build"],
      },
      "tanstack-start-dev": {
        command: "vp run --filter @effect-api-query/tanstack-start dev",
        cache: false,
        dependsOn: ["pack"],
      },
      "tanstack-start-build": {
        command: "vp run --filter @effect-api-query/tanstack-start build",
        dependsOn: ["pack"],
        cache: {
          input: [{ auto: true }, "!examples/tanstack-start/dist/**"],
          output: ["examples/tanstack-start/dist/**"],
        },
      },
      docs: {
        command: "vp run --filter @effect-api-query/docs dev",
        cache: false,
      },
      "docs-sync": {
        command: "vp -C apps/docs exec astro sync",
        cache: {
          output: ["apps/docs/.astro/**"],
        },
      },
      "docs-build": {
        command: "vp run --filter @effect-api-query/docs build",
        dependsOn: ["docs-check"],
        cache: {
          input: [{ auto: true }, "!apps/docs/dist/**"],
          output: ["apps/docs/dist/**"],
        },
      },
      "docs-check": {
        command: [
          "vp test -- tests/tooling/docs-examples.test.ts",
          "vp run --filter @effect-api-query/docs check",
        ],
        cache: {
          output: [],
        },
      },
      "docs-preview": {
        command: "vp run --filter @effect-api-query/docs preview",
        cache: false,
        dependsOn: ["docs-build"],
      },
      "tanstack-start-preview": {
        command: "vp -C examples/tanstack-start preview",
        cache: false,
        dependsOn: ["tanstack-start-build"],
      },
      validate: {
        command: [
          "vp run skills-maintenance-check",
          "vp run quality",
          "vp run docs-build",
          "vp run e2e",
        ],
        cache: false,
      },
    },
  },
  staged: {
    "*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}": [
      "vp fmt",
      () =>
        'sh -c "unset NODE_ENV; vp run check >/dev/null 2>&1 || vp run check --no-fmt --fix"',
    ],
    "*.{json,jsonc,md,yaml,yml}": "vp fmt",
  },
});
