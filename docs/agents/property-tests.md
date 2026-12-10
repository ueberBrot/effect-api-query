# Property tests

Property tests (`it.prop` and `it.effect.prop` from `@effect/vitest`) run with the fixed global seed in `tests/setup/arbitrary-seed.ts`, so a failure reproduces on every machine.

- Generate inputs from the Schemas the test already uses. Write a custom Arbitrary only when no Schema describes the input.
- Keep example tests that pin a specific edge case or regression; add the property next to them.
- Pass `{ arbitrary: { runs: 50 } }` to properties that start streams, clients, or QueryClients.
- The unstable-API override in `tsconfig.json` covers every file under `tests/`, and the `vite.config.ts` lint override reads the same list, so a new property test file needs no override entry.

To explore other inputs, run `ARBITRARY_SEED=<integer> vp test --run`. To replay one failure, pass the `Replay` token from its message as `{ arbitrary: { replay: "<token>" } }`.
