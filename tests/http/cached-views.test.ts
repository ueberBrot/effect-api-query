import { it } from "@effect/vitest";
import { QueryClient } from "@tanstack/query-core";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiClient from "effect/http-api/HttpApiClient";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as HttpApiSchema from "effect/http-api/HttpApiSchema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpStatus from "effect/http/HttpStatus";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";
import { describe, expect } from "vite-plus/test";

import {
  configureUtils,
  createHttpApiQueryUtils,
  getExecutionCause,
} from "#effect-api-query";

import { captureFailure } from "../fixtures/async.ts";
import { makeStubHttpClient } from "../fixtures/http-client";
import { makeQueryClient } from "../fixtures/query-cache.ts";
import { recordPublications } from "../fixtures/stream-publications";

const UndefinedValue = Schema.Null.pipe(
  Schema.decodeTo(
    Schema.Void,
    SchemaTransformation.transform({ decode: () => {}, encode: () => null })
  )
);

const api = HttpApi.make("cached-views").add(
  HttpApiGroup.make("items").add(
    HttpApiEndpoint.get("watch", "/watch", {
      success: HttpApiSchema.StreamSse({
        data: Schema.Union([Schema.Int, UndefinedValue]),
      }),
    }),
    HttpApiEndpoint.get("wrapped", "/wrapped", {
      success: HttpApiSchema.WithHeaders(
        HttpApiSchema.StreamSse({ data: Schema.Int }),
        {
          "x-version": Schema.FiniteFromString,
        }
      ),
    }),
    HttpApiEndpoint.get("read", "/read", {
      success: HttpApiSchema.WithHeaders(Schema.String, {
        etag: Schema.String,
      }).pipe(HttpApiSchema.status("NonAuthoritativeInformation")),
    })
  )
);

const sse = (body: string, headers = {}) =>
  new Response(body, {
    headers: { "content-type": "text/event-stream", ...headers },
  });

it.effect(
  "caches decoded SSE views and preserves declared header wrappers",
  () =>
    Effect.gen(function* cacheDecodedSseViews() {
      const client = yield* makeStubHttpClient(api, () =>
        sse("data: 1\n\ndata: null\n\n", { "x-version": "4" })
      );

      const http = createHttpApiQueryUtils(api, {
        client,
        keyPrefix: ["views"],
      });

      const queryClient = yield* makeQueryClient({
        defaultOptions: { queries: { retry: false } },
      });

      expect(
        yield* Effect.promise(
          async () =>
            await queryClient.query(
              http.items.watch.streamedOptions({ maxChunks: "unbounded" })
            )
        )
      ).toStrictEqual([1, undefined]);
      expect(
        yield* Effect.promise(
          async () => await queryClient.query(http.items.watch.liveOptions())
        )
      ).toBeNull();

      const wrapped = yield* makeStubHttpClient(api, () =>
        sse("data: 3\n\ndata: 7\n\n", { "x-version": "4" })
      );

      const wrappedHttp = createHttpApiQueryUtils(api, {
        client: wrapped,
        keyPrefix: ["wrapped"],
      });

      expect(
        yield* Effect.promise(
          async () =>
            await queryClient.query(
              wrappedHttp.items.wrapped.streamedOptions({
                maxChunks: "unbounded",
              })
            )
        )
      ).toStrictEqual([
        HttpApiSchema.withHeaders({ body: 3, headers: { "x-version": 4 } }),
        HttpApiSchema.withHeaders({ body: 7, headers: { "x-version": 4 } }),
      ]);
      expect(
        yield* Effect.promise(
          async () =>
            await queryClient.query(wrappedHttp.items.wrapped.liveOptions())
        )
      ).toStrictEqual(
        HttpApiSchema.withHeaders({ body: 7, headers: { "x-version": 4 } })
      );
    })
);

it.effect(
  "reports invalid HTTP stream configuration with endpoint identity",
  () =>
    Effect.gen(function* reportInvalidStreamConfiguration() {
      const client = yield* makeStubHttpClient(api, () => sse("data: 1\n\n"));

      const http = createHttpApiQueryUtils(api, {
        client,
        keyPrefix: ["invalid-stream-config"],
      });

      const identity = {
        _tag: "EffectHttpApiQueryConfigError",
        apiId: "cached-views",
        groupId: "items",
        endpoint: "watch",
        method: "GET",
      };

      expect(() =>
        http.items.watch.liveOptions({ sseOptions: { maxEventSize: 0 } })
      ).toThrow(
        expect.objectContaining({
          ...identity,
          code: "InvalidMaxEventSize",
          message: "sseOptions.maxEventSize must be a positive safe integer",
        })
      );
      expect(() =>
        http.items.watch.liveKey({
          // @ts-expect-error runtime rejection for a non-boolean decoder flag
          sseOptions: { dispatchEmptyNamedEvents: "yes" },
        })
      ).toThrow(
        expect.objectContaining({
          ...identity,
          code: "InvalidSseOptions",
          message: "sseOptions.dispatchEmptyNamedEvents must be a boolean",
        })
      );
      expect(() =>
        http.items.watch.streamedOptions({
          maxChunks: 0,
          sseOptions: { maxEventSize: 0 },
        })
      ).toThrow(expect.objectContaining({ code: "InvalidMaxChunks" }));
      expect(() =>
        http.items.read.queryOptions({
          // @ts-expect-error runtime rejection for a local query hash
          queryHash: "local",
        })
      ).toThrow(
        expect.objectContaining({
          _tag: "EffectHttpApiQueryConfigError",
          apiId: "cached-views",
          groupId: "items",
          endpoint: "read",
          method: "GET",
          code: "UnsupportedQueryHash",
          message: "queryHash must be configured through QueryClient defaults",
        })
      );
    })
);

it.effect("dispatches empty named SSE events only when requested", () =>
  Effect.gen(function* dispatchesEmptyNamedEvents() {
    const eventApi = HttpApi.make("empty-named-events").add(
      HttpApiGroup.make("events").add(
        HttpApiEndpoint.get("watch", "/watch", {
          success: HttpApiSchema.StreamSse({
            events: Schema.Struct({
              event: Schema.Literal("complete"),
              data: Schema.String,
            }),
          }),
        })
      )
    );

    const client = yield* makeStubHttpClient(eventApi, () =>
      sse("event: complete\n\n")
    );

    const http = createHttpApiQueryUtils(eventApi, {
      client,
      keyPrefix: ["empty-named-events"],
    });

    const leaf = http.events.watch;
    const defaultKey = leaf.streamedKey({ maxChunks: "unbounded" });

    const enabledKey = leaf.streamedKey({
      maxChunks: "unbounded",
      sseOptions: { dispatchEmptyNamedEvents: true },
    });

    expect(defaultKey).toStrictEqual(
      leaf.streamedKey({
        maxChunks: "unbounded",
        sseOptions: { dispatchEmptyNamedEvents: false },
      })
    );
    expect(enabledKey).not.toStrictEqual(defaultKey);
    expect(leaf.liveKey()).toStrictEqual(
      leaf.liveKey({ sseOptions: { dispatchEmptyNamedEvents: false } })
    );
    expect(
      leaf.liveKey({ sseOptions: { dispatchEmptyNamedEvents: true } })
    ).not.toStrictEqual(leaf.liveKey());

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    try {
      expect(
        yield* Effect.promise(
          async () =>
            await queryClient.query(
              leaf.streamedOptions({ maxChunks: "unbounded" })
            )
        )
      ).toStrictEqual([]);
      expect(
        yield* Effect.promise(
          async () =>
            await queryClient.query(
              leaf.streamedOptions({
                maxChunks: "unbounded",
                sseOptions: { dispatchEmptyNamedEvents: true },
              })
            )
        )
      ).toMatchObject([{ event: "complete", data: "" }]);
      expect(
        yield* Effect.promise(
          async () =>
            await queryClient.query(
              leaf.liveOptions({
                sseOptions: { dispatchEmptyNamedEvents: true },
              })
            )
        )
      ).toMatchObject({ event: "complete", data: "" });
    } finally {
      queryClient.clear();
    }

    for (const order of ["root-first", "leaf-first"] as const) {
      const root = { streamed: { maxChunks: 2 } };

      const specific = {
        paths: {
          "events.watch": { streamed: { maxChunks: 1 } },
        },
      };

      const configured =
        order === "root-first"
          ? configureUtils(configureUtils(http, root), specific)
          : configureUtils(configureUtils(http, specific), root);

      const options = configured.events.watch.streamedOptions({
        sseOptions: { dispatchEmptyNamedEvents: true },
      });

      expect(
        configured.events.watch.streamedKey({
          sseOptions: { dispatchEmptyNamedEvents: true },
        })
      ).toStrictEqual(options.queryKey);
      expect(options.queryKey).toStrictEqual(
        leaf.streamedKey({
          maxChunks: 1,
          sseOptions: { dispatchEmptyNamedEvents: true },
        })
      );
    }
  })
);

it.effect(
  "preserves cached HTTP history when another decoder policy fails",
  () =>
    Effect.gen(function* preserveHistoryAfterDecoderFailure() {
      const client = yield* makeStubHttpClient(api, () =>
        sse("data: 1\n\ndata: null\n\n", { "x-version": "4" })
      );

      const http = createHttpApiQueryUtils(api, {
        client,
        keyPrefix: ["views"],
      });

      const queryClient = yield* makeQueryClient({
        defaultOptions: { queries: { retry: false } },
      });

      yield* Effect.promise(
        async () =>
          await queryClient.query(
            http.items.watch.streamedOptions({ maxChunks: "unbounded" })
          )
      );

      const decoderClient = yield* makeStubHttpClient(
        api,
        () =>
          new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(new TextEncoder().encode("data: 12345"));
                controller.enqueue(new TextEncoder().encode("\n\n"));
                controller.close();
              },
            }),
            { headers: { "content-type": "text/event-stream" } }
          )
      );

      const decoderHttp = createHttpApiQueryUtils(api, {
        client: decoderClient,
        keyPrefix: ["views"],
      });

      const failed = yield* Effect.promise(
        async () =>
          await captureFailure(
            queryClient.query(
              decoderHttp.items.watch.streamedOptions({
                maxChunks: "unbounded",
                sseOptions: { maxEventSize: 3 },
              })
            )
          )
      );

      expect(failed).toMatchObject({
        _tag: "EffectHttpApiQueryError",
        operation: "streamed",
        endpoint: "watch",
      });

      expect(getExecutionCause(failed)?.reasons[0]).toMatchObject({
        _tag: "Fail",
        error: { _tag: "SseError" },
      });
      expect(
        queryClient.getQueryData(
          http.items.watch.streamedKey({ maxChunks: "unbounded" })
        )
      ).toStrictEqual([1, undefined]);
    })
);

it.effect(
  "preserves the complete Cause when opening an HTTP stream fails",
  () =>
    Effect.gen(function* preserveAcquisitionCause() {
      const defect = new Error("transport defect");
      const cause = Cause.combine(Cause.interrupt(123), Cause.die(defect));

      const client = yield* HttpApiClient.makeWith(api, {
        baseUrl: "https://example.test",
        httpClient: HttpClient.make(() => Effect.failCause(cause)),
      });

      const http = createHttpApiQueryUtils(api, { client });

      const queryClient = yield* makeQueryClient({
        defaultOptions: { queries: { retry: false } },
      });

      const errors = yield* Effect.promise(
        async () =>
          await Promise.all([
            captureFailure(queryClient.query(http.items.watch.liveOptions())),
            captureFailure(
              queryClient.query(
                http.items.watch.streamedOptions({ maxChunks: "unbounded" })
              )
            ),
          ])
      );

      const reasons = [
        { _tag: "Interrupt", fiberId: 123 },
        { _tag: "Die", defect },
      ];

      expect(
        errors.map((error) => getExecutionCause(error)?.reasons)
      ).toMatchObject([reasons, reasons]);
    })
);

describe.each(
  (["live", "streamed"] as const).flatMap((view) => [
    { view, body: 'data: "bad"\n\n', tag: "SchemaError", published: false },
    {
      view,
      body: "id: v3\ndata: 1\n\nretry: 25\n\n",
      tag: "Retry",
      published: true,
    },
  ])
)(
  "preserves HTTP $view failure $tag and prior publication",
  ({ view, body, tag, published }) => {
    it.effect("preserves the failure and previously published data", () =>
      Effect.gen(function* preserveFailureAndPriorPublication() {
        const client = yield* makeStubHttpClient(api, () => sse(body));

        const http = createHttpApiQueryUtils(api, {
          client,
          keyPrefix: ["decode", view],
        });

        const queryClient = yield* makeQueryClient({
          defaultOptions: { queries: { retry: false } },
        });

        const error = yield* Effect.promise(
          async () =>
            await captureFailure(
              view === "live"
                ? queryClient.query(http.items.watch.liveOptions())
                : queryClient.query(
                    http.items.watch.streamedOptions({ maxChunks: "unbounded" })
                  )
            )
        );

        expect(getExecutionCause(error)?.reasons[0]).toMatchObject({
          _tag: "Fail",
          error: { _tag: tag },
        });
        const publishedData = view === "live" ? 1 : [1];
        expect(
          queryClient.getQueryData(
            view === "live"
              ? http.items.watch.liveKey()
              : http.items.watch.streamedKey({ maxChunks: "unbounded" })
          )
        ).toStrictEqual(published ? publishedData : undefined);
      })
    );
  }
);

it.effect(
  "captures immutable HTTP metadata separately from decoded data and preserves native sharing",
  () =>
    Effect.gen(function* captureImmutableMetadataWithNativeSharing() {
      let revision = 1;

      const client = yield* makeStubHttpClient(api, () =>
        Response.json("document", {
          status: HttpStatus.fromLiteral("NonAuthoritativeInformation"),
          headers: {
            "content-type": "application/json",
            etag: `"revision-${revision}"`,
          },
        })
      );

      const http = createHttpApiQueryUtils(api, {
        client,
        keyPrefix: ["metadata"],
      });

      const queryClient = yield* makeQueryClient();
      const options = http.items.read.metadataOptions();

      const first = yield* Effect.promise(
        async () => await queryClient.query(options)
      );

      expect({
        view: first,
        frozen: Object.isFrozen(first),
        headersFrozen: Object.isFrozen(first.headers),
      }).toMatchObject({
        view: {
          data: { body: "document", headers: { etag: '"revision-1"' } },
          status: HttpStatus.fromLiteral("NonAuthoritativeInformation"),
          headers: { etag: '"revision-1"' },
        },
        frozen: true,
        headersFrozen: true,
      });
      expect(
        yield* Effect.promise(
          async () => await queryClient.query(http.items.read.queryOptions())
        )
      ).toStrictEqual(first.data);
      expect(
        queryClient.getQueryCache().findAll({ queryKey: http.items.read.key() })
      ).toHaveLength(2);
      revision = 2;

      const second = yield* Effect.promise(
        async () => await queryClient.query(options)
      );

      expect({
        first: first.headers["etag"],
        second: second.headers["etag"],
      }).toStrictEqual({ first: '"revision-1"', second: '"revision-2"' });
      const cached = queryClient.getQueryData(options.queryKey);
      yield* Effect.promise(async () => await queryClient.query(options));
      expect(queryClient.getQueryData(options.queryKey)).toBe(cached);
    })
);

it.effect(
  "coalesces configured SSE snapshots with decoder and local policy identity",
  () =>
    Effect.gen(function* configuredSseCoalescing() {
      const eventApi = HttpApi.make("coalesced-sse").add(
        HttpApiGroup.make("events").add(
          HttpApiEndpoint.get("watch", "/watch", {
            success: HttpApiSchema.StreamSse({
              events: Schema.Struct({
                event: Schema.Literal("state"),
                data: Schema.String,
              }),
            }),
          })
        )
      );

      const client = yield* makeStubHttpClient(eventApi, () =>
        sse(
          "event: state\n\nevent: state\ndata: one\n\nevent: state\ndata: two\n\n"
        )
      );

      const http = createHttpApiQueryUtils(eventApi, {
        client,
        keyPrefix: ["coalesced"],
      });

      const leaf = http.events.watch;

      const policy = {
        coalesceMs: 1000,
        sseOptions: { maxEventSize: 128, dispatchEmptyNamedEvents: true },
      };

      const configured = configureUtils(leaf, {
        live: { coalesceMs: 1000 },
      });

      const queryClient = new QueryClient();

      const { publications, stop } = recordPublications(queryClient);

      try {
        const options = configured.liveOptions({
          sseOptions: policy.sseOptions,
        });

        const result = yield* Effect.promise(
          async () => await queryClient.query(options)
        );

        expect({
          key: options.queryKey,
          configuredKey: configured.liveKey({ sseOptions: policy.sseOptions }),
          result,
          publications,
          cached: queryClient.getQueryData(
            configured.liveKey({ sseOptions: policy.sseOptions })
          ),
        }).toStrictEqual({
          key: leaf.liveKey(policy),
          configuredKey: leaf.liveKey(policy),
          result: { event: "state", data: "two" },
          publications: [
            { event: "state", data: "" },
            { event: "state", data: "two" },
          ],
          cached: { event: "state", data: "two" },
        });
        expect(options.queryKey).not.toStrictEqual(
          leaf.liveKey({ coalesceMs: 1000 })
        );
        publications.length = 0;

        const override = {
          coalesceMs: undefined,
          sseOptions: { maxEventSize: 64, dispatchEmptyNamedEvents: false },
        };

        const local = configured.liveOptions(override);

        const localResult = yield* Effect.promise(
          async () => await queryClient.query(local)
        );

        expect({
          key: local.queryKey,
          configuredKey: configured.liveKey(override),
          result: localResult,
          publications,
          original: queryClient.getQueryData(options.queryKey),
        }).toStrictEqual({
          key: leaf.liveKey(override),
          configuredKey: leaf.liveKey(override),
          result: { event: "state", data: "two" },
          publications: [
            { event: "state", data: "one" },
            { event: "state", data: "two" },
          ],
          original: { event: "state", data: "two" },
        });
        expect(local.queryKey).not.toStrictEqual(options.queryKey);
      } finally {
        stop();
        queryClient.clear();
      }
    })
);
