import { differs, oracleProperty, pass } from "@tanstack/oracles";
import * as Effect from "effect/Effect";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as Schema from "effect/Schema";

import { createHttpApiQueryUtils } from "#effect-api-query";

import { makeStubHttpClient } from "../fixtures/http-client";
import { makeQueryClient } from "../fixtures/query-cache";

const api = HttpApi.make("metadata").add(
  HttpApiGroup.make("items").add(
    HttpApiEndpoint.get("read", "/items", { success: Schema.String })
  )
);

const snapshot = () => ({
  status: 201,
  headers: { etag: "current" },
  data: "value",
});

oracleProperty({
  id: "metadata-sharing",
  owns: [
    "src/core/decoded-sharing.ts#markFetched",
    "src/core/decoded-sharing.ts#shareFetchedData",
  ],
  law: {
    statement:
      "For every fetched metadata result the cached envelope and headers stay frozen even after a sharing callback replaces them. Native writes keep the application's own mutability.",
    authority:
      "tests/http/structural-sharing.test.ts and GLOSSARY.md, HTTP metadata view",
    limits:
      "One buffered response or manual write using a callback returning a mutable envelope.",
  },
  histories: ["fetch", "write"],
  label: (kind) => kind,
  model: (kind) => [kind === "fetch", kind === "fetch", 201],
  driver: async (kind, observe) => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* cacheMetadata() {
          const client = yield* makeQueryClient();

          const http = yield* makeStubHttpClient(api, () =>
            Response.json("response")
          );

          const { read } = createHttpApiQueryUtils(api, { client: http }).items;

          const options = read.metadataOptions({ structuralSharing: snapshot });
          yield* Effect.promise(async () => {
            try {
              if (kind === "fetch") {
                await client.query(options);
              } else {
                client
                  .getQueryCache()
                  .build(client, options)
                  .setData(snapshot());
              }

              const data = client.getQueryData(options.queryKey);
              observe("metadata", [
                Object.isFrozen(data),
                Object.isFrozen(data?.headers),
                data?.status,
              ]);
            } catch (error) {
              observe("metadata", String(error));
            }
          });
        })
      )
    );
  },
  check: (_, trace, expected) =>
    differs("metadata", "metadata-sharing", trace, [
      { checkpoint: "metadata", value: expected },
    ]) ?? pass,
  calibrations: [
    {
      name: "mutable fetch",
      law: "metadata-sharing",
      history: { enumerated: 0 },
      corrupt: () => [{ checkpoint: "metadata", value: [false, false, 201] }],
    },
  ],
});
