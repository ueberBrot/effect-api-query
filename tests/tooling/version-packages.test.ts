import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import nodePath from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";

import manifest from "../../package.json" with { type: "json" };
import { checkChangesets } from "../../scripts/check-changesets.mts";
import {
  attempt,
  fixtureGitEnvironment,
  makeGitSandbox,
} from "../fixtures/git-environment";

const fixtureEnv = { ...fixtureGitEnvironment(), GITHUB_ACTIONS: "true" };

const {
  fixture,
  run,
  git,
  intent,
  read,
  write,
  copy,
  addSkill,
  commit,
  init,
  withCheckout,
  dispose,
} = makeGitSandbox("version-packages", fixtureEnv);

const recordUnchangedReview = async (cwd: string, reason: string) => {
  await intent(cwd, "review", "--unchanged", reason);
  await run(cwd, "vp", ["fmt", ".intent/review-state.json"]);
  await commit(cwd);
};

const version = async (cwd: string, env: NodeJS.ProcessEnv = fixtureEnv) =>
  await attempt(cwd, "node", ["scripts/version-packages.mts"], env);

const withCommand = async (
  cwd: string,
  command: "git" | "vp",
  script: string
) => {
  const bin = nodePath.join(cwd, ".git", "test-bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(nodePath.join(bin, command), `#!/bin/sh\n${script}\n`, {
    mode: 0o755,
  });

  const executable = await run(cwd, "sh", [
    "-c",
    'command -v "$1"',
    "sh",
    command,
  ]);

  return {
    ...fixtureEnv,
    PATH: `${bin}${nodePath.delimiter}${process.env["PATH"] ?? ""}`,
    FIXTURE_COMMAND: executable.trim(),
  };
};

describe.concurrent("Changesets Intent review integration", () => {
  beforeAll(async () => {
    await init();

    write(
      fixture,
      "package.json",
      JSON.stringify({
        name: "release-fixture",
        version: "0.1.0",
        type: "module",
        files: ["src", "skills"],
        packageManager: manifest.packageManager,
        scripts: { "version-packages": manifest.scripts["version-packages"] },
      })
    );
    mkdirSync(nodePath.join(fixture, ".changeset"));
    write(
      fixture,
      ".changeset/config.json",
      JSON.stringify({
        baseBranch: "main",
        changelog: ["@changesets/cli/changelog", {}],
      })
    );
    mkdirSync(nodePath.join(fixture, "scripts/lib"), { recursive: true });

    copy([
      "scripts/version-packages.mts",
      "scripts/check-changesets.mts",
      "scripts/lib/exec.mts",
      "scripts/lib/versioning-checkout.mts",
    ]);
    await addSkill("release-fixture", "package.json", "src/*.ts");
    await git(fixture, "config", "core.hooksPath", "/dev/null");
    write(
      fixture,
      ".changeset/release-fixture.md",
      '---\n"release-fixture": minor\n---\n\nPublish the reviewed fixture change.\n'
    );
    write(
      fixture,
      "CHANGELOG.md",
      "# release-fixture\n\n## 0.1.0\n\nInitial fixture.\n"
    );
    await intent(fixture, "sync");
    await run(fixture, "vp", ["fmt"]);
    await commit(fixture);
    await recordUnchangedReview(
      fixture,
      "The fixture exports one constant; its task and planning records cover that value."
    );
    await intent(fixture, "check");
  }, 30_000);

  afterAll(dispose);

  it("records the generated release and its Intent review", async () => {
    await withCheckout(async (cwd) => {
      await run(cwd, "vp", ["run", "version-packages"]);
      expect(JSON.parse(read(cwd, "package.json"))).toMatchObject({
        version: "0.2.0",
      });
      await commit(cwd);
      await expect(intent(cwd, "check", "--base", "main")).resolves.toContain(
        "0 pending review item(s)"
      );
    });
  }, 30_000);

  it.each([
    {
      refusal: "a dirty tree",
      path: "src/index.ts",
      append: "export const other = 2;\n",
      committed: false,
      message: "clean working tree",
    },
    {
      refusal: "a committed change without a review",
      path: "src/index.ts",
      append: "export const other = 2;\n",
      committed: true,
      message: "vp exec intent maintainer check",
    },
    {
      refusal: "a malformed commit directive",
      path: ".changeset/release-fixture.md",
      append: "\nCommit: main~1\n",
      committed: true,
      message: "invalid commit directive",
    },
  ])(
    "refuses $refusal before consuming Changesets",
    async ({ path, append, committed, message }) => {
      await withCheckout(async (cwd) => {
        write(cwd, path, `${read(cwd, path)}${append}`);

        if (committed) {
          await commit(cwd);
        }

        const before = await git(cwd, "status", "--porcelain");
        const result = await version(cwd);
        expect(result.status).toBe(1);
        expect(result.stderr).toContain(message);
        await expect(git(cwd, "status", "--porcelain")).resolves.toBe(before);
      });
    },
    30_000
  );

  it("ignores inherited Git variables", async () => {
    await withCheckout(async (cwd) => {
      const result = await version(cwd, {
        ...fixtureEnv,
        GIT_DIR: nodePath.join(fixture, ".git"),
        GIT_WORK_TREE: fixture,
        GIT_INDEX_FILE: nodePath.join(fixture, ".git/index"),
        GIT_LITERAL_PATHSPECS: "1",
      });

      expect(result.status).toBe(0);
      expect(JSON.parse(read(cwd, "package.json"))).toMatchObject({
        version: "0.2.0",
      });
      await expect(git(fixture, "status", "--porcelain")).resolves.toBe("");
    });
  }, 30_000);

  it("handles a release diff and a review report larger than the process buffers", async () => {
    await withCheckout(async (cwd) => {
      const path = ".changeset/release-fixture.md";
      const sample = `${"0123456789".repeat(10)}\n`;
      write(
        cwd,
        path,
        `${read(cwd, path)}\n~~~text\n${sample.repeat(11_000)}~~~\n`
      );

      for (let index = 0; index < 450; index += 1) {
        write(cwd, `src/value-${index}.ts`, "export const value = 1;\n");
      }

      await commit(cwd);
      await recordUnchangedReview(
        cwd,
        "The longer fixture release note and the additional modules describe the same constant."
      );
      await expect(version(cwd)).resolves.toMatchObject({ status: 0 });
      expect(read(cwd, "CHANGELOG.md").length).toBeGreaterThan(1024 * 1024);
    });
  }, 30_000);

  it("rejects a failed Git diff even when it produced patch bytes", async () => {
    await withCheckout(async (cwd) => {
      const env = await withCommand(
        cwd,
        "git",
        `
if [ "$1" = diff ] && [ "$4" = --binary ]; then
  "$FIXTURE_COMMAND" "$@" || exit "$?"
  exit 23
fi
exec "$FIXTURE_COMMAND" "$@"
`
      );

      const result = await version(cwd, env);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("git diff failed (exit 23)");
    });
  }, 30_000);

  it("refuses to run outside GitHub Actions and keeps an ignored draft", async () => {
    await withCheckout(async (cwd) => {
      const draft = '---\n"release-fixture": major\n---\n\nA draft.\n';
      write(cwd, ".git/info/exclude", ".changeset/draft.md\n");
      write(cwd, ".changeset/draft.md", draft);

      const result = await version(cwd, { ...fixtureEnv, GITHUB_ACTIONS: "" });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("only in the release workflow");
      expect(read(cwd, ".changeset/draft.md")).toBe(draft);
      await expect(git(cwd, "status", "--porcelain")).resolves.toBe("");
    });
  }, 30_000);

  it.each([
    ["package.json", "Only the root package version may change"],
    ["src/index.ts", "Unexpected versioning change: M src/index.ts"],
    ["CHANGELOG.md", "must preserve existing changelog entries"],
    ["unexpected.txt", "unexpected untracked files: unexpected.txt"],
  ])(
    "refuses an unexpected generated edit to %s before recording outcomes",
    async (file, refusal) => {
      await withCheckout(async (cwd) => {
        write(
          cwd,
          ".changeset/config.json",
          JSON.stringify({
            baseBranch: "main",
            changelog: ["./changelog.mjs", {}],
          })
        );
        write(
          cwd,
          ".changeset/changelog.mjs",
          `
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
export default {
  getReleaseLine() {
    const file = ${JSON.stringify(file)};
    if (file === "package.json") {
      const manifest = JSON.parse(readFileSync(file, "utf-8"));
      manifest.exports = "./src/index.ts";
      writeFileSync(file, JSON.stringify(manifest));
    } else {
      appendFileSync(file, "\\n// Unexpected generated edit.\\n");
    }
    return "Generated fixture release.";
  },
  getDependencyReleaseLine() { return ""; },
};
`
        );
        await run(cwd, "vp", ["fmt"]);
        await commit(cwd);
        await recordUnchangedReview(
          cwd,
          "The fixture changelog injects an edit to test the release guard; consumer guidance is unchanged."
        );
        const before = read(cwd, ".intent/review-state.json");
        const result = await version(cwd);
        expect(result.status).not.toBe(0);
        expect(read(cwd, ".intent/review-state.json")).toBe(before);
        expect(result.stderr).toContain(refusal);
      });
    },
    30_000
  );
});

const checkSummary = async (file: string, summary: string) => {
  const cwd = mkdtempSync(nodePath.join(tmpdir(), "check-changesets-"));

  try {
    const path = nodePath.join(cwd, ".changeset", file);
    mkdirSync(nodePath.dirname(path), { recursive: true });
    writeFileSync(
      path,
      `---\n"release-fixture": minor\n---\n\nPublish the change.\n\n${summary}\n`
    );
    write(cwd, ".changeset/README.md", "Commit: example only\n");
    await checkChangesets(cwd);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
};

describe("Changeset commit directives", () => {
  it.each([
    ["fixture.md", "Commit: main~1"],
    ["pre/bad.md", "  COMMIT:\nabcdef1"],
    ["fixture.md", "PR: #12 commit: not-a-sha"],
  ])("rejects a malformed directive in %s", async (file, directive) => {
    await expect(checkSummary(file, directive)).rejects.toThrow(
      `.changeset/${file}: invalid commit directive`
    );
  });

  it.effect.prop(
    "accepts a hexadecimal commit directive exactly when it has 4 to 40 digits",
    { sha: Schema.String.check(Schema.isPattern(/^[0-9a-fA-F]{1,44}$/u)) },
    ({ sha }) =>
      Effect.gen(function* checkSha() {
        const exit = yield* Effect.exit(
          Effect.tryPromise(async () => {
            await checkSummary("fixture.md", `Commit: ${sha}`);
          })
        );

        expect(Exit.isSuccess(exit)).toBe(sha.length >= 4 && sha.length <= 40);
      }),
    { arbitrary: { runs: 50 } }
  );

  it("accepts summary text after a commit SHA and ignores the Changesets guidance file", async () => {
    await expect(
      checkSummary(
        "fixture.md",
        "  CoMmIt: AbCdef1 with summary text\n\nCommit: later prose"
      )
    ).resolves.toBeUndefined();
  });
});
