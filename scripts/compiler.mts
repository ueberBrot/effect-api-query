import { createRequire } from "node:module";
import path from "node:path";

export const currentCompiler = {
  engine: "tsrs",
  package: "@effect/tsgo",
  packageVersion: "0.74.3",
  engineVersion: "7.1.0-beta.tsrs4",
  languageVersion: "7.1.0-beta",
} as const;

export const minimumCompiler = {
  package: "typescript-5.9",
  languageVersion: "5.9.3",
} as const;

export const compilerLabel = (compiler: "current" | "minimum") =>
  compiler === "current"
    ? `current ${JSON.stringify(currentCompiler)}`
    : `minimum TypeScript ${minimumCompiler.languageVersion}`;

export const compilerExecutable = () => {
  const require = createRequire(
    import.meta.resolve("@effect/tsgo/package.json")
  );

  const platform = require.resolve(
    `@effect/tsgo-${process.platform}-${process.arch}/package.json`
  );

  return path.toNamespacedPath(
    path.join(
      path.dirname(platform),
      "artifacts",
      "tsrs",
      currentCompiler.engineVersion,
      process.platform === "win32" ? "tsrs.exe" : "tsrs"
    )
  );
};

export const compilerCommand = (
  root: string,
  compiler: "current" | "minimum"
) =>
  compiler === "current"
    ? [
        path.join(root, "node_modules/@effect/tsgo/dist/effect-tsgo.cjs"),
        `tsrs@${currentCompiler.engineVersion}`,
      ]
    : [path.join(root, "node_modules", minimumCompiler.package, "bin/tsc")];
