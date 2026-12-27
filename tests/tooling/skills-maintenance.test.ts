import {
  cpSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import nodePath from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import manifest from "../../package.json" with { type: "json" };
import {
  attempt,
  fixtureGitEnvironment,
  makeGitSandbox,
} from "../fixtures/git-environment";

const workflow = ".github/workflows/ci.yml";
const reviewState = ".intent/review-state.json";
const skill = "skills/maintenance-fixture/SKILL.md";

const environment = (overrides: NodeJS.ProcessEnv = {}) => ({
  ...fixtureGitEnvironment(),
  GITHUB_ACTIONS: "false",
  GITHUB_STEP_SUMMARY: "",
  INTENT_REVIEW_BASE: "",
  ...overrides,
});

const {
  repository,
  fixture,
  run,
  git,
  read,
  write,
  commit,
  init,
  withCheckout,
  dispose,
} = makeGitSandbox("skills-maintenance", environment());

const intent = async (cwd: string, ...args: string[]) =>
  await run(cwd, "vp", ["exec", "intent", "maintainer", ...args]);

const reviewArguments = async (cwd: string, env: NodeJS.ProcessEnv = {}) => {
  const bin = nodePath.join(cwd, ".git/test-bin");
  const calls = nodePath.join(cwd, ".git/vp-calls");
  mkdirSync(bin, { recursive: true });
  writeFileSync(
    nodePath.join(bin, "vp"),
    '#!/bin/sh\nprintf "%s\\n" "$*" >> "$VP_CALLS"\n',
    { mode: 0o755 }
  );
  rmSync(calls, { force: true });

  const { status, stderr } = await attempt(
    cwd,
    "sh",
    ["scripts/check-skills.sh"],
    environment({
      ...env,
      PATH: `${bin}${nodePath.delimiter}${process.env["PATH"] ?? ""}`,
      VP_CALLS: calls,
    })
  );

  return {
    status,
    stderr,
    calls: readFileSync(calls, "utf-8").trim().split("\n"),
  };
};

const validation = "run skills-check";
const review = "exec intent maintainer check --github-summary";

const changeWorkflow = async (cwd: string) => {
  write(
    cwd,
    workflow,
    read(cwd, workflow).replace("timeout-minutes: 5", "timeout-minutes: 10")
  );
  await commit(cwd);
};

const prePush = [
  ".vite-hooks/pre-push",
  "origin",
  "git@github.com:owner/repo.git",
];

describe.concurrent("Intent maintenance validation", () => {
  beforeAll(async () => {
    await init();
    await git(fixture, "config", "core.hooksPath", "/dev/null");
    write(
      fixture,
      "package.json",
      JSON.stringify({
        name: "maintenance-fixture",
        version: "0.1.0",
        type: "module",
        files: ["src", "skills"],
        packageManager: manifest.packageManager,
      })
    );

    for (const file of [
      "vite.config.ts",
      "tsconfig.json",
      "scripts/compiler.mts",
      "scripts/check-workflow.mts",
      "scripts/lib/exec.mts",
      "scripts/check-skills.sh",
      ".vite-hooks/pre-push",
    ]) {
      mkdirSync(nodePath.dirname(nodePath.join(fixture, file)), {
        recursive: true,
      });
      cpSync(nodePath.join(repository, file), nodePath.join(fixture, file));
    }

    await intent(
      fixture,
      "setup",
      "--distribution",
      "none",
      "--artifacts",
      "_artifacts"
    );
    await intent(
      fixture,
      "add",
      "maintenance-fixture",
      "--domain",
      "fixture",
      "--description",
      "Use when reading the fixture value.",
      "--source",
      "src/index.ts",
      "--task",
      "Read the fixture value."
    );
    mkdirSync(nodePath.join(fixture, "src"));
    write(fixture, "src/index.ts", "export const value = 1;\n");
    write(
      fixture,
      skill,
      read(fixture, skill).replace(
        "<!-- intent:needs-authoring -->",
        "Read src/index.ts and use its exported value."
      )
    );

    for (const file of [
      "_artifacts/domain_map.yaml",
      "_artifacts/skill_spec.md",
      "_artifacts/skill_tree.yaml",
    ]) {
      write(
        fixture,
        file,
        read(fixture, file).replaceAll(
          "<!-- intent:needs-authoring -->",
          "The fixture task reads the one exported constant."
        )
      );
    }

    write(
      fixture,
      workflow,
      "name: Fixture CI\non: push\njobs:\n  test:\n    runs-on: ubuntu-latest\n    timeout-minutes: 5\n    steps:\n      - run: echo fixture\n"
    );
    await intent(fixture, "sync");
    await commit(fixture);
    await intent(
      fixture,
      "review",
      "--unchanged",
      "The fixture exports one constant; its authored skill and three planning records cover reading that value."
    );
    await commit(fixture);
    await intent(fixture, "check");
  }, 30_000);

  afterAll(dispose);

  it("blocks a push on an unreviewed CI-only change until an explicit review is recorded", async () => {
    await withCheckout(async (cwd) => {
      await changeWorkflow(cwd);
      const before = read(cwd, reviewState);
      const result = await attempt(cwd, "sh", prePush, environment());
      expect(result.status).toBe(1);
      expect(result.stdout).toContain(`Review unmapped change ${workflow}`);
      expect(read(cwd, reviewState)).toBe(before);

      await intent(
        cwd,
        "review",
        "--base",
        "origin/main",
        "--unchanged",
        "Only the CI timeout increases from five to ten minutes; the exported constant and the skill's task remain unchanged. Structural skill validation passed."
      );
      await run(cwd, "sh", prePush);
    });
  }, 30_000);

  it("reviews against the merge base locally and against an explicit base when one is set", async () => {
    await withCheckout(async (cwd) => {
      const head = await git(cwd, "rev-parse", "HEAD");
      const base = head.trim();
      await git(cwd, "checkout", "-b", "upstream");
      await changeWorkflow(cwd);
      await git(cwd, "update-ref", "refs/remotes/origin/main", "HEAD");
      await git(cwd, "checkout", "main");

      await expect(reviewArguments(cwd)).resolves.toMatchObject({
        status: 0,
        calls: [validation, `${review} --base ${base}`],
      });
      await expect(
        reviewArguments(cwd, {
          GITHUB_ACTIONS: "true",
          INTENT_REVIEW_BASE: "origin/main",
        })
      ).resolves.toMatchObject({
        status: 0,
        calls: [validation, `${review} --base origin/main`],
      });
    });
  });

  it("uses Intent's recorded baseline on GitHub Actions and asks for a base locally without origin/main", async () => {
    await withCheckout(async (cwd) => {
      await git(cwd, "update-ref", "-d", "refs/remotes/origin/main");

      await expect(
        reviewArguments(cwd, { GITHUB_ACTIONS: "true" })
      ).resolves.toMatchObject({ status: 0, calls: [validation, review] });

      const local = await reviewArguments(cwd);
      expect(local).toMatchObject({ status: 1, calls: [validation] });
      expect(local.stderr).toContain("git fetch origin main");
      expect(local.stderr).toContain("INTENT_REVIEW_BASE");
    });
  });
});
