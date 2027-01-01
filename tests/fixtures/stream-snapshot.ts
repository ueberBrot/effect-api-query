import { setImmediate } from "node:timers/promises";

import { noop, QueryClient, QueryObserver } from "@tanstack/query-core";
import type { QueryKey } from "@tanstack/query-core";
import * as Effect from "effect/Effect";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { createRpcQueryUtils } from "#effect-api-query";
import { fetchStreamSnapshot } from "#effect-api-query/advanced";

import { captureFailure, gate } from "./async";
import { makeRpcTestClient } from "./effect-rpc";
import { makeQueryClient, prefixedHash } from "./query-cache";

export const makePreviouslyHashedClient = () =>
  new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        queryKeyHashFn: prefixedHash("old"),
      },
    },
  });

export const changeHashing = (queryClient: QueryClient, prefix: QueryKey) => {
  queryClient.setQueryDefaults(prefix, {
    retry: false,
    queryKeyHashFn: prefixedHash("new"),
  });
};

const Reading = Schema.Union([
  Schema.Finite,
  Schema.declare((value): value is number => Number.isNaN(value)),
]);

const readings = RpcGroup.make(
  Rpc.make("reading", { success: Reading, stream: true })
);

export const SnapshotSelection = Schema.Struct({
  kind: Schema.Literals(["regular", "nan", "negativeZero"]),
  value: Schema.Finite,
  path: Schema.Literals(["live", "cached", "complete"]),
  fails: Schema.Boolean,
  inherited: Schema.Boolean,
});

export const expectedSelection = ({
  path,
  fails,
}: typeof SnapshotSelection.Type) => ({
  calls: 1,
  sameInput: true,
  outcome: fails ? "first error" : "selected",
  raw: true,
  executions: path === "cached" ? 0 : 1,
});

export const observeSelection = ({
  kind,
  value: regular,
  path,
  fails,
  inherited,
}: typeof SnapshotSelection.Type) =>
  Effect.gen(function* selectSnapshot() {
    const client = yield* makeQueryClient();
    const value = { regular, nan: Number.NaN, negativeZero: -0 }[kind];
    const selected = value === 5 ? 6 : 5;
    let executions = 0;

    const rpc = yield* makeRpcTestClient(readings, {
      reading: () => {
        executions += 1;

        return Stream.succeed(value).pipe(Stream.concat(Stream.never));
      },
    });

    const live = createRpcQueryUtils(readings, {
      client: rpc,
    }).reading.liveOptions({ retry: false });

    const { queryKey } = live;
    const args: number[] = [];
    const failure = new Error("selection failed");

    const select = (current: number) => {
      args.push(current);

      if (fails) {
        throw args.length === 1 ? failure : new Error("another selection");
      }

      return selected;
    };

    if (path === "cached") {
      client.setQueryData(queryKey, value);
    }

    if (inherited) {
      client.setQueryDefaults(queryKey, { select });
    }

    const options =
      path === "complete"
        ? {
            queryKey,
            queryFn: () => {
              executions += 1;

              return value;
            },
          }
        : live;

    const result = yield* Effect.promise(
      async () =>
        await captureFailure(
          fetchStreamSnapshot(
            client,
            inherited ? options : { ...options, select },
            {
              mode: path === "cached" ? "cached" : "fresh",
            }
          )
        )
    );

    const outcome = result === selected ? "selected" : "unexpected";

    return {
      calls: args.length,
      sameInput: args.every((current) => Object.is(current, value)),
      outcome: result === failure ? "first error" : outcome,
      raw: Object.is(client.getQueryData(queryKey), value),
      executions,
    };
  });

export const startSharedFetch = (client: QueryClient, queryKey: QueryKey) => {
  const finish = gate();
  let signal: AbortSignal | undefined;

  const running = captureFailure(
    client.query({
      queryKey,
      queryFn: async (ctx) => {
        ({ signal } = ctx);
        await finish.promise;

        return 5;
      },
    })
  );

  return {
    running,
    complete: finish.open,
    cancelled: () => signal?.aborted === true,
  };
};

export const observeIdleEntry = (client: QueryClient, queryKey: QueryKey) =>
  new QueryObserver(client, { queryKey, enabled: false }).subscribe(noop);

export const acquisitionFailure = (error: Error) => {
  if (error.message.includes("idle query without observers")) {
    return "busy";
  }

  return error.message.includes("a query that stays cached")
    ? "removed"
    : error.message;
};

export interface Acquisition {
  readonly action: "abort" | "observe" | "fetch" | "remove";
  readonly seeded: boolean;
}

export const observeAcquisition = ({ action, seeded }: Acquisition) =>
  Effect.flatMap(makeQueryClient(), (client) =>
    Effect.promise(async () => {
      const queryKey = ["snapshot-acquisition"];
      const controller = new AbortController();
      const reason = new Error("request ended");
      let calls = 0;
      let unhandled = 0;
      let shared: ReturnType<typeof startSharedFetch> | undefined;
      let unobserve: () => void = noop;

      if (seeded) {
        client.setQueryData(queryKey, 9);
      }

      const stop = client.getQueryCache().subscribe((event) => {
        const invalidating =
          event.type === "updated" && event.action.type === "invalidate";

        if (event.type !== "added" && !invalidating) {
          return;
        }

        const actions = {
          abort: () => {
            controller.abort(reason);
          },
          fetch: () => {
            shared = startSharedFetch(client, queryKey);
          },
          observe: () => {
            unobserve = observeIdleEntry(client, queryKey);
          },
          remove: () => {
            client.removeQueries({ queryKey });
          },
        };

        actions[action]();
      });

      const onUnhandled = () => {
        unhandled += 1;
      };

      process.on("unhandledRejection", onUnhandled);

      try {
        const snapshot = captureFailure(
          fetchStreamSnapshot(
            client,
            {
              queryKey,
              queryFn: () => {
                calls += 1;

                return 1;
              },
            },
            { signal: controller.signal }
          )
        );

        await setImmediate();
        shared?.complete();
        const value = await snapshot;
        const other = await shared?.running;

        const rejection =
          value instanceof Error ? acquisitionFailure(value) : "started";

        return {
          result: value === reason ? "abort" : rejection,
          calls,
          other,
          cancelled: shared?.cancelled() ?? false,
          unhandled,
        };
      } finally {
        stop();
        unobserve();
        shared?.complete();
        process.off("unhandledRejection", onUnhandled);
      }
    })
  );
