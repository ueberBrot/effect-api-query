import { createRpcQueryUtils } from "@ueberbrot/effect-api-query";
import {
  acquireQueryOwner,
  queryEffects,
  recoverStream,
  runQueryEvents,
} from "@ueberbrot/effect-api-query/advanced";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import type * as RpcClient from "effect/rpc/RpcClient";
import type * as RpcGroup from "effect/rpc/RpcGroup";
import type * as Stream from "effect/Stream";

import { directory } from "./query-effects";

export interface DirectoryEvent {
  readonly position: string;
  readonly id: number;
  readonly name: string;
}

export interface DirectoryConnection {
  readonly client: RpcClient.RpcClient<RpcGroup.Rpcs<typeof directory>>;
  readonly connect: (
    cursor: string
  ) => Stream.Stream<DirectoryEvent, "expired" | "offline">;
  readonly refresh: Effect.Effect<
    {
      readonly cursor: string;
      readonly users: readonly { readonly id: number; readonly name: string }[];
    },
    "offline"
  >;
  readonly close: () => Promise<void>;
}

export const acquireDirectoryEvents = async (
  acquire: () => Promise<DirectoryConnection>
) => {
  const owner = await acquireQueryOwner(async (setup) => {
    const connection = await setup.acquire(acquire, async (value) => {
      await value.close();
    });

    const rpc = setup.trackUtils(
      createRpcQueryUtils(directory, { client: connection.client })
    );

    return { connection, rpc };
  });

  const { connection, rpc } = owner.resources;

  const invalidate = queryEffects.invalidate(
    rpc.users.read.queryFilter({ view: "query", refetchType: "none" })
  );

  const refreshReads = Effect.andThen(
    queryEffects.cancel(rpc.users.read.queryFilter({ view: "query" })),
    Effect.sync(() => {
      void owner.queryClient.invalidateQueries(
        rpc.users.read.queryFilter({ view: "query" })
      );
    })
  );

  const publish = Effect.fnUntraced(function* publish(user: {
    readonly id: number;
    readonly name: string;
  }) {
    const input = { id: user.id };

    yield* queryEffects.setData(rpc.users.read.queryKey({ input }), user);
    yield* queryEffects.cancel(
      rpc.users.read.queryFilter({ view: "query", input })
    );
  });

  const source = recoverStream({
    initialCursor: "0",
    cursorPolicy: {
      accept: (previous, next) => BigInt(next) > BigInt(previous),
      isGap: (previous, next) => BigInt(next) > BigInt(previous) + 1n,
    },
    connect: connection.connect,
    cursor: (event) => event.position,
    retryDelay: (_cause, attempt) => (attempt <= 3 ? "100 millis" : undefined),
    isReplayExpired: (cause) =>
      Cause.hasFails(cause) && Cause.squash(cause) === "expired",
    onGap: () => refreshReads,
    onReplayExpired: () =>
      Effect.gen(function* onReplayExpired() {
        const snapshot = yield* connection.refresh;

        for (const user of snapshot.users) {
          yield* publish(user);
        }

        yield* refreshReads;

        return snapshot.cursor;
      }),
  });

  const completion = runQueryEvents(
    owner,
    source,
    {
      onEvent: (event) =>
        Effect.gen(function* onEvent() {
          yield* publish({ id: event.id, name: event.name });
          yield* invalidate;
        }),
    },
    Effect.runPromiseExit
  );

  return { owner, completion };
};
