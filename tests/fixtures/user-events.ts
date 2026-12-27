import type { QueryClient, QueryFilters } from "@tanstack/react-query";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type * as Reactivity from "effect/reactivity/Reactivity";
import * as Schema from "effect/Schema";

import type { ViteReactApplication } from "../../examples/vite-react/src/lib/application.ts";
import { ownerKeyPrefix } from "../../examples/vite-react/src/lib/owner-cache.ts";

const EventEnvelope = {
  schema: Schema.Literal("users.v1"),
  ownerKey: Schema.String,
  cursor: Schema.Int.check(
    Schema.isBetween({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER })
  ),
};

const UserEventSchema = Schema.Union([
  Schema.Struct({
    ...EventEnvelope,
    kind: Schema.Literal("user.changed"),
    id: Schema.Int,
    locale: Schema.String,
  }),
  Schema.Struct({ ...EventEnvelope, kind: Schema.Literal("users.changed") }),
  Schema.Struct({ ...EventEnvelope, kind: Schema.Literal("users.reset") }),
]);

export const decodeUserEvent = Schema.decodeUnknownEffect(UserEventSchema);

type UserEvent = typeof UserEventSchema.Type;

class UserEventConsumerUnavailable extends Data.TaggedError(
  "UserEventConsumerUnavailable"
)<{
  readonly reason: "inactive-owner" | "already-registered";
}> {}

export interface UserIdentity {
  readonly id: number;
  readonly locale: string;
}

export type UserEventOwner = Pick<
  ViteReactApplication,
  "identity" | "isActive" | "queryClient" | "rpcQuery" | "httpQuery"
>;

const consumers = new WeakSet<QueryClient>();

export const makeUserEventConsumer = Effect.fnUntraced(
  function* makeUserEventConsumer(
    owner: UserEventOwner,
    reactivity: Reactivity.Reactivity,
    {
      onRefreshError = console.error,
      observedUsers = [],
    }: {
      readonly onRefreshError?: (error: Error) => void;
      readonly observedUsers?: readonly UserIdentity[];
    } = {}
  ) {
    const runPromise = Effect.runPromiseWith(yield* Effect.context());
    const ownerKey = JSON.stringify(ownerKeyPrefix(owner.identity));

    const reactivityKeys = {
      directory: JSON.stringify([ownerKey, "users.directory"]),
      all: JSON.stringify([ownerKey, "users.all"]),
      user: ({ id, locale }: UserIdentity) =>
        JSON.stringify([ownerKey, "user", id, locale]),
    };

    const { queryClient, rpcQuery, httpQuery } = owner;
    let pending: Promise<void> | undefined;
    let all = false;
    let directory = false;
    let cursor = 0;
    let active = true;
    const isActive = () => active && owner.isActive();
    const users = new Map<string, UserIdentity>();
    const hasPendingRefresh = () => all || directory || users.size > 0;

    const clearPendingRefresh = () => {
      all = false;
      directory = false;
      users.clear();
    };

    const markUser = (user: UserIdentity) => {
      if (all) {
        return;
      }

      users.set(JSON.stringify([user.id, user.locale]), user);

      if (users.size > 64) {
        all = true;
        users.clear();
      }
    };

    const run = Effect.fnUntraced(function* run() {
      while (hasPendingRefresh()) {
        if (!isActive()) {
          clearPendingRefresh();

          return;
        }

        if (queryClient.isMutating() > 0) {
          return;
        }

        const filters: QueryFilters[] = all
          ? [
              { queryKey: rpcQuery.users.key() },
              { queryKey: httpQuery.users.key() },
            ]
          : [
              ...(directory
                ? [
                    { queryKey: rpcQuery.users.list.key() },
                    { queryKey: rpcQuery.users.page.key() },
                    { queryKey: httpQuery.users.list.key() },
                    { queryKey: httpQuery.users.page.key() },
                  ]
                : []),
              ...[...users.values()].flatMap(({ id, locale }) => [
                {
                  queryKey: rpcQuery.users.get.queryKey({
                    input: { id, locale },
                  }),
                  exact: true,
                },
                {
                  queryKey: httpQuery.users.get.queryKey({
                    input: {
                      params: { id },
                      query: { locale },
                    },
                  }),
                  exact: true,
                },
              ]),
            ];

        clearPendingRefresh();
        yield* Effect.promise(
          async () =>
            await Promise.all(
              filters.map(async (filter) => {
                await Promise.all([
                  queryClient.cancelQueries(filter),
                  queryClient.invalidateQueries(filter),
                ]);
              })
            )
        );
      }
    });

    const schedule = () => {
      if (pending !== undefined || queryClient.isMutating() > 0) {
        return;
      }

      pending = (async () => {
        await Promise.resolve();

        try {
          await runPromise(run());
        } finally {
          pending = undefined;

          if (isActive() && hasPendingRefresh()) {
            schedule();
          }
        }
      })();
      const scheduled = pending;
      void (async () => {
        try {
          await scheduled;
        } catch (error) {
          onRefreshError(
            new Error("Refreshing user cache failed", { cause: error })
          );
        }
      })();
    };

    const refreshOn = (key: string, mark: () => void) =>
      reactivity.registerUnsafe([key], () => {
        if (isActive()) {
          mark();
          schedule();
        }
      });

    const register = () => [
      refreshOn(reactivityKeys.directory, () => {
        directory = true;
      }),
      ...observedUsers.map((user) =>
        refreshOn(reactivityKeys.user(user), () => {
          markUser(user);
        })
      ),
      refreshOn(reactivityKeys.all, () => {
        all = true;
      }),
      queryClient.getMutationCache().subscribe(() => {
        if (
          isActive() &&
          queryClient.isMutating() === 0 &&
          hasPendingRefresh()
        ) {
          schedule();
        }
      }),
    ];

    yield* Effect.acquireRelease(
      Effect.suspend(() => {
        if (!owner.isActive() || consumers.has(queryClient)) {
          return new UserEventConsumerUnavailable({
            reason: owner.isActive() ? "already-registered" : "inactive-owner",
          });
        }

        return Effect.sync(() => {
          consumers.add(queryClient);

          return register();
        });
      }),
      (unregister) =>
        Effect.sync(() => {
          active = false;
          clearPendingRefresh();
          consumers.delete(queryClient);

          for (const cancel of unregister) {
            cancel();
          }
        })
    );

    const deliver = Effect.fnUntraced(function* deliver(input: UserEvent) {
      const event = yield* decodeUserEvent(input);

      if (
        !isActive() ||
        event.ownerKey !== ownerKey ||
        event.cursor <= cursor
      ) {
        return false;
      }

      if (event.cursor !== cursor + 1) {
        all = true;
      }

      ({ cursor } = event);

      if (event.kind === "user.changed") {
        markUser(event);
        reactivity.invalidateUnsafe([reactivityKeys.directory]);
      } else {
        reactivity.invalidateUnsafe([
          event.kind === "users.reset"
            ? reactivityKeys.all
            : reactivityKeys.directory,
        ]);
      }

      return true;
    });

    const resume = (replayAvailable: boolean) =>
      Effect.sync(() => {
        if (isActive() && !replayAvailable) {
          cursor = 0;
          reactivity.invalidateUnsafe([reactivityKeys.all]);
        }

        return cursor;
      });

    const flush = async (): Promise<void> => {
      if (pending !== undefined) {
        await pending;
        await flush();
      }
    };

    return {
      ownerKey,
      reactivityKeys,
      deliver,
      resume,
      cursor: () => cursor,
      flush,
    };
  }
);
