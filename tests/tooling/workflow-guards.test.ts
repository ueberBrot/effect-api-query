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
import { fixtureGitEnvironment } from "../fixtures/git-environment";
import {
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
  it("pins the Playwright image to the package version and a digest", () => {
    const workflow = readWorkflow("ci");

    const image = workflowValue(workflow, [
      "jobs",
      "browser",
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

  it.each([
    { state: "the newest run", pages: [[7], [6]], newer: "" },
    { state: "a run before two others", pages: [[9, 8], [7]], newer: "9 8" },
    { state: "newer runs on two pages", pages: [[9], [8]], newer: "9 8" },
  ])("lists the newer release runs of $state", ({ pages, newer }) => {
    const steps = workflowSteps(readWorkflow("release"), "version");
    const step = steps.find((candidate) => candidate.get("id") === "newer");
    const command = step?.get("run");

    withRepository((cwd) => {
      write(
        cwd,
        ".git/bin/gh",
        '#!/bin/sh\n[ "$2" = --paginate ] && printf "%s" "$GH_RESPONSE" | jq -r "$5"\n'
      );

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
            GITHUB_OUTPUT: path.join(cwd, ".git/output"),
            GITHUB_REPOSITORY: destination,
            GITHUB_RUN_NUMBER: "7",
          },
        }
      );

      expect(result.stderr).toBe("");
      expect(readFileSync(path.join(cwd, ".git/output"), "utf-8")).toBe(
        `newer=${newer}\n`
      );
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
        write(
          cwd,
          ".git/bin/vp",
          `#!/bin/sh
case "$(cat app.ts) $*" in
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
      write(
        cwd,
        ".git/bin/vp",
        "#!/bin/sh\n[ -e .git/seen ] && exit 1\ntouch .git/seen\nprintf clean > app.ts\n"
      );

      expect(runStopHook(cwd)).toBe(0);
      write(cwd, "app.ts", "broken");
      expect(runStopHook(cwd)).toBe(2);
    });
  });

  it("checks although another hook holds a lock on its index", () => {
    withRepository((cwd) => {
      write(cwd, "app.ts", "clean");
      write(cwd, ".git/bin/vp", '#!/bin/sh\n[ "$(cat app.ts)" = clean ]\n');
      write(cwd, ".git/check-changes-index.lock");

      expect(runStopHook(cwd)).toBe(0);
      write(cwd, "app.ts", "broken");
      expect(runStopHook(cwd)).toBe(2);
    });
  });

  it("checks every turn when Git cannot read a file", () => {
    withRepository((cwd) => {
      write(cwd, "app.ts", "clean");
      write(cwd, "unreadable.txt");
      chmodSync(path.join(cwd, "unreadable.txt"), 0o000);
      write(cwd, ".git/bin/vp", '#!/bin/sh\n[ "$(cat app.ts)" = clean ]\n');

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
