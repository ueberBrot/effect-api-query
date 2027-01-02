## Agent skills

Before editing files for a substantial task, run `vp exec intent list` from the workspace root, then use `vp exec intent load <package>#<skill>` to read and follow the most specific matching skills.

### Shipped library skill

When changing public behavior, usage documentation, or shipped guidance, run `vp exec intent meta generate-skill` and follow the installed maintenance procedure. Read the shared [planning record](_artifacts/skill_spec.md); maintain its domain map and skill tree alongside the affected guidance. Run `vp exec intent maintainer sync`, review actual source changes with `vp exec intent maintainer review --json`, and record justified outcomes for the owned skill, planning, and source items after task checks. Leave unrelated skills unresolved. Run `vp exec intent maintainer check`, report pending work, and finish with `vp run skills-check`.

### Issue tracker

Before reading or updating GitHub issues, read [the issue tracker workflow](docs/agents/issue-tracker.md).

### Triage labels

When triaging issues, use [the five triage roles](docs/agents/triage-labels.md).

### Repository files

Before creating tracked documentation or reports, follow [file placement](docs/agents/domain.md#file-placement).

### Property tests

Before writing or changing `it.prop` or `it.effect.prop` tests, read [property tests](docs/agents/property-tests.md).

### Protocol specs

`spec/*.spock` models `dispose` and rebuilds of Layer-owned trees, query owners, Reactivity invalidation, and stream publication, refetches, and snapshots. Read `vp exec spock skill` before changing a spec. After changing a protocol or its code, run `vp run spec` and `vp test run tests/core/*conformance.test.ts`, which checks real runs against the models. When they disagree, find out whether the code or the spec is wrong. Relax an invariant only when the decision behind it changed.

### Architecture rules

`semguard` checks our rules in `.semguard/rules/*.dl` and its rule packs. Query the code graph and draft rules through its MCP server. Each rule file says why it exists. Change the code to satisfy a rule. Ask before changing a rule or switching one off in `semguard.toml`.

### Domain docs

Before exploring the codebase, read [the domain documentation guide](docs/agents/domain.md) for `GLOSSARY.md` vocabulary and relevant ADRs.

## Quality gate

- While iterating, run `vp run test:changed`. It selects tests by the files they loaded in their last run, so its first run covers the whole suite.
- After editing `scripts/`, `.vite-hooks/`, or `.github/`, run `vp test run tests/tooling`. Those tests execute the files instead of loading them, so `test:changed` cannot select them.
- Keep new test files isolated. Add one to `sharedWorkerTests` in `vite.config.ts` only after it passes `--detectAsyncLeaks` and shuffled runs with `--no-isolate --maxWorkers=1`.
- At the end of a turn, hooks run `vp run check --fix` and `semguard`, and return the errors to fix.
- Before finishing a code change, run `vp run quality` and report its result. It covers formatting, lint, types, Fallow, semguard, the specs, all Vitest tests, and the framework consumers.
- For a change to an example application, also run `vp run e2e:chromium`. For a change to published types or peer ranges, also run `vp run effect-compatibility`.
- Fix the code behind a finding. Ask before suppressing it.

## Learning more about Effect

Before writing any Effect code, read `node_modules/effect/AGENTS.md` completely and follow its links when required.

If a particular Effect API or concept is not covered there, search the source in `node_modules/effect/src`.
