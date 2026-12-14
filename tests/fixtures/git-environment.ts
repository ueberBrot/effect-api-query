import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import nodePath from "node:path";

const repositoryVariables = new Set(
  execFileSync("git", ["rev-parse", "--local-env-vars"], {
    encoding: "utf-8",
  })
    .trim()
    .split(/\s+/u)
);

export const fixtureGitEnvironment = () =>
  Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !repositoryVariables.has(name)
    )
  );

const repository = nodePath.resolve(import.meta.dirname, "../..");

const configureIdentity = (git: GitSandbox["git"], cwd: string) => {
  git(cwd, "config", "user.name", "Fixture");
  git(cwd, "config", "user.email", "fixture@example.invalid");
};

const linkNodeModules = (cwd: string) => {
  symlinkSync(
    nodePath.join(repository, "node_modules"),
    nodePath.join(cwd, "node_modules")
  );
};

const write = (cwd: string, file: string, content: string) => {
  writeFileSync(nodePath.join(cwd, file), content);
};

const read = (cwd: string, file: string) =>
  readFileSync(nodePath.join(cwd, file), "utf-8");

export interface GitSandbox {
  readonly repository: string;
  readonly fixture: string;
  readonly run: (cwd: string, command: string, args: string[]) => string;
  readonly git: (cwd: string, ...args: string[]) => string;
  readonly read: (cwd: string, file: string) => string;
  readonly write: (cwd: string, file: string, content: string) => void;
  readonly commit: (cwd: string) => void;
  readonly init: () => void;
  readonly withCheckout: (test: (cwd: string) => void) => void;
  readonly dispose: () => void;
}

export const makeGitSandbox = (
  name: string,
  env: NodeJS.ProcessEnv = fixtureGitEnvironment()
): GitSandbox => {
  const fixture = mkdtempSync(nodePath.join(tmpdir(), `${name}-`));

  const run = (cwd: string, command: string, args: string[]) =>
    execFileSync(command, args, {
      cwd,
      env,
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "pipe"],
    });

  const git = (cwd: string, ...args: string[]) => run(cwd, "git", args);

  return {
    repository,
    fixture,
    run,
    git,
    read,
    write,
    commit: (cwd) => {
      git(cwd, "add", ".");
      git(cwd, "-c", "core.hooksPath=/dev/null", "commit", "-m", "Fixture");
    },
    init: () => {
      git(fixture, "init", "--initial-branch=main");
      configureIdentity(git, fixture);
      linkNodeModules(fixture);
      write(fixture, ".gitignore", "node_modules\n.vite\n");
    },
    withCheckout: (test) => {
      const cwd = mkdtempSync(nodePath.join(tmpdir(), `${name}-case-`));

      try {
        git(cwd, "clone", "--shared", fixture, ".");
        configureIdentity(git, cwd);
        linkNodeModules(cwd);
        test(cwd);
      } finally {
        rmSync(cwd, { recursive: true, force: true });
      }
    },
    dispose: () => {
      rmSync(fixture, { recursive: true, force: true });
    },
  };
};
