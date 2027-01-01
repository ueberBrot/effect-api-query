import { CancelledError } from "@tanstack/query-core";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import { createRpcQueryUtils, getExecutionCause } from "#effect-api-query";
import type { RunPromiseExit } from "#effect-api-query";

import { captureFailure, dieDefect } from "./async";
import { watchGroup } from "./effect-rpc";
import { fakeFlatClient } from "./fake-clients";
import { makeQueryClient } from "./query-cache";
import type { HistoryCase, HistoryEnding } from "./stream-history";
import { recordPublications } from "./stream-publications";

export const observeHistory = Effect.fnUntraced(function* observeHistory(
  { previous, values, ...policy }: typeof HistoryCase.Type,
  ending: HistoryEnding | "cancelOnWrite"
) {
  const client = yield* makeQueryClient();
  const failure = new Error("stream ended early");
  const visible: (readonly number[] | undefined)[] = [];
  const iterator = values.values();

  const read = () => {
    visible.push(client.getQueryData(options.queryKey));
  };

  const cancel = () => {
    void client.cancelQueries(
      { queryKey: options.queryKey },
      { revert: false }
    );
  };

  const source: Stream.Stream<number> = Stream.fromPull(
    Effect.succeed(
      Effect.gen(function* next() {
        read();
        const step = iterator.next();

        if (step.done !== true) {
          return [step.value] as const;
        }

        if (ending === "interrupt") {
          return yield* Effect.interrupt;
        }

        if (ending === "cancel") {
          cancel();

          return yield* Effect.never;
        }

        return yield* ending === "failure" ? Effect.die(failure) : Cause.done();
      })
    )
  );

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

  const options = watch.streamedOptions({ ...policy, retry: false });

  if (previous !== undefined) {
    client.setQueryData(options.queryKey, previous);
  }

  const { publications, stop } = recordPublications(client, () => {
    if (ending === "cancelOnWrite" && visible.length === values.length) {
      read();
      cancel();
    }
  });

  try {
    const result = yield* Effect.promise(async () => {
      const settled = await captureFailure(client.query(options));
      await running;

      return settled;
    });

    const cause = getExecutionCause(result);
    let outcome = result;

    if (result instanceof CancelledError) {
      outcome = "cancel";
    } else if (cause !== undefined && Cause.hasInterruptsOnly(cause)) {
      outcome = "interrupt";
    } else if (dieDefect(result) === failure) {
      outcome = "failure";
    }

    return {
      visible,
      publications,
      cached: client.getQueryData(options.queryKey),
      outcome,
    };
  } finally {
    stop();
  }
});
