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
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import * as Predicate from "effect/Predicate";
import { beforeAll, describe, expect, it } from "vite-plus/test";

import manifest from "../../package.json" with { type: "json" };
import {
  fixtureGitEnvironment,
  fixturePath,
  stubCommand,
  write,
} from "../fixtures/git-environment";
import {
  expression,
  readWorkflow,
  workflowSteps,
  workflowValue,
} from "../fixtures/workflow";

const script = path.resolve(
  import.meta.dirname,
  "../../scripts/check-workflow.mts"
);

const stopHook = path.resolve(
  import.meta.dirname,
  "../../.agents/hooks/check-changes.sh"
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

const save = (cwd: string) => {
  git(cwd, "add", ".");
  git(cwd, "-c", "core.hooksPath=/dev/null", "commit", "-qm", "Fixture");

  return git(cwd, "rev-parse", "HEAD");
};

const fixtureCommandEnvironment = (cwd: string) => ({
  ...fixtureGitEnvironment(),
  PATH: fixturePath(cwd),
  WORKFLOW_LOG: path.join(cwd, ".git/checks"),
});

const check = (
  cwd: string,
  args: string[] = [],
  input = "",
  response: GitHubResponse = [pullRequestPage([])]
) =>
  spawnSync(process.execPath, [script, ...args], {
    cwd,
    input,
    encoding: "utf-8",
    env: {
      ...fixtureCommandEnvironment(cwd),
      GH_ARGS: path.join(cwd, ".git/gh-args"),
      GH_RESPONSE: JSON.stringify(response),
    },
  });

const runStopHook = (cwd: string) =>
  spawnSync("sh", [stopHook], {
    cwd,
    input: "{}",
    env: fixtureCommandEnvironment(cwd),
  }).status;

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
  let template: string;
  let revision: string;

  beforeAll(() => {
    template = mkdtempSync(path.join(tmpdir(), "workflow-base-"));
    git(template, "init", "-q", "--initial-branch=main");
    write(template, "README.md");
    revision = save(template);
    git(template, "update-ref", "refs/remotes/origin/main", revision);
    stubCommand(
      template,
      "gh",
      'printf "%s\\n" "$@" > "$GH_ARGS"\nprintf "%s\\n" "$GH_RESPONSE"'
    );
    stubCommand(template, "vp", 'printf "%s\\n" "$*" >> "$WORKFLOW_LOG"');

    return () => {
      rmSync(template, { recursive: true, force: true });
    };
  });

  const withRepository = (run: (cwd: string, base: string) => void) => {
    const cwd = mkdtempSync(path.join(tmpdir(), "workflow-guards-"));

    try {
      cpSync(template, cwd, { recursive: true });
      run(cwd, revision);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  };

  it("pins the Playwright image to the package version and a digest", () => {
    const workflow = readWorkflow("ci");

    const job = ["jobs", "browser"];
    const matrix = [...job, "strategy", "matrix"];
    const include = [...matrix, "include"];
    const image = workflowValue(workflow, [...include, "0", "image"]);

    const reference =
      /^mcr\.microsoft\.com\/playwright:v(?<version>[^\s-]+)-noble@sha256:[\da-f]{64}$/u;

    expect(workflowValue(workflow, [...job, "container", "image"])).toBe(
      expression("matrix.image || ''")
    );
    expect(workflowValue(workflow, matrix)).not.toHaveProperty("image");
    expect(workflowValue(workflow, include)).toStrictEqual([
      { browser: "webkit", image },
    ]);
    expect(
      Predicate.isString(image)
        ? reference.exec(image)?.groups?.["version"]
        : undefined
    ).toBe(manifest.devDependencies["@playwright/test"]);
  });

  it("allows only the newest release run across all pages to publish", () => {
    const steps = workflowSteps(readWorkflow("release"), "version");
    const step = steps.find((candidate) => candidate.get("id") === "newer");
    const command = step?.get("run");

    withRepository((cwd) => {
      stubCommand(
        cwd,
        "gh",
        '[ "$2" = --paginate ] && printf "%s" "$GH_RESPONSE" | jq -r "$5"'
      );

      const newer = (pages: number[][]) => {
        const output = path.join(cwd, ".git/output");
        rmSync(output, { force: true });

        const result = spawnSync(
          "bash",
          ["-eo", "pipefail", "-c", Predicate.isString(command) ? command : ""],
          {
            cwd,
            encoding: "utf-8",
            env: {
              ...fixtureCommandEnvironment(cwd),
              GH_RESPONSE: pages
                .map((page) =>
                  JSON.stringify({
                    workflow_runs: page.map((run) => ({ run_number: run })),
                  })
                )
                .join("\n"),
              GITHUB_OUTPUT: output,
              GITHUB_REPOSITORY: destination,
              GITHUB_RUN_NUMBER: "7",
            },
          }
        );

        expect(result.stderr).toBe("");
        expect(result.status).toBe(0);

        return readFileSync(output, "utf-8");
      };

      expect(newer([[7], [6]])).toBe("newer=\n");
      expect(newer([[9, 8], [7]])).toBe("newer=9 8\n");
      expect(newer([[9], [8]])).toBe("newer=9 8\n");
    });
    expect(
      steps
        .find((candidate) =>
          String(candidate.get("uses")).startsWith("changesets/action/version@")
        )
        ?.get("if")
    ).toBe("steps.newer.outputs.newer == ''");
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

  it.each([
    { step: "check", content: "clean" },
    { step: "fix", content: "unformatted" },
  ])(
    "checks an edit made during the $step of the previous turn",
    ({ content }) => {
      withRepository((cwd) => {
        write(cwd, "app.ts", content);
        stubCommand(
          cwd,
          "vp",
          `case "$(cat app.ts) $*" in
  "broken "* | "unformatted run check") exit 1 ;;
esac
printf broken > app.ts
`
        );

        expect([runStopHook(cwd), runStopHook(cwd)]).toStrictEqual([0, 2]);
      });
    }
  );

  it("checks again when a file changed before the check read it", () => {
    withRepository((cwd) => {
      write(cwd, "app.ts", "broken");
      stubCommand(
        cwd,
        "vp",
        "[ -e .git/seen ] && exit 1\ntouch .git/seen\nprintf clean > app.ts\n"
      );

      expect(runStopHook(cwd)).toBe(0);
      write(cwd, "app.ts", "broken");
      expect(runStopHook(cwd)).toBe(2);
    });
  });

  it.each([
    { obstacle: "a locked index", file: ".git/check-changes-index.lock" },
    { obstacle: "an unreadable file", file: "unreadable.txt" },
  ])("runs the hook again after an edit with $obstacle", ({ file }) => {
    withRepository((cwd) => {
      write(cwd, "app.ts", "clean");
      stubCommand(cwd, "vp", '[ "$(cat app.ts)" = clean ]');
      write(cwd, file);

      if (file === "unreadable.txt") {
        chmodSync(path.join(cwd, file), 0o000);
      }

      expect(runStopHook(cwd)).toBe(0);
      write(cwd, "app.ts", "broken");
      expect(runStopHook(cwd)).toBe(2);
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
        "test -- tests/tooling/skills-maintenance.test.ts tests/tooling/version-packages.test.ts tests/tooling/workflow-guards.test.ts",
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
