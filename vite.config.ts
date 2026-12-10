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

import { compilerExecutable, currentCompiler } from "./scripts/compiler.mts";

const tsrs = `tsrs@${currentCompiler.engineVersion}`;
const tsrsLint = `--tsrs-lint=${currentCompiler.engineVersion}`;
const ignoredPaths = [
  ".agents/**",
  ".artifacts/**",
  ".fallow/**",
  ".vite/**",
  ".vitest/**",
  "apps/docs/.astro/**",
  "apps/docs/dist/**",
  "coverage/**",
  "dist/**",
  "examples/tanstack-start/src/routeTree.gen.ts",
  "node_modules/**",
  "playwright-report/**",
  "test-results/**",
];

const testFiles = ["tests/**/*.test.{ts,tsx}", "examples/**/*.test.{ts,tsx}"];
const effectTestBlocks = [
  "it.effect",
  "it.live",
  "it.scoped",
  "it.scopedLive",
  "it.effect.each",
  "it.live.each",
];
const propertyTestBlocks = ["it.prop", "it.effect.prop"];
const applicationBuildTasks = ["vite-react-build", "tanstack-start-build"];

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
      "apps/docs/**/*.astro",
    ],
    options: {
      typeAware: true,
      typeCheck: true,
    },
    rules: {
      "anti-slop/require-readable-spacing": "off",
      "typescript/consistent-type-assertions": [
        "error",
        { assertionStyle: "never" },
      ],
      "effecttsgo/any-unknown-in-error-context": "error",
      "effecttsgo/unsafe-effect-type-assertion": "error",
      "repo/no-comments": [
        "error",
        {
          publicApiPrefixes: ["src/"],
        },
      ],
    },
    overrides: [
      {
        files: ["examples/shared/http-workflows/sharing.ts"],
        rules: {
          "anti-slop/no-unknown-parameters": "off",
          "anti-slop/no-unknown-returns": "off",
        },
      },
      {
        files: ["examples/contracts/src/workflows.ts"],
        rules: {
          "eslint/max-classes-per-file": ["error", 6],
          "unicorn/throw-new-error": "off",
        },
      },
      {
        files: [
          "scripts/resolve-docs-release.mts",
          "scripts/verify-docs-version.mts",
        ],
        rules: {
          "anti-slop/no-runtime-typeof": "off",
        },
      },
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
          "scripts/measure-structural-sharing.mts",
          "scripts/measure-streams.mts",
        ],
        rules: {
          "eslint/func-names": ["error", "always", { generators: "never" }],
        },
      },
      {
        files: [
          "src/core/operation.ts",
          "src/core/utility-tree.ts",
          "src/core/metadata-query.ts",
          "src/core/schema-structural-sharing.ts",
          "src/core/configure-utils.ts",
          "src/core/contract-hydration.ts",
          "src/core/reactivity-invalidation.ts",
        ],
        rules: {
          "anti-slop/no-unknown-parameters": "off",
          "anti-slop/no-unknown-returns": "off",
          "anti-slop/no-unsafe-dictionary-type": "off",
        },
      },
      {
        files: ["src/core/inference.ts"],
        rules: { "anti-slop/no-unknown-returns": "off" },
      },
      {
        files: [
          "src/core/types.ts",
          "src/core/inference.ts",
          "src/http/types.ts",
          "src/rpc/types.ts",
        ],
        rules: { "typescript/no-invalid-void-type": "off" },
      },
      {
        files: ["src/http/types.ts", "src/rpc/types.ts"],
        rules: { "typescript/no-redundant-type-constituents": "off" },
      },
      {
        files: ["src/core/types.ts", "src/http/types.ts"],
        rules: {
          "typescript/consistent-type-definitions": "off",
          "typescript/no-unnecessary-type-parameters": "off",
        },
      },
      {
        files: ["examples/tanstack-start/**/*.{ts,tsx}"],
        rules: {
          "eslint/no-restricted-imports": [
            "error",
            {
              patterns: [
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
        files: ["examples/**/components/ui/**/*.{ts,tsx}"],
        rules: {
          "shadcn/no-arbitrary-values": "off",
          "shadcn/no-restyle": "off",
          "shadcn/require-static-classes": "off",
        },
      },
      {
        files: [
          "src/core/reactivity-invalidation.ts",
          "examples/contracts/src/client.ts",
          "examples/contracts/src/contracts.ts",
          "examples/contracts/src/http-api.ts",
          "examples/contracts/src/workflows.ts",
          "examples/server/src/workflow-handlers.ts",
          "examples/vite-react/tests/http-workflows.test.ts",
          "examples/shared/http-workflows/application.ts",
          "examples/shared/http-workflows/recovery.ts",
          "examples/server/src/http-handlers.ts",
          "examples/server/src/main.ts",
          "examples/server/src/server-local-rpc.ts",
          "examples/server/src/server.ts",
          "examples/server/src/web-handler.ts",
          "examples/server/src/caller.ts",
          "examples/server/tests/fixtures/operation-session.ts",
          "examples/server/tests/fixtures/websocket-server.ts",
          "examples/server/tests/http-api.test.ts",
          "examples/server/tests/rpc-transport-overhead.test.ts",
          "examples/server/tests/rpc-websocket-consumer.test.ts",
          "examples/server/tests/server.test.ts",
          "examples/server/tests/web-handler.test.ts",
          "examples/tanstack-start/src/lib/application.ts",
          "examples/tanstack-start/tests/server-render.test.tsx",
          "examples/vite-react/src/lib/application.ts",
          "scripts/measure-construction.mts",
          "scripts/measure-structural-sharing.mts",
          "scripts/measure-streams.mts",
          "tests/core/configure-utils.test.ts",
          "tests/core/lazy-leaves-and-unified-keys.test.ts",
          "tests/core/configure-utils-composition.test.ts",
          "src/core/contract-hydration.ts",
          "src/core/contract-hydration-types.ts",
          "src/http/create-utils.ts",
          "src/http/operation.ts",
          "src/http/endpoint.ts",
          "src/http/request.ts",
          "src/http/streamed-query.ts",
          "src/http/types.ts",
          "src/rpc/create-utils.ts",
          "src/rpc/operation.ts",
          "src/rpc/types.ts",
          "tests/core/cache-recipes.test.ts",
          "tests/core/contract-reuse.test.ts",
          "tests/http/create-utils.test.ts",
          "tests/rpc/create-utils-configuration.test.ts",
          "tests/rpc/create-utils-execution.test.ts",
          "tests/rpc/create-utils-keys.test.ts",
          "tests/rpc/create-utils-request-options.test.ts",
          "tests/rpc/create-utils-server-local.test.ts",
          "tests/rpc/create-utils-stream-baseline.test.ts",
          "tests/rpc/create-utils-structural-sharing.test.ts",
          "tests/rpc/create-utils-stream-cache.test.ts",
          "tests/core/stream-hash-index.test.ts",
          "tests/rpc/create-utils-stream-publication.test.ts",
          "tests/rpc/create-utils-streaming.test.ts",
          "tests/rpc/create-utils.test.ts",
          "tests/core/interceptor.test.ts",
          "tests/fixtures/docs-websocket-use.ts",
          "tests/fixtures/effect-rpc.ts",
          "tests/fixtures/http-client.ts",
          "tests/fixtures/optimistic-users.ts",
          "tests/fixtures/rpc-transport-queries.ts",
          "tests/fixtures/socket-client.ts",
          "tests/fixtures/user-events.ts",
          "tests/fixtures/websocket-checks.ts",
          "tests/http/cached-views.test.ts",
          "tests/http/execution.test.ts",
          "tests/http/hydration.test.ts",
          "tests/http/live-query.test.ts",
          "tests/http/metadata-options.test.ts",
          "tests/http/multipart.test.ts",
          "tests/http/ndjson-query.test.ts",
          "tests/http/query-options.test.ts",
          "tests/http/structural-sharing.test.ts",
          "tests/http/semantic-keys.test.ts",
          "tests/http/transport-cancellation.test.ts",
          "tests/core/contract-hydration.test.ts",
          "tests/core/hydration.test.ts",
          "tests/core/query-filter.test.ts",
          "tests/core/query-usability.test.ts",
          "tests/skills/query-usability/fixture.ts",
          "tests/skills/query-usability/grade.test.ts",
          "tests/core/policy.test.ts",
          "tests/core/query-effects.test.ts",
          "tests/core/reactivity-invalidation.test.ts",
          "tests/core/query-descriptor.test.ts",
          "tests/core/integrated-workflows.test.ts",
          "examples/shared/query-effects.ts",
          "examples/shared/query-events.ts",
          "examples/shared/application-policy.ts",
          "tests/core/key-layout.test.ts",
          "tests/core/stream-publication-deadline.test.ts",
          "tests/core/stream-publication.test.ts",
          "tests/core/stream-publication-live-coalescing.test.ts",
          "tests/core/stream-recovery.test.ts",
          "tests/core/stream-snapshot.test.ts",
          "tests/core/layer-setup.test.ts",
          "tests/core/hydration-snapshot.test.ts",
          "tests/core/retry-transient-failures.test.ts",
          "tests/tooling/docs-release.test.ts",
          "e2e/directory-pages.spec.ts",
          "e2e/http-workflows.spec.ts",
          "e2e/tanstack-start-http.spec.ts",
          "e2e/tanstack-start.spec.ts",
          "e2e/vite-http.spec.ts",
          "e2e/vite-react.spec.ts",
          "tests/core/layer-dispose-drain.test.ts",
          "tests/core/streamed-query-stale-time.test.ts",
          "src/core/declared-error.ts",
          "tests/fixtures/fake-clients.ts",
          "tests/fixtures/in-process-server.ts",
          "tests/setup/arbitrary-seed.ts",
          "tests/core/schema-structural-sharing.test.ts",
          "tests/core/stream-publication-scope.test.ts",
          "src/rpc/contract.ts",
          "src/http/contract.ts",
        ],
        rules: { "effecttsgo/unstable-api-usage": "off" },
      },
      {
        files: ["src/http/errors.ts", "src/rpc/errors.ts"],
        rules: { "eslint/max-classes-per-file": ["error", 4] },
      },
      {
        files: ["tests/rpc/create-utils-configuration.test.ts"],
        rules: { "eslint/max-classes-per-file": ["error", 2] },
      },
      {
        files: ["tests/rpc/create-utils-server-local.test.ts"],
        rules: { "eslint/max-classes-per-file": ["error", 3] },
      },
      {
        files: ["tests/http/execution.test.ts"],
        rules: { "eslint/max-classes-per-file": ["error", 4] },
      },
    ],
  },
  check: {
    fmt: true,
    lint: true,
  },
  test: {
    fileParallelism: true,
    include: [
      "examples/**/*.test.ts",
      "examples/**/*.test.tsx",
      "tests/**/*.test.ts",
      "tests/**/*.test.tsx",
    ],
    passWithNoTests: true,
    setupFiles: ["tests/setup/arbitrary-seed.ts"],
  },
  pack: {
    attw: {
      level: "error",
      profile: "esm-only",
    },
    clean: true,
    deps: {
      neverBundle: [
        "effect",
        "@tanstack/query-core",
        "react",
        "react/jsx-runtime",
        "@tanstack/react-query",
      ],
      onlyImport: [
        "effect",
        "@tanstack/query-core",
        "react",
        "react/jsx-runtime",
        "@tanstack/react-query",
      ],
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
    format: ["esm"],
    publint: {
      level: "error",
      strict: true,
    },
    sourcemap: true,
    target: "es2022",
    unused: {
      ignore: {
        dependencies: ["effect"],
      },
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
      format: {
        command: "vp fmt --check",
        cache: {
          output: [],
        },
      },
      lint: {
        command: `effect-tsgo ${tsrsLint} vp lint`,
        dependsOn: ["pack", "docs-sync", "repository-check"],
        cache: {
          output: [],
        },
      },
      typecheck: {
        command: `effect-tsgo ${tsrsLint} vp check --no-fmt`,
        dependsOn: ["pack", "docs-sync", "repository-check"],
        cache: {
          output: [],
        },
      },
      "repository-check": {
        command: "node --import tsx scripts/check-workflow.mts",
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
        command: "node --import tsx scripts/check-toolchain.mts",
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
        dependsOn: ["pack", "api-types", "server-local-types"],
        cache: {
          env: ["ARBITRARY_SEED", "RPC_TRANSPORT_MEASURE", "STREAM_MEASURE"],
          output: [],
        },
      },
      "construction-baseline": {
        command: "tsx scripts/measure-construction.mts",
        cache: false,
      },
      "framework-types": {
        command: "node --import tsx scripts/check-framework-consumers.mts",
        dependsOn: ["pack"],
        cache: false,
      },
      "effect-compatibility": {
        command: "node --import tsx scripts/check-effect-compatibility.mts",
        dependsOn: ["pack"],
        cache: false,
      },
      "type-baseline": {
        command: "node --import tsx scripts/measure-types.mts",
        dependsOn: ["pack"],
        cache: false,
      },
      "bundle-baseline": {
        command: "node --import tsx scripts/measure-bundles.mts",
        dependsOn: ["pack"],
        cache: false,
      },
      "stream-baseline": {
        command: "node --import tsx scripts/measure-streams.mts",
        dependsOn: ["pack"],
        cache: false,
      },
      "sharing-baseline": {
        command: "node --import tsx scripts/measure-structural-sharing.mts",
        cache: false,
      },
      "api-types": {
        command: [
          `effect-tsgo ${tsrs} --project tests/types/tsconfig.json`,
          "node node_modules/typescript-5.9/bin/tsc --project tests/types/tsconfig.json",
        ],
        dependsOn: ["pack"],
        cache: { output: [] },
      },
      "server-local-types": {
        command: [
          `effect-tsgo ${tsrs} --project tests/fixtures/tsconfig.server-local.json`,
          "node node_modules/typescript-5.9/bin/tsc --project tests/fixtures/tsconfig.server-local.json",
        ],
        cache: {
          output: [],
        },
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
          "vp run vite-react-build",
          "vp run tanstack-start-build",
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
      () => "vp run --no-cache typecheck --fix",
    ],
    "*.{json,jsonc,md,yaml,yml}": "vp fmt",
  },
});
