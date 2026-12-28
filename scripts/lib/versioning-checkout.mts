import { ok } from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { pipeline } from "node:stream/promises";

import { capture } from "./exec.mts";

const diff = [
  "diff",
  "--no-ext-diff",
  "--no-textconv",
  "--binary",
  "--no-color",
  "--src-prefix=a/",
  "--dst-prefix=b/",
];

const digestGeneratedPatch = async (
  base: string,
  options: { cwd: string; env: NodeJS.ProcessEnv }
) => {
  const child = spawn(
    "git",
    [...diff, base, "--", ".", ":(exclude).intent/review-state.json"],
    { ...options, stdio: ["ignore", "pipe", "inherit"] }
  );

  const hash = createHash("sha256");
  await Promise.all([once(child, "close"), pipeline(child.stdout, hash)]);
  ok(
    child.exitCode === 0,
    `git diff failed (${child.signalCode ?? `exit ${child.exitCode}`}).`
  );

  return hash.digest("hex");
};

export const openVersioningCheckout = () => {
  ok(
    process.env["GITHUB_ACTIONS"] === "true",
    "Versioning rewrites the checkout, so it runs only in the release workflow."
  );

  const gitLocalVariables = new Set([
    ...capture("git", ["rev-parse", "--local-env-vars"]).trim().split("\n"),
    "GIT_LITERAL_PATHSPECS",
    "GIT_GLOB_PATHSPECS",
    "GIT_NOGLOB_PATHSPECS",
    "GIT_ICASE_PATHSPECS",
  ]);

  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !gitLocalVariables.has(name))
  );

  const cwd = capture("git", ["rev-parse", "--show-toplevel"], {
    env,
  }).replace(/\r?\n$/u, "");

  const options = { cwd, env };
  const git = (...args: string[]) => capture("git", args, options);

  ok(
    !git("status", "--porcelain", "--untracked-files=all").trim(),
    "Versioning requires a clean working tree."
  );

  const base = git("rev-parse", "HEAD").trim();

  return {
    base,
    options,
    digestGeneratedPatch: async () => await digestGeneratedPatch(base, options),
  };
};
