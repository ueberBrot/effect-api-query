import { ok } from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import * as Schema from "effect/Schema";
import vitePlus from "vite-plus/package.json" with { type: "json" };
import { parse } from "yaml";

import manifest from "../package.json" with { type: "json" };
import {
  compilerCommand,
  compilerExecutable,
  currentCompiler,
} from "./compiler.mts";

const root = fileURLToPath(new URL("../", import.meta.url));

const { catalog } = Schema.decodeUnknownSync(
  Schema.Struct({
    catalog: Schema.Struct({
      vite: Schema.String,
      "vite-plus": Schema.String,
      vitest: Schema.String,
    }),
  })
)(parse(readFileSync(path.join(root, "pnpm-workspace.yaml"), "utf-8")));

for (const [name, expected] of [
  ["vite-plus", vitePlus.version],
  ["vite", vitePlus.dependencies.vite],
  ["vitest", vitePlus.dependencies.vitest],
] as const) {
  ok(
    catalog[name] === expected,
    `Catalog ${name} is ${catalog[name]}, but vite-plus ${vitePlus.version} uses ${expected}. Run pnpm dlx --package=vite-plus@<version> vp migrate --no-interactive.`
  );
}

const compilerInstall = `tsrs@${currentCompiler.engineVersion}`;

for (const [name, content] of [
  ["package.json prepare", manifest.scripts.prepare],
  [
    ".devcontainer/setup.sh",
    readFileSync(path.join(root, ".devcontainer/setup.sh"), "utf-8"),
  ],
] as const) {
  ok(
    content.includes(compilerInstall),
    `${name} must install ${compilerInstall} from scripts/compiler.mts.`
  );
}

const compiler = compilerCommand(root, "current");
const directory = mkdtempSync(path.join(root, "scripts/toolchain-"));
const source = path.join(directory, "consumer.mts");
const config = path.join(directory, "tsconfig.json");

const execute = (command: string, args: string[]) => {
  const result = spawnSync(command, args, {
    cwd: root,
    encoding: "utf-8",
    timeout: 60_000,
  });

  if (result.error) {
    throw result.error;
  }

  return { status: result.status, output: result.stdout + result.stderr };
};

try {
  const version = execute(process.execPath, [...compiler, "--version"]);
  ok(
    version.status === 0 &&
      version.output.includes(
        `${currentCompiler.languageVersion}+effect-tsgo.${currentCompiler.packageVersion}`
      ) &&
      version.output.includes(`tsrs ${currentCompiler.engineVersion}`),
    version.output
  );

  const declarationCompiler = execute(compilerExecutable(), ["--version"]);

  ok(
    declarationCompiler.status === 0 &&
      declarationCompiler.output === version.output,
    declarationCompiler.output
  );
  writeFileSync(
    config,
    JSON.stringify({
      extends: path.join(root, "tsconfig.json"),
      files: [source],
      include: [],
    })
  );
  writeFileSync(source, "export const label: string = 42;\n");

  const ordinary = execute(process.execPath, [
    ...compiler,
    "--project",
    config,
  ]);

  ok(
    ordinary.status !== 0 && ordinary.output.includes("TS2322"),
    ordinary.output
  );
  writeFileSync(
    source,
    'import { Effect } from "effect";\nEffect.succeed(1);\n'
  );

  const effect = execute(process.execPath, [...compiler, "--project", config]);

  ok(
    effect.status !== 0 && effect.output.includes("floatingEffect"),
    effect.output
  );
  writeFileSync(source, "export async function value() { return 1; }\n");

  const lint = execute(process.execPath, [
    path.join(root, "node_modules/@effect/tsgo/dist/effect-tsgo.cjs"),
    `--tsrs-lint=${currentCompiler.engineVersion}`,
    "vp",
    "lint",
    "--no-ignore",
    source,
  ]);

  ok(lint.status !== 0 && lint.output.includes("require-await"), lint.output);
  console.log(
    "TSRS identity and TypeScript, Effect, type-aware lint rejection checks passed."
  );
} finally {
  rmSync(directory, { recursive: true, force: true });
}
