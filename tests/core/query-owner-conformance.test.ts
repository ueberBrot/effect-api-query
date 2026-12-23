import { setImmediate } from "node:timers/promises";

import * as Effect from "effect/Effect";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiClient from "effect/http-api/HttpApiClient";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as HttpClient from "effect/http/HttpClient";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";
import { createTrace } from "vitest-spock";

import { configureUtils, createHttpApiQueryUtils } from "#effect-api-query";
import { acquireQueryOwner } from "#effect-api-query/advanced";
import type { QueryOwnerSetup } from "#effect-api-query/advanced";

import { captureFailure, gate } from "../fixtures/async";
import { checkTrace } from "../fixtures/spec-trace";

const reportsApi = HttpApi.make("reports-api").add(
  HttpApiGroup.make("reports").add(
    HttpApiEndpoint.get("read", "/reports", { success: Schema.String })
  )
);

describe("query owner spec", () => {
  it.each([
    { name: "every failure", broken: true },
    { name: "nothing after a clean drain", broken: false },
  ])(
    "a query owner retires as its spec allows and reports $name",
    async ({ broken }) => {
      const reading = gate();
      const closing = gate();
      const saving = gate();
      const trace = createTrace({ retirement: "Active", held: [], errors: 0 });
      const held: number[] = [];

      const hold = async (setup: QueryOwnerSetup, resource: number) => {
        await setup.acquire(
          () => {
            held.push(resource);
            trace.step("acquire", { held: [...held] });
          },
          () => {
            const fails = broken && resource === 1;
            held.splice(held.indexOf(resource), 1);
            trace.step("release", [resource, fails], { held: [...held] });

            if (fails) {
              throw new Error("release failed");
            }
          }
        );
      };

      const client = await Effect.runPromise(
        HttpApiClient.makeWith(reportsApi, {
          baseUrl: "https://example.test",
          httpClient: HttpClient.make(() =>
            Effect.sync(reading.open).pipe(Effect.andThen(Effect.never))
          ),
        })
      );

      const http = configureUtils(
        createHttpApiQueryUtils(reportsApi, { client }),
        {
          paths: {
            "reports.read": {
              metadata: {
                interceptors: [
                  async ({ context, next }) => {
                    context.signal.addEventListener("abort", () => {
                      trace.step("abort", { aborted: true });
                    });

                    try {
                      return await next();
                    } finally {
                      await closing.promise;
                      trace.step("settle_query", ["view", false]);
                    }
                  },
                ],
              },
            },
          },
        }
      );

      const owner = await acquireQueryOwner(async (setup) => {
        await hold(setup, 0);
        await hold(setup, 1);

        return setup.trackUtils(http);
      });

      owner.queryClient.getQueryCache().subscribe(({ type }) => {
        if (type === "removed") {
          trace.step("clear");
        }
      });

      trace.step("start_query", ["view"]);

      const view = captureFailure(
        owner.queryClient.query(
          owner.resources.reports.read.metadataOptions({ retry: false })
        )
      );

      trace.step("start_query", ["events"]);

      const events = owner.wrapRunner(Effect.runPromiseExit, {
        interruptOnRetire: true,
      })(
        Effect.never.pipe(
          Effect.onInterrupt(() =>
            Effect.sync(() => trace.step("settle_query", ["events", false]))
          )
        )
      );

      trace.step("start_mutation", ["accepted"]);

      const mutation = captureFailure(
        owner.runMutation(async () => {
          await saving.promise;
          trace.step("settle_mutation", ["accepted", broken]);

          if (broken) {
            throw new Error("save failed");
          }
        })
      );

      await reading.promise;
      const disposed = captureFailure(owner.dispose());
      trace.step("dispose", {
        retirement: owner.isActive() ? "Active" : "Draining",
      });

      let late = "Refused";

      await captureFailure(
        owner.runMutation(async () => {
          late = "Accepted";
          await Promise.resolve();
        })
      );

      trace.step("start_mutation", ["late"], { "mutations[late]": late });

      await setImmediate();
      saving.open();
      await setImmediate();
      closing.open();

      const failure = await disposed;
      trace.step("retire", {
        retirement: "Retired",
        held,
        errors: failure instanceof AggregateError ? failure.errors.length : 0,
      });
      await Promise.all([view, events, mutation]);

      await expect(
        checkTrace("query_owner", "retirement", trace)
      ).resolves.toStrictEqual({ kind: "matches" });
    }
  );
});
