import { ok } from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import ts from "typescript";
import { describe, expect, it } from "vite-plus/test";

const root = path.join(import.meta.dirname, "../..");

const referenceDirectory = path.join(
  root,
  "apps/docs/src/content/docs/reference"
);

const entryPoints = ["src/index.ts", "src/advanced.ts", "src/react/index.tsx"];

const program = ts.createProgram(
  entryPoints.map((entryPoint) => path.join(root, entryPoint)),
  { noLib: true, types: [] }
);

const checker = program.getTypeChecker();

const readModule = (entryPoint: string) => {
  const source = program.getSourceFile(path.join(root, entryPoint));
  ok(source);
  const module = checker.getSymbolAtLocation(source);
  ok(module);

  return module;
};

const exportedNames = (entryPoint: string) =>
  checker
    .getExportsOfModule(readModule(entryPoint))
    .map((symbol) => symbol.name);

const documentedNames = () =>
  new Set(
    readdirSync(referenceDirectory)
      .filter((file) => file.endsWith(".md"))
      .flatMap((file) =>
        [
          ...readFileSync(
            path.join(referenceDirectory, file),
            "utf-8"
          ).matchAll(/`(?<name>[A-Za-z_$][\w$]*)/gu),
        ].map((match) => match.groups?.["name"])
      )
  );

describe("public export reference", () => {
  it.each(entryPoints)("lists the re-exports of %s by name", (entryPoint) => {
    expect(
      readModule(entryPoint).exports?.has(ts.InternalSymbolName.ExportStar)
    ).toBe(false);
  });

  it("names every export of each entry point in the reference pages", () => {
    const documented = documentedNames();

    const missing = entryPoints.flatMap((entryPoint) =>
      exportedNames(entryPoint)
        .filter((name) => !documented.has(name))
        .map((name) => `${entryPoint}: ${name}`)
    );

    expect(missing).toStrictEqual([]);
  });
});
