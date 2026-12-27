import { QueryClient, QueryObserver, skipToken } from "@tanstack/query-core";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import {
  configureUtils,
  createHttpApiQueryUtils,
  EffectHttpApiQueryEmptyStreamError,
} from "@ueberbrot/effect-api-query";
import type {
  CreateHttpApiQueryUtilsOptions,
  EffectHttpApiQueryConfigError,
  EffectHttpApiQueryError,
  InferQueryError,
  RunPromiseExit,
  RuntimeInput,
} from "@ueberbrot/effect-api-query";
import { Context, Effect, Schema, SchemaTransformation } from "effect";
import type { Stream } from "effect";
import type { Sse } from "effect/encoding";
import type { HttpClientError } from "effect/http";
import {
  HttpApi,
  HttpApiEndpoint,
  HttpApiGroup,
  HttpApiSchema,
} from "effect/http-api";
import type { HttpApiClient } from "effect/http-api";

type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
    ? true
    : false;
type Assert<T extends true> = T;

class Scale extends Context.Service<Scale, { readonly factor: number }>()(
  "HttpStream/Scale"
) {}
const Scaled = Schema.Finite.pipe(
  Schema.decodeTo(
    Schema.Finite,
    SchemaTransformation.transformEffect({
      decode: (value) => Scale.pipe(Effect.map(({ factor }) => value * factor)),
      encode: Effect.succeed,
    })
  )
);
const Expired = Schema.TaggedStruct("Expired", { reason: Schema.String });
const Plain = HttpApiEndpoint.get("plain", "/plain/:id", {
  params: { id: Schema.FiniteFromString },
  success: HttpApiSchema.StreamSse({ data: Scaled, error: Expired }),
});
const Wrapped = HttpApiEndpoint.get("wrapped", "/wrapped", {
  success: HttpApiSchema.WithHeaders(
    HttpApiSchema.StreamSse({ data: Schema.Finite }),
    {
      "x-version": Schema.FiniteFromString,
    }
  ),
});
const Mixed = HttpApiEndpoint.get("mixed", "/mixed", {
  success: [
    HttpApiSchema.StreamSse({ data: Schema.Finite }),
    Schema.String.pipe(HttpApiSchema.status("Created")),
  ],
});
const Bytes = HttpApiEndpoint.get("bytes", "/bytes", {
  success: HttpApiSchema.StreamUint8Array(),
});
const WrappedBytes = HttpApiEndpoint.get("wrappedBytes", "/wrapped-bytes", {
  success: HttpApiSchema.WithHeaders(HttpApiSchema.StreamUint8Array(), {
    etag: Schema.String,
  }),
});
const Ndjson = HttpApiEndpoint.get("ndjson", "/ndjson", {
  success: HttpApiSchema.StreamNdjson({ schema: Schema.String }),
});
const WrappedNdjson = HttpApiEndpoint.get("wrappedNdjson", "/wrapped-ndjson", {
  success: HttpApiSchema.WithHeaders(
    HttpApiSchema.StreamNdjson({ schema: Schema.String }),
    { etag: Schema.String }
  ),
});
const MixedNdjson = HttpApiEndpoint.get("mixedNdjson", "/mixed-ndjson", {
  success: [
    Schema.String,
    HttpApiSchema.StreamNdjson({ schema: Schema.String }),
  ],
});
const Upgrade = HttpApiEndpoint.get("upgrade", "/upgrade", {
  success: HttpApiSchema.Upgrade({ protocol: "tcp" }),
});
const UploadBytes = HttpApiEndpoint.post("uploadBytes", "/upload-bytes", {
  payload: HttpApiSchema.StreamUint8Array(),
  success: Schema.String,
});
const UploadNdjson = HttpApiEndpoint.post("uploadNdjson", "/upload-ndjson", {
  payload: HttpApiSchema.StreamNdjson({ schema: Schema.String }),
  success: Schema.String,
});
const MixedUpload = HttpApiEndpoint.post("mixedUpload", "/mixed-upload", {
  payload: [
    Schema.Struct({ name: Schema.String }),
    HttpApiSchema.StreamNdjson({ schema: Schema.String }),
  ],
  success: Schema.String,
});
const MultipartUpload = HttpApiEndpoint.post(
  "multipartUpload",
  "/multipart-upload",
  {
    payload: [
      Schema.Struct({ file: Schema.String }).pipe(HttpApiSchema.asMultipart()),
      HttpApiSchema.StreamNdjson({ schema: Schema.String }),
    ],
  }
);
const Duplex = HttpApiEndpoint.post("duplex", "/duplex", {
  payload: HttpApiSchema.StreamUint8Array(),
  success: HttpApiSchema.StreamSse({ data: Schema.String }),
});
const Multipart = HttpApiEndpoint.post("multipart", "/multipart", {
  payload: Schema.Struct({ name: Schema.String }).pipe(
    HttpApiSchema.asMultipart()
  ),
  success: HttpApiSchema.StreamSse({ data: Schema.Finite }),
});
const Events = HttpApiEndpoint.get("events", "/events", {
  success: HttpApiSchema.StreamSse({
    events: Schema.Struct({
      id: Schema.String,
      event: Schema.Literal("changed"),
      data: Schema.String,
    }),
  }),
});
const api = HttpApi.make("stream-contract").add(
  HttpApiGroup.make("views").add(
    Plain,
    Wrapped,
    Mixed,
    Bytes,
    WrappedBytes,
    Ndjson,
    WrappedNdjson,
    MixedNdjson,
    Upgrade,
    UploadBytes,
    UploadNdjson,
    MixedUpload,
    MultipartUpload,
    Duplex,
    Multipart
  ),
  HttpApiGroup.make("system", { topLevel: true }).add(Events),
  HttpApiGroup.make("omitted").add(Bytes, UploadBytes, UploadNdjson, Upgrade)
);
declare const client: HttpApiClient.ForApi<
  typeof api,
  "client-error",
  "client-service"
>;
declare const runPromiseExit: RunPromiseExit<Scale | "client-service">;
const utils = createHttpApiQueryUtils(api, {
  client,
  keyPrefix: ["consumer"],
  runtime: runPromiseExit,
});
true satisfies Assert<
  Equal<
    Extract<keyof typeof utils, string>,
    "key" | "queryFilter" | "views" | "events"
  >
>;
true satisfies Assert<
  Equal<
    Extract<keyof typeof utils.views, string>,
    "key" | "queryFilter" | "plain" | "wrapped" | "ndjson" | "wrappedNdjson"
  >
>;
true satisfies Assert<
  Equal<
    keyof typeof utils.views.plain,
    | "key"
    | "queryFilter"
    | "streamedKey"
    | "streamedOptions"
    | "liveKey"
    | "liveOptions"
    | "toStream"
  >
>;
const queryClient = new QueryClient();
const input = { params: { id: 1 } };
utils.views.plain.queryFilter({ view: "streamed", input, maxChunks: 3 });
// @ts-expect-error A stream policy needs retention on an unconfigured leaf.
utils.views.plain.queryFilter({ view: "streamed", refetchMode: "append" });
configureUtils(utils.views.plain, {
  streamed: { maxChunks: 3 },
}).queryFilter({ view: "streamed", sseOptions: { maxEventSize: 1024 } });
const options = utils.views.plain.streamedOptions({
  input,
  maxChunks: 3,
  refetchMode: "append",
  sseOptions: { maxEventSize: 1024 },
  select: (values) => values.length,
  staleTime: Infinity,
});
const data = queryClient.getQueryData(options.queryKey);
true satisfies Assert<Equal<typeof data, readonly number[] | undefined>>;
const state = queryClient.getQueryState(options.queryKey);
type Error =
  | EffectHttpApiQueryConfigError
  | EffectHttpApiQueryError<
      | "client-error"
      | typeof Expired.Type
      | HttpClientError.HttpClientError
      | Schema.SchemaError
      | Sse.Retry
      | Sse.SseError
    >;
true satisfies Assert<Equal<NonNullable<typeof state>["error"], Error | null>>;
const observer = new QueryObserver(queryClient, options);
true satisfies Assert<
  Equal<
    ReturnType<typeof observer.getCurrentResult>["data"],
    number | undefined
  >
>;
const key = utils.views.plain.streamedKey({
  input,
  maxChunks: 3,
  sseOptions: { maxEventSize: 1024 },
});
true satisfies Assert<Equal<(typeof key)["length"], 9>>;
const inputlessHistoryKey = utils.views.wrapped.streamedKey({ maxChunks: 10 });
true satisfies Assert<Equal<(typeof inputlessHistoryKey)["length"], 8>>;
queryClient.setQueryData(key, [1, 2]);
const skipped = utils.views.plain.streamedOptions({
  input: skipToken,
  sseOptions: { maxEventSize: 1024 },
  maxChunks: 2,
});
skipped.queryFn satisfies typeof skipToken;
const conditional = utils.views.plain.streamedOptions({
  maxChunks: "unbounded",
  input: Math.random() > 0.5 ? input : skipToken,
});
new QueryObserver(queryClient, conditional);
const initial = utils.views.plain.streamedOptions({
  maxChunks: "unbounded",
  input,
  initialData: [1],
  select: (values) => values.length,
});
const wrapped = queryClient.getQueryData(
  utils.views.wrapped.streamedKey({
    maxChunks: "unbounded",
    refetchMode: "replace",
  })
);
true satisfies Assert<
  Equal<
    typeof wrapped,
    | readonly HttpApiSchema.withHeaders<
        number,
        { readonly "x-version": number }
      >[]
    | undefined
  >
>;
const events = queryClient.getQueryData(
  utils.events.streamedKey({ maxChunks: "unbounded" })
);
true satisfies Assert<
  Equal<
    typeof events,
    | readonly {
        readonly id: string;
        readonly event: "changed";
        readonly data: string;
      }[]
    | undefined
  >
>;
const captured = { params: { id: 1 }, sseOptions: { maxEventSize: 1024 } };
// @ts-expect-error Decoder controls remain separate from request input.
utils.views.plain.streamedKey({ input: captured, maxChunks: "unbounded" });
utils.views.plain.streamedOptions({
  maxChunks: "unbounded",
  // @ts-expect-error The adapter owns response mode.
  input: { ...input, responseMode: "response-only" },
});
// @ts-expect-error SSE endpoints expose accumulated query builders.
utils.views.plain.queryOptions({ input });
// @ts-expect-error SSE endpoints expose accumulated query builders.
utils.views.plain.mutationOptions();
const skippedInputlessStream = {
  maxChunks: "unbounded" as const,
  input: skipToken,
};
// @ts-expect-error Inputless endpoints do not accept skipToken.
utils.views.wrapped.streamedOptions(skippedInputlessStream);
const hashedStream = {
  maxChunks: "unbounded" as const,
  input,
  queryHash: "shared",
};
// @ts-expect-error Caller hashes belong in QueryClient defaults.
utils.views.plain.streamedOptions(hashedStream);
// @ts-expect-error The acquisition decoding services require a runner.
createHttpApiQueryUtils(api, { client, keyPrefix: ["missing"] });
const custom = createHttpApiQueryUtils(api, {
  client,
  keyPrefix: ["custom"],
  runtime: runPromiseExit,
  keyEncoders: { views: { plain: (request) => request.params.id } },
});
custom.views.plain.streamedKey({ input, maxChunks: "unbounded" });
initial.queryKey satisfies typeof key;

declare const extraStream: Stream.Stream<
  number,
  "stream-error",
  "stream-service"
>;
declare const extraClient: HttpApiClient.ForApi<typeof api> & {
  readonly views: {
    readonly plain: (request: {
      readonly params: { readonly id: number };
      readonly responseMode: "decoded-only";
    }) => Effect.Effect<
      typeof extraStream,
      "extra-error",
      Scale | "stream-service"
    >;
  };
};
declare const extraRunner: RunPromiseExit<Scale | "stream-service">;
const extra = createHttpApiQueryUtils(api, {
  client: extraClient,
  keyPrefix: ["extra"],
  runtime: extraRunner,
});
queryClient.getQueryData(
  extra.views.plain.streamedKey({ input, maxChunks: "unbounded" })
) satisfies readonly number[] | undefined;

const extraState = queryClient.getQueryState(
  extra.views.plain.streamedKey({ input, maxChunks: "unbounded" })
);
type ExtraFailure =
  Exclude<
    NonNullable<typeof extraState>["error"],
    EffectHttpApiQueryConfigError | null
  > extends EffectHttpApiQueryError<infer E>
    ? E
    : never;
true satisfies Assert<
  Equal<
    Extract<ExtraFailure, "extra-error" | "stream-error">,
    "extra-error" | "stream-error"
  >
>;
type ExtraRequirements = CreateHttpApiQueryUtilsOptions<
  typeof api,
  readonly ["extra"],
  typeof extraClient
>["runtime"];
true satisfies Assert<
  Equal<
    ExtraRequirements,
    typeof extraRunner | { readonly runPromiseExit: typeof extraRunner }
  >
>;
true satisfies Assert<RunPromiseExit extends ExtraRequirements ? false : true>;

declare const sseClient: HttpApiClient.ForApi<typeof api> & {
  readonly views: {
    readonly plain: (request: {
      readonly params: { readonly id: number };
      readonly responseMode: "decoded-only";
      readonly sseOptions: {
        readonly maxEventSize: number;
        readonly dispatchEmptyNamedEvents: boolean;
      };
    }) => Effect.Effect<typeof extraStream, "extra-error", Scale>;
  };
};
const sse = createHttpApiQueryUtils(api, {
  client: sseClient,
  keyPrefix: ["sse-overload"],
  runtime: extraRunner,
});
type SseFailure =
  InferQueryError<typeof sse.views.plain, "streamed"> extends infer Failure
    ? Failure extends EffectHttpApiQueryError<infer Error>
      ? Error
      : never
    : never;
true satisfies Assert<
  Equal<
    Extract<SseFailure, "extra-error" | "stream-error">,
    "extra-error" | "stream-error"
  >
>;
true satisfies Assert<
  Equal<
    CreateHttpApiQueryUtilsOptions<
      typeof api,
      readonly ["sse-overload"],
      typeof sseClient
    >["runtime"],
    typeof extraRunner | { readonly runPromiseExit: typeof extraRunner }
  >
>;

type StandardSseClient = HttpApiClient.ForApi<typeof api>;
type SseOverload = (request: {
  readonly params: { readonly id: number };
  readonly responseMode: "decoded-only";
  readonly sseOptions: {
    readonly maxEventSize: number;
    readonly dispatchEmptyNamedEvents: boolean;
  };
}) => Effect.Effect<typeof extraStream, never, Scale>;
declare const sseFirstClient: Omit<StandardSseClient, "views"> & {
  readonly views: Omit<StandardSseClient["views"], "plain"> & {
    readonly plain: SseOverload & StandardSseClient["views"]["plain"];
  };
};
const sseFirst = createHttpApiQueryUtils(api, {
  client: sseFirstClient,
  keyPrefix: ["sse-first"],
  runtime: extraRunner,
});
type SseFirstFailure =
  InferQueryError<typeof sseFirst.views.plain, "streamed"> extends infer Failure
    ? Failure extends EffectHttpApiQueryError<infer Error>
      ? Error
      : never
    : never;
true satisfies Assert<
  Equal<Extract<SseFirstFailure, "stream-error">, "stream-error">
>;
true satisfies Assert<
  Equal<
    CreateHttpApiQueryUtilsOptions<
      typeof api,
      readonly ["sse-first"],
      typeof sseFirstClient
    >["runtime"],
    typeof extraRunner | { readonly runPromiseExit: typeof extraRunner }
  >
>;

const buffered = HttpApiEndpoint.get("read", "/read", {
  success: Schema.Int,
});
const mixedApi = HttpApi.make("mixed-services").add(
  HttpApiGroup.make("views").add(buffered, Plain)
);
type MixedClient = {
  readonly views: {
    readonly read: HttpApiClient.Client.Method<
      typeof buffered,
      never,
      "buffered-service"
    >;
    readonly plain: HttpApiClient.ForApi<typeof mixedApi>["views"]["plain"] &
      SseOverload;
  };
};
true satisfies Assert<
  Equal<
    CreateHttpApiQueryUtilsOptions<
      typeof mixedApi,
      readonly ["mixed-services"],
      MixedClient
    >["runtime"],
    RuntimeInput<Scale | "stream-service" | "buffered-service">
  >
>;

const liveOptions = utils.views.plain.liveOptions({
  input,
  sseOptions: { maxEventSize: 1024 },
  select: (value) => value.toFixed(2),
  staleTime: Infinity,
});
const liveKey = utils.views.plain.liveKey({
  input,
  sseOptions: { maxEventSize: 1024 },
});
true satisfies Assert<Equal<(typeof liveKey)["length"], 9>>;
const inputlessLiveKey = utils.views.wrapped.liveKey();
true satisfies Assert<Equal<(typeof inputlessLiveKey)["length"], 8>>;
const liveData = queryClient.getQueryData(liveKey);
true satisfies Assert<Equal<typeof liveData, number | undefined>>;
const liveState = queryClient.getQueryState(liveOptions.queryKey);
true satisfies Assert<
  Equal<
    NonNullable<typeof liveState>["error"],
    Error | EffectHttpApiQueryEmptyStreamError | null
  >
>;
const liveObserver = new QueryObserver(queryClient, liveOptions);
true satisfies Assert<
  Equal<
    ReturnType<typeof liveObserver.getCurrentResult>["data"],
    string | undefined
  >
>;
const liveSkipped = utils.views.plain.liveOptions({
  input: skipToken,
  sseOptions: { maxEventSize: 1024 },
  initialData: 1,
});
liveSkipped.queryFn satisfies typeof skipToken;
utils.views.plain.liveOptions({ input: skipToken })
  .queryFn satisfies typeof skipToken;
const liveConditional = utils.views.plain.liveOptions({
  input: Math.random() > 0.5 ? input : skipToken,
  initialData: () => 1,
  select: (value) => value.toString(),
});
const liveDefined = useQuery(
  utils.views.plain.liveOptions({
    input,
    initialData: 1,
    select: (value) => value.toString(),
  })
);
true satisfies Assert<Equal<typeof liveDefined.data, string>>;
const optionalNumber: number | undefined = Math.random() > 0.5 ? 1 : undefined;
const liveOptional = useQuery(
  utils.views.plain.liveOptions({
    input,
    initialData: optionalNumber,
    select: (value) => value.toString(),
  })
);
true satisfies Assert<Equal<typeof liveOptional.data, string | undefined>>;
const liveSkippedResult = useQuery(liveSkipped);
true satisfies Assert<Equal<typeof liveSkippedResult.data, number | undefined>>;
useQuery(liveConditional);
// @ts-expect-error Skipped live queries cannot guarantee suspense execution.
useSuspenseQuery(liveSkipped);
const liveWrapped = queryClient.getQueryData(utils.views.wrapped.liveKey());
true satisfies Assert<
  Equal<
    typeof liveWrapped,
    | HttpApiSchema.withHeaders<number, { readonly "x-version": number }>
    | undefined
  >
>;
const liveEvents = queryClient.getQueryData(utils.events.liveKey());
true satisfies Assert<
  Equal<
    typeof liveEvents,
    | { readonly id: string; readonly event: "changed"; readonly data: string }
    | undefined
  >
>;
const extraLiveState = queryClient.getQueryState(
  extra.views.plain.liveKey({ input })
);
type ExtraLiveFailure =
  Exclude<
    NonNullable<typeof extraLiveState>["error"],
    EffectHttpApiQueryConfigError | EffectHttpApiQueryEmptyStreamError | null
  > extends EffectHttpApiQueryError<infer E>
    ? E
    : never;
true satisfies Assert<
  Equal<
    Extract<ExtraLiveFailure, "extra-error" | "stream-error">,
    "extra-error" | "stream-error"
  >
>;
// @ts-expect-error Decoder controls remain separate from captured requests.
utils.views.plain.liveKey({ input: captured });
utils.views.plain.liveOptions({
  // @ts-expect-error The adapter owns response mode.
  input: { ...input, responseMode: "response-only" },
});
// @ts-expect-error Live queries retain one value and expose no history bound.
utils.views.plain.liveOptions({ input, maxChunks: 2 });
// @ts-expect-error Live queries expose no accumulated refetch mode.
utils.views.plain.liveKey({ input, refetchMode: "append" });
// @ts-expect-error Caller hashes belong in QueryClient defaults.
utils.views.plain.liveOptions({ input, queryKeyHashFn: JSON.stringify });
// @ts-expect-error Inputless live endpoints reject skipToken.
utils.events.liveOptions({ input: skipToken });
custom.views.plain.liveKey({ input });

const UndefinedValue = Schema.Null.pipe(
  Schema.decodeTo(
    Schema.Void,
    SchemaTransformation.transform({
      decode: (): void => undefined,
      encode: (_value: void) => null,
    })
  )
);
const normalizationApi = HttpApi.make("live-normalization").add(
  HttpApiGroup.make("values").add(
    HttpApiEndpoint.get("plain", "/plain", {
      success: HttpApiSchema.StreamSse({ data: UndefinedValue }),
    }),
    HttpApiEndpoint.get("wrapped", "/wrapped", {
      success: HttpApiSchema.WithHeaders(
        HttpApiSchema.StreamSse({ data: UndefinedValue }),
        {
          etag: Schema.String,
        }
      ),
    }),
    HttpApiEndpoint.get("union", "/union", {
      success: HttpApiSchema.StreamSse({
        data: Schema.Union([Schema.Finite, UndefinedValue]),
      }),
    })
  )
);
declare const normalizationClient: HttpApiClient.ForApi<
  typeof normalizationApi
>;
const normalized = createHttpApiQueryUtils(normalizationApi, {
  client: normalizationClient,
  keyPrefix: ["normalized"],
});
const undefinedData = queryClient.getQueryData(
  normalized.values.plain.liveKey()
);
true satisfies Assert<Equal<typeof undefinedData, null | undefined>>;
const unionData = queryClient.getQueryData(normalized.values.union.liveKey());
true satisfies Assert<Equal<typeof unionData, number | null | undefined>>;
const wrappedUndefinedData = queryClient.getQueryData(
  normalized.values.wrapped.liveKey()
);
true satisfies Assert<
  Equal<
    typeof wrappedUndefinedData,
    HttpApiSchema.withHeaders<void, { readonly etag: string }> | undefined
  >
>;
const undefinedLive = useQuery(
  normalized.values.plain.liveOptions({
    initialData: null,
    select: (value) => {
      value satisfies null;
      return "ready" as const;
    },
  })
);
true satisfies Assert<Equal<typeof undefinedLive.data, "ready">>;
const emptyError: EffectHttpApiQueryEmptyStreamError =
  new EffectHttpApiQueryEmptyStreamError({
    apiId: "api",
    groupId: "group",
    endpoint: "empty",
    method: "GET",
  });
emptyError.operation satisfies "live";
