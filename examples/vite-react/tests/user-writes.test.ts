import { User, UserPage } from "@effect-api-query/contracts";
import { describe, expect, it } from "@effect/vitest";
import {
  InfiniteQueryObserver,
  MutationObserver,
  QueryObserver,
} from "@tanstack/react-query";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Order from "effect/Order";
import * as Schema from "effect/Schema";

import { makeControlledUserWrites } from "../../../tests/fixtures/optimistic-users.ts";
import type { ViteReactApplication } from "../src/lib/application.ts";

type Adapter = "rpc" | "http";

const makeUser = (id: number, name: string, locale = "en") =>
  new User({ id, revision: `user-${String(id)}`, name, locale });

const ada = makeUser(1, "Ada");

const alan = makeUser(2, "Alan");

const createUser = async (
  { queryClient, userWrites }: ViteReactApplication,
  adapter: Adapter,
  name: string
) => {
  await (adapter === "rpc"
    ? new MutationObserver(queryClient, userWrites.rpcCreate()).mutate({ name })
    : new MutationObserver(queryClient, userWrites.httpCreate()).mutate({
        payload: { name },
      }));
};

const deleteUser = async (
  { queryClient, userWrites }: ViteReactApplication,
  adapter: Adapter,
  { id, revision }: User
) => {
  await (adapter === "rpc"
    ? new MutationObserver(queryClient, userWrites.rpcDelete()).mutate({
        id,
        revision,
      })
    : new MutationObserver(queryClient, userWrites.httpDelete()).mutate({
        params: { id },
        query: { revision },
      }));
};

const refreshList = async (
  { queryClient, rpcQuery, httpQuery }: ViteReactApplication,
  adapter: Adapter
) => {
  await (adapter === "rpc"
    ? queryClient.query(rpcQuery.users.list.queryOptions())
    : queryClient.query(httpQuery.users.list.queryOptions()));
};

const refreshPages = async (
  { queryClient, rpcQuery, httpQuery }: ViteReactApplication,
  adapter: Adapter
) => {
  await (adapter === "rpc"
    ? queryClient.infiniteQuery(
        rpcQuery.users.page.infiniteOptions({
          initialPageParam: 0,
          input: (cursor: number) => ({ cursor, pageSize: 4 }),
          getNextPageParam: (page) => page.nextCursor ?? undefined,
        })
      )
    : queryClient.infiniteQuery(
        httpQuery.users.page.infiniteOptions({
          initialPageParam: 0,
          input: (cursor: number) => ({ query: { cursor, pageSize: 4 } }),
          getNextPageParam: (page) => page.nextCursor ?? undefined,
        })
      ));
};

const directoryKeys = ({ rpcQuery, httpQuery }: ViteReactApplication) => ({
  lists: {
    rpc: rpcQuery.users.list.queryKey(),
    http: httpQuery.users.list.queryKey(),
  },
  pages: {
    rpc: rpcQuery.users.page.infiniteKey({
      input: { cursor: 0, pageSize: 4 },
    }),
    http: httpQuery.users.page.infiniteKey({
      input: { query: { cursor: 0, pageSize: 4 } },
    }),
  },
});

const writeOutcome = {
  adapter: Schema.Literals(["rpc", "http"]),
  succeeds: Schema.Boolean,
};

const Write = Schema.Union([
  Schema.TaggedStruct("Create", writeOutcome),
  Schema.TaggedStruct("Delete", {
    ...writeOutcome,
    target: Schema.Literals([1, 2, 3, 4]),
  }),
]);

const splitDirectory = (first: readonly User[], last: readonly User[]) => {
  const total = first.length + last.length;

  return {
    pages: [
      new UserPage({ users: first, total, nextCursor: 4 }),
      new UserPage({ users: last, total, nextCursor: null }),
    ],
    pageParams: [0, 4],
  };
};

const twoPageDirectory = (users: readonly User[]) =>
  splitDirectory(users.slice(0, 4), users.slice(4));

const namesOf = (users: readonly User[] | undefined) =>
  users?.map(({ name }) => name);

describe("User writes in the Vite application", () => {
  it.effect.prop(
    "caches exactly the pending and confirmed writes, whichever order overlapping writes settle in",
    {
      writes: Schema.Array(Write).check(
        Schema.isMinLength(1),
        Schema.isMaxLength(5)
      ),
      priorities: Schema.Array(Schema.Int),
    },
    ({ writes, priorities }) =>
      Effect.gen(function* settleOverlappingWrites() {
        const fixture = yield* makeControlledUserWrites();
        const pending: { index: number; settle: () => Promise<void> }[] = [];

        yield* Effect.addFinalizer(() =>
          Effect.promise(async () => {
            await Promise.all(
              pending.map(async ({ settle }) => {
                await settle();
              })
            );
            await fixture.application.dispose();
          })
        );

        const { queryClient } = fixture.application;
        const { lists, pages } = directoryKeys(fixture.application);

        const first = [ada, alan];
        const last = [makeUser(3, "Grace"), makeUser(4, "Hopper")];

        for (const key of Object.values(lists)) {
          queryClient.setQueryData(key, [...first, ...last]);
        }

        for (const key of Object.values(pages)) {
          queryClient.setQueryData(key, splitDirectory(first, last));
        }

        const outcomes = new Map<number, boolean>();

        const expectCached = (started: number) => {
          const applied = writes
            .slice(0, started)
            .flatMap((write, index) =>
              outcomes.get(index) === false ? [] : [{ write, index }]
            );

          const remains = ({ id }: User) =>
            !applied.some(
              ({ write }) => write._tag === "Delete" && write.target === id
            );

          const created = applied
            .filter(({ write }) => write._tag === "Create")
            .map(({ index }) => makeUser(10 + index, `Created ${index}`));

          const firstRemaining = first.filter(remains);
          const lastRemaining = [...last.filter(remains), ...created];
          const expectedPages = splitDirectory(firstRemaining, lastRemaining);

          for (const key of Object.values(lists)) {
            expect(namesOf(queryClient.getQueryData(key))).toStrictEqual(
              namesOf([...firstRemaining, ...lastRemaining])
            );
          }

          for (const key of Object.values(pages)) {
            const data = queryClient.getQueryData(key);

            expect({
              pageParams: data?.pageParams,
              pages: data?.pages.map(({ users, total, nextCursor }) => ({
                users: namesOf(users),
                total,
                nextCursor,
              })),
            }).toStrictEqual({
              pageParams: expectedPages.pageParams,
              pages: expectedPages.pages.map(
                ({ users, total, nextCursor }) => ({
                  users: namesOf(users),
                  total,
                  nextCursor,
                })
              ),
            });
          }
        };

        for (const [index, write] of writes.entries()) {
          const created = makeUser(10 + index, `Created ${index}`);

          const mutation = Promise.allSettled([
            write._tag === "Create"
              ? createUser(fixture.application, write.adapter, created.name)
              : deleteUser(
                  fixture.application,
                  write.adapter,
                  makeUser(write.target, "")
                ),
          ]);

          const respond =
            write._tag === "Create"
              ? yield* Effect.promise(fixture.nextCreate).pipe(
                  Effect.map((request) => async () => {
                    await (write.succeeds
                      ? request.succeed(created)
                      : request.fail());
                  })
                )
              : yield* Effect.promise(fixture.nextDelete).pipe(
                  Effect.map((request) => async () => {
                    await (write.succeeds ? request.succeed() : request.fail());
                  })
                );

          pending.push({
            index,
            settle: async () => {
              await respond();
              await mutation;
              outcomes.set(index, write.succeeds);
            },
          });

          expectCached(index + 1);
        }

        const settleOrder = Array.sortWith(
          pending,
          ({ index }) => priorities[index] ?? 0,
          Order.Number
        );

        for (const { settle } of settleOrder) {
          yield* Effect.promise(settle);
          expectCached(writes.length);
        }
      }),
    { arbitrary: { runs: 50 } }
  );

  it("preserves a replacement in the opposite adapter and keeps a restored list stale", async () => {
    await using fixture = await Effect.runPromise(makeControlledUserWrites());

    const { queryClient } = fixture.application;
    const { lists, pages } = directoryKeys(fixture.application);

    const previous = new User({
      id: 1,
      revision: "previous",
      name: "Ada",
      locale: "en",
    });

    const replacement = new User({
      id: previous.id,
      name: previous.name,
      locale: previous.locale,
      revision: "replacement",
    });

    fixture.seed([replacement]);
    queryClient.setQueryData(lists.rpc, [previous]);
    queryClient.setQueryData(lists.http, [replacement], { updatedAt: 0 });
    queryClient.setQueryData(pages.rpc, twoPageDirectory([previous]));
    const replacementPages = twoPageDirectory([replacement]);
    queryClient.setQueryData(pages.http, replacementPages);

    const deletion = deleteUser(fixture.application, "rpc", previous);

    const outcome = Promise.allSettled([deletion]);
    const request = await fixture.nextDelete();

    try {
      expect({
        rpc: queryClient.getQueryData(lists.rpc),
        rpcPage: queryClient.getQueryData(pages.rpc)?.pages[0]?.users,
        http: queryClient.getQueryData(lists.http),
        httpPages: queryClient.getQueryData(pages.http),
        httpUpdatedAt: queryClient.getQueryState(lists.http)?.dataUpdatedAt,
      }).toStrictEqual({
        rpc: [],
        rpcPage: [],
        http: [replacement],
        httpPages: replacementPages,
        httpUpdatedAt: 0,
      });
    } finally {
      await request.fail();
    }

    await expect(outcome).resolves.toMatchObject([{ status: "rejected" }]);
    expect(queryClient.getQueryData(lists.http)).toStrictEqual([replacement]);
    expect(queryClient.getQueryState(lists.http)?.dataUpdatedAt).toBe(0);
  });

  it.each([
    { adapter: "rpc", refreshedAdapter: "http", retainOther: false },
    { adapter: "http", refreshedAdapter: "rpc", retainOther: true },
  ] as const)(
    "preserves an authoritative $refreshedAdapter list after a failed $adapter deletion with another user: $retainOther",
    async ({ adapter, refreshedAdapter, retainOther }) => {
      await using fixture = await Effect.runPromise(makeControlledUserWrites());

      const { queryClient } = fixture.application;
      const { lists } = directoryKeys(fixture.application);

      const initial = retainOther ? [ada, alan] : [ada];
      fixture.seed(initial);

      for (const key of Object.values(lists)) {
        queryClient.setQueryData(key, initial);
      }

      const deletion = deleteUser(fixture.application, adapter, ada);

      const failure = Promise.allSettled([deletion]);
      const request = await fixture.nextDelete();
      const optimistic = queryClient.getQueryData(lists[refreshedAdapter]);
      const authoritative = retainOther ? [alan] : [];
      fixture.seed(authoritative);
      await refreshList(fixture.application, refreshedAdapter);
      expect(
        queryClient.getQueryData(lists[refreshedAdapter]) === optimistic
      ).toBe(!retainOther || refreshedAdapter === "rpc");
      await request.fail();
      await expect(failure).resolves.toMatchObject([{ status: "rejected" }]);
      expect(queryClient.getQueryData(lists[refreshedAdapter])).toStrictEqual(
        authoritative
      );
      const otherAdapter = refreshedAdapter === "rpc" ? "http" : "rpc";
      expect(queryClient.getQueryData(lists[otherAdapter])).toStrictEqual(
        initial
      );
    }
  );

  it("keeps a refreshed rpc list authoritative through a later creation and failed deletion", async () => {
    await using fixture = await Effect.runPromise(makeControlledUserWrites());

    const { queryClient } = fixture.application;
    const { lists } = directoryKeys(fixture.application);
    const grace = makeUser(2, "Grace");

    fixture.seed([ada]);

    for (const key of Object.values(lists)) {
      queryClient.setQueryData(key, [ada]);
    }

    const deletion = deleteUser(fixture.application, "rpc", ada);

    const failure = Promise.allSettled([deletion]);
    const deleteRequest = await fixture.nextDelete();
    fixture.seed([]);
    await refreshList(fixture.application, "rpc");

    const creation = createUser(fixture.application, "http", "Grace");

    const createRequest = await fixture.nextCreate();
    await createRequest.succeed(grace);
    await creation;
    await deleteRequest.fail();
    await expect(failure).resolves.toMatchObject([{ status: "rejected" }]);
    expect(queryClient.getQueryData(lists.rpc)).toStrictEqual([grace]);
    expect(queryClient.getQueryData(lists.http)).toStrictEqual([ada, grace]);
  });

  it("preserves a reentrant authoritative http list publication during an optimistic edit", async () => {
    await using fixture = await Effect.runPromise(makeControlledUserWrites());

    const { queryClient, httpQuery } = fixture.application;

    const key = httpQuery.users.list.queryKey();

    queryClient.setQueryData(key, [ada, alan]);
    const { queryHash } = queryClient.defaultQueryOptions({ queryKey: key });
    let replace = true;

    const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
      if (
        replace &&
        event.query.queryHash === queryHash &&
        event.type === "updated" &&
        event.action.type === "success" &&
        event.action.manual === true
      ) {
        replace = false;
        queryClient.setQueryData(key, [alan]);
      }
    });

    try {
      const deletion = deleteUser(fixture.application, "rpc", ada);

      const failure = Promise.allSettled([deletion]);
      const request = await fixture.nextDelete();
      await request.fail();
      await expect(failure).resolves.toMatchObject([{ status: "rejected" }]);
      expect(queryClient.getQueryData(key)).toStrictEqual([alan]);
    } finally {
      unsubscribe();
    }
  });

  it("keeps an authoritative http list after both overlapping deletes fail", async () => {
    await using fixture = await Effect.runPromise(makeControlledUserWrites());

    const { queryClient, httpQuery } = fixture.application;

    const key = httpQuery.users.list.queryKey();

    fixture.seed([ada]);
    queryClient.setQueryData(key, [ada]);

    const older = deleteUser(fixture.application, "rpc", ada);

    const olderFailure = Promise.allSettled([older]);
    const olderRequest = await fixture.nextDelete();

    const newer = deleteUser(fixture.application, "http", ada);

    const newerFailure = Promise.allSettled([newer]);
    const newerRequest = await fixture.nextDelete();
    fixture.seed([]);
    await refreshList(fixture.application, "http");
    await olderRequest.fail();
    await olderFailure;
    await newerRequest.fail();
    await expect(newerFailure).resolves.toMatchObject([{ status: "rejected" }]);
    expect(queryClient.getQueryData(key)).toStrictEqual([]);
  });

  it("keeps equal authoritative rpc pages independent of optimistic ownership", async () => {
    await using fixture = await Effect.runPromise(makeControlledUserWrites());

    const { queryClient, rpcQuery } = fixture.application;

    const key = rpcQuery.users.page.infiniteKey({
      input: { cursor: 0, pageSize: 4 },
    });

    fixture.seed([ada]);
    queryClient.setQueryData(key, {
      pages: [new UserPage({ users: [ada], total: 1, nextCursor: null })],
      pageParams: [0],
    });

    const deletion = deleteUser(fixture.application, "rpc", ada);

    const failure = Promise.allSettled([deletion]);
    const request = await fixture.nextDelete();
    const optimisticPage = queryClient.getQueryData(key)?.pages[0];
    fixture.seed([]);
    await refreshPages(fixture.application, "rpc");
    const authoritativePage = queryClient.getQueryData(key)?.pages[0];
    expect(authoritativePage).toStrictEqual(optimisticPage);
    expect(authoritativePage).not.toBe(optimisticPage);
    await request.fail();
    await expect(failure).resolves.toMatchObject([{ status: "rejected" }]);
    expect(queryClient.getQueryData(key)?.pages[0]).toBe(authoritativePage);
  });

  it.each([
    {
      adapter: "http",
      write: "creation",
      users: [],
      errorName: "EffectHttpApiQueryError",
    },
    {
      adapter: "rpc",
      write: "deletion",
      users: [ada],
      errorName: "EffectRpcQueryError",
    },
  ] as const)(
    "preserves refreshed $adapter page totals when a pending $write fails",
    async ({ adapter, write, users, errorName }) => {
      await using fixture = await Effect.runPromise(makeControlledUserWrites());

      const { queryClient } = fixture.application;
      const pageKeys = Object.values(directoryKeys(fixture.application).pages);

      const directory = () => ({
        pages: [new UserPage({ users, total: users.length, nextCursor: null })],
        pageParams: [0],
      });

      fixture.seed(users);

      for (const key of pageKeys) {
        queryClient.setQueryData(key, directory());
      }

      const mutation =
        write === "creation"
          ? createUser(fixture.application, adapter, "Ada")
          : deleteUser(fixture.application, adapter, ada);

      const failure = Promise.allSettled([mutation]);

      const request = await (write === "creation"
        ? fixture.nextCreate()
        : fixture.nextDelete());

      await refreshPages(fixture.application, adapter);
      await request.fail();
      await expect(failure).resolves.toMatchObject([
        { status: "rejected", reason: { name: errorName } },
      ]);

      for (const key of pageKeys) {
        expect(queryClient.getQueryData(key)).toStrictEqual(directory());
      }
    }
  );

  it("restores an optimistic page without adjusting a freshly appended page", async () => {
    await using fixture = await Effect.runPromise(makeControlledUserWrites());
    const { queryClient, rpcQuery } = fixture.application;

    fixture.seed([ada, alan]);

    const options = rpcQuery.users.page.infiniteOptions({
      initialPageParam: 0,
      input: (cursor: number) => ({ cursor, pageSize: 4 }),
      getNextPageParam: (page) => page.nextCursor ?? undefined,
      staleTime: Infinity,
    });

    queryClient.setQueryData(options.queryKey, {
      pages: [new UserPage({ users: [ada], total: 2, nextCursor: 1 })],
      pageParams: [0],
    });
    let unsubscribe: (() => void) | undefined;

    try {
      const deletion = deleteUser(fixture.application, "rpc", ada);

      const failure = Promise.allSettled([deletion]);
      const request = await fixture.nextDelete();
      const observer = new InfiniteQueryObserver(queryClient, options);
      unsubscribe = observer.subscribe(() => {});
      await observer.fetchNextPage();
      unsubscribe();
      await request.fail();
      await expect(failure).resolves.toMatchObject([
        { status: "rejected", reason: { name: "EffectRpcQueryError" } },
      ]);
      expect(queryClient.getQueryData(options.queryKey)).toStrictEqual({
        pages: [
          new UserPage({ users: [ada], total: 2, nextCursor: 1 }),
          new UserPage({ users: [alan], total: 2, nextCursor: null }),
        ],
        pageParams: [0, 1],
      });
    } finally {
      unsubscribe?.();
    }
  });

  it("publishes a pending user and seeds the returned user through exact generated keys", async () => {
    await using fixture = await Effect.runPromise(makeControlledUserWrites());

    const { queryClient, rpcQuery, httpQuery, userWrites } =
      fixture.application;

    queryClient.setQueryData(rpcQuery.users.list.queryKey(), [ada]);
    queryClient.setQueryData(httpQuery.users.list.queryKey(), [ada]);

    const mutation = new MutationObserver(queryClient, userWrites.rpcCreate());

    const result = mutation.mutate({ name: "Grace", locale: "fr" });
    const request = await fixture.nextCreate();
    expect(
      queryClient
        .getQueryData(rpcQuery.users.list.queryKey())
        ?.map((user) => user.name)
    ).toStrictEqual(["Ada", "Grace"]);

    const grace = makeUser(2, "Grace", "fr");

    await request.succeed(grace);
    await expect(result).resolves.toStrictEqual(grace);
    expect(
      queryClient.getQueryData(
        rpcQuery.users.get.queryKey({ input: { id: 2, locale: "fr" } })
      )
    ).toStrictEqual(grace);
    expect(
      queryClient.getQueryData(
        httpQuery.users.get.queryKey({
          input: {
            params: { id: 2 },
            query: { locale: "fr" },
          },
        })
      )
    ).toStrictEqual(grace);
    expect(
      queryClient.getQueryData(rpcQuery.users.list.queryKey())
    ).toStrictEqual([ada, grace]);
  });

  it.each([
    { adapter: "rpc", addedTarget: false, newerFailsFirst: false },
    { adapter: "http", addedTarget: false, newerFailsFirst: true },
    { adapter: "http", addedTarget: true, newerFailsFirst: false },
    { adapter: "rpc", addedTarget: true, newerFailsFirst: true },
  ] as const)(
    "restores refreshed $adapter rows and pages through overlapping deletions; added target: $addedTarget, newer failure first: $newerFailsFirst",
    async ({ adapter, addedTarget, newerFailsFirst }) => {
      await using fixture = await Effect.runPromise(makeControlledUserWrites());

      const { queryClient } = fixture.application;
      const { lists, pages } = directoryKeys(fixture.application);

      const grace = makeUser(3, "Grace");

      const hopper = makeUser(4, "Hopper");

      const knuth = makeUser(5, "Knuth");

      const dennis = makeUser(6, "Dennis");

      const initial = [ada, alan, grace, hopper, knuth, dennis];

      const updatedAlan = makeUser(2, "Updated Alan", "fr");

      const linus = makeUser(7, "Linus", "fr");

      const authoritative = [hopper, knuth, grace, dennis, updatedAlan, linus];

      fixture.seed(initial);

      for (const key of Object.values(lists)) {
        queryClient.setQueryData(key, initial);
      }

      for (const key of Object.values(pages)) {
        queryClient.setQueryData(key, twoPageDirectory(initial));
      }

      const older = deleteUser(fixture.application, "rpc", ada);

      const olderOutcome = Promise.allSettled([older]);
      const first = await fixture.nextDelete();

      try {
        fixture.seed(authoritative);
        await refreshList(fixture.application, adapter);
        await refreshPages(fixture.application, adapter);
        const otherAdapter = adapter === "rpc" ? "http" : "rpc";
        const target = addedTarget ? linus : updatedAlan;

        const newer = deleteUser(fixture.application, otherAdapter, target);

        const newerOutcome = Promise.allSettled([newer]);
        const second = await fixture.nextDelete();

        const latest = deleteUser(fixture.application, adapter, grace);

        const latestOutcome = Promise.allSettled([latest]);
        const third = await fixture.nextDelete();

        if (newerFailsFirst) {
          await second.fail();
          await newerOutcome;
          await third.fail();
        } else {
          await third.fail();
          await latestOutcome;
          await second.fail();
        }

        expect({
          newer: await newerOutcome,
          latest: await latestOutcome,
        }).toMatchObject({
          newer: [{ status: "rejected" }],
          latest: [{ status: "rejected" }],
        });
        expect({
          directory: queryClient.getQueryData(lists[adapter]),
          pages: queryClient.getQueryData(pages[adapter]),
        }).toStrictEqual({
          directory: authoritative,
          pages: twoPageDirectory(authoritative),
        });
        await first.fail();
        await olderOutcome;
        expect({
          directory: queryClient.getQueryData(lists[adapter]),
          pages: queryClient.getQueryData(pages[adapter]),
        }).toStrictEqual({
          directory: authoritative,
          pages: twoPageDirectory(authoritative),
        });
        expect({
          directory: queryClient.getQueryData(lists[otherAdapter]),
          pages: queryClient.getQueryData(pages[otherAdapter]),
        }).toStrictEqual({
          directory: initial,
          pages: twoPageDirectory(initial),
        });
      } finally {
        await first.fail();
        await olderOutcome;
      }
    }
  );

  it("cancels an older reconciliation fetch before publishing a newer write", async () => {
    await using fixture = await Effect.runPromise(
      makeControlledUserWrites({
        defaultOptions: {
          queries: {
            queryKeyHashFn: (key) => `owner:${JSON.stringify(key)}`,
          },
        },
      })
    );

    const { queryClient, rpcQuery } = fixture.application;
    queryClient.setQueryData(rpcQuery.users.list.queryKey(), []);
    fixture.holdLists();

    const observer = new QueryObserver(
      queryClient,
      rpcQuery.users.list.queryOptions({ staleTime: Infinity })
    );

    const unsubscribe = observer.subscribe(() => {});

    try {
      const older = createUser(fixture.application, "rpc", "Ada");

      const first = await fixture.nextCreate();

      await first.succeed(ada);
      const stale = await fixture.nextList();

      const newer = createUser(fixture.application, "rpc", "Grace");

      const second = await fixture.nextCreate();
      await older;

      const grace = makeUser(2, "Grace");

      await second.succeed(grace);
      const current = await fixture.nextList();
      await stale.succeed([ada]);
      expect(
        queryClient.getQueryData(rpcQuery.users.list.queryKey())
      ).toStrictEqual([ada, grace]);
      await current.succeed([ada, grace]);
      await newer;
      expect(
        queryClient.getQueryData(rpcQuery.users.list.queryKey())
      ).toStrictEqual([ada, grace]);
      expect(
        queryClient.getQueriesData({ queryKey: rpcQuery.users.list.key() })
      ).toHaveLength(1);
      expect(
        queryClient.getQueryState(rpcQuery.users.list.queryKey())?.isInvalidated
      ).toBe(false);
    } finally {
      unsubscribe();
    }
  });

  it("keeps late callbacks bound to a retired owner", async () => {
    await using fixture = await Effect.runPromise(makeControlledUserWrites());
    const { queryClient, rpcQuery } = fixture.application;
    queryClient.setQueryData(rpcQuery.users.list.queryKey(), []);

    const mutation = createUser(fixture.application, "rpc", "Ada");

    const request = await fixture.nextCreate();
    fixture.retire();
    queryClient.clear();
    await request.succeed(ada);
    await mutation;
    expect(queryClient.getQueryCache().getAll()).toHaveLength(0);
  });

  it("settles through its original owner after native observer callbacks are replaced", async () => {
    await using original = await Effect.runPromise(makeControlledUserWrites());

    await using replacement = await Effect.runPromise(
      makeControlledUserWrites()
    );

    const first = original.application;
    const second = replacement.application;

    const grace = makeUser(2, "Grace");

    first.queryClient.setQueryData(first.rpcQuery.users.list.queryKey(), []);
    second.queryClient.setQueryData(second.rpcQuery.users.list.queryKey(), [
      grace,
    ]);

    const observer = new MutationObserver(
      first.queryClient,
      first.userWrites.rpcCreate()
    );

    const mutation = observer.mutate({ name: "Ada" });
    const request = await original.nextCreate();
    observer.setOptions(second.userWrites.rpcCreate());

    await request.succeed(ada);
    await mutation;
    expect(
      first.queryClient.getQueryData(first.rpcQuery.users.list.queryKey())
    ).toStrictEqual([ada]);
    expect(
      second.queryClient.getQueryData(second.rpcQuery.users.list.queryKey())
    ).toStrictEqual([grace]);
    expect(
      second.queryClient.getQueryState(second.rpcQuery.users.list.queryKey())
        ?.isInvalidated
    ).toBe(false);
  });
});
