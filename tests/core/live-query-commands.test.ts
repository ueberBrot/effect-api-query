import { setImmediate } from "node:timers/promises";

import { expect, it } from "@effect/vitest";
import { noop, QueryObserver } from "@tanstack/query-core";
import * as Effect from "effect/Effect";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as HttpApiSchema from "effect/http-api/HttpApiSchema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import { createHttpApiQueryUtils } from "#effect-api-query";

import { makeQueryClient } from "../fixtures/query-cache";

const feedApi = HttpApi.make("commands").add(
  HttpApiGroup.make("feed").add(
    HttpApiEndpoint.get("watch", "/watch", {
      success: HttpApiSchema.StreamSse({ data: Schema.Int }),
    })
  )
);

const Commands = Schema.Array(
  Schema.Literals([
    "mount",
    "unmount",
    "refetch",
    "invalidate",
    "cancel",
    "emit",
    "emit",
  ])
).check(Schema.isMaxLength(12));

interface State {
  readonly command: string;
  readonly streams: number;
  readonly data: unknown;
}

const passes = async (rounds: number): Promise<void> => {
  if (rounds > 0) {
    await setImmediate();
    await passes(rounds - 1);
  }
};

const makeFeed = () => {
  const encoder = new TextEncoder();
  const open = new Set<ReadableStreamDefaultController<Uint8Array>>();
  const openWhenClosed: number[] = [];
  let emitted = 0;

  const client = HttpClient.make((request) =>
    Effect.sync(() => {
      let current: ReadableStreamDefaultController<Uint8Array> | undefined;

      return HttpClientResponse.fromWeb(
        request,
        new Response(
          new ReadableStream<Uint8Array>({
            start: (controller) => {
              current = controller;
              open.add(controller);
            },
            cancel: async () => {
              await passes(2);

              if (current !== undefined) {
                open.delete(current);
              }
            },
          }),
          { headers: { "content-type": "text/event-stream" } }
        )
      );
    })
  );

  return {
    http: createHttpApiQueryUtils(feedApi, {
      baseUrl: "http://test.local",
      layer: Layer.effect(
        HttpClient.HttpClient,
        Effect.acquireRelease(Effect.succeed(client), () =>
          Effect.sync(() => {
            openWhenClosed.push(open.size);
          })
        )
      ),
    }),
    open,
    openWhenClosed,
    emit: () => {
      emitted += 1;

      for (const controller of open) {
        controller.enqueue(encoder.encode(`data: ${emitted}\n\n`));
      }

      return emitted;
    },
  };
};

it.effect.prop(
  "keeps one stream per mounted live query, shows its newest value, and closes it before the client",
  { commands: Commands },
  ({ commands }) =>
    Effect.gen(function* liveCommands() {
      const queryClient = yield* makeQueryClient();
      const { emit, http, open, openWhenClosed } = makeFeed();
      const options = http.feed.watch.liveOptions({ retry: false });
      const observer = new QueryObserver(queryClient, options);
      let unmount: (() => void) | undefined;
      let streaming = false;
      let shown: number | undefined;
      const states: State[] = [];
      const expected: State[] = [];

      const run = {
        mount: () => {
          const wasMounted = unmount !== undefined;
          unmount ??= observer.subscribe(noop);
          streaming ||= !wasMounted;
        },
        unmount: () => {
          unmount?.();
          unmount = undefined;
          streaming = false;
        },
        refetch: () => {
          void queryClient.refetchQueries({ type: "active" });
          streaming = unmount !== undefined;
        },
        invalidate: () => {
          void queryClient.invalidateQueries();
          streaming = unmount !== undefined;
        },
        cancel: () => {
          void queryClient.cancelQueries();
          streaming = false;
        },
        emit: () => {
          const value = emit();
          shown = streaming ? value : shown;
        },
      };

      yield* Effect.promise(async () => {
        for (const command of commands) {
          run[command]();
          // oxlint-disable-next-line no-await-in-loop
          await passes(6);
          states.push({
            command,
            streams: open.size,
            data: queryClient.getQueryData(options.queryKey),
          });
          expected.push({
            command,
            streams: Number(streaming),
            data: shown,
          });
        }

        run.refetch();
        await http.dispose();
      });

      expect({ states, openWhenClosed }).toStrictEqual({
        states: expected,
        openWhenClosed: expected.some(({ streams }) => streams > 0) ? [0] : [],
      });
    }),
  { arbitrary: { runs: 50 } }
);
