import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { histories, recordPasses } from "../fixtures/reactivity-passes";
import { checkTrace } from "../fixtures/spec-trace";

describe("reactivity invalidation spec", () => {
  for (const history of histories) {
    it.effect(`checks both flushes across ${history.name} passes`, () =>
      Effect.gen(function* checkPasses() {
        const { trace } = yield* recordPasses(history);

        const outcome = yield* Effect.promise(
          async () =>
            await checkTrace("reactivity_invalidation", "bridge", trace)
        );

        expect(outcome).toStrictEqual({ kind: "matches" });
      })
    );
  }
});
