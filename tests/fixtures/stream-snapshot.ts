import * as Effect from "effect/Effect";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { createRpcQueryUtils } from "#effect-api-query";
import { fetchStreamSnapshot } from "#effect-api-query/advanced";

import { captureFailure } from "./async";
import { makeRpcTestClient } from "./effect-rpc";
import { makeQueryClient } from "./query-cache";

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
