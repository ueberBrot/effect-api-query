import { ok } from "node:assert/strict";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { parseAllDocuments } from "yaml";

import sharedManifest from "../examples/shared/package.json" with { type: "json" };
import manifest from "../package.json" with { type: "json" };
import { compilerCommand } from "./compiler.mts";
import { capture, run as runCommand } from "./lib/exec.mts";
import {
  addPackedLibrary,
  checkCompilers,
  installDependencies,
  packLibrary,
  resolveModule,
  withArtifactDirectory,
} from "./lib/packed-consumer.mts";

const root = fileURLToPath(new URL("../", import.meta.url));
const workspace = readFileSync(path.join(root, "pnpm-workspace.yaml"), "utf-8");

const floor = /^>=(?<version>\d+\.\d+\.\d+) </u.exec(
  manifest.peerDependencies.effect
)?.groups?.["version"];

const current = /^ {2}effect: (?<version>\d+\.\d+\.\d+)$/mu.exec(workspace)
  ?.groups?.["version"];

ok(
  floor !== undefined && current !== undefined,
  "Expected explicit Effect versions."
);

const queryFloor = /^>=(?<version>\d+\.\d+\.\d+) </u.exec(
  manifest.peerDependencies["@tanstack/query-core"]
)?.groups?.["version"];

const queryCurrent =
  /^ {2}"@tanstack\/query-core": (?<version>\d+\.\d+\.\d+)$/mu.exec(workspace)
    ?.groups?.["version"];

ok(
  queryFloor !== undefined && queryCurrent !== undefined,
  "Expected explicit Query Core versions."
);

const effectVersions = new Set([floor, current]);

ok(
  manifest.peerDependencies.effect === ">=4.2.0 <4.3.0",
  "Review the Effect minor matrix when changing support."
);

ok(
  manifest.peerDependencies["@tanstack/query-core"] === ">=5.108.4 <6",
  "Review the Query Core matrix when changing support."
);

const { values } = parseArgs({
  options: {
    keep: { default: false, type: "boolean" },
    shard: { type: "string" },
  },
});

const matrix = [...effectVersions].flatMap((version) =>
  [...new Set([queryFloor, queryCurrent])].map((queryVersion) => ({
    queryVersion,
    version,
  }))
);

const shardSpec = values.shard ?? "1/1";
const [shard, shardCount] = shardSpec.split("/").map(Number);

ok(
  /^[1-9]\d*\/[1-9]\d*$/u.test(shardSpec) &&
    shard !== undefined &&
    shardCount !== undefined &&
    shard <= shardCount &&
    shardCount <= matrix.length,
  `Expected --shard=<index>/<count>, with 1 <= index <= count <= ${matrix.length}.`
);

const selected = matrix.filter((_, index) => index % shardCount === shard - 1);

const tests = [
  "rpc/create-utils-execution",
  "rpc/create-utils-streaming",
  "rpc/create-utils-stream-publication",
  "core/stream-hash-index",
  "rpc/create-utils-keys",
  "core/stream-publication",
  "rpc/create-utils-stream-cache",
  "rpc/create-utils-server-local",
  "http/execution",
  "http/transport-cancellation",
  "http/hydration",
  "http/cached-views",
  "http/live-query",
  "http/metadata-options",
  "http/ndjson-query",
  "http/semantic-keys",
  "http/structural-sharing",
  "core/hydration",
  "core/contract-hydration",
  "core/stream-snapshot",
  "core/stream-recovery",
  "core/query-effects",
  "core/reactivity-invalidation",
  "core/query-owner",
  "core/integrated-workflows",
  "core/query-events",
  "core/query-descriptor",
  "core/policy",
  "core/stream-publication-live-coalescing",
].map((name) => `tests/${name}.test.ts`);

await withArtifactDirectory(
  "effect-compatibility",
  { keep: values.keep, label: "Effect compatibility consumer directory" },
  (directory) => {
    const tarball = packLibrary(directory);

    for (const { queryVersion, version } of selected) {
      console.log(
        `Checking packed consumers with Effect ${version}, Query Core ${queryVersion}`
      );
      const consumer = path.join(directory, `${version}-query-${queryVersion}`);
      mkdirSync(consumer);

      for (const entry of [
        "package.json",
        "pnpm-lock.yaml",
        "pnpm-workspace.yaml",
        "tsconfig.json",
        "examples",
        "apps/docs/package.json",
        "tests/types",
        "tests/fixtures",
        "tests/setup",
        ...tests,
      ]) {
        cpSync(path.join(root, entry), path.join(consumer, entry), {
          recursive: true,
          filter: (source) =>
            !["node_modules", "dist", ".vite"].includes(path.basename(source)),
        });
      }

      installDependencies(consumer);
      const lockfilePath = path.join(consumer, "pnpm-lock.yaml");
      const lockfiles = parseAllDocuments(readFileSync(lockfilePath, "utf-8"));

      for (const application of ["vite-react", "tanstack-start"]) {
        for (const lockfile of lockfiles) {
          lockfile.deleteIn(["importers", `examples/${application}`]);
        }

        rmSync(path.join(consumer, "examples", application, "package.json"));
        rmSync(path.join(consumer, "examples", application, "node_modules"), {
          recursive: true,
          force: true,
        });
      }

      writeFileSync(
        lockfilePath,
        lockfiles.map((lockfile) => lockfile.toString()).join("")
      );
      writeFileSync(
        path.join(consumer, "package.json"),
        JSON.stringify({
          name: "effect-api-query-effect-consumer",
          private: true,
          type: "module",
          packageManager: manifest.packageManager,
          imports: {
            "#effect-api-query": manifest.name,
            "#effect-api-query/advanced": `${manifest.name}/advanced`,
          },
          devDependencies: {
            ...manifest.devDependencies,
            "@effect/vitest": version,
          },
        })
      );
      writeFileSync(
        path.join(consumer, "examples/shared/package.json"),
        JSON.stringify({
          ...sharedManifest,
          dependencies: {
            ...sharedManifest.dependencies,
            [manifest.name]: `file:${tarball}`,
          },
        })
      );
      writeFileSync(
        path.join(consumer, "pnpm-workspace.yaml"),
        workspace
          .replace(
            /^ {2}"@tanstack\/query-core": .+$/mu,
            `  "@tanstack/query-core": ${queryVersion}`
          )
          .replace(
            /^ {2}"@tanstack\/react-query": .+$/mu,
            `  "@tanstack/react-query": ${queryVersion}`
          )
          .replaceAll(/^ {2}- examples\/(?:vite-react|tanstack-start)\n/gmu, "")
          .replace(/^ {2}effect: .+$/mu, `  effect: ${version}`)
          .replace(
            /^ {2}"@effect\/platform-node": .+$/mu,
            `  "@effect/platform-node": ${version}`
          )
          .replace(
            /^overrides:$/mu,
            `overrides:\n  "@effect/platform-node-shared": ${version}`
          )
      );
      addPackedLibrary(consumer, tarball);
      installDependencies(consumer);

      const installedEffect = capture(
        process.execPath,
        [
          "--input-type=module",
          "--eval",
          "import { getCurrentVersion } from 'effect/Version'; process.stdout.write(getCurrentVersion())",
        ],
        { cwd: consumer }
      );

      ok(
        installedEffect === version,
        `Expected Effect ${version}, received ${installedEffect}.`
      );
      const library = path.join(consumer, "node_modules", manifest.name);
      ok(
        !existsSync(path.join(library, "src")),
        "Consumers must use the packed library."
      );
      const resolvedEffect = resolveModule(realpathSync(library), "effect");
      ok(
        resolvedEffect.includes(`/effect@${version}/`),
        "The packed library must resolve the selected Effect peer."
      );

      for (const peer of ["effect", "@tanstack/query-core"]) {
        ok(
          resolveModule(realpathSync(library), peer) ===
            resolveModule(consumer, peer),
          `Packed ${peer} must share the consumer peer instance.`
        );
      }

      const installedQuery = capture(
        process.execPath,
        [
          "--input-type=module",
          "--eval",
          "import manifest from '@tanstack/query-core/package.json' with { type: 'json' }; process.stdout.write(manifest.version)",
        ],
        { cwd: consumer }
      );

      ok(
        installedQuery === queryVersion,
        `Expected Query Core ${queryVersion}.`
      );
      const resolvedLibrary = resolveModule(consumer, manifest.name);
      ok(
        resolvedLibrary.endsWith("/dist/index.mjs"),
        "Runtime imports must resolve the packed artifact."
      );
      checkCompilers(
        consumer,
        "tests/types/tsconfig.json",
        `public compiler fixtures: Effect ${version}, Query Core ${queryVersion}`
      );

      for (const compiler of ["current", "minimum"] as const) {
        const files = capture(
          process.execPath,
          [
            ...compilerCommand(consumer, compiler),
            "--project",
            "tests/types/tsconfig.json",
            "--listFilesOnly",
          ],
          { cwd: consumer }
        );

        ok(
          files.includes(path.join(realpathSync(library), "dist/index.d.mts")),
          "Compiler fixtures must load packed declarations."
        );
        ok(
          !files.includes(`${root}src/`),
          "Compiler fixtures must not resolve repository source."
        );
      }

      writeFileSync(
        path.join(consumer, "vite.config.ts"),
        `import { defineConfig } from "vite-plus";\nexport default defineConfig({ test: { include: ${JSON.stringify(tests)}, setupFiles: ["tests/setup/arbitrary-seed.ts"] } });\n`
      );
      runCommand(path.join(consumer, "node_modules/.bin/vp"), ["test"], {
        cwd: consumer,
      });
    }
  }
);
