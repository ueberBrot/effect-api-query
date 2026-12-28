import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as HttpApiSchema from "effect/http-api/HttpApiSchema";
import * as HttpStatus from "effect/http/HttpStatus";
import * as Schema from "effect/Schema";
import { describe, expect } from "vite-plus/test";

import { createHttpApiQueryUtils } from "#effect-api-query";
import {
  createHydrationRegistry,
  queryViewCodec,
} from "#effect-api-query/advanced";

import { makeStubHttpClient } from "../fixtures/http-client";
import { roundTripJson } from "../fixtures/hydration";
import { makeQueryClient } from "../fixtures/query-cache";
import { Profile } from "../types/docs-hydration-rich.ts";
import {
  ArchivedProfile,
  BufferedProfile,
  HistoryElement,
  ProfileMetadata,
  WrappedElement,
} from "../types/docs-hydration-views.ts";

const headers = { "x-version": Schema.FiniteFromString };

const api = HttpApi.make("hydration").add(
  HttpApiGroup.make("profiles").add(
    HttpApiEndpoint.get("read", "/read", {
      success: [
        HttpApiSchema.WithHeaders(Profile, headers),
        HttpApiSchema.WithHeaders(ArchivedProfile, headers).pipe(
          HttpApiSchema.status("NonAuthoritativeInformation")
        ),
      ],
    }),
    HttpApiEndpoint.get("watch", "/watch", {
      success: HttpApiSchema.WithHeaders(
        HttpApiSchema.StreamSse({ data: HistoryElement }),
        headers
      ),
    })
  )
);

const profile = new Profile({
  name: "Ada",
  credits: 9_007_199_254_740_993n,
  avatar: new Uint8Array([0, 1, 255]),
});

const archived = new ArchivedProfile({
  archived: true,
  name: "Grace",
  credits: 42n,
});

const events = [profile, undefined].map(
  (element) =>
    `data: ${JSON.stringify(Schema.encodeSync(HistoryElement)(element))}\n\n`
);

const wrap = <Body>(body: Body) =>
  HttpApiSchema.withHeaders({ body, headers: { "x-version": 4 } });

describe.each([
  { status: "OK", body: profile, wire: Schema.encodeSync(Profile)(profile) },
  {
    status: "NonAuthoritativeInformation",
    body: archived,
    wire: Schema.encodeSync(ArchivedProfile)(archived),
  },
] as const)("hydrates wrapped HTTP views of a $status response", (response) => {
  it.effect("restores every view with the documented codecs", () =>
    Effect.gen(function* hydrateWrappedHttpViews() {
      const client = yield* makeStubHttpClient(api, ({ url }) =>
        url.endsWith("/watch")
          ? new Response(events.join(""), {
              headers: {
                "content-type": "text/event-stream",
                "x-version": "4",
              },
            })
          : Response.json(response.wire, {
              status: HttpStatus.fromLiteral(response.status),
              headers: { "x-version": "4" },
            })
      );

      const { read, watch } = createHttpApiQueryUtils(api, { client }).profiles;
      const history = watch.streamedOptions({ maxChunks: "unbounded" });
      const server = yield* makeQueryClient();
      const browser = yield* makeQueryClient();

      yield* Effect.promise(async () => {
        await server.query(read.queryOptions());
        await server.query(read.metadataOptions());
        await server.query(watch.liveOptions());
        await server.query(history);
      });
      yield* roundTripJson(
        createHydrationRegistry([
          queryViewCodec(read, "query", BufferedProfile),
          queryViewCodec(read, "metadata", ProfileMetadata),
          queryViewCodec(watch, "live", WrappedElement),
          queryViewCodec(watch, "streamed", Schema.Array(WrappedElement)),
        ]),
        server,
        browser
      );

      expect({
        buffered: browser.getQueryData(read.queryKey()),
        metadata: browser.getQueryData(read.metadataKey()),
        live: browser.getQueryData(watch.liveKey()),
        history: browser.getQueryData(history.queryKey),
      }).toStrictEqual({
        buffered: wrap(response.body),
        metadata: {
          data: wrap(response.body),
          status: HttpStatus.fromLiteral(response.status),
          headers: { "content-type": "application/json", "x-version": "4" },
        },
        live: wrap(undefined),
        history: [wrap(profile), wrap(undefined)],
      });
    })
  );
});
