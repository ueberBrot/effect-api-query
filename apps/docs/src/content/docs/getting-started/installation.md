---
title: Installation
description: Install effect-api-query and its peer dependencies.
---

Install the package and TanStack Query Core.

```sh
pnpm add @ueberbrot/effect-api-query @tanstack/query-core
```

The package supports Effect `>=4.2.0 <4.3.0` and Query Core `>=5.108.4 <6`. With automatic peer installation enabled, pnpm installs a compatible Effect version. If your app pins Effect, keep its runtime, testing, and platform packages on matching versions in that range.

Use ESM, an environment that supports ES2022, and TypeScript with `strict: true`. See [compatibility and limits](/effect-api-query/reference/compatibility-and-limits/#requirements-and-tested-integrations) for compiler and framework versions.

React apps use the native hooks from `@tanstack/react-query` and need no provider from this package. The optional `@ueberbrot/effect-api-query/react` subpath helps only with per-user caches and owner swaps. It uses optional peers React `^18 || ^19` and React Query `>=5.108.4 <6`. The root entry point works without either package. Keep your app and wrapper on the same resolved Query Core version.

```sh
pnpm add @tanstack/react-query
```

Follow the [HTTP quick start](/effect-api-query/getting-started/http-quick-start/) or the [RPC quick start](/effect-api-query/getting-started/quick-start/).

## Add the agent skill

The npm package ships a usage skill for coding agents in `skills/effect-api-query`. To install it from GitHub, use the Skills CLI.

```sh
npx skills add ueberBrot/effect-api-query --full-depth --skill effect-api-query
```

To load the skill that matches your installed version, run `npx @tanstack/intent@latest install` and enable `@ueberbrot/effect-api-query`.

### Use the skill in OpenAI Codex

Codex finds skills in `.agents/skills/<name>/` in your repository and in `$HOME/.agents/skills` for your user. It scans `.agents/skills` in each folder from the working directory up to the repository root. It does not read `node_modules`.

Link the skill from the installed package into your repository. Run these commands in the repository root.

```sh
mkdir -p .agents/skills
ln -s ../../node_modules/@ueberbrot/effect-api-query/skills/effect-api-query .agents/skills/effect-api-query
```

Codex follows the link, so the skill always matches the installed package. The link works only after you install dependencies. To commit the skill instead, copy it with `cp -R node_modules/@ueberbrot/effect-api-query/skills/effect-api-query .agents/skills/`. Copy it again after each update of the package.
