import { ok } from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { compilerCommand, compilerLabel } from "../compiler.mts";
import { capture, run } from "./exec.mts";

const root = fileURLToPath(new URL("../../", import.meta.url));

const pnpmFlags = ["--ignore-scripts", "--prefer-offline", "--silent"];

export const withArtifactDirectory = async <Result,>(
  name: string,
  options: { readonly keep: boolean; readonly label: string },
  body: (directory: string) => Result | Promise<Result>
): Promise<Result> => {
  const artifacts = path.join(root, ".artifacts");
  mkdirSync(artifacts, { recursive: true });
  const directory = mkdtempSync(path.join(artifacts, `${name}-`));

  try {
    return await body(directory);
  } finally {
    if (options.keep) {
      console.log(`${options.label}: ${directory}`);
    } else {
      rmSync(directory, { recursive: true, force: true });
    }
  }
};

export const packLibrary = (destination: string): string => {
  execFileSync(
    "vp",
    ["pm", "pack", "--pack-destination", destination, "--", "--ignore-scripts"],
    { cwd: root, stdio: ["ignore", "pipe", "inherit"] }
  );

  const tarballs = readdirSync(destination).filter((entry) =>
    entry.endsWith(".tgz")
  );

  const [tarball] = tarballs;
  ok(
    tarballs.length === 1 && tarball !== undefined,
    "Expected one packed library tarball."
  );

  return path.join(destination, tarball);
};

export const installDependencies = (consumer: string): void => {
  run("vp", ["install", "--frozen-lockfile", ...pnpmFlags], { cwd: consumer });
};

export const addPackedLibrary = (consumer: string, tarball: string): void => {
  run("vp", ["add", "--save-dev", "--workspace-root", ...pnpmFlags, tarball], {
    cwd: consumer,
  });
};

export const resolveModule = (cwd: string, specifier: string): string =>
  capture(
    process.execPath,
    [
      "--input-type=module",
      "--eval",
      `process.stdout.write(import.meta.resolve(${JSON.stringify(specifier)}))`,
    ],
    { cwd }
  );

export const checkCompilers = (
  consumer: string,
  project: string,
  subject: string
): void => {
  for (const compiler of ["current", "minimum"] as const) {
    console.log(`Checking ${subject}: ${compilerLabel(compiler)}`);
    run(
      process.execPath,
      [
        ...compilerCommand(consumer, compiler),
        "--project",
        project,
        "--pretty",
        "false",
      ],
      { cwd: consumer }
    );
  }
};
