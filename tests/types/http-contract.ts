import {
  InfiniteQueryObserver,
  MutationObserver,
  QueryClient,
  QueryObserver,
  skipToken,
  type InfiniteData,
  type SkipToken,
} from "@tanstack/query-core";
import {
  useInfiniteQuery,
  useMutation,
  usePrefetchInfiniteQuery,
  usePrefetchQuery,
  useQuery,
  useSuspenseInfiniteQuery,
  useSuspenseQuery,
} from "@tanstack/react-query";
import {
  createHttpApiQueryUtils,
  configureUtils,
  EffectHttpApiQueryError,
  type CreateHttpApiQueryUtilsOptions,
  type EffectHttpApiQueryConfigErrorCode,
  type EffectHttpApiQueryKeyErrorCode,
  type HttpApiKeyEncoder,
  type HttpApiQueryUtils,
  type InferQueryError,
  type RunPromiseExit,
  type RuntimeInput,
  type UtilsConfiguration,
} from "@ueberbrot/effect-api-query";
import { Context, Effect, Schema } from "effect";
import type {
  HttpClient,
  HttpClientError,
  HttpClientResponse,
} from "effect/http";
import { HttpStatus } from "effect/http";
import {
  HttpApi,
  HttpApiClient,
  HttpApiEndpoint,
  HttpApiGroup,
  HttpApiMiddleware,
  HttpApiSchema,
} from "effect/http-api";

type Equal<Left, Right> =
  (<Value>() => Value extends Left ? 1 : 2) extends <
    Value,
  >() => Value extends Right ? 1 : 2
    ? true
    : false;
type Assert<Value extends true> = Value;

const User = Schema.Struct({ id: Schema.Finite, name: Schema.String });
const Get = HttpApiEndpoint.get("get.user", "/users/:id", {
  params: { id: Schema.Finite },
  query: {
    locale: Schema.String.pipe(
      Schema.withConstructorDefault(Effect.succeed("en"))
    ),
  },
  headers: { "x-version": Schema.Literal("v1") },
  success: User,
  error: Schema.Literal("not-found"),
});
const Save = HttpApiEndpoint.post("save", "/users", {
  payload: User,
  success: User,
});
const Ping = HttpApiEndpoint.get("ping", "/ping");
const Stream = HttpApiEndpoint.get("stream", "/stream", {
  success: HttpApiSchema.StreamUint8Array(),
});
const WrappedStream = HttpApiEndpoint.get("wrapped", "/wrapped", {
  success: HttpApiSchema.WithHeaders(
    HttpApiSchema.StreamUint8Array(),
    Schema.Struct({ version: Schema.String })
  ),
});
const MixedStream = HttpApiEndpoint.get("mixed", "/mixed", {
  success: [Schema.String, HttpApiSchema.StreamUint8Array()],
});
const Multipart = HttpApiEndpoint.post("upload", "/upload", {
  params: { id: Schema.FiniteFromString },
  query: { version: Schema.FiniteFromString },
  headers: { "x-version": Schema.Literal("v1") },
  payload: Schema.Struct({ name: Schema.String }).pipe(
    HttpApiSchema.asMultipart()
  ),
  success: User,
  error: Schema.Literal("upload-rejected"),
});
const MultipartStream = HttpApiEndpoint.post("uploadStream", "/upload-stream", {
  payload: Schema.Struct({ name: Schema.String }).pipe(
    HttpApiSchema.asMultipartStream()
  ),
});
const MixedMultipart = HttpApiEndpoint.post("mixedUpload", "/mixed-upload", {
  payload: [
    Schema.Struct({ name: Schema.String }),
    Schema.Struct({ file: Schema.String }).pipe(HttpApiSchema.asMultipart()),
  ],
});
const MixedMultipartStream = HttpApiEndpoint.post(
  "mixedUploadStream",
  "/mixed-upload-stream",
  {
    payload: [
      Schema.Struct({ name: Schema.String }).pipe(HttpApiSchema.asMultipart()),
      Schema.Struct({ file: Schema.String }).pipe(
        HttpApiSchema.asMultipartStream()
      ),
    ],
  }
);
const MultipartStreamingSuccess = HttpApiEndpoint.post(
  "streamedUpload",
  "/streamed-upload",
  {
    payload: Schema.Struct({ name: Schema.String }).pipe(
      HttpApiSchema.asMultipart()
    ),
    success: [Schema.String, HttpApiSchema.StreamUint8Array()],
  }
);
const WrappedBuffered = HttpApiEndpoint.get(
  "wrappedBuffered",
  "/wrapped-buffered",
  {
    success: HttpApiSchema.WithHeaders(
      User,
      Schema.Struct({ version: Schema.String })
    ),
  }
);
const api = HttpApi.make("account.api").add(
  HttpApiGroup.make("user.accounts").add(
    Get,
    Save,
    Stream,
    WrappedStream,
    MixedStream,
    Multipart,
    MultipartStream,
    MixedMultipart,
    MixedMultipartStream,
    MultipartStreamingSuccess,
    WrappedBuffered
  ),
  HttpApiGroup.make("system", { topLevel: true }).add(Ping, Multipart),
  HttpApiGroup.make("uploads").add(MixedMultipart),
  HttpApiGroup.make("omitted").add(Stream)
);
declare const client: HttpApiClient.ForApi<typeof api>;
const prefix = ["app"] as const;
const configuration: CreateHttpApiQueryUtilsOptions<typeof api, typeof prefix> =
  {
    client,
    keyPrefix: prefix,
  };
true satisfies Assert<
  Equal<typeof configuration.runtime, RuntimeInput | undefined>
>;
const utils = createHttpApiQueryUtils(api, configuration);
const annotated: HttpApiQueryUtils<typeof api, typeof prefix> = utils;

void annotated;

const openBody = HttpApi.make("open-body").add(
  HttpApiGroup.make("notes").add(
    HttpApiEndpoint.post("save", "/notes", {
      headers: { token: Schema.Redacted(Schema.String) },
      payload: Schema.Any,
      success: Schema.String,
    }),
    HttpApiEndpoint.post("tag", "/tags", {
      payload: Schema.Any.pipe(Schema.brand("Tag")),
      success: Schema.String,
    }),
    HttpApiEndpoint.post("upload", "/uploads", {
      payload: Schema.Any.pipe(HttpApiSchema.asMultipart()),
      success: Schema.String,
    }),
    HttpApiEndpoint.post("namedUpload", "/named-uploads", {
      payload: Schema.Any.pipe(
        Schema.brand("Tag"),
        HttpApiSchema.asMultipart(),
        Schema.brand("Upload")
      ),
      success: Schema.String,
    }),
    HttpApiEndpoint.post("uploadStream", "/upload-streams", {
      payload: Schema.Any.pipe(
        HttpApiSchema.asMultipartStream(),
        Schema.brand("Upload")
      ),
      success: Schema.String,
    })
  )
);

type OpenBodyNotes = HttpApiQueryUtils<typeof openBody>["notes"];

type OpenBodyName = Exclude<
  Extract<keyof OpenBodyNotes, string>,
  "key" | "queryFilter"
>;

true satisfies Assert<
  Equal<
    {
      readonly [
        Name in OpenBodyName
      ]: "queryOptions" extends keyof OpenBodyNotes[Name]
        ? "query"
        : "mutation";
    },
    {
      readonly save: "query";
      readonly tag: "query";
      readonly upload: "mutation";
      readonly namedUpload: "mutation";
    }
  >
>;
true satisfies Assert<
  CreateHttpApiQueryUtilsOptions<typeof openBody> extends {
    readonly keyEncoders: object;
  }
    ? true
    : false
>;

const input = {
  params: { id: 1 },
  query: { locale: "en" },
  headers: { "x-version": "v1" as const },
};
const query = utils["user.accounts"]["get.user"].queryOptions({ input });
const queryClient = new QueryClient();

const root: readonly [`effect-api-query:v2:${string}`, "http", "account.api"] =
  utils.key();
const groupKey: readonly [
  `effect-api-query:v2:${string}`,
  "http",
  "account.api",
  "user.accounts",
] = utils["user.accounts"].key();
const endpointKey: readonly [
  `effect-api-query:v2:${string}`,
  "http",
  "account.api",
  "user.accounts",
  "get.user",
  null,
] = utils["user.accounts"]["get.user"].key();
const topLevelKey: readonly [
  `effect-api-query:v2:${string}`,
  "http",
  "account.api",
  "ping",
  null,
] = utils.ping.key();
void [root, groupKey, endpointKey, topLevelKey];
true satisfies Assert<
  Equal<
    Extract<keyof (typeof utils)["user.accounts"], string>,
    | "key"
    | "queryFilter"
    | "get.user"
    | "save"
    | "upload"
    | "mixedUpload"
    | "wrappedBuffered"
  >
>;
true satisfies Assert<
  Equal<
    Extract<keyof typeof utils.uploads, string>,
    "key" | "queryFilter" | "mixedUpload"
  >
>;
true satisfies Assert<
  Equal<
    keyof (typeof utils)["user.accounts"]["upload"],
    "call" | "effect" | "key" | "mutationKey" | "mutationOptions"
  >
>;
true satisfies Assert<
  Equal<
    keyof (typeof utils)["user.accounts"]["mixedUpload"],
    keyof typeof utils.upload
  >
>;
const uploadKey: readonly [
  `effect-api-query:v2:${string}`,
  "http",
  "account.api",
  "upload",
  null,
] = utils.upload.key();
const uploadMutationKey: readonly [
  `effect-api-query:v2:${string}`,
  "http",
  "account.api",
  "upload",
  null,
  "mutation",
] = utils.upload.mutationKey();
void [uploadKey, uploadMutationKey];
true satisfies Assert<
  Equal<
    keyof typeof utils.ping,
    | "call"
    | "effect"
    | "key"
    | "queryFilter"
    | "queryKey"
    | "queryOptions"
    | "mutationKey"
    | "mutationOptions"
    | "infiniteKey"
    | "infiniteOptions"
    | "metadataKey"
    | "metadataOptions"
  >
>;
true satisfies Assert<Equal<Parameters<typeof utils.ping.queryKey>, []>>;
true satisfies Assert<Equal<Parameters<typeof utils.ping.infiniteKey>, []>>;
const inputlessMutation = utils.ping.mutationOptions();
true satisfies Assert<
  Equal<Parameters<typeof inputlessMutation.mutationFn>, [variables?: void]>
>;
// @ts-expect-error HTTP identifiers preserve literal dots.
utils.user.accounts;
// @ts-expect-error Groups containing only omitted endpoints disappear.
utils.omitted;
// @ts-expect-error Top-level groups expose endpoints at the root.
utils.system;
// @ts-expect-error HTTP input containers remain required.
utils["user.accounts"]["get.user"].queryOptions();
utils["user.accounts"]["get.user"].queryOptions({
  // @ts-expect-error Decoded request types do not materialize constructor defaults.
  input: { ...input, query: {} },
});
utils["user.accounts"]["get.user"].queryKey({
  // @ts-expect-error Params use decoded numbers.
  input: { ...input, params: { id: "1" } },
});
utils["user.accounts"]["get.user"].queryKey({
  // @ts-expect-error Literal headers remain constrained.
  input: { ...input, headers: { "x-version": "v2" } },
});
const requestWithResponseMode = {
  ...input,
  responseMode: "response-only" as const,
};
utils["user.accounts"]["get.user"].queryKey({
  // @ts-expect-error Response modes remain owned by the adapter, including predeclared objects.
  input: requestWithResponseMode,
});
declare const genericMode: HttpApiClient.Client.ResponseMode;
const genericRequest = { ...input, responseMode: genericMode };
// @ts-expect-error A generic response-mode union cannot enter generated query data.
utils["user.accounts"]["get.user"].queryOptions({ input: genericRequest });
const requestWithSseOptions = { ...input, sseOptions: {} };
utils["user.accounts"]["get.user"].queryKey({
  // @ts-expect-error SSE response controls are refused, including predeclared request objects.
  input: requestWithSseOptions,
});
utils["user.accounts"]["get.user"].queryOptions({
  // @ts-expect-error Buffered query inputs cannot configure SSE decoding.
  input: requestWithSseOptions,
});
utils["user.accounts"]["get.user"].queryOptions({ input: skipToken });
// @ts-expect-error Inputless endpoints do not acquire request inputs for SSE controls.
utils.ping.queryOptions({ input: { sseOptions: {} } });
// @ts-expect-error HTTP requests do not accept RPC options.
utils.ping.queryOptions({ rpcOptions: {} });
// @ts-expect-error The package owns query functions.
utils.ping.queryOptions({ queryFn: async () => null });

const fetched: Promise<typeof User.Type> = queryClient.query(query);
const ensured: Promise<typeof User.Type> = queryClient.ensureQueryData(query);
const cached: typeof User.Type | undefined = queryClient.getQueryData(
  query.queryKey
);
queryClient.setQueryData(query.queryKey, (previous) => {
  const typed: typeof User.Type | undefined = previous;
  return typed;
});
const stateError:
  | EffectHttpApiQueryError<
      "not-found" | HttpClientError.HttpClientError | Schema.SchemaError
    >
  | null
  | undefined = queryClient.getQueryState(query.queryKey)?.error;
void [fetched, ensured, cached, stateError];
// @ts-expect-error DataTag rejects a wrong cache value.
queryClient.setQueryData(query.queryKey, "wrong");
const selected = utils["user.accounts"]["get.user"].queryOptions({
  input,
  select: (user) => user.name,
  initialData: { id: 1, name: "Ada" },
});
const observer = new QueryObserver(queryClient, selected);
const selectedData: string | undefined = observer.getCurrentResult().data;
const hook = useQuery(selected);
const definedData: string = hook.data;
const rawSelectedCache: typeof User.Type | undefined = queryClient.getQueryData(
  selected.queryKey
);
const noContent: Promise<null> = queryClient.query(utils.ping.queryOptions());
void [selectedData, definedData, rawSelectedCache, noContent];
const wrapped = queryClient.query(
  utils["user.accounts"].wrappedBuffered.queryOptions()
);
const wrappedValue: Promise<
  HttpApiSchema.withHeaders<typeof User.Type, { readonly version: string }>
> = wrapped;
void wrappedValue;
const mutation = utils["user.accounts"].save.mutationOptions({
  onMutate: (request) => request.payload.id,
});
const mutationObserver = new MutationObserver(queryClient, mutation);
const mutationData: Promise<typeof User.Type> = mutationObserver.mutate({
  payload: { id: 1, name: "Ada" },
});
const noContentMutation: Promise<void> = utils.ping
  .mutationOptions()
  .mutationFn();
void [mutationData, noContentMutation];

declare const formData: FormData;
const uploadMutation = utils["user.accounts"].upload.mutationOptions({
  onMutate: (request) => {
    request.payload satisfies FormData;
    request.params.id satisfies number;
    request.query.version satisfies number;
    request.headers["x-version"] satisfies "v1";
    return request.params.id;
  },
  onSuccess: (user, request, mutateResult) => {
    user satisfies typeof User.Type;
    request.payload satisfies FormData;
    mutateResult satisfies number | undefined;
  },
  onError: (error, request) => {
    error satisfies EffectHttpApiQueryError<
      "upload-rejected" | HttpClientError.HttpClientError | Schema.SchemaError
    >;
    request.payload satisfies FormData;
  },
});
const uploadData: Promise<typeof User.Type> = uploadMutation.mutationFn({
  params: { id: 1 },
  query: { version: 2 },
  headers: { "x-version": "v1" },
  payload: formData,
});
const uploadHook = useMutation(uploadMutation);
true satisfies Assert<
  Equal<typeof uploadHook.data, typeof User.Type | undefined>
>;
true satisfies Assert<
  Equal<Parameters<typeof uploadMutation.mutationFn>[0]["payload"], FormData>
>;
const completeUploadRequest = {
  params: { id: 1 },
  query: { version: 2 },
  headers: { "x-version": "v1" as const },
  payload: formData,
};
uploadMutation.mutationFn({
  ...completeUploadRequest,
  // @ts-expect-error Buffered multipart payloads use FormData, not the server's decoded object.
  payload: { name: "Ada" },
});
// @ts-expect-error Multipart request params remain decoded numbers.
uploadMutation.mutationFn({ ...completeUploadRequest, params: { id: "1" } });
// @ts-expect-error Multipart request containers remain required.
uploadMutation.mutationFn({ payload: formData });
utils.upload.mutationOptions({
  // @ts-expect-error The adapter owns multipart mutation functions.
  mutationFn: async () => ({ id: 1, name: "Ada" }),
});
const rawUploadRequest = {
  ...completeUploadRequest,
  responseMode: "response-only" as const,
};
// @ts-expect-error Predeclared multipart variables cannot select raw responses.
uploadMutation.mutationFn(rawUploadRequest);
const sseUploadRequest = { ...completeUploadRequest, sseOptions: {} };
// @ts-expect-error Multipart variables cannot configure SSE decoding.
uploadMutation.mutationFn(sseUploadRequest);
const mixedUpload = utils["user.accounts"].mixedUpload.mutationOptions();
const mixedPlainData: Promise<void> = mixedUpload.mutationFn({
  payload: { name: "Ada" },
});
const mixedFormData: Promise<void> = mixedUpload.mutationFn({
  payload: formData,
});
// @ts-expect-error Multipart leaves expose no ordinary query builder.
utils.upload.queryOptions({ input: completeUploadRequest });
// @ts-expect-error Multipart leaves expose no query key builder.
utils.upload.queryKey({ input: completeUploadRequest });
// @ts-expect-error Multipart leaves expose no infinite query builder.
utils.upload.infiniteOptions({
  initialPageParam: 0,
  input: () => completeUploadRequest,
});
// @ts-expect-error Multipart leaves expose no infinite key builder.
utils.upload.infiniteKey({ input: completeUploadRequest });
// @ts-expect-error HTTP uploads expose no accumulated streamed query builder.
utils.upload.streamedOptions({ maxChunks: "unbounded" });
// @ts-expect-error HTTP uploads expose no live query builder.
utils.upload.liveOptions();
void [uploadData, mixedPlainData, mixedFormData];
// @ts-expect-error Mutations require the complete request container.
mutationObserver.mutate({ id: 1, name: "Ada" });

class EncodeRequest extends Context.Service<EncodeRequest, {}>()(
  "EncodeRequest"
) {}
class DecodeSuccess extends Context.Service<DecodeSuccess, {}>()(
  "DecodeSuccess"
) {}
class DecodeError extends Context.Service<DecodeError, {}>()("DecodeError") {}
class ExtraClientService extends Context.Service<ExtraClientService, {}>()(
  "ExtraClientService"
) {}
const ServicefulPayload = User.pipe(
  Schema.middlewareEncoding<typeof User, EncodeRequest>((encoding) =>
    Effect.flatMap(EncodeRequest, () => encoding)
  )
);
const ServicefulSuccess = User.pipe(
  Schema.middlewareDecoding<typeof User, DecodeSuccess>((decoding) =>
    Effect.flatMap(DecodeSuccess, () => decoding)
  )
);
const ErrorSchema = Schema.Literal("service-error");
const ServicefulError = ErrorSchema.pipe(
  Schema.middlewareDecoding<typeof ErrorSchema, DecodeError>((decoding) =>
    Effect.flatMap(DecodeError, () => decoding)
  )
);
const Serviceful = HttpApiEndpoint.post("serviceful", "/serviceful", {
  payload: ServicefulPayload,
  success: ServicefulSuccess,
  error: ServicefulError,
});
const serviceApi = HttpApi.make("services").add(
  HttpApiGroup.make("work").add(Serviceful)
);
declare const serviceClient: HttpApiClient.ForApi<
  typeof serviceApi,
  "extra-client-error",
  ExtraClientService
>;
declare const runner: RunPromiseExit<
  EncodeRequest | DecodeSuccess | DecodeError | ExtraClientService
>;
const encoder: HttpApiKeyEncoder<typeof Serviceful> = (request) =>
  request.payload.id;
// @ts-expect-error Execution services require an explicit runner.
createHttpApiQueryUtils(serviceApi, {
  client: serviceClient,
  keyPrefix: ["app"],
  keyEncoders: { work: { serviceful: encoder } },
});
// @ts-expect-error A runner does not provide synchronous cache identity.
createHttpApiQueryUtils(serviceApi, {
  client: serviceClient,
  keyPrefix: ["app"],
  runtime: runner,
});
const serviceUtils = createHttpApiQueryUtils(serviceApi, {
  client: serviceClient,
  keyPrefix: ["app"],
  runtime: runner,
  keyEncoders: { work: { serviceful: encoder } },
});
const serviceQuery = serviceUtils.work.serviceful.queryOptions({
  input: { payload: { id: 1, name: "Ada" } },
});
const serviceError:
  | EffectHttpApiQueryError<
      | "service-error"
      | "extra-client-error"
      | HttpClientError.HttpClientError
      | Schema.SchemaError
    >
  | null
  | undefined = queryClient.getQueryState(serviceQuery.queryKey)?.error;
void serviceError;
const serviceState = queryClient.getQueryState(serviceQuery.queryKey);
true satisfies Assert<
  Equal<
    NonNullable<typeof serviceState>["error"],
    EffectHttpApiQueryError<
      | "service-error"
      | "extra-client-error"
      | HttpClientError.HttpClientError
      | Schema.SchemaError
    > | null
  >
>;
type ServiceRequirements = NonNullable<
  CreateHttpApiQueryUtilsOptions<
    typeof serviceApi,
    readonly ["app"],
    typeof serviceClient
  >["runtime"]
>;
true satisfies Assert<
  Equal<
    ServiceRequirements,
    typeof runner | { readonly runPromiseExit: typeof runner }
  >
>;

const extraApi = HttpApi.make("extra").add(
  HttpApiGroup.make("system", { topLevel: true }).add(Ping)
);
declare const extraClient: HttpApiClient.ForApi<
  typeof extraApi,
  "extra-error",
  ExtraClientService
>;
declare const extraRunner: RunPromiseExit<ExtraClientService>;
true satisfies Assert<
  Equal<
    CreateHttpApiQueryUtilsOptions<
      typeof extraApi,
      readonly ["app"],
      typeof extraClient
    >["runtime"],
    typeof extraRunner | { readonly runPromiseExit: typeof extraRunner }
  >
>;
true satisfies Assert<
  Equal<
    CreateHttpApiQueryUtilsOptions<
      typeof extraApi,
      readonly ["app"],
      HttpApiClient.ForApi<typeof extraApi, never, unknown>
    >["runtime"],
    RuntimeInput<unknown>
  >
>;
// @ts-expect-error Additional ready-client services alone still require a runner.
createHttpApiQueryUtils(extraApi, { client: extraClient, keyPrefix: ["app"] });
const extraUtils = createHttpApiQueryUtils(extraApi, {
  client: extraClient,
  keyPrefix: ["app"],
  runtime: extraRunner,
});
const extraError:
  | EffectHttpApiQueryError<
      "extra-error" | HttpClientError.HttpClientError | Schema.SchemaError
    >
  | null
  | undefined = queryClient.getQueryState(extraUtils.ping.queryKey())?.error;
void extraError;

const secret = HttpApiEndpoint.post("secret", "/secret", {
  payload: Schema.Struct({ token: Schema.Redacted(Schema.String) }),
});
const secretApi = HttpApi.make("secret").add(
  HttpApiGroup.make("private.group", { topLevel: true }).add(secret)
);
declare const secretClient: HttpApiClient.ForApi<typeof secretApi>;
// @ts-expect-error Redacted request parts require an explicit safe encoder.
createHttpApiQueryUtils(secretApi, {
  client: secretClient,
  keyPrefix: ["app"],
});
createHttpApiQueryUtils(secretApi, {
  client: secretClient,
  keyPrefix: ["app"],
  keyEncoders: { "private.group": { secret: () => "safe-partition" } },
});
createHttpApiQueryUtils(secretApi, {
  client: secretClient,
  keyPrefix: ["app"],
  // @ts-expect-error Encoder maps use declaration group names even for top-level groups.
  keyEncoders: { secret: () => "safe" },
});
createHttpApiQueryUtils(api, {
  client,
  keyPrefix: prefix,
  // @ts-expect-error Inputless endpoints cannot have encoders.
  keyEncoders: { system: { ping: () => null } },
});
createHttpApiQueryUtils(api, {
  client,
  keyPrefix: prefix,
  // @ts-expect-error Mutation-only multipart endpoints cannot have encoders.
  keyEncoders: { "user.accounts": { upload: () => null } },
});

const omittedService = HttpApiEndpoint.get(
  "omittedService",
  "/omitted-service",
  {
    query: ServicefulPayload,
    success: HttpApiSchema.StreamUint8Array(),
  }
);
const omittedServiceApi = HttpApi.make("omitted-service").add(
  HttpApiGroup.make("system").add(Ping, omittedService)
);
declare const omittedServiceClient: HttpApiClient.ForApi<
  typeof omittedServiceApi
>;
createHttpApiQueryUtils(omittedServiceApi, {
  client: omittedServiceClient,
  keyPrefix: ["app"],
}).system.ping.queryOptions();

const emptyApi = HttpApi.make("empty").add(
  HttpApiGroup.make("streams").add(Stream)
);
declare const emptyClient: HttpApiClient.ForApi<typeof emptyApi>;
const emptyUtils = createHttpApiQueryUtils(emptyApi, {
  client: emptyClient,
  keyPrefix: ["app"],
});
true satisfies Assert<
  Equal<Extract<keyof typeof emptyUtils, string>, "key" | "queryFilter">
>;
createHttpApiQueryUtils(emptyApi, {
  client: emptyClient,
  keyPrefix: ["app"],
  // @ts-expect-error An API without query-input endpoints rejects even an empty encoder map.
  keyEncoders: {},
});

const Alternatives = HttpApiEndpoint.post("alternatives", "/alternatives", {
  payload: [
    Schema.Struct({ name: Schema.String }),
    Schema.Struct({ id: Schema.Finite }),
  ],
});
const alternativesApi = HttpApi.make("alternatives").add(
  HttpApiGroup.make("requests").add(Alternatives)
);
declare const alternativesClient: HttpApiClient.ForApi<typeof alternativesApi>;
// @ts-expect-error Multiple payload schemas require explicit identity.
createHttpApiQueryUtils(alternativesApi, {
  client: alternativesClient,
  keyPrefix: ["app"],
});
createHttpApiQueryUtils(alternativesApi, {
  client: alternativesClient,
  keyPrefix: ["app"],
  keyEncoders: { requests: { alternatives: (request) => request.payload } },
});

class Auth extends HttpApiMiddleware.Service<
  Auth,
  { clientError: "client-auth" }
>()("Auth", {
  error: Schema.Literal("unauthorized"),
  requiredForClient: true,
}) {}
const authorizedApi = HttpApi.make("authorized").add(
  HttpApiGroup.make("account").add(Ping.middleware(Auth))
);
declare const authorizedClient: HttpApiClient.ForApi<typeof authorizedApi>;
const authorized = createHttpApiQueryUtils(authorizedApi, {
  client: authorizedClient,
  keyPrefix: ["app"],
});
const authorizedState = queryClient.getQueryState(
  authorized.account.ping.queryKey()
);
true satisfies Assert<
  Equal<
    NonNullable<typeof authorizedState>["error"],
    EffectHttpApiQueryError<
      | "unauthorized"
      | "client-auth"
      | HttpClientError.HttpClientError
      | Schema.SchemaError
    > | null
  >
>;

const HeaderSchema = Schema.Struct({ version: Schema.String });
const ServicefulHeaders = HeaderSchema.pipe(
  Schema.middlewareDecoding<typeof HeaderSchema, DecodeSuccess>((decoding) =>
    Effect.flatMap(DecodeSuccess, () => decoding)
  )
);
const headerApi = HttpApi.make("headers").add(
  HttpApiGroup.make("account").add(
    HttpApiEndpoint.get("read", "/header-read", {
      success: HttpApiSchema.WithHeaders(User, ServicefulHeaders),
    })
  )
);
declare const headerClient: HttpApiClient.ForApi<typeof headerApi>;
// @ts-expect-error Buffered response headers retain their decoding services.
createHttpApiQueryUtils(headerApi, {
  client: headerClient,
  keyPrefix: ["app"],
});
declare const headerRunner: RunPromiseExit<DecodeSuccess>;
createHttpApiQueryUtils(headerApi, {
  client: headerClient,
  keyPrefix: ["app"],
  runtime: headerRunner,
});
const configCode: EffectHttpApiQueryConfigErrorCode =
  "UnsupportedEndpointMetadata";
const keyCode: EffectHttpApiQueryKeyErrorCode = "RequestEncodingFailed";
void [configCode, keyCode];

const RequestParts = HttpApiEndpoint.post("request.parts", "/parts/:id", {
  params: { id: Schema.FiniteFromString },
  query: { filter: Schema.optional(Schema.String) },
  headers: { "x-locale": Schema.String },
  payload: Schema.Struct({ page: Schema.FiniteFromString }),
});
const SecretParts = HttpApiEndpoint.post("secrets", "/secrets/:id", {
  params: { id: Schema.Redacted(Schema.String) },
  query: { query: Schema.Redacted(Schema.String) },
  headers: { "x-secret": Schema.Redacted(Schema.String) },
  payload: Schema.Struct({ token: Schema.Redacted(Schema.String) }),
});
const TextOrJson = HttpApiEndpoint.post("textOrJson", "/alternatives", {
  payload: [
    Schema.FiniteFromString.pipe(HttpApiSchema.asText()),
    Schema.String,
  ],
});
const keysApi = HttpApi.make("keys").add(
  HttpApiGroup.make("forms.v1", { topLevel: true }).add(
    RequestParts,
    SecretParts,
    TextOrJson,
    Ping,
    Multipart
  )
);
declare const keysClient: HttpApiClient.ForApi<typeof keysApi>;
const keyOptions = {
  client: keysClient,
  keyPrefix: ["tenant", "north", "user", "ada"] as const,
  keyEncoders: {
    "forms.v1": {
      secrets: (request) => {
        const typed: (typeof SecretParts)["~Params"]["Type"] = request.params;
        void typed;
        return { secretId: "public-id" };
      },
      textOrJson: ({ payload }) => ({
        format: typeof payload === "number" ? "text" : "json",
        value: String(payload),
      }),
    },
  },
} satisfies CreateHttpApiQueryUtilsOptions<
  typeof keysApi,
  readonly ["tenant", "north", "user", "ada"]
>;
const keyUtils = createHttpApiQueryUtils(keysApi, keyOptions);
const completeRequest = {
  params: { id: 1 },
  query: {},
  headers: { "x-locale": "en" },
  payload: { page: 2 },
};
keyUtils["request.parts"].queryKey({ input: completeRequest });
keyUtils["request.parts"].mutationOptions().mutationFn(completeRequest);
keyUtils["request.parts"].queryKey({
  // @ts-expect-error A declared optional-only query container stays required.
  input: {
    params: { id: 1 },
    headers: { "x-locale": "en" },
    payload: { page: 2 },
  },
});
keyUtils["request.parts"].queryKey({
  input: {
    ...completeRequest,
    // @ts-expect-error HTTP payloads use decoded fields.
    payload: { page: "2" },
  },
});
keyUtils["request.parts"]
  .mutationOptions()
  // @ts-expect-error Mutations retain all request containers.
  .mutationFn({ payload: { page: 2 } });
const rawMutationRequest = {
  ...completeRequest,
  responseMode: "response-only" as const,
};
// @ts-expect-error Mutation variables reserve response controls, including predeclared objects.
keyUtils["request.parts"].mutationOptions().mutationFn(rawMutationRequest);
const sseMutationRequest = { ...completeRequest, sseOptions: {} };
// @ts-expect-error Buffered mutation variables cannot configure SSE decoding.
keyUtils["request.parts"].mutationOptions().mutationFn(sseMutationRequest);
createHttpApiQueryUtils(keysApi, {
  ...keyOptions,
  // @ts-expect-error Encoders use declaration groups even when endpoints project to the root.
  keyEncoders: { secrets: () => null },
});
createHttpApiQueryUtils(keysApi, {
  ...keyOptions,
  // @ts-expect-error Dotted identifiers are literal map keys.
  keyEncoders: { "forms.v1.secrets": () => null },
});
createHttpApiQueryUtils(keysApi, {
  ...keyOptions,
  keyEncoders: {
    // @ts-expect-error Inputless endpoints have no encoder entry.
    "forms.v1": { ...keyOptions.keyEncoders["forms.v1"], ping: () => null },
  },
});
createHttpApiQueryUtils(keysApi, {
  ...keyOptions,
  keyEncoders: {
    // @ts-expect-error Mutation-only multipart endpoints have no encoder entry.
    "forms.v1": { ...keyOptions.keyEncoders["forms.v1"], upload: () => null },
  },
});
createHttpApiQueryUtils(keysApi, {
  ...keyOptions,
  // @ts-expect-error Redacted requests require an encoder independently of alternatives.
  keyEncoders: { "forms.v1": { textOrJson: () => null } },
});
createHttpApiQueryUtils(keysApi, {
  ...keyOptions,
  // @ts-expect-error Distinct retained payload schemas require an encoder.
  keyEncoders: { "forms.v1": { secrets: () => null } },
});

class EncodeParams extends Context.Service<EncodeParams, {}>()(
  "EncodeParams"
) {}
class EncodeQuery extends Context.Service<EncodeQuery, {}>()("EncodeQuery") {}
class EncodeHeaders extends Context.Service<EncodeHeaders, {}>()(
  "EncodeHeaders"
) {}
const ServicefulParams = Schema.String.pipe(
  Schema.middlewareEncoding<typeof Schema.String, EncodeParams>((encoding) =>
    Effect.flatMap(EncodeParams, () => encoding)
  )
);
const ServicefulQuery = Schema.String.pipe(
  Schema.middlewareEncoding<typeof Schema.String, EncodeQuery>((encoding) =>
    Effect.flatMap(EncodeQuery, () => encoding)
  )
);
const ServicefulRequestHeaders = Schema.String.pipe(
  Schema.middlewareEncoding<typeof Schema.String, EncodeHeaders>((encoding) =>
    Effect.flatMap(EncodeHeaders, () => encoding)
  )
);
const ServiceParts = HttpApiEndpoint.get(
  "serviceParts",
  "/service-parts/:value",
  {
    params: { value: ServicefulParams },
    query: { value: ServicefulQuery },
    headers: { value: ServicefulRequestHeaders },
  }
);
const servicePartsApi = HttpApi.make("service-parts").add(
  HttpApiGroup.make("parts").add(ServiceParts)
);
declare const servicePartsClient: HttpApiClient.ForApi<typeof servicePartsApi>;
declare const encodingRunner: RunPromiseExit<
  EncodeParams | EncodeQuery | EncodeHeaders
>;
type RequestPartRequirements = CreateHttpApiQueryUtilsOptions<
  typeof servicePartsApi,
  readonly ["app"]
>["runtime"];
true satisfies Assert<
  Equal<
    RequestPartRequirements,
    typeof encodingRunner | { readonly runPromiseExit: typeof encodingRunner }
  >
>;
// @ts-expect-error Encoding services in non-payload request parts require a key encoder.
createHttpApiQueryUtils(servicePartsApi, {
  client: servicePartsClient,
  keyPrefix: ["app"],
  runtime: encodingRunner,
});
createHttpApiQueryUtils(servicePartsApi, {
  client: servicePartsClient,
  keyPrefix: ["app"],
  runtime: encodingRunner,
  keyEncoders: {
    parts: {
      serviceParts: (request) => ({
        params: request.params.value,
        query: request.query.value,
        headers: request.headers.value,
      }),
    },
  },
});

const bufferedApi = HttpApi.make("buffered").add(
  HttpApiGroup.make("responses").add(
    HttpApiEndpoint.get("text", "/text", {
      success: Schema.String.pipe(HttpApiSchema.asText()),
    }),
    HttpApiEndpoint.get("binary", "/binary", {
      success: Schema.Uint8Array.pipe(HttpApiSchema.asUint8Array()),
    }),
    HttpApiEndpoint.get("decoded", "/decoded", {
      success: Schema.FiniteFromString,
    })
  )
);
const constructed = Effect.gen(function* () {
  const ready = yield* HttpApiClient.make(bufferedApi);
  const generated = createHttpApiQueryUtils(bufferedApi, {
    client: ready,
    keyPrefix: ["app"],
  });
  const text = queryClient.query(generated.responses.text.queryOptions());
  const binary = queryClient.query(generated.responses.binary.queryOptions());
  const decoded = queryClient.query(generated.responses.decoded.queryOptions());
  true satisfies Assert<Equal<typeof text, Promise<string>>>;
  true satisfies Assert<Equal<typeof binary, Promise<Uint8Array>>>;
  true satisfies Assert<Equal<typeof decoded, Promise<number>>>;
  const changed = generated.responses.binary.mutationOptions().mutationFn();
  true satisfies Assert<Equal<typeof changed, Promise<Uint8Array>>>;
  return generated;
});
true satisfies Assert<
  Equal<Effect.Services<typeof constructed>, HttpClient.HttpClient>
>;

declare const configuredTransport: HttpClient.HttpClient.With<
  HttpClientError.HttpClientError | "configured-transport-error",
  ExtraClientService
>;
const constructedWith = Effect.gen(function* () {
  const ready = yield* HttpApiClient.makeWith(authorizedApi, {
    httpClient: configuredTransport,
  });
  // @ts-expect-error Transport services remain required after client construction.
  createHttpApiQueryUtils(authorizedApi, { client: ready, keyPrefix: ["app"] });
  const generated = createHttpApiQueryUtils(authorizedApi, {
    client: ready,
    keyPrefix: ["app"],
    runtime: extraRunner,
  });
  const state = queryClient.getQueryState(generated.account.ping.queryKey());
  true satisfies Assert<
    Equal<
      NonNullable<typeof state>["error"],
      EffectHttpApiQueryError<
        | "unauthorized"
        | "client-auth"
        | "configured-transport-error"
        | HttpClientError.HttpClientError
        | Schema.SchemaError
      > | null
    >
  >;
  return generated;
});
true satisfies Assert<
  Equal<
    Effect.Services<typeof constructedWith>,
    HttpApiMiddleware.ForClient<Auth>
  >
>;

const customClient = {
  ...client,
  "user.accounts": {
    ...client["user.accounts"],
    save: <Mode extends HttpApiClient.Client.ResponseMode>(request: {
      readonly payload: typeof User.Type;
      readonly responseMode?: Mode;
    }) =>
      Effect.flatMap(ExtraClientService, () =>
        client["user.accounts"]
          .save(request)
          .pipe(Effect.mapError(() => "custom-save-error" as const))
      ),
  },
};
// @ts-expect-error Compatible custom methods retain their residual services.
createHttpApiQueryUtils(api, { client: customClient, keyPrefix: ["app"] });
const custom = createHttpApiQueryUtils(api, {
  client: customClient,
  keyPrefix: ["app"],
  runtime: extraRunner,
});
const customState = queryClient.getQueryState(
  custom["user.accounts"].save.queryKey({
    input: { payload: { id: 1, name: "Ada" } },
  })
);
true satisfies Assert<
  Equal<
    NonNullable<typeof customState>["error"],
    EffectHttpApiQueryError<"custom-save-error"> | null
  >
>;
const customData = queryClient.query(
  custom["user.accounts"].save.queryOptions({
    input: { payload: { id: 1, name: "Ada" } },
  })
);
true satisfies Assert<Equal<typeof customData, Promise<typeof User.Type>>>;
createHttpApiQueryUtils(api, {
  client: customClient,
  keyPrefix: ["app"],
  // @ts-expect-error An unrelated schema runner cannot supply custom method services.
  runtime: headerRunner,
});
createHttpApiQueryUtils(serviceApi, {
  client: serviceClient,
  keyPrefix: ["app"],
  keyEncoders: { work: { serviceful: encoder } },
  // @ts-expect-error A custom key encoder leaves execution schema services intact.
  runtime: extraRunner,
});

const omittedCustomClient = {
  ...omittedServiceClient,
  system: {
    ...omittedServiceClient.system,
    omittedService: <Mode extends HttpApiClient.Client.ResponseMode>(request: {
      readonly query: typeof User.Type;
      readonly responseMode?: Mode;
    }) =>
      Effect.flatMap(ExtraClientService, () =>
        omittedServiceClient.system.omittedService(request)
      ),
  },
};
const omittedCustom = createHttpApiQueryUtils(omittedServiceApi, {
  client: omittedCustomClient,
  keyPrefix: ["app"],
});
true satisfies Assert<
  Equal<
    Extract<keyof typeof omittedCustom.system, string>,
    "key" | "queryFilter" | "ping"
  >
>;

class DecodeMiddlewareError extends Context.Service<
  DecodeMiddlewareError,
  {}
>()("DecodeMiddlewareError") {}
const MiddlewareErrorSchema = Schema.Literal("serviceful-middleware-error");
class ServicefulAuth extends HttpApiMiddleware.Service<ServicefulAuth>()(
  "ServicefulAuth",
  {
    error: MiddlewareErrorSchema.pipe(
      Schema.middlewareDecoding<
        typeof MiddlewareErrorSchema,
        DecodeMiddlewareError
      >((decoding) => Effect.flatMap(DecodeMiddlewareError, () => decoding))
    ),
  }
) {}
const middlewareServiceApi = HttpApi.make("middleware-services").add(
  HttpApiGroup.make("account").add(Ping.middleware(ServicefulAuth))
);
declare const middlewareServiceClient: HttpApiClient.ForApi<
  typeof middlewareServiceApi
>;
// @ts-expect-error Middleware error schemas retain their decoding services.
createHttpApiQueryUtils(middlewareServiceApi, {
  client: middlewareServiceClient,
  keyPrefix: ["app"],
});
declare const middlewareRunner: RunPromiseExit<DecodeMiddlewareError>;
createHttpApiQueryUtils(middlewareServiceApi, {
  client: middlewareServiceClient,
  keyPrefix: ["app"],
  runtime: middlewareRunner,
});
type MiddlewareRequirements = CreateHttpApiQueryUtilsOptions<
  typeof middlewareServiceApi,
  readonly ["app"]
>["runtime"];
true satisfies Assert<
  Equal<
    MiddlewareRequirements,
    | typeof middlewareRunner
    | { readonly runPromiseExit: typeof middlewareRunner }
  >
>;
const omittedMiddlewareApi = HttpApi.make("omitted-middleware").add(
  HttpApiGroup.make("account").add(Ping, Stream.middleware(ServicefulAuth))
);
declare const omittedMiddlewareClient: HttpApiClient.ForApi<
  typeof omittedMiddlewareApi
>;
createHttpApiQueryUtils(omittedMiddlewareApi, {
  client: omittedMiddlewareClient,
  keyPrefix: ["app"],
});

const ServicefulUpload = HttpApiEndpoint.post(
  "upload",
  "/serviceful-upload/:value",
  {
    params: { value: ServicefulParams },
    query: { value: ServicefulQuery },
    headers: { value: ServicefulRequestHeaders },
    payload: ServicefulPayload.pipe(HttpApiSchema.asMultipart()),
    success: ServicefulSuccess,
    error: ServicefulError,
  }
).middleware(ServicefulAuth);
const servicefulUploadApi = HttpApi.make("serviceful-uploads").add(
  HttpApiGroup.make("files").add(ServicefulUpload)
);
declare const servicefulUploadClient: HttpApiClient.ForApi<
  typeof servicefulUploadApi,
  "extra-upload-error",
  ExtraClientService
>;
declare const uploadRunner: RunPromiseExit<
  | EncodeRequest
  | EncodeParams
  | EncodeQuery
  | EncodeHeaders
  | DecodeSuccess
  | DecodeError
  | DecodeMiddlewareError
  | ExtraClientService
>;
// @ts-expect-error Mutation-only endpoints retain Schema, middleware and client services.
createHttpApiQueryUtils(servicefulUploadApi, {
  client: servicefulUploadClient,
  keyPrefix: ["app"],
});
const servicefulUploadUtils = createHttpApiQueryUtils(servicefulUploadApi, {
  client: servicefulUploadClient,
  keyPrefix: ["app"],
  runtime: uploadRunner,
});
type UploadRequirements = CreateHttpApiQueryUtilsOptions<
  typeof servicefulUploadApi,
  readonly ["app"],
  typeof servicefulUploadClient
>["runtime"];
true satisfies Assert<
  Equal<
    UploadRequirements,
    typeof uploadRunner | { readonly runPromiseExit: typeof uploadRunner }
  >
>;
const servicefulUploadOptions =
  servicefulUploadUtils.files.upload.mutationOptions();
const servicefulUploadHook = useMutation(servicefulUploadOptions);
true satisfies Assert<
  Equal<typeof servicefulUploadHook.data, typeof User.Type | undefined>
>;
true satisfies Assert<
  Equal<
    typeof servicefulUploadHook.error,
    EffectHttpApiQueryError<
      | "service-error"
      | "serviceful-middleware-error"
      | "extra-upload-error"
      | HttpClientError.HttpClientError
      | Schema.SchemaError
    > | null
  >
>;
servicefulUploadOptions.mutationFn({
  params: { value: "1" },
  query: { value: "2" },
  headers: { value: "3" },
  payload: formData,
});
createHttpApiQueryUtils(servicefulUploadApi, {
  client: servicefulUploadClient,
  keyPrefix: ["app"],
  // @ts-expect-error Supplying only custom client services cannot run serviceful request/response schemas.
  runtime: extraRunner,
});
createHttpApiQueryUtils(servicefulUploadApi, {
  client: servicefulUploadClient,
  keyPrefix: ["app"],
  runtime: uploadRunner,
  // @ts-expect-error Serviceful multipart endpoints need execution services but accept no key encoder.
  keyEncoders: { files: { upload: () => "unused" } },
});

const customUploadClient = {
  ...client,
  upload: <Mode extends HttpApiClient.Client.ResponseMode>(request: {
    readonly params: { readonly id: number };
    readonly query: { readonly version: number };
    readonly headers: { readonly "x-version": "v1" };
    readonly payload: FormData;
    readonly responseMode?: Mode;
  }) =>
    Effect.flatMap(ExtraClientService, () =>
      client
        .upload(request)
        .pipe(Effect.mapError(() => "custom-upload-error" as const))
    ),
};
// @ts-expect-error Compatible custom upload methods retain residual execution services.
createHttpApiQueryUtils(api, {
  client: customUploadClient,
  keyPrefix: ["app"],
});
const customUploadUtils = createHttpApiQueryUtils(api, {
  client: customUploadClient,
  keyPrefix: ["app"],
  runtime: extraRunner,
});
const customUploadHook = useMutation(
  customUploadUtils.upload.mutationOptions()
);
true satisfies Assert<
  Equal<
    typeof customUploadHook.error,
    EffectHttpApiQueryError<"custom-upload-error"> | null
  >
>;
true satisfies Assert<
  Equal<typeof customUploadHook.data, typeof User.Type | undefined>
>;

class RawResponseService extends Context.Service<RawResponseService, {}>()(
  "RawResponseService"
) {}
type RawResponseMethod = (request: {
  readonly responseMode: "response-only";
}) => Effect.Effect<
  HttpClientResponse.HttpClientResponse,
  "raw-response-error",
  RawResponseService
>;
type SpecificRawResponseMethod = (request: {
  readonly responseMode: "response-only";
  readonly trace: string;
}) => Effect.Effect<
  HttpClientResponse.HttpClientResponse,
  "raw-response-error",
  RawResponseService
>;
type ResponseTupleMethod = (request: {
  readonly responseMode: "decoded-and-response";
}) => Effect.Effect<
  readonly [typeof User.Type, HttpClientResponse.HttpClientResponse],
  "tuple-error",
  RawResponseService
>;

declare const overloadedServiceMethod: typeof serviceClient.work.serviceful &
  ResponseTupleMethod &
  RawResponseMethod &
  SpecificRawResponseMethod;
const overloadedServiceClient = {
  work: { serviceful: overloadedServiceMethod },
};
declare const metadataRunner: RunPromiseExit<
  | EncodeRequest
  | DecodeSuccess
  | DecodeError
  | ExtraClientService
  | RawResponseService
>;
// @ts-expect-error A trailing raw-response overload cannot hide decoded execution services.
createHttpApiQueryUtils(serviceApi, {
  client: overloadedServiceClient,
  keyPrefix: ["app"],
  keyEncoders: { work: { serviceful: encoder } },
});
const overloadedServiceUtils = createHttpApiQueryUtils(serviceApi, {
  client: overloadedServiceClient,
  keyPrefix: ["app"],
  keyEncoders: { work: { serviceful: encoder } },
  runtime: metadataRunner,
});
const decodedEffect = overloadedServiceUtils.work.serviceful.effect({
  input: { payload: { id: 1, name: "Ada" } },
});
true satisfies Assert<
  Equal<
    Effect.Services<typeof decodedEffect>,
    EncodeRequest | DecodeSuccess | DecodeError | ExtraClientService
  >
>;
type OverloadedRequirements = CreateHttpApiQueryUtilsOptions<
  typeof serviceApi,
  readonly ["app"],
  typeof overloadedServiceClient
>["runtime"];
true satisfies Assert<
  Equal<
    OverloadedRequirements,
    typeof metadataRunner | { readonly runPromiseExit: typeof metadataRunner }
  >
>;
const overloadedServiceState = queryClient.getQueryState(
  overloadedServiceUtils.work.serviceful.queryKey({
    input: { payload: { id: 1, name: "Ada" } },
  })
);
true satisfies Assert<
  Equal<
    NonNullable<typeof overloadedServiceState>["error"],
    NonNullable<typeof serviceState>["error"]
  >
>;
createHttpApiQueryUtils(serviceApi, {
  client: overloadedServiceClient,
  keyPrefix: ["app"],
  keyEncoders: { work: { serviceful: encoder } },
  // @ts-expect-error Decoded schema requirements survive response-control overloads.
  runtime: extraRunner,
});

const variantApi = HttpApi.make("variants").add(
  HttpApiGroup.make("work").add(
    HttpApiEndpoint.post("choose", "/choose", {
      payload: Schema.Union([
        Schema.TaggedStruct("A", { id: Schema.Int }),
        Schema.TaggedStruct("B", { name: Schema.String }),
      ]),
      success: Schema.String,
    })
  )
);
type VariantMethod = HttpApiClient.ForApi<typeof variantApi>["work"]["choose"];
type VariantRequest = {
  readonly payload: { readonly _tag: "A"; readonly id: number };
  readonly responseMode: "decoded-only";
};
type VariantOverload = (
  request: VariantRequest
) => Effect.Effect<string, "variant-error", "variant-service">;
type UndispatchedOverload = (
  request: VariantRequest & { readonly extra: string }
) => Effect.Effect<string, "undispatched-error", "undispatched-service">;
type VariantRequirements<Method> = CreateHttpApiQueryUtilsOptions<
  typeof variantApi,
  readonly ["variants"],
  { readonly work: { readonly choose: Method } }
>["runtime"];
true satisfies Assert<
  Equal<
    VariantRequirements<VariantOverload & VariantMethod>,
    RuntimeInput<"variant-service">
  >
>;
true satisfies Assert<
  Equal<
    VariantRequirements<VariantMethod & VariantOverload & UndispatchedOverload>,
    RuntimeInput<"variant-service">
  >
>;
declare const variantClient: {
  readonly work: {
    readonly choose: VariantMethod & VariantOverload & UndispatchedOverload;
  };
};
declare const variantRunner: RuntimeInput<"variant-service">;
const variant = createHttpApiQueryUtils(variantApi, {
  client: variantClient,
  keyPrefix: ["variants"],
  runtime: variantRunner,
});
type HttpFailurePayload<T> =
  T extends EffectHttpApiQueryError<infer Payload> ? Payload : never;
true satisfies Assert<
  Equal<
    Extract<
      HttpFailurePayload<InferQueryError<typeof variant.work.choose>>,
      "variant-error" | "undispatched-error"
    >,
    "variant-error"
  >
>;
true satisfies Assert<
  Equal<
    Extract<
      HttpFailurePayload<
        InferQueryError<typeof variant.work.choose, "metadata">
      >,
      "variant-error"
    >,
    never
  >
>;

declare const overloadedCustomMethod: (typeof customClient)["user.accounts"]["save"] &
  RawResponseMethod;
const overloadedCustomClient = {
  ...client,
  "user.accounts": { ...client["user.accounts"], save: overloadedCustomMethod },
};
const overloadedCustomUtils = createHttpApiQueryUtils(api, {
  client: overloadedCustomClient,
  keyPrefix: ["app"],
  runtime: extraRunner,
});
const overloadedCustomState = queryClient.getQueryState(
  overloadedCustomUtils["user.accounts"].save.queryKey({
    input: { payload: { id: 1, name: "Ada" } },
  })
);
true satisfies Assert<
  Equal<
    NonNullable<typeof overloadedCustomState>["error"],
    EffectHttpApiQueryError<"custom-save-error"> | null
  >
>;

declare const rawFirstMethod: RawResponseMethod & typeof client.ping;
const rawFirst = createHttpApiQueryUtils(extraApi, {
  client: { ping: rawFirstMethod },
  keyPrefix: ["app"],
});
declare const rawLastMethod: typeof client.ping & RawResponseMethod;
const rawLast = createHttpApiQueryUtils(extraApi, {
  client: { ping: rawLastMethod },
  keyPrefix: ["app"],
});
const rawFirstState = queryClient.getQueryState(rawFirst.ping.queryKey());
const rawLastState = queryClient.getQueryState(rawLast.ping.queryKey());
type NativeRawPing = (request: {
  readonly responseMode: "response-only";
}) => ReturnType<typeof client.ping<"response-only", never>>;
declare const nativeRawLastPing: typeof client.ping & NativeRawPing;
const nativeRawLast = createHttpApiQueryUtils(extraApi, {
  client: { ping: nativeRawLastPing },
  keyPrefix: ["app"],
});
true satisfies Assert<
  Equal<
    InferQueryError<typeof nativeRawLast.ping, "query">,
    InferQueryError<typeof rawFirst.ping, "query">
  >
>;
true satisfies Assert<
  Equal<
    InferQueryError<typeof nativeRawLast.ping, "metadata">,
    InferQueryError<typeof rawFirst.ping, "metadata">
  >
>;
true satisfies Assert<
  Equal<
    NonNullable<typeof rawFirstState>["error"],
    NonNullable<typeof rawLastState>["error"]
  >
>;

const overloadedCustomMutation = new MutationObserver(
  queryClient,
  overloadedCustomUtils["user.accounts"].save.mutationOptions()
).getCurrentResult();
true satisfies Assert<
  Equal<
    typeof overloadedCustomMutation.error,
    EffectHttpApiQueryError<"custom-save-error"> | null
  >
>;

type GetFailure = EffectHttpApiQueryError<
  "not-found" | HttpClientError.HttpClientError | Schema.SchemaError
>;
const getUser = utils["user.accounts"]["get.user"];
const metadata = getUser.metadataOptions({
  input,
  select: (view) => view.data.name,
  retry: (_count, error) => {
    error satisfies GetFailure;
    return false;
  },
  staleTime: (query) => {
    query.state.data?.data satisfies typeof User.Type | undefined;
    query.queryKey satisfies ReturnType<typeof getUser.metadataKey>;
    return 1_000;
  },
});
useQuery(metadata).data satisfies string | undefined;
useSuspenseQuery(metadata).data satisfies string;
usePrefetchQuery(metadata);
type UserMetadata = {
  readonly data: typeof User.Type;
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
};
true satisfies Assert<
  Equal<ReturnType<typeof getUser.metadataKey>[6], "metadata">
>;
const metadataCache = queryClient.getQueryData(getUser.metadataKey({ input }));
true satisfies Assert<Equal<typeof metadataCache, UserMetadata | undefined>>;
const initialMetadata = {
  data: { id: 1, name: "Ada" },
  status: HttpStatus.fromLiteral("OK"),
  headers: { etag: "v1" },
};
const definedMetadata = useQuery(
  getUser.metadataOptions({
    input,
    initialData: initialMetadata,
    select: (view) => view.data.name,
  })
);
true satisfies Assert<Equal<typeof definedMetadata.data, string>>;
declare const optionalMetadata: UserMetadata | undefined;
const optionalMetadataHook = useQuery(
  getUser.metadataOptions({
    input,
    initialData: optionalMetadata,
    select: (view) => view.data.name,
  })
);
true satisfies Assert<
  Equal<typeof optionalMetadataHook.data, string | undefined>
>;
const skippedMetadata = getUser.metadataOptions({
  input: skipToken,
  initialData: initialMetadata,
});
skippedMetadata.queryFn satisfies SkipToken;
skippedMetadata.queryKey satisfies readonly [
  `effect-api-query:v2:${string}`,
  "http",
  "account.api",
  "user.accounts",
  "get.user",
  null,
  "metadata",
];
const skippedMetadataHook = useQuery(skippedMetadata);
true satisfies Assert<
  Equal<typeof skippedMetadataHook.data, UserMetadata | undefined>
>;
getUser.metadataOptions({ input: skipToken }).queryFn satisfies SkipToken;
const conditionalMetadata = getUser.metadataOptions({
  input: hasUser ? input : skipToken,
  select: (view) => view.status,
});
useQuery(conditionalMetadata).data satisfies number | undefined;
const emptyMetadata = queryClient.getQueryData(utils.ping.metadataKey());
true satisfies Assert<Equal<NonNullable<typeof emptyMetadata>["data"], null>>;
const wrappedMetadata = queryClient.getQueryData(
  utils["user.accounts"].wrappedBuffered.metadataKey()
);
true satisfies Assert<
  Equal<
    NonNullable<typeof wrappedMetadata>["data"],
    HttpApiSchema.withHeaders<typeof User.Type, { readonly version: string }>
  >
>;
if (metadataCache !== undefined) {
  // @ts-expect-error Metadata snapshots have readonly status.
  metadataCache.status = HttpStatus.fromLiteral("Created");
  // @ts-expect-error Metadata headers form a readonly string snapshot.
  metadataCache.headers["etag"] = "other";
}
// @ts-expect-error Metadata is available only for query-enabled buffered requests.
utils.upload.metadataOptions();
// @ts-expect-error Metadata adds no infinite-query builder.
getUser.metadataInfiniteOptions();
// @ts-expect-error Metadata adds no mutation builder.
getUser.metadataMutationOptions();
// @ts-expect-error Metadata views retain complete decoded request containers.
getUser.metadataOptions({ input: { params: { id: 1 } } });
// @ts-expect-error Response controls belong to the metadata view.
getUser.metadataKey({ input: { ...input, responseMode: "response-only" } });
// @ts-expect-error Inputless metadata builders cannot be skipped.
utils.ping.metadataOptions(skipToken);
// @ts-expect-error Metadata hash defaults belong to QueryClient.
getUser.metadataOptions({ input: skipToken, queryHash: "other" });
// @ts-expect-error Metadata hash functions belong to QueryClient.
getUser.metadataOptions({ input, queryKeyHashFn: JSON.stringify });
// @ts-expect-error Skipped metadata cannot guarantee suspense execution.
useSuspenseQuery(skippedMetadata);
true satisfies Assert<
  Equal<Extract<"queryHash" | "queryKeyHashFn", keyof typeof metadata>, never>
>;
const metadataServiceState = queryClient.getQueryState(
  overloadedServiceUtils.work.serviceful.metadataKey({
    input: { payload: { id: 1, name: "Ada" } },
  })
);
true satisfies Assert<
  Equal<
    NonNullable<typeof metadataServiceState>["error"],
    EffectHttpApiQueryError<
      | "service-error"
      | "extra-client-error"
      | "tuple-error"
      | HttpClientError.HttpClientError
      | Schema.SchemaError
    > | null
  >
>;
const nativeQuery = getUser.queryOptions({
  input,
  retryDelay: (attemptIndex, error) => {
    attemptIndex satisfies number;
    error satisfies GetFailure;
    return 0;
  },
  select: (user) => user.name,
  retry: (_count, error) => {
    error satisfies GetFailure;
    return false;
  },
  staleTime: (query) => {
    query.state.data satisfies typeof User.Type | undefined;
    query.queryKey satisfies ReturnType<typeof getUser.queryKey>;
    return 1_000;
  },
  refetchInterval: (query) => {
    query.state.error satisfies GetFailure | null;
    return false;
  },
  throwOnError: (error, query) => {
    error satisfies GetFailure;
    query.state.data satisfies typeof User.Type | undefined;
    return true;
  },
});
useQuery(nativeQuery).data satisfies string | undefined;
useSuspenseQuery(nativeQuery).data satisfies string;
usePrefetchQuery(nativeQuery);
queryClient.prefetchQuery(query);
queryClient.invalidateQueries({ queryKey: query.queryKey });
queryClient.refetchQueries({ queryKey: getUser.key() });
// @ts-expect-error HTTP input is consumed before returning Query Core options.
nativeQuery.input;
// @ts-expect-error Query keys belong to the package.
getUser.queryOptions({ input, queryKey: ["other"] });
// @ts-expect-error QueryClient defaults own hashing.
getUser.queryOptions({ input, queryKeyHashFn: () => "other" });
const optionalInitial = (): typeof User.Type | undefined => undefined;
const maybeInitial = useQuery(
  getUser.queryOptions({
    input,
    initialData: optionalInitial,
    select: (user) => user.name,
  })
);
true satisfies Assert<Equal<typeof maybeInitial.data, string | undefined>>;
const definedInitial = useQuery(
  getUser.queryOptions({
    input,
    initialData: () => ({ id: 1, name: "Ada" }),
    select: (user) => user.name,
  })
);
true satisfies Assert<Equal<typeof definedInitial.data, string>>;

// @ts-expect-error Query builders accept options objects.
getUser.queryOptions(skipToken);
// @ts-expect-error Metadata builders accept options objects.
getUser.metadataOptions(skipToken);
const skippedDirect = getUser.queryOptions({ input: skipToken });
skippedDirect.queryFn satisfies SkipToken;
const skippedObject = getUser.queryOptions({
  input: skipToken,
  select: (user) => user.name,
  staleTime: (query) => {
    query.queryKey satisfies readonly [
      `effect-api-query:v2:${string}`,
      "http",
      "account.api",
      "user.accounts",
      "get.user",
      null,
      "query",
    ];
    return 1_000;
  },
  retry: (_count, error) => {
    error satisfies GetFailure;
    return false;
  },
});
skippedObject.queryFn satisfies SkipToken;
useQuery(skippedObject).data satisfies string | undefined;
new QueryObserver(queryClient, skippedObject).getCurrentResult()
  .error satisfies GetFailure | null;
// @ts-expect-error Suspense requires an executable query function.
useSuspenseQuery(skippedDirect);
// @ts-expect-error Prefetch-only hooks require an executable query function.
usePrefetchQuery(skippedObject);
const skippedDefined = useQuery(
  getUser.queryOptions({
    input: skipToken,
    initialData: { id: 1, name: "Ada" },
    select: (user) => user.name,
  })
);
true satisfies Assert<Equal<typeof skippedDefined.data, string | undefined>>;
const skippedOptional = useQuery(
  getUser.queryOptions({ input: skipToken, initialData: optionalInitial })
);
true satisfies Assert<
  Equal<typeof skippedOptional.data, typeof User.Type | undefined>
>;
declare const optionalInitialValue: typeof User.Type | undefined;
const skippedOptionalValue = useQuery(
  getUser.queryOptions({ input: skipToken, initialData: optionalInitialValue })
);
true satisfies Assert<
  Equal<typeof skippedOptionalValue.data, typeof User.Type | undefined>
>;
declare const hasUser: boolean;
const conditional = getUser.queryOptions({
  input: hasUser ? input : skipToken,
  select: (user) => user.name,
});
useQuery(conditional).data satisfies string | undefined;
const conditionalOptionalValue = useQuery(
  getUser.queryOptions({
    input: hasUser ? input : skipToken,
    initialData: optionalInitialValue,
    select: (user) => user.name,
  })
);
true satisfies Assert<
  Equal<typeof conditionalOptionalValue.data, string | undefined>
>;
// @ts-expect-error A conditional request cannot guarantee suspense execution.
useSuspenseQuery(conditional);
// @ts-expect-error Key builders require concrete requests.
getUser.queryKey({ input: skipToken });
// @ts-expect-error Infinite key builders require concrete requests.
getUser.infiniteKey({ input: skipToken });
// @ts-expect-error Mutation builders reject the skip sentinel.
getUser.mutationOptions(skipToken);
// @ts-expect-error Mutation variables require concrete requests.
getUser.mutationOptions().mutationFn(skipToken);
// @ts-expect-error Inputless ordinary builders cannot be skipped.
utils.ping.queryOptions(skipToken);
// @ts-expect-error Inputless object builders cannot be skipped.
utils.ping.queryOptions({ input: skipToken });

const userPages = getUser.infiniteOptions({
  initialPageParam: 0,
  input: (page) => {
    page satisfies number;
    return { ...input, params: { id: page } };
  },
  getNextPageParam: (page, pages, pageParam, pageParams) => {
    page satisfies typeof User.Type;
    pages satisfies (typeof User.Type)[];
    pageParam satisfies number;
    pageParams satisfies number[];
    return pageParam < 3 ? pageParam + 1 : undefined;
  },
  getPreviousPageParam: (_first, _pages, firstParam) =>
    firstParam > 0 ? firstParam - 1 : undefined,
  retryDelay: (attemptIndex, error) => {
    attemptIndex satisfies number;
    error satisfies GetFailure;
    return 0;
  },
  retry: (_count, error) => {
    error satisfies GetFailure;
    return false;
  },
  select: (data) => {
    data.pageParams satisfies number[];
    return data.pages.map((user) => user.name);
  },
});
const infiniteHook = useInfiniteQuery(userPages);
true satisfies Assert<Equal<typeof infiniteHook.data, string[] | undefined>>;
true satisfies Assert<Equal<typeof infiniteHook.error, GetFailure | null>>;
useSuspenseInfiniteQuery(userPages).data satisfies string[];
new InfiniteQueryObserver(queryClient, userPages).getCurrentResult()
  .data satisfies string[] | undefined;
const infiniteCache = queryClient.getQueryData(userPages.queryKey);
true satisfies Assert<
  Equal<
    typeof infiniteCache,
    InfiniteData<typeof User.Type, number> | undefined
  >
>;
const infiniteKeyCache = queryClient.getQueryData(
  getUser.infiniteKey({ input })
);
true satisfies Assert<
  Equal<
    typeof infiniteKeyCache,
    InfiniteData<typeof User.Type, unknown> | undefined
  >
>;
queryClient.setQueryData(userPages.queryKey, (previous) => {
  previous satisfies InfiniteData<typeof User.Type, number> | undefined;
  return previous;
});
// @ts-expect-error Infinite cache entries contain pages and page parameters.
queryClient.setQueryData(userPages.queryKey, { id: 1, name: "Ada" });
// @ts-expect-error Request mappers are consumed before returning Query Core options.
userPages.input;
const fetchPages = getUser.infiniteOptions({
  initialPageParam: 0,
  input: (page) => ({ ...input, params: { id: page } }),
  getNextPageParam: (_page, _pages, cursor) => cursor + 1,
});
queryClient.fetchInfiniteQuery(fetchPages) satisfies Promise<
  InfiniteData<typeof User.Type, number>
>;
queryClient.ensureInfiniteQueryData(fetchPages) satisfies Promise<
  InfiniteData<typeof User.Type, number>
>;
queryClient.prefetchInfiniteQuery(fetchPages);
usePrefetchInfiniteQuery(fetchPages);
const initialPages = { pages: [{ id: 1, name: "Ada" }], pageParams: [0] };
const definedPages = useInfiniteQuery(
  getUser.infiniteOptions({
    initialPageParam: 0,
    input: (page) => ({ ...input, params: { id: page } }),
    getNextPageParam: () => undefined,
    initialData: () => initialPages,
    select: (data) => data.pages.length,
  })
);
true satisfies Assert<Equal<typeof definedPages.data, number>>;
const optionalPages = (): InfiniteData<typeof User.Type, number> | undefined =>
  undefined;
const undefinedPages = useInfiniteQuery(
  getUser.infiniteOptions({
    initialPageParam: 0,
    input: (page) => ({ ...input, params: { id: page } }),
    getNextPageParam: () => undefined,
    initialData: optionalPages,
    select: (data) => data.pages.length,
  })
);
true satisfies Assert<Equal<typeof undefinedPages.data, number | undefined>>;
const skippedPages = getUser.infiniteOptions({
  input: skipToken,
  initialPageParam: 0,
  getNextPageParam: (page, _pages, cursor) => {
    page satisfies typeof User.Type;
    cursor satisfies number;
    return cursor + 1;
  },
  select: (data) => data.pages.map((user) => user.name),
});
skippedPages.queryFn satisfies SkipToken;
skippedPages.queryKey satisfies readonly [
  `effect-api-query:v2:${string}`,
  "http",
  "account.api",
  "user.accounts",
  "get.user",
  null,
  "infinite",
];
useInfiniteQuery(skippedPages).data satisfies string[] | undefined;
// @ts-expect-error Infinite suspense requires an executable query function.
useSuspenseInfiniteQuery(skippedPages);
// @ts-expect-error Infinite prefetch-only hooks require an executable query function.
usePrefetchInfiniteQuery(skippedPages);
const skippedDefinedPages = useInfiniteQuery(
  getUser.infiniteOptions({
    input: skipToken,
    initialPageParam: 0,
    getNextPageParam: () => undefined,
    initialData: initialPages,
    select: (data) => data.pages.length,
  })
);
true satisfies Assert<Equal<typeof skippedDefinedPages.data, number>>;
declare const optionalPageValue:
  | InfiniteData<typeof User.Type, number>
  | undefined;
const optionalSkippedPages = useInfiniteQuery(
  getUser.infiniteOptions({
    input: skipToken,
    initialPageParam: 0,
    getNextPageParam: () => undefined,
    initialData: optionalPageValue,
    select: (data) => data.pages.length,
  })
);
true satisfies Assert<
  Equal<typeof optionalSkippedPages.data, number | undefined>
>;
// @ts-expect-error Infinite skipping requires object options with pagination fields.
getUser.infiniteOptions(skipToken);
getUser.infiniteOptions({
  initialPageParam: 0,
  getNextPageParam: () => undefined,
  // @ts-expect-error Infinite requests must include every decoded request field.
  input: (page: number) => ({ params: { id: page } }),
});
getUser.infiniteOptions({
  initialPageParam: 0,
  getNextPageParam: () => undefined,
  // @ts-expect-error Buffered infinite requests cannot configure SSE decoding.
  input: () => requestWithSseOptions,
});
utils.ping.infiniteOptions({
  initialPageParam: 0,
  getNextPageParam: () => undefined,
  // @ts-expect-error Inputless infinite builders cannot be skipped.
  input: skipToken,
});
getUser.infiniteOptions({
  initialPageParam: 0,
  getNextPageParam: () => undefined,
  input: () => input,
  // @ts-expect-error Infinite query functions belong to the package.
  queryFn: async () => ({ id: 1, name: "Ada" }),
});
const inputlessPages = utils.ping.infiniteOptions({
  initialPageParam: 0,
  getNextPageParam: () => undefined,
});
useInfiniteQuery(inputlessPages).data satisfies
  | InfiniteData<null, number>
  | undefined;

const callbackMutation = getUser.mutationOptions({
  retryDelay: (attemptIndex, error) => {
    attemptIndex satisfies number;
    error satisfies GetFailure;
    return 0;
  },
  onMutate: (request) => ({ previousId: request.params.id }),
  onSuccess: (user, request, result) => {
    user satisfies typeof User.Type;
    request satisfies typeof input;
    result.previousId satisfies number;
  },
  onError: (error, request, result) => {
    error satisfies GetFailure;
    request satisfies typeof input;
    result?.previousId satisfies number | undefined;
  },
  onSettled: (user, error, request, result) => {
    user satisfies typeof User.Type | undefined;
    error satisfies GetFailure | null;
    request satisfies typeof input;
    result?.previousId satisfies number | undefined;
  },
});
new MutationObserver(queryClient, callbackMutation).mutate(
  input
) satisfies Promise<typeof User.Type>;
const mutationHook = useMutation(callbackMutation);
true satisfies Assert<
  Equal<typeof mutationHook.data, typeof User.Type | undefined>
>;
true satisfies Assert<Equal<typeof mutationHook.error, GetFailure | null>>;
mutationHook.variables satisfies typeof input | undefined;
mutationHook.mutateAsync(input, {
  onSuccess: (user, request, result) => {
    user satisfies typeof User.Type;
    request satisfies typeof input;
    result?.previousId satisfies number | undefined;
  },
  onError: (error, request, result) => {
    error satisfies GetFailure;
    request satisfies typeof input;
    result?.previousId satisfies number | undefined;
  },
}) satisfies Promise<typeof User.Type>;
// @ts-expect-error React mutations preserve complete HTTP request containers.
mutationHook.mutate({ params: { id: 1 } });
// @ts-expect-error Mutation keys belong to the package.
getUser.mutationOptions({ mutationKey: ["other"] });
// @ts-expect-error Mutation functions belong to the package.
getUser.mutationOptions({ mutationFn: async () => ({ id: 1, name: "Ada" }) });
const servicePages = serviceUtils.work.serviceful.infiniteOptions({
  initialPageParam: 0,
  input: (id) => ({ payload: { id, name: "Ada" } }),
  getNextPageParam: () => undefined,
});
const servicePagesState = queryClient.getQueryState(servicePages.queryKey);
true satisfies Assert<
  Equal<
    NonNullable<typeof servicePagesState>["error"],
    NonNullable<typeof serviceState>["error"]
  >
>;
const overloadedPages = overloadedCustomUtils[
  "user.accounts"
].save.infiniteOptions({
  initialPageParam: 0,
  input: (id) => ({ payload: { id, name: "Ada" } }),
  getNextPageParam: () => undefined,
});
const overloadedPagesResult = useInfiniteQuery(overloadedPages);
true satisfies Assert<
  Equal<
    typeof overloadedPagesResult.error,
    EffectHttpApiQueryError<"custom-save-error"> | null
  >
>;

const conditionalPages = getUser.infiniteOptions({
  initialPageParam: 0,
  input: hasUser ? (page) => ({ ...input, params: { id: page } }) : skipToken,
  getNextPageParam: (_page, _pages, cursor) => cursor + 1,
  select: (data) => data.pages.length,
});
const conditionalPagesHook = useInfiniteQuery(conditionalPages);
true satisfies Assert<
  Equal<typeof conditionalPagesHook.data, number | undefined>
>;
const optionalConditionalPages = useInfiniteQuery(
  getUser.infiniteOptions({
    initialPageParam: 0,
    input: hasUser ? (page) => ({ ...input, params: { id: page } }) : skipToken,
    getNextPageParam: () => undefined,
    initialData: optionalPageValue,
    select: (data) => data.pages.length,
  })
);
true satisfies Assert<
  Equal<typeof optionalConditionalPages.data, number | undefined>
>;
const definedConditionalPages = useInfiniteQuery(
  getUser.infiniteOptions({
    initialPageParam: 0,
    input: hasUser ? (page) => ({ ...input, params: { id: page } }) : skipToken,
    getNextPageParam: () => undefined,
    initialData: () => initialPages,
    select: (data) => data.pages.length,
  })
);
true satisfies Assert<Equal<typeof definedConditionalPages.data, number>>;
const nullableConditionalPages = getUser.infiniteOptions({
  initialPageParam: null as number | null,
  input: hasUser
    ? (page) => ({ ...input, params: { id: page ?? 0 } })
    : skipToken,
  getNextPageParam: (_page, _pages, cursor) => {
    cursor satisfies number | null;
    return cursor === null ? 1 : cursor + 1;
  },
});
const nullableConditionalPagesHook = useInfiniteQuery(nullableConditionalPages);
true satisfies Assert<
  Equal<
    typeof nullableConditionalPagesHook.data,
    InfiniteData<typeof User.Type, number | null> | undefined
  >
>;
// @ts-expect-error Conditional infinite requests cannot guarantee suspense execution.
useSuspenseInfiniteQuery(conditionalPages);
const pageApi = HttpApi.make("pages").add(
  HttpApiGroup.make("users").add(
    HttpApiEndpoint.get("list", "/users", {
      query: { cursor: Schema.FiniteFromString, filter: Schema.String },
      success: Schema.Struct({
        items: Schema.Array(User),
        nextCursor: Schema.NullOr(Schema.Finite),
      }),
    })
  )
);
declare const pageClient: HttpApiClient.ForApi<typeof pageApi>;
const pageUtils = createHttpApiQueryUtils(pageApi, {
  client: pageClient,
  keyPrefix: ["app"],
});
const filter = "active";
const documentedPages = pageUtils.users.list.infiniteOptions({
  initialPageParam: 0,
  input: (cursor) => ({ query: { cursor, filter } }),
  getNextPageParam: (page) => page.nextCursor ?? undefined,
  select: (data) => data.pages.flatMap((page) => page.items),
});
const documentedResult = useInfiniteQuery(documentedPages);
true satisfies Assert<
  Equal<typeof documentedResult.data, (typeof User.Type)[] | undefined>
>;

// @ts-expect-error A caller hash cannot override generated HTTP cache identity.
getUser.queryOptions({ input, queryHash: "shared" });
// @ts-expect-error Skipped options reserve the operation-level cache identity.
getUser.queryOptions({ input: skipToken, queryHash: "shared" });
getUser.infiniteOptions({
  initialPageParam: 0,
  input: () => input,
  getNextPageParam: () => undefined,
  // @ts-expect-error A caller hash cannot merge ordinary and infinite caches.
  queryHash: "shared",
});

true satisfies Assert<
  Equal<
    Extract<
      "queryKeyHashFn" | "queryHash",
      | keyof typeof userPages
      | keyof typeof skippedPages
      | keyof typeof conditionalPages
      | keyof ReturnType<typeof getUser.queryOptions>
    >,
    never
  >
>;

getUser.infiniteOptions({
  initialPageParam: 0,
  input: () => input,
  getNextPageParam: () => undefined,
  // @ts-expect-error QueryClient defaults own hashing.
  queryKeyHashFn: JSON.stringify,
});

const httpPolicy = {
  paths: {
    "user.accounts.get.user": {
      query: {
        enabled: (query) => query.queryKey[0] === utils.key()[0],
        refetchInterval: (query) => {
          query.queryKey[0] satisfies `effect-api-query:v2:${string}`;
          return 500;
        },
      },
      metadata: {
        interceptors: [
          async ({ next }) => {
            const result = await next();
            result.data.id satisfies number;
            result.status satisfies number;
            // @ts-expect-error Metadata data retains its decoded shape.
            result.data satisfies string;
            return result;
          },
        ],
      },
      mutation: {
        invalidates: ({ data, input }) => {
          data.id satisfies number;
          input.params.id satisfies number;
          // @ts-expect-error Input retains decoded request parts.
          input.id;
          return [{ queryKey: ["user"] }];
        },
        onSuccess: (data, variables) => {
          data.id satisfies number;
          variables.params.id satisfies number;
          // @ts-expect-error Variables retain decoded request parts.
          variables.id;
        },
      },
    },
  },
} satisfies UtilsConfiguration<typeof utils>;
configureUtils(utils, httpPolicy);
configureUtils(utils, {
  paths: {
    // @ts-expect-error HTTP policy scopes use literal group identifiers.
    users: {},
  },
});
// @ts-expect-error A buffered HTTP leaf does not support a live view.
configureUtils(utils["user.accounts"]["get.user"], { live: {} });
