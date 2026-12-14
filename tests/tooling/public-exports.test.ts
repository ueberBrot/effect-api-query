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

const isExported = (node: ts.Node) =>
  ts.canHaveModifiers(node) &&
  (ts.getModifiers(node) ?? []).some(
    (modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword
  );

const exportedNames = (entryPoint: string) => {
  const source = ts.createSourceFile(
    entryPoint,
    readFileSync(path.join(root, entryPoint), "utf-8"),
    ts.ScriptTarget.Latest,
    false,
    entryPoint.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  );

  return source.statements.flatMap((statement) => {
    if (ts.isExportDeclaration(statement)) {
      const clause = statement.exportClause;

      if (clause === undefined || !ts.isNamedExports(clause)) {
        throw new TypeError(`${entryPoint} must name its re-exports`);
      }

      return clause.elements.map((element) => element.name.text);
    }

    if (!isExported(statement)) {
      return [];
    }

    if (ts.isVariableStatement(statement)) {
      return statement.declarationList.declarations.flatMap((declaration) =>
        ts.isIdentifier(declaration.name) ? [declaration.name.text] : []
      );
    }

    if (
      (ts.isFunctionDeclaration(statement) ||
        ts.isClassDeclaration(statement) ||
        ts.isInterfaceDeclaration(statement) ||
        ts.isTypeAliasDeclaration(statement)) &&
      statement.name !== undefined
    ) {
      return [statement.name.text];
    }

    return [];
  });
};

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
