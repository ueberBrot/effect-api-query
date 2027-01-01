import * as Effect from "effect/Effect";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as Schema from "effect/Schema";

import { createHttpApiQueryUtils } from "#effect-api-query";

import { makeStubHttpClient } from "./http-client";

const Document = Schema.Struct({ title: Schema.String });

export const documentsApi = HttpApi.make("metadata-options").add(
  HttpApiGroup.make("documents").add(
    HttpApiEndpoint.get("read", "/document", {
      success: Document,
    })
  )
);

export const makeDocumentRead = Effect.fnUntraced(function* makeDocumentRead() {
  let requests = 0;

  const client = yield* makeStubHttpClient(documentsApi, () => {
    requests += 1;

    return Response.json({ title: "fetched" }, { headers: { etag: "server" } });
  });

  const { documents } = createHttpApiQueryUtils(documentsApi, {
    client,
    keyPrefix: ["intercepted-metadata"],
  });

  return { read: documents.read, requests: () => requests };
});

export const inheritedMetadata = (envelope: {
  data: typeof Document.Type;
  status: number;
  headers: { etag: string };
}) => {
  class MetadataFallback {
    readonly #envelope = envelope;
    get data() {
      return this.#envelope.data;
    }
    get status() {
      return this.#envelope.status;
    }
    get headers() {
      return this.#envelope.headers;
    }
  }

  return new MetadataFallback();
};

export const indirectHeaders = (
  source: { etag: string },
  kind: "getter" | "hidden getter"
) =>
  kind === "getter"
    ? Object.freeze({
        get etag() {
          return source.etag;
        },
      })
    : Object.freeze(
        Object.defineProperty({ ...source }, "extra", {
          get: () => source.etag,
        })
      );
