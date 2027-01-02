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

const makeClient = Effect.fnUntraced(function* makeClient() {
  const host = yield* makeExampleHost();

  return yield* host.forRequest().makeRpcClient();
});

const mountPages = Effect.fnUntraced(function* mountPages(
  client: Parameters<typeof applicationQueries>[0]
) {
  const queryClient = yield* makeQueryClient();
  const queries = applicationQueries(client, queryClient, noop);
  const pages = new InfiniteQueryObserver(queryClient, queries.pages);
  yield* Effect.acquireRelease(
    Effect.sync(() => pages.subscribe(noop)),
    (unsubscribe) => Effect.sync(unsubscribe)
  );

  return {
    queryClient,
    total: () => pages.getCurrentResult().data?.pages[0]?.total,
    createUser: async () =>
      await new MutationObserver(queryClient, queries.createUser).mutate({
        name: "Grace",
      }),
  };
});

describe("application policy", () => {
  it.effect("refreshes the mounted pages after a user is created", () =>
    Effect.gen(function* refreshPages() {
      const client = yield* makeClient();
      const { total, createUser } = yield* mountPages(client);

      yield* Effect.promise(async () => {
        await expect.poll(total).toBe(12);
        await createUser();
      });
      expect(total()).toBe(13);
    })
  );

  it.effect("refreshes the pages when a user is created during the read", () =>
    Effect.gen(function* refreshPendingPages() {
      const client = yield* makeClient();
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

              return respond.await;
            })
          ),
      };

      const { total, createUser, queryClient } = yield* mountPages(delayed);

      yield* Effect.promise(async () => {
        await reading.promise;

        const created = createUser();

        await expect.poll(() => queryClient.isMutating()).toBe(0);
        respond.open();
        await created;
        await expect.poll(total).toBe(13);
      });
    })
  );
});
