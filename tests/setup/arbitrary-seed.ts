import * as Arbitrary from "effect/Arbitrary";
import * as Schema from "effect/Schema";

const defaultSeed = 71;

const SeedFromEnvironment = Schema.UndefinedOr(
  Schema.FiniteFromString.check(Schema.isInt())
);

Arbitrary.configureGlobal({
  check: {
    seed:
      Schema.decodeSync(SeedFromEnvironment)(process.env["ARBITRARY_SEED"]) ??
      defaultSeed,
  },
});
