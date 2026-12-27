import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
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

const fixtureEnv = fixtureGitEnvironment();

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
} = makeGitSandbox("version-packages", fixtureEnv);

const intent = async (cwd: string, ...args: string[]) =>
  await run(cwd, "vp", ["exec", "intent", "maintainer", ...args]);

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
    PATH: `${bin}${nodePath.delimiter}${fixtureEnv["PATH"] ?? ""}`,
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

    for (const file of [
      "scripts/version-packages.mts",
      "scripts/check-changesets.mts",
      "scripts/lib/exec.mts",
      "scripts/lib/link-node-modules.mts",
      "scripts/lib/versioning-checkout.mts",
    ]) {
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
      "release-fixture",
      "--domain",
      "fixture",
      "--description",
      "Use when testing generated release reviews.",
      "--source",
      "package.json",
      "--source",
      "src/*.ts",
      "--task",
      "Read the fixture value."
    );
    await git(fixture, "config", "core.hooksPath", "/dev/null");
    mkdirSync(nodePath.join(fixture, "src"));
    write(fixture, "src/index.ts", "export const value = 1;\n");
    write(
      fixture,
      "skills/release-fixture/SKILL.md",
      read(fixture, "skills/release-fixture/SKILL.md").replace(
        "<!-- intent:needs-authoring -->",
        "Read src/index.ts and use its exported value."
      )
    );

    for (const path of [
      "_artifacts/domain_map.yaml",
      "_artifacts/skill_spec.md",
      "_artifacts/skill_tree.yaml",
    ]) {
      write(
        fixture,
        path,
        read(fixture, path).replaceAll(
          "<!-- intent:needs-authoring -->",
          "Fixture coverage is complete."
        )
      );
    }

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

  it("ignores inherited Git variables and checkout hooks but passes the .env settings to the changelog generator", async () => {
    await withCheckout(async (cwd) => {
      const marker = nodePath.join(cwd, ".git", "checkout-hook-ran");
      const hooks = nodePath.join(cwd, ".git", "hooks");
      mkdirSync(hooks, { recursive: true });
      writeFileSync(
        nodePath.join(hooks, "post-checkout"),
        '#!/bin/sh\nprintf "%s\\n" ran > "$FIXTURE_HOOK_MARKER"\n',
        { mode: 0o755 }
      );
      await git(cwd, "config", "core.hooksPath", hooks);
      write(cwd, ".git/info/exclude", ".env\n");
      write(cwd, ".env", "GITHUB_SERVER_URL=https://fixture.invalid\n");

      const env = await withCommand(
        cwd,
        "vp",
        `
if [ "$1 $2 $3" = "exec changeset version" ]; then
  test "$GITHUB_SERVER_URL" = https://fixture.invalid || exit 23
fi
exec "$FIXTURE_COMMAND" "$@"
`
      );

      const result = await version(cwd, {
        ...env,
        GIT_DIR: nodePath.join(fixture, ".git"),
        GIT_WORK_TREE: fixture,
        GIT_INDEX_FILE: nodePath.join(fixture, ".git/index"),
        GIT_LITERAL_PATHSPECS: "1",
        FIXTURE_HOOK_MARKER: marker,
        GITHUB_SERVER_URL: "",
      });

      expect(result.status).toBe(0);
      expect(JSON.parse(read(cwd, "package.json"))).toMatchObject({
        version: "0.2.0",
      });
      await expect(git(fixture, "status", "--porcelain")).resolves.toBe("");
      expect(existsSync(marker)).toBe(false);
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
      await expect(git(cwd, "status", "--porcelain")).resolves.toBe("");
    });
  }, 30_000);

  it("retries after validation fails following a recorded Intent review", async () => {
    await withCheckout(async (cwd) => {
      const worktrees = await git(cwd, "worktree", "list", "--porcelain");

      const env = await withCommand(
        cwd,
        "vp",
        `
if [ "$1 $2 $3 $4 $5" = "exec intent maintainer check --base" ]; then
  printf '%s\\n' 'Fixture validation failed after review.' >&2
  exit 23
fi
exec "$FIXTURE_COMMAND" "$@"
`
      );

      const result = await version(cwd, env);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(
        "Fixture validation failed after review."
      );
      await expect(git(cwd, "status", "--porcelain")).resolves.toBe("");
      await expect(git(cwd, "worktree", "list", "--porcelain")).resolves.toBe(
        worktrees
      );

      await run(cwd, "vp", ["run", "version-packages"]);
      await expect(intent(cwd, "check")).resolves.toContain(
        "0 pending review item(s)"
      );
    });
  }, 30_000);

  it("restores generated paths after patch transfer fails", async () => {
    await withCheckout(async (cwd) => {
      const env = await withCommand(
        cwd,
        "git",
        `
if [ "$1" = apply ] && [ "$2" = --whitespace=nowarn ]; then
  "$FIXTURE_COMMAND" "$@" || exit "$?"
  exit 23
fi
exec "$FIXTURE_COMMAND" "$@"
`
      );

      const result = await version(cwd, env);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("git apply --whitespace=nowarn");
      await expect(git(cwd, "status", "--porcelain")).resolves.toBe("");
    });
  }, 30_000);

  it("preserves a caller edit during failed patch transfer", async () => {
    await withCheckout(async (cwd) => {
      const env = await withCommand(
        cwd,
        "git",
        `
if [ "$1" = apply ] && [ "$2" = --whitespace=nowarn ]; then
  "$FIXTURE_COMMAND" "$@" || exit "$?"
  printf '%s\\n' 'Caller edited the changelog.' >> CHANGELOG.md
  printf '%s\\n' 'Caller restored the release note.' > .changeset/release-fixture.md
  exit 23
fi
exec "$FIXTURE_COMMAND" "$@"
`
      );

      const result = await version(cwd, env);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("Git could not restore the checkout");
      await expect(git(cwd, "status", "--porcelain")).resolves.toBe(
        " M .changeset/release-fixture.md\n M CHANGELOG.md\n"
      );
      expect(read(cwd, "CHANGELOG.md")).toContain(
        "Caller edited the changelog."
      );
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
        await expect(git(cwd, "status", "--porcelain")).resolves.toBe("");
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
