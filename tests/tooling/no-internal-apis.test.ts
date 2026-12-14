import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import ts from "typescript";
import { describe, expect, it } from "vite-plus/test";

const root = path.join(import.meta.dirname, "../..");
const effectDist = `${path.sep}node_modules${path.sep}effect${path.sep}dist${path.sep}`;

const loadProgram = () => {
  const configPath = path.join(root, "tsconfig.json");

  const config = ts.readConfigFile(configPath, (file) =>
    readFileSync(file, "utf-8")
  );

  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);

  const sources = parsed.fileNames.filter((file) =>
    path.relative(root, file).startsWith(`src${path.sep}`)
  );

  return ts.createProgram(sources, { ...parsed.options, noEmit: true });
};

const hasInternalTag = (declaration: ts.Declaration) =>
  ts.getJSDocTags(declaration).some((tag) => tag.tagName.text === "internal");

const isTopLevel = (declaration: ts.Node) =>
  declaration
    .getSourceFile()
    .statements.some(
      (statement) =>
        statement === declaration ||
        (ts.isVariableStatement(statement) &&
          statement.declarationList.declarations.some(
            (variable) => variable === declaration
          ))
    );

const isImportAlias = (symbol: ts.Symbol) =>
  (symbol.declarations ?? []).some(
    (declaration) =>
      ts.isImportSpecifier(declaration) ||
      ts.isImportClause(declaration) ||
      ts.isNamespaceImport(declaration)
  );

const effectSourceTags = new Map<string, string>();

const isInternalEffectExport = (file: string, name: string) => {
  const relative = file.slice(file.indexOf(effectDist) + effectDist.length);

  const sourceFile = path.join(
    root,
    "node_modules/effect/src",
    relative.replace(/\.d\.ts$/u, ".ts")
  );

  if (!existsSync(sourceFile)) {
    return false;
  }

  const source =
    effectSourceTags.get(sourceFile) ?? readFileSync(sourceFile, "utf-8");

  effectSourceTags.set(sourceFile, source);

  const declaration = new RegExp(
    String.raw`/\*\*((?:(?!\*/)[\s\S])*)\*/\s*export\s+(?:declare\s+)?(?:const|function|class|interface|type)\s+${name}\b`,
    "u"
  ).exec(source);

  return declaration?.[1]?.includes("@internal") === true;
};

const internalUses = () => {
  const program = loadProgram();
  const checker = program.getTypeChecker();
  const uses = new Set<string>();

  for (const source of program.getSourceFiles()) {
    if (source.isDeclarationFile || source.fileName.includes("node_modules")) {
      continue;
    }

    const visit = (node: ts.Node) => {
      if (ts.isPropertyAccessExpression(node) || ts.isIdentifier(node)) {
        const target = ts.isPropertyAccessExpression(node) ? node.name : node;
        const symbol = checker.getSymbolAtLocation(target);

        const resolved =
          symbol !== undefined && isImportAlias(symbol)
            ? checker.getAliasedSymbol(symbol)
            : symbol;

        for (const declaration of resolved?.declarations ?? []) {
          const file = declaration.getSourceFile().fileName;

          if (!file.includes("node_modules")) {
            continue;
          }

          if (
            hasInternalTag(declaration) ||
            (file.includes(effectDist) &&
              isTopLevel(declaration) &&
              isInternalEffectExport(file, target.text))
          ) {
            uses.add(`${path.relative(root, source.fileName)}: ${target.text}`);
          }
        }
      }

      ts.forEachChild(node, visit);
    };

    visit(source);
  }

  return [...uses];
};

describe("dependency API boundary", () => {
  it("uses no Effect or TanStack Query API marked internal", () => {
    expect(internalUses()).toStrictEqual([]);
  }, 30_000);
});
