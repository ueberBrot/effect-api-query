# Property tests

Property tests (`it.prop` and `it.effect.prop` from `@effect/vitest`) run with the fixed global seed in `tests/setup/arbitrary-seed.ts`, so a failure reproduces on every machine.

- Generate inputs from the Schemas the test already uses. Write a custom Arbitrary only when no Schema describes the input.
- Keep example tests that pin a specific edge case or regression; add the property next to them.
- Pass `{ arbitrary: { runs: 50 } }` to properties that start streams, clients, or QueryClients.
- Add new property test files anywhere under `tests/`. The unstable-API override in `tsconfig.json` and the `vite.config.ts` lint override cover that folder.

To explore other inputs, run `ARBITRARY_SEED=<integer> vp test --run`. To replay one failure, pass the `Replay` token from its message as `{ arbitrary: { replay: "<token>" } }`.

## Oracle tests

Read the relevant `node_modules/@tanstack/oracles/skills/<name>/SKILL.md` in full. Use `oracles-explore` to probe a contract, `oracles-design` to change an oracle or its owned code, `oracles-review` for review and `oracles-evaluate-review` before acting on findings.

1. Reproduce the behavior through the public API. Use accepted ADRs, guides and protocol specs as the contract. Keep undecided behavior out of the model until maintainers settle it.
2. In `tests/**/*.oracle.test.ts`, pass the promise, authority and limits to `oracleProperty` in its `law` object. The repository's comment rule applies here. Share drivers and checks in `tests/fixtures/`. Compare observations with an independent model and calibrate it with a wrong answer. Reproduce a failure on the unchanged implementation before fixing it.
3. Run `vp exec oracle-gaps start --package . --no-store --seed 71` from the root. It uses `vite.config.ts`. Follow the printed log and PID with `vp exec oracle-gaps watch --log <path> --pid <pid>`. The regular Vite+ quality gate checks lint and types separately.
4. Resolve failing histories first. Expand histories or observations for missed changes, keeping `owns` intact. Add `--gaps-of <output-directory>` to the start command for a focused rerun. Finish with a full run and report surviving changes separately from code without an owner.
