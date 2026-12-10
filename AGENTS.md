## Agent skills

### Shipped library skill

When changing public behavior, usage documentation, or shipped guidance, run `vp exec intent meta generate-skill` and follow the installed maintenance procedure. Read the shared [planning record](_artifacts/skill_spec.md); maintain its domain map and skill tree alongside the affected guidance. Run `vp exec intent maintainer sync`, review actual source changes with `vp exec intent maintainer review --json`, and record justified outcomes for the owned skill, planning, and source items after task checks. Leave unrelated skills unresolved. Run `vp exec intent maintainer check`, report pending work, and finish with `vp run skills-check`.

### Issue tracker

Before reading or updating GitHub issues, read [the issue tracker workflow](docs/agents/issue-tracker.md).

### Triage labels

When triaging issues, use [the five triage roles](docs/agents/triage-labels.md).

### Repository files

Before creating tracked documentation or reports, follow [file placement](docs/agents/domain.md#file-placement).

### Domain docs

Before exploring the codebase, read [the domain documentation guide](docs/agents/domain.md) for `GLOSSARY.md` vocabulary and relevant ADRs.

## Learning more about Effect

Before writing any Effect code, read `node_modules/effect/AGENTS.md` completely and follow its links when required.

If a particular Effect API or concept is not covered there, search the source in `node_modules/effect/src`.

## Property tests

Property tests (`it.prop` and `it.effect.prop` from `@effect/vitest`) run with the fixed seed in `tests/setup/arbitrary-seed.ts`, so failures reproduce. Generate inputs from the Schemas the test already uses, keep examples that pin a specific edge case or regression, and pass `{ arbitrary: { runs: 50 } }` to heavier properties. A test file that calls them needs the unstable-API overrides in `vite.config.ts` and `tsconfig.json` if it is not listed yet.

To explore other inputs, run `ARBITRARY_SEED=<integer> vp test --run`. To replay a failure, pass the `Replay` token from its message as `{ arbitrary: { replay: "<token>" } }`.
