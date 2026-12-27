import { noop, QueryObserver } from "@tanstack/query-core";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Stream from "effect/Stream";
import { describe, expect, it } from "vite-plus/test";

import {
  acquireQueryOwner,
  queryEffects,
  QueryClientOperationError,
  runQueryEvents,
} from "#effect-api-query/advanced";

import { directory } from "../../examples/shared/query-effects";
import { acquireDirectoryEvents } from "../../examples/shared/query-events";
import { gate } from "../fixtures/async";
import { makeObjectRpcTestClient } from "../fixtures/effect-rpc";

const acquireEmptyOwner = async () =>
  await acquireQueryOwner(async () => await Promise.resolve(null));

describe("owner event consumption", () => {
  it("awaits each handler before pulling another event and preserves handler failure after cleanup", async () => {
    const owner = await acquireEmptyOwner();

    const entered = gate();
    const resume = gate();
    const order: string[] = [];

    const result = runQueryEvents(
      owner,
      Stream.make(1, 2).pipe(
        Stream.rechunk(1),
        Stream.tap((value) =>
          Effect.sync(() => {
            order.push(`pulled ${value}`);
          })
        ),
        Stream.ensuring(
          Effect.sync(() => {
            order.push("cleanup");
          })
        )
      ),
      {
        onStart: Effect.sync(() => {
          order.push("start");
        }),
        onEvent: () =>
          Effect.gen(function* onEvent() {
            entered.open();
            yield* Effect.promise(async () => {
              await resume.promise;
            });

            return yield* Effect.fail("handler failed");
          }),
        onExit: () =>
          Effect.sync(() => {
            order.push("exit");
          }),
      },
      Effect.runPromiseExit
    );

    await entered.promise;
    expect(order).toStrictEqual(["start", "pulled 1"]);
    resume.open();
    await expect(result).resolves.toStrictEqual(Exit.fail("handler failed"));
    expect(order).toStrictEqual(["start", "pulled 1", "cleanup", "exit"]);
    await owner.dispose();
  });

  it("retirement interrupts consumption and drains cleanup before release without contaminating replacement", async () => {
    const entered = gate();
    const finalizing = gate();
    const cleanup = gate();
    const order: string[] = [];

    const old = await acquireQueryOwner(
      async (setup) =>
        await setup.acquire(
          () => null,
          () => {
            order.push("release");
          }
        )
    );

    const next = await acquireEmptyOwner();

    next.queryClient.setQueryData(["user"], "replacement");

    const source = Stream.fromEffect(
      Effect.sync(() => {
        entered.open();
      })
    ).pipe(
      Stream.flatMap(() => Stream.never),
      Stream.ensuring(
        Effect.promise(async () => {
          finalizing.open();
          await cleanup.promise;
          order.push("cleanup");
        })
      )
    );

    const runtime = ManagedRuntime.make(Layer.empty);

    const result = runQueryEvents(
      old,
      source,
      {
        onEvent: () =>
          queryEffects.setData(["user"], "old").pipe(Effect.asVoid),
        onExit: () =>
          Effect.sync(() => {
            order.push("exit");
          }),
      },
      runtime
    );

    await entered.promise;
    const disposed = old.dispose();
    await finalizing.promise;
    expect(order).toStrictEqual([]);
    cleanup.open();
    await disposed;
    const exit = await result;
    expect(Exit.isFailure(exit)).toBe(true);
    expect(order).toStrictEqual(["cleanup", "exit", "release"]);
    expect({
      old: old.queryClient.getQueryData(["user"]),
      next: next.queryClient.getQueryData(["user"]),
    }).toStrictEqual({ old: undefined, next: "replacement" });
    await next.dispose();
    await runtime.dispose();
  });

  it("preserves complete update failure and stops later cache updates", async () => {
    const owner = await acquireEmptyOwner();
    const thrown = new Error("update failed");
    let updates = 0;

    const exit = await runQueryEvents(
      owner,
      Stream.make(1, 2),
      {
        onEvent: () =>
          queryEffects
            .setData(["user"], () => {
              updates += 1;
              throw thrown;
            })
            .pipe(Effect.asVoid),
      },
      Effect.runPromiseExit
    );

    expect(exit).toStrictEqual(
      Exit.fail(new QueryClientOperationError(thrown))
    );
    expect(updates).toBe(1);
    expect(owner.queryClient.getQueryData(["user"])).toBeUndefined();
    await owner.dispose();
  });

  it("maps gaps and expired replay to generated native keys, invalidation and refreshed state", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* eventWorkflow() {
          const client = yield* makeObjectRpcTestClient(directory, {
            "users.read": ({ id }) => Effect.succeed({ id, name: "server" }),
          });

          yield* Effect.promise(async () => {
            let closed = false;

            const app = await acquireDirectoryEvents(
              async () =>
                await Promise.resolve({
                  client,
                  connect: (cursor) =>
                    cursor === "0"
                      ? Stream.make(
                          { position: "1", id: 1, name: "Ada" },
                          { position: "1", id: 1, name: "duplicate" },
                          { position: "3", id: 1, name: "Grace" }
                        ).pipe(Stream.concat(Stream.fail("expired" as const)))
                      : Stream.succeed({ position: "5", id: 1, name: "final" }),
                  refresh: Effect.succeed({
                    cursor: "4",
                    users: [
                      { id: 1, name: "snapshot" },
                      { id: 2, name: "refreshed" },
                    ],
                  }),
                  close: async () => {
                    await Promise.resolve();
                    closed = true;
                  },
                })
            );

            const { owner } = app;

            const key = owner.resources.rpc.users.read.queryKey({
              input: { id: 1 },
            });

            const values: unknown[] = [];

            const unsubscribe = owner.queryClient
              .getQueryCache()
              .subscribe(() => {
                values.push(owner.queryClient.getQueryData(key));
              });

            await app.completion;

            expect(values).toContainEqual({ id: 1, name: "snapshot" });

            expect(owner.queryClient.getQueryData(key)).toStrictEqual({
              id: 1,
              name: "final",
            });
            expect(
              owner.queryClient.getQueryData(
                owner.resources.rpc.users.read.queryKey({ input: { id: 2 } })
              )
            ).toStrictEqual({ id: 2, name: "refreshed" });
            expect(owner.queryClient.getQueryState(key)?.isInvalidated).toBe(
              true
            );

            unsubscribe();
            await owner.dispose();
            expect(closed).toBe(true);
          });
        })
      )
    );
  });

  it.each(["event", "snapshot"] as const)(
    "keeps the %s when an older read of the same user is still in flight",
    async (origin) => {
      const reading = gate();
      const respond = gate();

      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* overlappingRead() {
            const client = yield* makeObjectRpcTestClient(directory, {
              "users.read": ({ id }) =>
                Effect.promise(async () => {
                  reading.open();
                  await respond.promise;

                  return { id, name: "old" };
                }),
            });

            yield* Effect.promise(async () => {
              const { owner, completion } = await acquireDirectoryEvents(
                async () =>
                  await Promise.resolve({
                    client,
                    connect: (cursor) =>
                      Stream.fromEffect(
                        Effect.promise(async () => {
                          await reading.promise;
                        })
                      ).pipe(
                        Stream.flatMap(() => {
                          if (origin === "event") {
                            return Stream.succeed({
                              position: "1",
                              id: 1,
                              name: "renamed",
                            });
                          }

                          return cursor === "0"
                            ? Stream.fail("expired" as const)
                            : Stream.empty;
                        })
                      ),
                    refresh: Effect.succeed({
                      cursor: "1",
                      users: [{ id: 1, name: "renamed" }],
                    }),
                    close: async () => {
                      await Promise.resolve();
                    },
                  })
              );

              const options = owner.resources.rpc.users.read.queryOptions({
                input: { id: 1 },
                staleTime: 60_000,
              });

              const read = owner.queryClient.query(options);
              await completion;
              respond.open();
              await read;

              expect(
                owner.queryClient.getQueryState(options.queryKey)
              ).toMatchObject({
                data: { id: 1, name: "renamed" },
                isInvalidated: true,
              });
              await owner.dispose();
            });
          })
        )
      );
    }
  );

  it.each([
    { origin: "a gap", mounted: true },
    { origin: "a gap", mounted: false },
    { origin: "an expired replay", mounted: true },
    { origin: "an expired replay", mounted: false },
  ])(
    "drops a read that started before $origin (mounted: $mounted)",
    async ({ origin, mounted }) => {
      const reading = gate();
      const respond = gate();
      let reads = 0;

      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* gapDuringRead() {
            const client = yield* makeObjectRpcTestClient(directory, {
              "users.read": ({ id }) =>
                Effect.promise(async () => {
                  reads += 1;

                  if (reads > 1) {
                    return { id, name: "new" };
                  }

                  reading.open();
                  await respond.promise;

                  return { id, name: "old" };
                }),
            });

            yield* Effect.promise(async () => {
              const { owner, completion } = await acquireDirectoryEvents(
                async () =>
                  await Promise.resolve({
                    client,
                    connect: (cursor) =>
                      Stream.fromEffect(
                        Effect.promise(async () => {
                          await reading.promise;
                        })
                      ).pipe(
                        Stream.flatMap(() => {
                          if (origin === "a gap") {
                            return Stream.succeed({
                              position: "2",
                              id: 2,
                              name: "Grace",
                            });
                          }

                          return cursor === "0"
                            ? Stream.fail("expired" as const)
                            : Stream.empty;
                        })
                      ),
                    refresh: Effect.succeed({ cursor: "2", users: [] }),
                    close: async () => {
                      await Promise.resolve();
                    },
                  })
              );

              const { queryClient } = owner;

              const options = owner.resources.rpc.users.read.queryOptions({
                input: { id: 1 },
                staleTime: 60_000,
              });

              const observer = new QueryObserver(queryClient, options);
              const unsubscribe = mounted ? observer.subscribe(noop) : noop;

              const read = mounted
                ? undefined
                : queryClient.query(options).catch(noop);

              await completion;
              respond.open();
              await read;

              await expect
                .poll(() => queryClient.getQueryState(options.queryKey))
                .toMatchObject(
                  mounted
                    ? { data: { id: 1, name: "new" }, fetchStatus: "idle" }
                    : { data: undefined, isInvalidated: true }
                );
              unsubscribe();
              await owner.dispose();
            });
          })
        )
      );
    }
  );

  it("delivers the next event while a refetch after a gap is still running", async () => {
    const loaded = gate();
    const refetching = gate();
    let reads = 0;

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* hangingRefetch() {
          const client = yield* makeObjectRpcTestClient(directory, {
            "users.read": ({ id }) =>
              Effect.suspend(() => {
                reads += 1;

                if (reads === 1) {
                  return Effect.succeed({ id, name: "Ada" });
                }

                refetching.open();

                return Effect.never;
              }),
          });

          yield* Effect.promise(async () => {
            const { owner, completion } = await acquireDirectoryEvents(
              async () =>
                await Promise.resolve({
                  client,
                  connect: () =>
                    Stream.make(
                      { position: "2", id: 2, name: "Grace" },
                      { position: "3", id: 2, name: "Hopper" }
                    ).pipe(
                      Stream.rechunk(1),
                      Stream.tap(({ position }) =>
                        Effect.promise(async () => {
                          await (position === "2" ? loaded : refetching)
                            .promise;
                        })
                      )
                    ),
                  refresh: Effect.succeed({ cursor: "3", users: [] }),
                  close: async () => {
                    await Promise.resolve();
                  },
                })
            );

            const { queryClient } = owner;
            const { read } = owner.resources.rpc.users;

            const options = read.queryOptions({
              input: { id: 1 },
              staleTime: 60_000,
            });

            await queryClient.query(options);

            const unsubscribe = new QueryObserver(
              queryClient,
              options
            ).subscribe(noop);

            loaded.open();
            await completion;

            expect(queryClient.getQueryState(options.queryKey)).toMatchObject({
              data: { id: 1, name: "Ada" },
              fetchStatus: "fetching",
            });
            expect(
              queryClient.getQueryData(read.queryKey({ input: { id: 2 } }))
            ).toStrictEqual({ id: 2, name: "Hopper" });
            unsubscribe();
            await owner.dispose();
          });
        })
      )
    );
  });
});
