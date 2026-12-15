import { ReplayExpired } from "@effect-api-query/contracts";
import type { FeedEvent, FeedScenario } from "@effect-api-query/contracts";
import {
  queryEffects,
  recoverStream,
  runQueryEvents,
} from "@ueberbrot/effect-api-query/advanced";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import type { HttpWorkflows } from "./application.ts";

export const recoveredEvents = (
  { client, http, owner }: HttpWorkflows,
  scenario: typeof FeedScenario.Type,
  callbacks: {
    readonly event: (event: typeof FeedEvent.Type) => void;
    readonly state: (state: string) => void;
    readonly refresh: () => void;
  }
) => {
  const refresh = http.documents.read.effect().pipe(
    Effect.tap((document) =>
      queryEffects
        .setData(http.documents.read.queryKey(), document)
        .pipe(Effect.andThen(Effect.sync(callbacks.refresh)))
    ),
    Effect.asVoid
  );

  const source = recoverStream({
    connect: (after) =>
      Stream.unwrap(client.feeds.events({ query: { after, scenario } })),
    cursor: (event) => event.sequence,
    retryDelay: (cause, attempt) =>
      Cause.hasDies(cause) || attempt > 3 ? undefined : 200,
    isReplayExpired: (cause) => {
      const failure = Cause.findError(cause);

      return (
        Result.isSuccess(failure) && Schema.is(ReplayExpired)(failure.success)
      );
    },
    onGap: () => refresh,
    onReplayExpired: () =>
      http.feeds.snapshot.effect().pipe(
        Effect.tap(() => refresh),
        Effect.map(({ cursor }) => cursor)
      ),
    onState: (state) =>
      Effect.sync(() => {
        callbacks.state(state.status);
      }),
  });

  return Effect.promise(async (signal) =>
    runQueryEvents(
      owner,
      source,
      {
        onEvent: (event) =>
          queryEffects
            .invalidate(
              http.documents.read.queryFilter({
                view: "query",
                refetchType: "active",
              })
            )
            .pipe(
              Effect.andThen(
                Effect.sync(() => {
                  callbacks.event(event);
                })
              )
            ),
      },
      async (effect, options) =>
        Effect.runPromiseExit(effect, {
          signal:
            options?.signal === undefined
              ? signal
              : AbortSignal.any([signal, options.signal]),
        })
    )
  ).pipe(
    Effect.flatMap((exit) =>
      Exit.isSuccess(exit) ? Effect.void : Effect.failCause(exit.cause)
    )
  );
};
