import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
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

const version = async (cwd: string, env?: NodeJS.ProcessEnv) =>
  env
    ? await attempt(cwd, "node", ["scripts/version-packages.mts"], env)
    : await attempt(cwd, "vp", ["run", "version-packages"], fixtureEnv);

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

  it("records the generated release before and after committing, with explicit and default bases", async () => {
    await withCheckout(async (cwd) => {
      await run(cwd, "vp", ["run", "version-packages"]);
      expect(JSON.parse(read(cwd, "package.json"))).toMatchObject({
        version: "0.2.0",
      });
      await expect(intent(cwd, "check", "--base", "main")).resolves.toContain(
        "0 pending review item(s)"
      );
      await expect(intent(cwd, "check")).resolves.toContain(
        "0 pending review item(s)"
      );
      await commit(cwd);
      await expect(intent(cwd, "check", "--base", "main")).resolves.toContain(
        "0 pending review item(s)"
      );
      await expect(intent(cwd, "check")).resolves.toContain(
        "0 pending review item(s)"
      );
    });
  }, 30_000);

  it("refuses to auto-review a committed substantive change", async () => {
    await withCheckout(async (cwd) => {
      write(cwd, "src/index.ts", "export const value = 2;\n");
      await commit(cwd);
      const before = read(cwd, ".intent/review-state.json");
      const result = await version(cwd);
      expect(result.status).not.toBe(0);
      expect(read(cwd, ".intent/review-state.json")).toBe(before);
      expect(JSON.parse(read(cwd, "package.json"))).toMatchObject({
        version: "0.1.0",
      });
    });
  }, 30_000);

  it.each([
    ["release-fixture.md", "Commit: main~1"],
    ["pre/bad.md", "  COMMIT:\nabcdef1"],
    ["release-fixture.md", "PR: #12 commit: not-a-sha"],
  ])(
    "rejects a malformed commit directive in %s before versioning",
    async (file, directive) => {
      await withCheckout(async (cwd) => {
        const path = `.changeset/${file}`;
        mkdirSync(nodePath.dirname(nodePath.join(cwd, path)), {
          recursive: true,
        });
        write(
          cwd,
          path,
          `${read(cwd, ".changeset/release-fixture.md")}\n${directive}\n`
        );
        await commit(cwd);

        const ci = await attempt(
          cwd,
          "node",
          ["scripts/check-changesets.mts"],
          fixtureEnv
        );

        expect(ci.status).toBe(1);
        expect(ci.stderr).toContain(`${path}: invalid commit directive`);

        const versioning = await version(cwd);
        expect(versioning.status).toBe(1);
        expect(versioning.stderr).toContain(
          `${path}: invalid commit directive`
        );
        await expect(git(cwd, "status", "--porcelain")).resolves.toBe("");
      });
    },
    30_000
  );

  it("accepts hexadecimal commit SHAs and ignores Changesets guidance files", async () => {
    await withCheckout(async (cwd) => {
      const path = ".changeset/release-fixture.md";
      write(
        cwd,
        path,
        `${read(cwd, path)}\n  CoMmIt: AbCdef1 with summary text\n\nCommit: later prose\n`
      );
      write(cwd, ".changeset/README.md", "Commit: example only\n");
      await expect(
        run(cwd, "node", ["scripts/check-changesets.mts"])
      ).resolves.toBe("");
    });
  });

  it("versions the current checkout with inherited Git context and skips checkout hooks", async () => {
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

      const result = await version(cwd, {
        ...fixtureEnv,
        GIT_DIR: nodePath.join(fixture, ".git"),
        GIT_WORK_TREE: fixture,
        GIT_INDEX_FILE: nodePath.join(fixture, ".git/index"),
        GIT_LITERAL_PATHSPECS: "1",
        FIXTURE_HOOK_MARKER: marker,
      });

      expect(result.status).toBe(0);
      expect(JSON.parse(read(cwd, "package.json"))).toMatchObject({
        version: "0.2.0",
      });
      await expect(git(fixture, "status", "--porcelain")).resolves.toBe("");
      expect(existsSync(marker)).toBe(false);
    });
  }, 30_000);

  it("compares a generated diff greater than one MiB", async () => {
    await withCheckout(async (cwd) => {
      const path = ".changeset/release-fixture.md";
      const sample = `${"0123456789".repeat(10)}\n`;
      write(
        cwd,
        path,
        `${read(cwd, path)}\n~~~text\n${sample.repeat(11_000)}~~~\n`
      );
      await commit(cwd);
      await recordUnchangedReview(
        cwd,
        "The longer fixture release note describes the same change."
      );
      await run(cwd, "vp", ["run", "version-packages"]);
      expect(read(cwd, "CHANGELOG.md").length).toBeGreaterThan(1024 * 1024);
      await expect(git(cwd, "diff", "--cached", "--name-only")).resolves.toBe(
        ""
      );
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

  it("preserves ignored .env settings for the changelog generator", async () => {
    await withCheckout(async (cwd) => {
      write(cwd, ".git/local-excludes", ".env\n");
      await git(cwd, "config", "extensions.worktreeConfig", "true");
      await git(
        cwd,
        "config",
        "--worktree",
        "core.excludesFile",
        nodePath.join(cwd, ".git/local-excludes")
      );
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

      await expect(
        version(cwd, { ...env, GITHUB_SERVER_URL: "" })
      ).resolves.toMatchObject({ status: 0 });
      expect(read(cwd, ".env")).toBe(
        "GITHUB_SERVER_URL=https://fixture.invalid\n"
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

  it("refuses a dirty tree before consuming Changesets", async () => {
    await withCheckout(async (cwd) => {
      write(cwd, "src/index.ts", "export const value = 2;\n");
      const before = read(cwd, ".intent/review-state.json");
      const result = await version(cwd);
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("clean working tree");
      expect(read(cwd, ".intent/review-state.json")).toBe(before);
      expect(read(cwd, ".changeset/release-fixture.md")).toContain("minor");
    });
  }, 30_000);

  it("records review reports larger than the CLI pipe buffer", async () => {
    await withCheckout(async (cwd) => {
      for (let index = 0; index < 450; index += 1) {
        write(cwd, `src/value-${index}.ts`, "export const value = 1;\n");
      }

      await commit(cwd);
      await recordUnchangedReview(
        cwd,
        "The additional fixture modules export the same constant; guidance and planning still cover the fixture task."
      );
      await run(cwd, "vp", ["run", "version-packages"]);
      await expect(intent(cwd, "check", "--base", "main")).resolves.toContain(
        "0 pending review item(s)"
      );
      await expect(intent(cwd, "check")).resolves.toContain(
        "0 pending review item(s)"
      );
    });
  }, 30_000);

  it.each(["package.json", "src/index.ts", "CHANGELOG.md"])(
    "refuses an unexpected generated edit to %s before recording outcomes",
    async (file) => {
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
        expect(result.stderr).toMatch(
          /Only the root package version|Unexpected versioning change|preserve existing changelog/u
        );
      });
    },
    30_000
  );

  it("ignores temporary node_modules links when .gitignore uses a trailing slash", async () => {
    await withCheckout(async (cwd) => {
      const nodeModules = nodePath.join(cwd, "node_modules");
      rmSync(nodeModules, { force: true });
      mkdirSync(nodeModules);
      const sourceModules = nodePath.join(repository, "node_modules");

      for (const entry of readdirSync(sourceModules)) {
        const sourceEntry = nodePath.join(sourceModules, entry);
        symlinkSync(
          sourceEntry,
          nodePath.join(nodeModules, entry),
          statSync(sourceEntry, { throwIfNoEntry: false })?.isDirectory() ===
            true
            ? "junction"
            : "file"
        );
      }

      write(cwd, ".gitignore", "node_modules/\n.vite/\n");
      await commit(cwd);
      await recordUnchangedReview(
        cwd,
        "Trailing-slash .gitignore matches repository layout; consumer guidance is unchanged."
      );

      const result = await version(cwd);
      expect(result.status).toBe(0);
      expect(JSON.parse(read(cwd, "package.json"))).toMatchObject({
        version: "0.2.0",
      });
      await expect(intent(cwd, "check")).resolves.toContain(
        "0 pending review item(s)"
      );
    });
  }, 30_000);

  it("rejects unexpected untracked files created during versioning", async () => {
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
import { writeFileSync } from "node:fs";
export default {
  getReleaseLine() {
    writeFileSync("unexpected-release-artifact.txt", "stale\\n");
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
        "The fixture changelog creates an untracked file to test the release guard; consumer guidance is unchanged."
      );

      const result = await version(cwd);
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain(
        "Versioning created unexpected untracked files: unexpected-release-artifact.txt."
      );
      await expect(git(cwd, "status", "--porcelain")).resolves.toBe("");
    });
  }, 30_000);
});
