import { CancelledError } from "@tanstack/query-core";
import type { QueryExecuteOptions, QueryKey } from "@tanstack/query-core";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import type * as Stream from "effect/Stream";

import { createRpcQueryUtils, getExecutionCause } from "#effect-api-query";
import type { RunPromiseExit } from "#effect-api-query";

import { captureFailure, dieDefect } from "./async";
import { watchGroup } from "./effect-rpc";
import { fakeFlatClient } from "./fake-clients";
import { makeQueryClient } from "./query-cache";

export const makeStreamRun = Effect.fnUntraced(function* makeStreamRun(
  source: Stream.Stream<number>
) {
  const client = yield* makeQueryClient();
  const failure = new Error("stream ended early");
  const run = Effect.runPromiseExitWith(yield* Effect.context());
  let running: Promise<unknown> | undefined;

  const runtime: RunPromiseExit = async (effect, options) => {
    const execution = run(effect, options);
    running = execution;

    return await execution;
  };

  const { watch } = createRpcQueryUtils(watchGroup, {
    runtime,
    client: fakeFlatClient(watchGroup, () => source),
  });

  const settle = async (query: Promise<unknown>) => {
    const result = await captureFailure(query);
    await running;

    const cause = getExecutionCause(result);
    let outcome = result;

    if (result instanceof CancelledError) {
      outcome = "cancel";
    } else if (cause !== undefined && Cause.hasInterruptsOnly(cause)) {
      outcome = "interrupt";
    } else if (dieDefect(result) === failure) {
      outcome = "failure";
    }

    return { outcome };
  };

  const prepare = <A, E, Key extends QueryKey>(
    options: QueryExecuteOptions<A, E, A, A, Key>
  ) => ({
    queryKey: options.queryKey,
    read: () => client.getQueryData<A>(options.queryKey),
    cancel: async () => {
      await client.cancelQueries(
        { queryKey: options.queryKey },
        { revert: false }
      );
    },
    start: async () => await settle(client.query(options)),
  });

  return { client, watch, failure, prepare };
});
