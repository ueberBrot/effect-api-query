import { makeExampleHost } from "@effect-api-query/server/web-handler";
import { applicationQueries } from "@effect-api-query/shared/application-policy.ts";
import { describe, expect, it } from "@effect/vitest";
import {
  InfiniteQueryObserver,
  MutationObserver,
  noop,
} from "@tanstack/react-query";
import * as Effect from "effect/Effect";

import { gate } from "../../../tests/fixtures/async.ts";
import { makeQueryClient } from "../../../tests/fixtures/query-cache.ts";

describe("application policy", () => {
  it.effect("refreshes the mounted pages after a user is created", () =>
    Effect.gen(function* refreshPages() {
      const host = yield* makeExampleHost();
      const client = yield* host.forRequest().makeRpcClient();
      const queryClient = yield* makeQueryClient();
      const queries = applicationQueries(client, queryClient, noop);
      const pages = new InfiniteQueryObserver(queryClient, queries.pages);
      yield* Effect.acquireRelease(
        Effect.sync(() => pages.subscribe(noop)),
        (unsubscribe) => Effect.sync(unsubscribe)
      );

      const total = () => pages.getCurrentResult().data?.pages[0]?.total;

      yield* Effect.promise(async () => {
        await expect.poll(total).toBe(12);
        await new MutationObserver(queryClient, queries.createUser).mutate({
          name: "Grace",
        });
      });
      expect(total()).toBe(13);
    })
  );

  it.effect("refreshes the pages when a user is created during the read", () =>
    Effect.gen(function* refreshPendingPages() {
      const host = yield* makeExampleHost();
      const client = yield* host.forRequest().makeRpcClient();
      const queryClient = yield* makeQueryClient();
      const reading = gate();
      const respond = gate();
      let reads = 0;

      const delayed: typeof client = {
        ...client,
        "users.page": (input, options) =>
          client["users.page"](input, options).pipe(
            Effect.tap(() => {
              reads += 1;

              if (reads > 1) {
                return Effect.void;
              }

              reading.open();

              return Effect.promise(async () => {
                await respond.promise;
              });
            })
          ),
      };

      const queries = applicationQueries(delayed, queryClient, noop);
      const pages = new InfiniteQueryObserver(queryClient, queries.pages);
      yield* Effect.acquireRelease(
        Effect.sync(() => pages.subscribe(noop)),
        (unsubscribe) => Effect.sync(unsubscribe)
      );

      const total = () => pages.getCurrentResult().data?.pages[0]?.total;

      yield* Effect.promise(async () => {
        await reading.promise;

        const created = new MutationObserver(
          queryClient,
          queries.createUser
        ).mutate({ name: "Grace" });

        await expect.poll(() => queryClient.isMutating()).toBe(0);
        respond.open();
        await created;
        await expect.poll(total).toBe(13);
      });
    })
  );
});
