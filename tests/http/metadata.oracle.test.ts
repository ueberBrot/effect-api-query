import { oracleProperty } from "@tanstack/oracles";
import type { QueryKey } from "@tanstack/query-core";
import * as Effect from "effect/Effect";
import * as HttpStatus from "effect/http/HttpStatus";

import { configureUtils } from "#effect-api-query";

import {
  indirectHeaders,
  inheritedMetadata,
  makeDocumentRead,
} from "../fixtures/metadata";
import {
  corruptObservation,
  effectChecks,
} from "../fixtures/oracle-checkpoints";
import { makeQueryClient } from "../fixtures/query-cache";

const metadata = "metadata-fields";

const inputs = [
  "plain",
  "immutable",
  "shallow",
  "data",
  "headers",
  "status",
  "hidden",
  "class",
  "frozen-class",
  "getter",
  "hidden getter",
  "live-status",
  "header-prototype",
] as const;

const routes = ["fallback", "replace", "share"] as const;

const histories = routes.flatMap((route) =>
  inputs.map((input) => ({ route, input }))
);

type History = (typeof histories)[number];

const expectedMetadata = ({ route, input }: History) => {
  const app = {
    title: "intercepted",
    status: 202,
    etag: "saved",
    frozen: true,
    plain: true,
    owned: true,
    extra: false,
  };

  const wire = { ...app, title: "fetched", status: 200, etag: "server" };

  return {
    requests: route === "fallback" ? 0 : 1,
    returned: route === "share" ? wire : app,
    cached: app,
    sameBody: true,
    reused: input === "immutable",
    sameHeaders: ["immutable", "live-status", "frozen-class"].includes(input),
    reads: input === "live-status" ? 1 : 0,
    mutable: true,
    manual: true,
  };
};

const metadataInput = (input: History["input"]) => {
  const sourceHeaders = { etag: "saved" };

  const source = {
    data: { title: "intercepted" },
    status: HttpStatus.fromLiteral("Accepted"),
    headers: sourceHeaders,
  };

  let reads = 0;
  const locked = Object.freeze({ ...sourceHeaders });

  const make = () => {
    switch (input) {
      case "data":
      case "status":
      case "headers": {
        return Object.defineProperty({ ...source }, input, {
          enumerable: false,
        });
      }

      case "hidden": {
        const result = { ...source };

        for (const field of Object.keys(result)) {
          Object.defineProperty(result, field, { enumerable: false });
        }

        return Object.freeze(result);
      }

      case "class": {
        return inheritedMetadata(source);
      }

      case "frozen-class": {
        return Object.freeze(inheritedMetadata({ ...source, headers: locked }));
      }

      case "getter":
      case "hidden getter": {
        return { ...source, headers: indirectHeaders(sourceHeaders, input) };
      }

      case "shallow": {
        return Object.freeze({ ...source });
      }

      case "immutable": {
        return Object.freeze({
          ...source,
          headers: locked,
        });
      }

      case "live-status": {
        return Object.freeze({
          ...source,
          headers: locked,
          get status() {
            reads += 1;

            return source.status;
          },
        });
      }

      case "header-prototype": {
        class HeaderFields {
          readonly etag = sourceHeaders.etag;
        }

        return { ...source, headers: Object.freeze(new HeaderFields()) };
      }

      case "plain": {
        return source;
      }

      default: {
        throw new Error("Unknown metadata input");
      }
    }
  };

  const value = make();

  const change = () => {
    sourceHeaders.etag = "changed";
    Object.assign(source, { status: 205 });
  };

  return { source, value, change, reads: () => reads };
};

const observeMetadata = Effect.fnUntraced(function* observeMetadata({
  input,
  route,
}: History) {
  const { read, requests } = yield* makeDocumentRead();
  const queryClient = yield* makeQueryClient();
  const { source, value, change, reads } = metadataInput(input);

  const configured = configureUtils(read, {
    metadata: {
      interceptors: [
        async ({ next: execute }) => {
          if (route === "share") {
            return await execute();
          }

          if (route === "replace") {
            await execute();
          }

          return value;
        },
      ],
    },
  });

  const options = configured.metadataOptions(
    route === "share" ? { structuralSharing: () => value } : undefined
  );

  const result = yield* Effect.promise(
    async () => await queryClient.query(options)
  );

  const fetched = queryClient.getQueryData(options.queryKey);
  change();

  const inspect = (data: typeof result | undefined) => ({
    title: data?.data?.title,
    status: data?.status,
    etag: data?.headers?.["etag"],
    frozen: Object.isFrozen(data) && Object.isFrozen(data?.headers),
    plain:
      data?.headers !== undefined &&
      Object.getPrototypeOf(data.headers) === Object.prototype,
    owned: ["data", "status", "headers"].every(
      (field) => data !== undefined && Object.hasOwn(data, field)
    ),
    extra: data?.headers?.["extra"] !== undefined,
  });

  const manual = { ...source, data: { title: "manual" } };
  queryClient.setQueryData(options.queryKey, manual);

  return {
    requests: requests(),
    returned: inspect(result),
    cached: inspect(fetched),
    sameBody: fetched?.data === source.data,
    reused: fetched === value,
    sameHeaders: fetched?.headers === value.headers,
    reads: reads(),
    mutable: !Object.isFrozen(source.data) && !Object.isFrozen(source.headers),
    manual: !Object.isFrozen(manual) && !Object.isFrozen(manual.headers),
  };
});

oracleProperty({
  owns: [
    "src/core/metadata-query.ts#freezeMetadata",
    "src/core/container-sharing.ts#isEnumerableDataProperty",
    "src/core/metadata-query.ts#hasPlainSnapshotProperties",
    "src/core/metadata-query.ts#ownEnvelope",
    "src/core/metadata-query.ts#headersToCopy",
    "src/core/metadata-query.ts#markFetchedMetadata",
    "src/core/attempt.ts#queryAttempt",
  ],
  law: {
    statement:
      "An HTTP metadata fetch retains decoded data, status and a plain snapshot of the response headers. Freeze the returned and cached envelopes and headers. Read getters once and keep immutable snapshots by reference. Leave the application body and input objects alone. Custom sharing changes only the cache.",
    authority:
      "ADRs 0024 and 0067, the HTTP metadata view glossary entry and the structural sharing guide.",
    limits:
      "A buffered document read with a fallback, a replacement after a request or local structural sharing. Exercise hidden and inherited fields, getters, frozen inputs and mutations after capture.",
  },
  histories: { enumerated: histories, states: [...routes, ...inputs] },
  label: ({ input, route }) => [route, input].join("-"),
  reached: ({ input, route }) => [route, input],
  ...effectChecks(metadata, expectedMetadata, observeMetadata),
  calibrations: [
    corruptObservation(metadata, "fallback-status", {
      name: "lost the status",
      checkpoint: "returned",
      value: {
        ...expectedMetadata({ input: "status", route: "fallback" }).returned,
        status: undefined,
      },
    }),
    corruptObservation(metadata, "share-class", {
      name: "dropped the decoded object",
      checkpoint: "sameBody",
      value: false,
    }),
    corruptObservation(metadata, "replace-getter", {
      name: "retained a live header",
      checkpoint: "cached",
      value: {
        ...expectedMetadata({ input: "getter", route: "replace" }).cached,
        etag: "changed",
      },
    }),
  ],
});

const retained = "metadata-native-sharing";

const retainPrior = Effect.fnUntraced(function* retainPrior(keep: boolean) {
  const { read } = yield* makeDocumentRead();
  const client = yield* makeQueryClient();
  const key: QueryKey = read.metadataKey();
  client.setQueryData(key, null);

  const result = yield* Effect.promise(
    async () =>
      await client.query(
        read.metadataOptions({
          structuralSharing: (previous, incoming) =>
            keep ? previous : incoming,
        })
      )
  );

  return {
    returned: result.data.title,
    retained: client.getQueryData(key) === null,
    status: client.getQueryState(key)?.status,
  };
});

oracleProperty({
  owns: [
    "src/core/metadata-query.ts#freezeMetadata",
    "src/core/metadata-query.ts#markFetchedMetadata",
  ],
  law: {
    statement:
      "Native structural sharing decides whether to keep an existing cache value. A successful fetch returns the HTTP result even when sharing keeps the old value.",
    authority: "ADR 0067 and the QueryClient structuralSharing option.",
    limits:
      "An application has preloaded the untyped cache key with null. A metadata fetch can retain it or supply a fresh envelope.",
  },
  histories: { enumerated: [false, true], states: ["keep", "publish"] },
  label: (keep) => (keep ? "keep" : "publish"),
  reached: (keep) => [keep ? "keep" : "publish"],
  ...effectChecks(
    retained,
    (keep: boolean) => ({
      returned: "fetched",
      retained: keep,
      status: "success",
    }),
    retainPrior
  ),
  calibrations: [
    corruptObservation(retained, "keep", {
      name: "replaced the retained value",
      checkpoint: "retained",
      value: false,
    }),
  ],
});
