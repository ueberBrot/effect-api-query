import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import nodePath from "node:path";
import { text } from "node:stream/consumers";

import { linkNodeModules } from "../../scripts/lib/link-node-modules.mts";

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
const nodeModules = nodePath.join(repository, "node_modules");

export const attempt = async (
  cwd: string,
  command: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv
) => {
  const child = spawn(command, args, {
    cwd,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });

  const [stdout, stderr] = await Promise.all([
    text(child.stdout),
    text(child.stderr),
    once(child, "close"),
  ]);

  return { status: child.exitCode, stdout, stderr };
};

const configureIdentity = async (git: GitSandbox["git"], cwd: string) => {
  await git(cwd, "config", "user.name", "Fixture");
  await git(cwd, "config", "user.email", "fixture@example.invalid");
};

const write = (cwd: string, file: string, content: string) => {
  writeFileSync(nodePath.join(cwd, file), content);
};

const read = (cwd: string, file: string) =>
  readFileSync(nodePath.join(cwd, file), "utf-8");

export interface GitSandbox {
  readonly repository: string;
  readonly fixture: string;
  readonly run: (
    cwd: string,
    command: string,
    args: string[]
  ) => Promise<string>;
  readonly git: (cwd: string, ...args: string[]) => Promise<string>;
  readonly read: (cwd: string, file: string) => string;
  readonly write: (cwd: string, file: string, content: string) => void;
  readonly commit: (cwd: string) => Promise<void>;
  readonly init: () => Promise<void>;
  readonly withCheckout: (
    test: (cwd: string) => Promise<void>
  ) => Promise<void>;
  readonly dispose: () => void;
}

export const makeGitSandbox = (
  name: string,
  env: NodeJS.ProcessEnv = fixtureGitEnvironment()
): GitSandbox => {
  const fixture = mkdtempSync(nodePath.join(tmpdir(), `${name}-`));

  const run = async (cwd: string, command: string, args: string[]) => {
    const { status, stdout, stderr } = await attempt(cwd, command, args, env);

    if (status !== 0) {
      throw new Error(
        `${command} ${args.join(" ")} failed (${status}).\n${stdout}${stderr}`
      );
    }

    return stdout;
  };

  const git = async (cwd: string, ...args: string[]) =>
    await run(cwd, "git", args);

  return {
    repository,
    fixture,
    run,
    git,
    read,
    write,
    commit: async (cwd) => {
      await git(cwd, "add", ".");
      await git(
        cwd,
        "-c",
        "core.hooksPath=/dev/null",
        "commit",
        "-m",
        "Fixture"
      );
    },
    init: async () => {
      await git(fixture, "init", "--initial-branch=main");
      await configureIdentity(git, fixture);
      linkNodeModules(nodeModules, nodePath.join(fixture, "node_modules"));
      write(fixture, ".gitignore", "node_modules/\n.vite/\n");
    },
    withCheckout: async (test) => {
      const cwd = mkdtempSync(nodePath.join(tmpdir(), `${name}-case-`));

      try {
        await git(cwd, "clone", "--shared", fixture, ".");
        await configureIdentity(git, cwd);
        linkNodeModules(nodeModules, nodePath.join(cwd, "node_modules"));
        await test(cwd);
      } finally {
        rmSync(cwd, { recursive: true, force: true });
      }
    },
    dispose: () => {
      rmSync(fixture, { recursive: true, force: true });
    },
  };
};
