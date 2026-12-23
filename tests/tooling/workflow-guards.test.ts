import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  symlinkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import * as Predicate from "effect/Predicate";
import { describe, expect, it } from "vite-plus/test";

import manifest from "../../package.json" with { type: "json" };
import { currentCompiler } from "../../scripts/compiler.mts";
import { fixtureGitEnvironment } from "../fixtures/git-environment";
import { readWorkflow, workflowValue } from "../fixtures/workflow";

const script = path.resolve(
  import.meta.dirname,
  "../../scripts/check-workflow.mts"
);

const destination = "owner/repo";
const topic = "feature/topic";

const fixturePullRequest = (
  state: "OPEN" | "MERGED",
  repository = destination,
  branch = topic
) => ({
  headRefName: branch,
  headRepository: { nameWithOwner: repository },
  state,
});

const pullRequestPage = (nodes: readonly unknown[], hasNextPage = false) => ({
  data: {
    repository: {
      nameWithOwner: destination,
      pullRequests: { nodes, pageInfo: { hasNextPage } },
    },
  },
});

type GitHubResponse = readonly ReturnType<typeof pullRequestPage>[];

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf-8",
    env: fixtureGitEnvironment(),
  }).trim();

const write = (cwd: string, file: string, content = "fixture\n") => {
  mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
  writeFileSync(path.join(cwd, file), content);
};

const save = (cwd: string) => {
  git(cwd, "add", ".");
  git(cwd, "-c", "core.hooksPath=/dev/null", "commit", "-qm", "Fixture");

  return git(cwd, "rev-parse", "HEAD");
};

const withRepository = (run: (cwd: string, base: string) => void) => {
  const cwd = mkdtempSync(path.join(tmpdir(), "workflow-guards-"));

  try {
    git(cwd, "init", "-q", "--initial-branch=main");
    git(cwd, "config", "user.name", "Fixture");
    git(cwd, "config", "user.email", "fixture@example.invalid");
    write(cwd, "README.md");
    const base = save(cwd);
    git(cwd, "update-ref", "refs/remotes/origin/main", base);
    write(
      cwd,
      ".git/bin/gh",
      '#!/bin/sh\nprintf "%s\\n" "$@" > "$GH_ARGS"\nprintf "%s\\n" "$GH_RESPONSE"\n'
    );
    write(
      cwd,
      ".git/bin/vp",
      '#!/bin/sh\nprintf "%s\\n" "$*" >> "$WORKFLOW_LOG"\n'
    );
    chmodSync(path.join(cwd, ".git/bin/gh"), 0o755);
    chmodSync(path.join(cwd, ".git/bin/vp"), 0o755);
    run(cwd, base);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
};

const fixtureCommandEnvironment = (cwd: string) => ({
  ...fixtureGitEnvironment(),
  PATH: `${path.join(cwd, ".git/bin")}${path.delimiter}${process.env["PATH"] ?? ""}`,
  WORKFLOW_LOG: path.join(cwd, ".git/checks"),
});

const check = (
  cwd: string,
  args: string[] = [],
  input = "",
  response: GitHubResponse = [pullRequestPage([])]
) =>
  spawnSync(
    process.execPath,
    ["--import", import.meta.resolve("tsx"), script, ...args],
    {
      cwd,
      input,
      encoding: "utf-8",
      env: {
        ...fixtureCommandEnvironment(cwd),
        GH_ARGS: path.join(cwd, ".git/gh-args"),
        GH_RESPONSE: JSON.stringify(response),
      },
    }
  );

const push = (
  cwd: string,
  base: string,
  response?: GitHubResponse,
  { deletion = false, remote = "git@github.com:owner/repo.git" } = {}
) =>
  check(
    cwd,
    ["--push", "origin", remote],
    `refs/heads/main ${deletion ? "0".repeat(40) : git(cwd, "rev-parse", "HEAD")} refs/heads/${topic} ${base}\n`,
    response
  );

describe("repository workflow guards", () => {
  it("pins the Playwright image to the package version and a digest", () => {
    const workflow = readWorkflow("playwright");

    const image = workflowValue(workflow, [
      "jobs",
      "shards",
      "container",
      "image",
    ]);

    const reference =
      /^mcr\.microsoft\.com\/playwright:v(?<version>[^\s-]+)-noble@sha256:[\da-f]{64}$/u;

    expect(
      Predicate.isString(image)
        ? reference.exec(image)?.groups?.["version"]
        : undefined
    ).toBe(manifest.devDependencies["@playwright/test"]);
  });

  it("starts PR browser jobs independently and tests the prepared artifacts for releases", () => {
    const workflow = readWorkflow("ci");
    const pullRequest = "browser-shards";
    const artifacts = "browser-shards-from-artifacts";
    expect({
      runLocally: workflowValue(workflow, [
        "jobs",
        pullRequest,
        "with",
        "build-locally",
      ]),
      pullRequestWhen: workflowValue(workflow, ["jobs", pullRequest, "if"]),
      pullRequestNeeds: workflowValue(workflow, ["jobs", pullRequest, "needs"]),
      useArtifacts: workflowValue(workflow, [
        "jobs",
        artifacts,
        "with",
        "build-locally",
      ]),
      artifactsWhen: workflowValue(workflow, ["jobs", artifacts, "if"]),
    }).toStrictEqual({
      runLocally: true,
      pullRequestWhen: "github.event_name == 'pull_request'",
      pullRequestNeeds: undefined,
      useArtifacts: false,
      artifactsWhen: "github.event_name != 'pull_request'",
    });
    expect(workflowValue(workflow, ["jobs", artifacts, "needs"])).toStrictEqual(
      expect.arrayContaining(["example-builds", "documentation"])
    );
  });

  it("rejects every tracked session output", () => {
    withRepository((cwd) => {
      const files = [
        ".artifacts/output.json",
        "PLAN.md",
        "_artifacts/review.md",
        "reports/result.html",
      ];

      for (const file of files) {
        write(cwd, file);
      }

      git(cwd, "add", ".");
      const result = check(cwd, ["--staged"]);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(`\n${files.join("\n")}\n`);
    });
  });

  it("stops the commit hook before formatting forbidden staged output", () => {
    withRepository((cwd) => {
      write(cwd, "PLAN.md");
      git(cwd, "add", "PLAN.md");
      mkdirSync(path.join(cwd, "scripts/lib"), { recursive: true });
      cpSync(script, path.join(cwd, "scripts/check-workflow.mts"));
      cpSync(
        path.resolve(import.meta.dirname, "../../scripts/lib/exec.mts"),
        path.join(cwd, "scripts/lib/exec.mts")
      );
      symlinkSync(
        path.resolve(import.meta.dirname, "../../node_modules"),
        path.join(cwd, "node_modules")
      );

      const result = spawnSync(
        "sh",
        [path.resolve(import.meta.dirname, "../../.vite-hooks/pre-commit")],
        {
          cwd,
          encoding: "utf-8",
          env: fixtureCommandEnvironment(cwd),
        }
      );

      expect(result.status).toBe(1);
      expect(result.stderr).toContain("PLAN.md");
      expect(existsSync(path.join(cwd, ".git/checks"))).toBe(false);
    });
  });

  it("allows maintained docs and the three Intent records", () => {
    withRepository((cwd) => {
      for (const file of [
        "docs/agents/example.md",
        "_artifacts/domain_map.yaml",
        "_artifacts/skill_spec.md",
        "_artifacts/skill_tree.yaml",
      ]) {
        write(cwd, file);
      }

      expect(check(cwd).status).toBe(0);
    });
  });

  it("blocks a merged branch before running checks", () => {
    withRepository((cwd, base) => {
      write(cwd, "vite.config.ts", "export default {};\n");
      save(cwd);

      const result = push(cwd, base, [
        pullRequestPage([fixturePullRequest("OPEN", "fork/repo")], true),
        pullRequestPage([
          fixturePullRequest("MERGED", "Owner/Repo"),
          fixturePullRequest("OPEN", destination, "feature/Topic"),
        ]),
      ]);

      expect(result.status).toBe(1);
      expect(result.stderr).toContain("already merged");
      expect(existsSync(path.join(cwd, ".git/checks"))).toBe(false);
    });
  });

  it.each([
    "git@github.com:owner/repo.git",
    "https://www.github.com/%6fwner/%72epo.git",
  ])(
    "allows a push to %s when the same-named merged branch belongs to a fork",
    (remote) => {
      withRepository((cwd, base) => {
        const result = push(
          cwd,
          base,
          [pullRequestPage([fixturePullRequest("MERGED", "fork/repo")])],
          { remote }
        );

        expect(result.status).toBe(0);

        const args = readFileSync(
          path.join(cwd, ".git/gh-args"),
          "utf-8"
        ).split("\n");

        expect(args.slice(0, 6)).toStrictEqual([
          "api",
          "graphql",
          "--hostname",
          "github.com",
          "--paginate",
          "--slurp",
        ]);
        expect(args).toStrictEqual(
          expect.arrayContaining([
            "owner=owner",
            "repo=repo",
            `branch=${topic}`,
          ])
        );
      });
    }
  );

  it("runs checkout tests for config changes and compatibility for workspace changes", () => {
    withRepository((cwd, base) => {
      write(cwd, "vite.config.ts", "export default {};\n");
      write(cwd, "examples/shared/package.json", "{}\n");
      save(cwd);
      expect(push(cwd, base).status).toBe(0);
      expect(
        readFileSync(path.join(cwd, ".git/checks"), "utf-8")
          .split("\n")
          .filter(Boolean)
      ).toStrictEqual([
        "test -- tests/tooling/skills-maintenance.test.ts tests/tooling/workflow-guards.test.ts",
        "run effect-compatibility",
      ]);
    });
  });

  it("allows an open replacement PR and skips expensive checks for docs", () => {
    withRepository((cwd, base) => {
      write(cwd, "docs/example.md");
      save(cwd);
      expect(
        push(cwd, base, [
          pullRequestPage([
            fixturePullRequest("OPEN"),
            fixturePullRequest("MERGED"),
          ]),
        ]).status
      ).toBe(0);
      expect(existsSync(path.join(cwd, ".git/checks"))).toBe(false);
    });
  });

  it("rejects dirty checkouts rather than validating unpushed edits", () => {
    withRepository((cwd, base) => {
      write(cwd, "README.md", "changed\n");
      const result = push(cwd, base);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("Commit or stash");
    });
  });

  it.each([
    {
      reason: "the response is incomplete",
      response: [pullRequestPage([], true)],
    },
    {
      reason: "a matching PR is missing state",
      response: [
        pullRequestPage([
          { ...fixturePullRequest("MERGED"), state: undefined },
        ]),
      ],
    },
  ])("fails closed when $reason", ({ response }) => {
    withRepository((cwd, base) => {
      const result = push(cwd, base, response);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("Could not determine PR state");
    });
  });

  it("rejects a push check without a remote URL", () => {
    withRepository((cwd) => {
      const result = check(cwd, ["--push", "origin"]);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("Use --staged or --push <remote> <url>.");
    });
  });

  it("allows deleting a merged branch", () => {
    withRepository((cwd, base) => {
      expect(
        push(cwd, base, [pullRequestPage([fixturePullRequest("MERGED")])], {
          deletion: true,
        }).status
      ).toBe(0);
      expect(existsSync(path.join(cwd, ".git/gh-args"))).toBe(false);
    });
  });

  it("checks a new branch against main", () => {
    withRepository((cwd) => {
      write(cwd, "package.json", "{}\n");
      save(cwd);
      expect(push(cwd, "0".repeat(40)).status).toBe(0);
      expect(readFileSync(path.join(cwd, ".git/checks"), "utf-8")).toContain(
        "effect-compatibility"
      );
    });
  });
});

describe("example import ownership", () => {
  it("rejects cross-app private imports while accepting the shared package", () => {
    const repository = path.resolve(import.meta.dirname, "../..");
    const directories: string[] = [];

    const probe = (host: string, source: string) => {
      const directory = mkdtempSync(
        path.join(repository, `examples/${host}/src/lint-fixture-`)
      );

      directories.push(directory);
      const file = path.join(directory, "probe.ts");
      writeFileSync(file, source);

      return path.relative(repository, file);
    };

    try {
      const start = probe(
        "tanstack-start",
        'import "../../../../vite-react/src/main.tsx";\n'
      );

      const vite = probe(
        "vite-react",
        'import "../../../../tanstack-start/src/router.tsx";\n'
      );

      const shared = probe(
        "vite-react",
        'export { describeEffectError } from "@effect-api-query/shared/error-description.ts";\n'
      );

      const result = spawnSync(
        process.execPath,
        [
          path.join(
            repository,
            "node_modules/@effect/tsgo/dist/effect-tsgo.cjs"
          ),
          `--tsrs-lint=${currentCompiler.engineVersion}`,
          "vp",
          "lint",
          "--no-ignore",
          "--format=unix",
          start,
          vite,
          shared,
        ],
        {
          cwd: repository,
          encoding: "utf-8",
        }
      );

      const isRestricted = (file: string) =>
        result.stdout
          .split("\n")
          .some(
            (line) =>
              line.includes(file) && line.includes("no-restricted-imports")
          );

      expect(result.status).toBe(1);
      expect([start, vite].filter(isRestricted)).toStrictEqual([start, vite]);
      expect(result.stdout).not.toContain(shared);
    } finally {
      for (const directory of directories) {
        rmSync(directory, { recursive: true, force: true });
      }
    }
  }, 30_000);
});
