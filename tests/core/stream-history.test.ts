import { describe, expect, it } from "@effect/vitest";
import { QueryObserver } from "@tanstack/query-core";
import * as Effect from "effect/Effect";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as HttpApiSchema from "effect/http-api/HttpApiSchema";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { createHttpApiQueryUtils } from "#effect-api-query";

import { makeWatchUtils } from "../fixtures/effect-rpc";
import { makeStubHttpClient } from "../fixtures/http-client";
import { makeQueryClient, waitForQueryState } from "../fixtures/query-cache";
import { recordPublications } from "../fixtures/stream-publications";

const api = HttpApi.make("histories").add(
  HttpApiGroup.make("events", { topLevel: true }).add(
    HttpApiEndpoint.get("watch", "/watch", {
      success: HttpApiSchema.StreamSse({ data: Schema.Int }),
    })
  )
);

const Size = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 8 }));
const History = Schema.Array(Schema.Int.check(Schema.isGreaterThan(0)));

it.effect.prop(
  "publishes and keeps at most maxChunks of the latest values in every refetch mode",
  {
    previous: Schema.UndefinedOr(History),
    values: History,
    maxChunks: Schema.Union([
      Size,
      Schema.Literals(["unbounded", Number.MAX_SAFE_INTEGER]),
    ]),
    refetchMode: Schema.Literals(["reset", "append", "replace"]),
    publicationBatchSize: Size,
  },
  ({ previous, values, maxChunks, refetchMode, publicationBatchSize }) =>
    Effect.gen(function* boundsHistories() {
      const queryClient = yield* makeQueryClient();
      const policy = { maxChunks, refetchMode, publicationBatchSize };
      const starts: unknown[] = [];

      const rpc = yield* makeWatchUtils(() => {
        starts.push(queryClient.getQueryData(rpc.watch.streamedKey(policy)));

        return Stream.fromIterable(values);
      }, ["histories"]);

      const http = createHttpApiQueryUtils(api, {
        client: yield* makeStubHttpClient(api, () => {
          starts.push(queryClient.getQueryData(http.watch.streamedKey(policy)));

          return new Response(
            values.map((value) => `data: ${value}\n\n`).join(""),
            { headers: { "content-type": "text/event-stream" } }
          );
        }),
      });

      const retained = refetchMode === "append" ? (previous ?? []) : [];
      const replaces = refetchMode === "replace" && previous !== undefined;

      const historyAfter = (count: number) => {
        const history = [...retained, ...values.slice(0, count)];

        return maxChunks === "unbounded" ? history : history.slice(-maxChunks);
      };

      const counts = values.flatMap((_, index) =>
        index % publicationBatchSize === 0 || index === values.length - 1
          ? [index + 1]
          : []
      );

      const result =
        values.length === 0 ? retained : historyAfter(values.length);

      const expected = {
        starts: [refetchMode === "reset" ? undefined : previous],
        publications: replaces ? [result] : counts.map(historyAfter),
        result,
        cached: result,
      };

      const rpcOptions = rpc.watch.streamedOptions(policy);
      const httpOptions = http.watch.streamedOptions(policy);

      const queries = [
        {
          queryKey: rpcOptions.queryKey,
          run: async () => await queryClient.query(rpcOptions),
        },
        {
          queryKey: httpOptions.queryKey,
          run: async () => await queryClient.query(httpOptions),
        },
      ];

      for (const { queryKey, run } of queries) {
        starts.length = 0;

        if (previous !== undefined) {
          queryClient.setQueryData(queryKey, previous);
        }

        const { publications, stop } = recordPublications(queryClient);

        const refetched = yield* Effect.promise(run);

        stop();

        expect({
          starts,
          publications,
          result: refetched,
          cached: queryClient.getQueryData(queryKey),
        }).toStrictEqual(expected);
      }
    }),
  { arbitrary: { runs: 50 } }
);

describe.each([
  { refetchMode: "append", data: [1, 2] },
  { refetchMode: "reset", data: [2] },
] as const)(
  "a streamed query in $refetchMode mode that reconnects",
  ({ refetchMode, data }) => {
    it.live("keeps the failure count until the first batch", () =>
      Effect.gen(function* recoverStreamedQuery() {
        const queryClient = yield* makeQueryClient();
        const attempts: (number | undefined)[] = [];

        const { watch } = yield* makeWatchUtils(() => {
          attempts.push(
            queryClient.getQueryState(options.queryKey)?.fetchFailureCount
          );

          return attempts.length === 1
            ? Stream.concat(Stream.make(1), Stream.die("connection dropped"))
            : Stream.concat(Stream.make(2), Stream.never);
        }, ["recovered"]);

        const options = watch.streamedOptions({
          maxChunks: 3,
          refetchMode,
          retry: 1,
          retryDelay: 0,
        });

        yield* Effect.acquireRelease(
          Effect.sync(() =>
            new QueryObserver(queryClient, options).subscribe(() => {})
          ),
          (stop) => Effect.sync(stop)
        );

        yield* waitForQueryState(
          queryClient,
          () =>
            queryClient.getQueryData<unknown[]>(options.queryKey)?.at(-1) === 2
        );
        expect(attempts).toStrictEqual([0, 1]);
        expect(queryClient.getQueryState(options.queryKey)).toMatchObject({
          data,
          fetchFailureCount: 0,
          fetchFailureReason: null,
          fetchStatus: "fetching",
        });
      })
    );
  }
);
