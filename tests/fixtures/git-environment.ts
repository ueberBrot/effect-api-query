import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import nodePath from "node:path";
import { text } from "node:stream/consumers";

const repositoryVariables = new Set(
  execFileSync("git", ["rev-parse", "--local-env-vars"], {
    encoding: "utf-8",
  })
    .trim()
    .split(/\s+/u)
);

export const fixtureGitEnvironment = (): NodeJS.ProcessEnv => ({
  ...Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !repositoryVariables.has(name)
    )
  ),
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.invalid",
});

const bin = (cwd: string) => nodePath.join(cwd, ".git/bin");

export const fixturePath = (cwd: string) =>
  `${bin(cwd)}${nodePath.delimiter}${process.env["PATH"] ?? ""}`;

export const stubCommand = (cwd: string, name: string, script: string) => {
  mkdirSync(bin(cwd), { recursive: true });
  writeFileSync(nodePath.join(bin(cwd), name), `#!/bin/sh\n${script}\n`, {
    mode: 0o755,
  });
};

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

const linkNodeModules = (sourceDir: string, targetDir: string) => {
  mkdirSync(targetDir);

  for (const entry of readdirSync(sourceDir)) {
    const sourceEntry = nodePath.join(sourceDir, entry);

    const type =
      statSync(sourceEntry, { throwIfNoEntry: false })?.isDirectory() === true
        ? "junction"
        : "file";

    symlinkSync(sourceEntry, nodePath.join(targetDir, entry), type);
  }
};

export const write = (cwd: string, file: string, content = "fixture\n") => {
  const path = nodePath.join(cwd, file);
  mkdirSync(nodePath.dirname(path), { recursive: true });
  writeFileSync(path, content);
};

const read = (cwd: string, file: string) =>
  readFileSync(nodePath.join(cwd, file), "utf-8");

export const makeGitSandbox = (
  name: string,
  env: NodeJS.ProcessEnv = fixtureGitEnvironment()
) => {
  const fixture = mkdtempSync(nodePath.join(tmpdir(), `${name}-`));

  const run = async (
    cwd: string,
    command: string,
    args: string[],
    environment = env
  ) => {
    const { status, stdout, stderr } = await attempt(
      cwd,
      command,
      args,
      environment
    );

    if (status !== 0) {
      throw new Error(
        `${command} ${args.join(" ")} failed (${status}).\n${stdout}${stderr}`
      );
    }

    return stdout;
  };

  const git = async (cwd: string, ...args: string[]) =>
    await run(cwd, "git", args);

  const intent = async (cwd: string, ...args: string[]) =>
    await run(cwd, "vp", ["exec", "intent", "maintainer", ...args]);

  return {
    fixture,
    run,
    git,
    intent,
    read,
    copy: (files: readonly string[]) => {
      for (const file of files) {
        cpSync(nodePath.join(repository, file), nodePath.join(fixture, file));
      }
    },
    addSkill: async (skill: string, ...sources: string[]) => {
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
        skill,
        "--domain",
        "fixture",
        "--description",
        "Use when reading the fixture value.",
        ...sources.flatMap((source) => ["--source", source]),
        "--task",
        "Read the fixture value."
      );
      write(fixture, "src/index.ts", "export const value = 1;\n");

      for (const file of [
        `skills/${skill}/SKILL.md`,
        "_artifacts/domain_map.yaml",
        "_artifacts/skill_spec.md",
        "_artifacts/skill_tree.yaml",
      ]) {
        write(
          fixture,
          file,
          read(fixture, file).replaceAll(
            "<!-- intent:needs-authoring -->",
            "Read src/index.ts and use its exported value."
          )
        );
      }
    },
    commit: async (cwd: string) => {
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
      await git(fixture, "config", "core.hooksPath", "/dev/null");
      linkNodeModules(nodeModules, nodePath.join(fixture, "node_modules"));
      write(fixture, ".gitignore", "node_modules/\n.vite/\n");
    },
    withCheckout: async (test: (cwd: string) => Promise<void>) => {
      const cwd = mkdtempSync(nodePath.join(tmpdir(), `${name}-case-`));

      try {
        await git(cwd, "clone", "--shared", fixture, ".");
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
