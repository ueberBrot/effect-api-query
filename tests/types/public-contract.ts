// fallow-ignore-file code-duplication
import {
  type InfiniteData,
  MutationObserver,
  QueryClient,
  QueryObserver,
  InfiniteQueryObserver,
  type QueryFunction,
  skipToken as queryCoreSkipToken,
} from "@tanstack/query-core";
import {
  skipToken as reactQuerySkipToken,
  useInfiniteQuery,
  usePrefetchInfiniteQuery,
  usePrefetchQuery,
  useQuery,
  useSuspenseInfiniteQuery,
  useSuspenseQuery,
} from "@tanstack/react-query";
import {
  createRpcQueryUtils,
  EffectRpcQueryEmptyStreamError,
  EffectRpcQueryError,
  EffectRpcQueryKeyError,
  skipToken,
  type CreateRpcQueryUtilsOptions,
  type EffectRpcQueryConfigError,
  type EffectRpcQueryConfigErrorCode,
  type EffectRpcQueryKeyErrorCode,
  type JsonValue,
  type KeyEncoder,
  type QueryData,
  type RpcQueryUtils,
  type RunPromiseExit,
  type SkipToken,
} from "@ueberbrot/effect-api-query";
import { Context, Effect, Schema } from "effect";
import type { Redacted } from "effect";
import { Rpc, RpcClient, RpcGroup, RpcMiddleware } from "effect/rpc";

class AuthMiddleware extends RpcMiddleware.Service<AuthMiddleware>()(
  "AuthMiddleware",
  {
    error: Schema.Literal("unauthorized"),
  }
) {}

const GetUser = Rpc.make("users.get", {
  payload: {
    id: Schema.Finite,
    locale: Schema.String.pipe(
      Schema.optionalKey,
      Schema.withConstructorDefault(Effect.succeed("en"))
    ),
  },
  success: Schema.Struct({ id: Schema.Finite, name: Schema.String }),
  error: Schema.Literal("not-found"),
});

const Ping = Rpc.make("health.ping", { success: Schema.Void });
const ListPages = Rpc.make("users.pages", {
  payload: {
    cursor: Schema.Int,
    locale: Schema.String.pipe(
      Schema.optionalKey,
      Schema.withConstructorDefault(Effect.succeed("en"))
    ),
  },
  success: Schema.Struct({
    nextCursor: Schema.NullOr(Schema.Int),
    users: Schema.Array(Schema.Struct({ id: Schema.Int, name: Schema.String })),
  }),
  error: Schema.Literal("page-failure"),
});
const Secure = Rpc.make("admin.secure", {
  success: Schema.String,
}).middleware(AuthMiddleware);
const Watch = Rpc.make("events.watch", {
  payload: {
    channel: Schema.String,
    locale: Schema.String.pipe(
      Schema.optionalKey,
      Schema.withConstructorDefault(Effect.succeed("en"))
    ),
  },
  success: Schema.String,
  error: Schema.Literal("watch-failure"),
  stream: true,
})
  .setError(Schema.Literal("watch-rpc-failure"))
  .middleware(AuthMiddleware);
const AuditWatch = Rpc.make("events.audit.watch", {
  success: Schema.String,
  stream: true,
});
const FindProject = Rpc.make("projects.by-id.find", {
  payload: { id: Schema.String },
  success: Schema.Struct({ id: Schema.String }),
});
const ProjectHealth = Rpc.make("projects.health.ping", {
  success: Schema.Void,
});
const ProjectWatch = Rpc.make("projects.watch", {
  success: Schema.String,
  stream: true,
});
const BracketOnly = Rpc.make("billing-history.list all", {
  payload: { accountId: Schema.String },
  success: Schema.Array(Schema.String),
});

class EncodingService extends Context.Service<
  EncodingService,
  { readonly suffix: string }
>()("EncodingService") {}

const BasePayload = Schema.Struct({ value: Schema.String });
const ServicefulPayload = BasePayload.pipe(
  Schema.middlewareEncoding<typeof BasePayload, EncodingService>((encoding) =>
    Effect.flatMap(EncodingService, () => encoding)
  )
);
const Serviceful = Rpc.make("encoding.serviceful", {
  payload: ServicefulPayload,
  success: Schema.String,
});
const Secret = Rpc.make("secrets.read", {
  payload: { secret: Schema.Redacted(Schema.String) },
  success: Schema.String,
});
const SecretList = Rpc.make("secrets.list", {
  payload: Schema.Array(
    Schema.Union([Schema.String, Schema.Redacted(Schema.String)])
  ),
  success: Schema.String,
});

interface RecursiveSecret {
  readonly children: readonly RecursiveSecret[];
  readonly secret: Redacted.Redacted<string>;
}
const RecursiveSecret = Schema.Struct({
  children: Schema.Array(
    Schema.suspend(
      (): Schema.Codec<RecursiveSecret, unknown> => RecursiveSecret
    )
  ),
  secret: Schema.RedactedFromValue(Schema.String),
});
const recursiveSecretGroup = RpcGroup.make(
  Rpc.make("recursive.read", {
    payload: RecursiveSecret,
    success: Schema.String,
  })
);
declare const recursiveSecretClient: RpcClient.RpcClient.Flat<
  RpcGroup.Rpcs<typeof recursiveSecretGroup>
>;
// @ts-expect-error recursive redacted payloads require a safe key encoder
createRpcQueryUtils(recursiveSecretGroup, {
  client: recursiveSecretClient,
  keyPrefix: ["app"],
});
createRpcQueryUtils(recursiveSecretGroup, {
  client: recursiveSecretClient,
  keyPrefix: ["app"],
  keyEncoders: { "recursive.read": () => "subject" },
});

const nestedSecretGroup = RpcGroup.make(
  Rpc.make("nested.read", {
    payload: Schema.Struct({
      value: Schema.Union([
        Schema.String,
        Schema.Struct({
          value: Schema.String,
          secret: Schema.RedactedFromValue(Schema.String),
        }),
      ]),
    }),
    success: Schema.String,
  })
);
declare const nestedSecretClient: RpcClient.RpcClient.Flat<
  RpcGroup.Rpcs<typeof nestedSecretGroup>
>;
// @ts-expect-error nested redacted payloads require a safe encoder even when assignable to an ancestor
createRpcQueryUtils(nestedSecretGroup, {
  client: nestedSecretClient,
  keyPrefix: ["app"],
});

class ClassPayload extends Schema.Class<
  ClassPayload,
  { readonly brand: unique symbol }
>("ClassPayload")({
  id: Schema.Finite,
}) {}
const ClassRead = Rpc.make("classes.read", {
  payload: ClassPayload,
  success: Schema.String,
});

const classConstructorInput: Rpc.PayloadConstructor<typeof ClassRead> = {
  id: 1,
};
const nominalClassPayload = new ClassPayload(classConstructorInput);
nominalClassPayload satisfies Rpc.Payload<typeof ClassRead>;
// @ts-expect-error Decoded class payloads require a branded instance.
classConstructorInput satisfies Rpc.Payload<typeof ClassRead>;

const group = RpcGroup.make(
  GetUser,
  ListPages,
  Ping,
  Secure,
  Watch,
  AuditWatch,
  FindProject,
  ProjectHealth,
  ProjectWatch,
  BracketOnly
);
type Rpcs = RpcGroup.Rpcs<typeof group>;

declare const client: RpcClient.RpcClient.Flat<Rpcs>;

const keyPrefix = ["app"] as const;
const options: CreateRpcQueryUtilsOptions<typeof group, typeof keyPrefix> = {
  client,
  keyPrefix,
};

// @ts-expect-error key prefixes must contain at least one value
createRpcQueryUtils(group, { client, keyPrefix: [] as const });
createRpcQueryUtils(group, {
  client,
  // @ts-expect-error key prefixes accept only strict JSON values
  keyPrefix: ["app", new Date(0)] as const,
});

const utils = createRpcQueryUtils(group, options);
export type PublicContractUtils = typeof utils;
const typedUtils: RpcQueryUtils<typeof group, typeof keyPrefix> = utils;
void typedUtils;

type Equal<Left, Right> =
  (<Value>() => Value extends Left ? 1 : 2) extends <
    Value,
  >() => Value extends Right ? 1 : 2
    ? true
    : false;
type Assert<Condition extends true> = Condition;
type ExpectedLeafInterface =
  | "call"
  | "effect"
  | "infiniteKey"
  | "infiniteOptions"
  | "key"
  | "queryFilter"
  | "mutationKey"
  | "mutationOptions"
  | "queryKey"
  | "queryOptions";
type ExactLeafInterface = Assert<
  Equal<
    keyof (typeof utils)["projects"]["by-id"]["find"],
    ExpectedLeafInterface
  >
>;

const exactLeafInterface: ExactLeafInterface = true;
type ExpectedStreamLeafInterface =
  | "key"
  | "queryFilter"
  | "liveKey"
  | "liveOptions"
  | "toStream"
  | "streamedKey"
  | "streamedOptions";
type ExactStreamLeafInterface = Assert<
  Equal<keyof (typeof utils)["events"]["watch"], ExpectedStreamLeafInterface>
>;
const exactStreamLeafInterface: ExactStreamLeafInterface = true;
const projectKey = utils.projects["by-id"].find.queryKey({
  input: { id: "project-1" },
});
const projectPing = utils.projects.health.ping.queryOptions();
true satisfies Assert<
  Equal<
    keyof typeof projectPing,
    "queryFn" | "queryKey" | "select" | "retry" | "retryDelay" | "throwOnError"
  >
>;
const omittedInputlessArguments: Parameters<
  typeof utils.health.ping.queryOptions
> = [];
void omittedInputlessArguments;
const bracketOnly = utils["billing-history"]["list all"].queryOptions({
  input: { accountId: "account-1" },
});
void [
  exactLeafInterface,
  exactStreamLeafInterface,
  projectKey,
  projectPing,
  bracketOnly,
];

const jsonValue: JsonValue = { nested: [true, null, 1, "value"] };
const keyEncoder: KeyEncoder<typeof GetUser> = (payload) => ({
  id: payload.id,
});
const classKeyEncoder: KeyEncoder<typeof ClassRead> = (payload) => {
  payload satisfies ClassPayload;
  return { id: payload.id };
};
const runPromiseExit: RunPromiseExit = Effect.runPromiseExit;
const queryData: QueryData<void> = null;
const configCode: EffectRpcQueryConfigErrorCode = "InvalidMaxChunks";
const keyCode: EffectRpcQueryKeyErrorCode = "InvalidKeyValue";
void [
  jsonValue,
  keyEncoder,
  classKeyEncoder,
  runPromiseExit,
  queryData,
  configCode,
  keyCode,
];

createRpcQueryUtils(group, {
  client,
  keyEncoders: {
    // @ts-expect-error payloadless operations have no payload identity to override
    "health.ping": () => null,
  },
  keyPrefix,
});

createRpcQueryUtils(group, {
  client,
  keyEncoders: {
    "events.watch": (payload) => {
      payload satisfies { readonly channel: string; readonly locale?: string };
      return { channel: payload.channel, locale: payload.locale ?? "en" };
    },
  },
  keyPrefix,
});

createRpcQueryUtils(group, {
  client,
  keyEncoders: {
    // @ts-expect-error encoder configuration is keyed by literal payload-bearing RPC tags
    "users.missing": () => null,
  },
  keyPrefix,
});

createRpcQueryUtils(group, {
  client,
  keyEncoders: {
    // @ts-expect-error key encoders must return synchronously
    "users.get": async (payload) => ({ id: payload.id }),
  },
  keyPrefix,
});

createRpcQueryUtils(group, {
  client,
  keyEncoders: {
    // @ts-expect-error Effect-returning key encoders are outside the public contract
    "users.get": (payload) => Effect.succeed({ id: payload.id }),
  },
  keyPrefix,
});

type WatchStreamError =
  | EffectRpcQueryConfigError
  | EffectRpcQueryError<"unauthorized" | "watch-failure" | "watch-rpc-failure">;

const queryClient = new QueryClient();

const streamedOptions = utils.events.watch.streamedOptions({
  maxChunks: 50,
  input: { channel: "news" },
  meta: { source: "fixture" },
  networkMode: "offlineFirst",
  refetchMode: "append",
  retryDelay: (attemptIndex, error) => {
    attemptIndex satisfies number;
    error satisfies WatchStreamError;
    return 0;
  },
  retry: (_count, error) => {
    error satisfies WatchStreamError;
    return false;
  },
  select: (values) => values.join(", "),
});
const streamedHook = useQuery(streamedOptions);
const streamedHookData: string | undefined = streamedHook.data;
streamedHook.error satisfies WatchStreamError | null;
const streamedResult: Promise<string> = queryClient.query(streamedOptions);
const streamedKey = utils.events.watch.streamedKey({
  input: { channel: "news" },
  maxChunks: "unbounded",
});
streamedKey satisfies readonly [
  `effect-api-query:v2:${string}`,
  "rpc",
  "events",
  "watch",
  null,
  "streamed",
  ...unknown[],
];
const cachedStream = queryClient.getQueryData(
  utils.events.watch.streamedKey({
    input: { channel: "news" },
    maxChunks: "unbounded",
  })
);
cachedStream satisfies ReadonlyArray<string> | undefined;
const boundedStreamKey = utils.events.watch.streamedKey({
  input: { channel: "news" },
  maxChunks: 2,
  refetchMode: "append",
});
const boundedStreamData = queryClient.getQueryData(boundedStreamKey);
boundedStreamData satisfies ReadonlyArray<string> | undefined;
queryClient.setQueryData(boundedStreamKey, ["latest"]);
queryClient.getQueryState(boundedStreamKey)?.error satisfies
  | WatchStreamError
  | null
  | undefined;
utils.events.watch.streamedKey({
  input: { channel: "news" },
  maxChunks: "unbounded",
  refetchMode: "reset",
});
utils.events.audit.watch.streamedKey({ maxChunks: "unbounded" });
utils.events.audit.watch.streamedKey({ maxChunks: 2, refetchMode: "replace" });
utils.events.audit.watch.streamedKey({
  maxChunks: "unbounded",
  refetchMode: undefined,
});
queryClient.getQueryData(
  utils.events.audit.watch.streamedKey({ maxChunks: 2 })
) satisfies ReadonlyArray<string> | undefined;
utils.events.watch.streamedKey({
  input: { channel: "news" },
  maxChunks: "unbounded",
  // @ts-expect-error refetch policy is one of the declared modes
  refetchMode: "unknown",
});
// @ts-expect-error accumulation bounds are numeric
utils.events.audit.watch.streamedKey({ maxChunks: "2" });
// @ts-expect-error a payload-bearing key still requires constructor input
utils.events.watch.streamedKey({ maxChunks: "unbounded" });
// @ts-expect-error live keys have no accumulation policy
utils.events.watch.liveKey({ input: { channel: "news" }, maxChunks: 2 });
queryClient.invalidateQueries({ queryKey: streamedKey });
queryClient.refetchQueries({ queryKey: streamedKey });
void [streamedHookData, streamedResult];

const liveOptions = utils.events.watch.liveOptions({
  input: { channel: "news" },
  retryDelay: (attemptIndex, error) => {
    attemptIndex satisfies number;
    error satisfies EffectRpcQueryEmptyStreamError | WatchStreamError;
    return 0;
  },
  select: (value) => value.length,
});
const liveHook = useQuery(liveOptions);
const liveHookData: number | undefined = liveHook.data;
liveHook.error satisfies
  | EffectRpcQueryEmptyStreamError
  | WatchStreamError
  | null;
const liveResult: Promise<number> = queryClient.query(liveOptions);
const liveKey = utils.events.watch.liveKey({ input: { channel: "news" } });
liveKey satisfies readonly [
  `effect-api-query:v2:${string}`,
  "rpc",
  "events",
  "watch",
  null,
  "live",
  unknown,
  unknown?,
];
// @ts-expect-error the optional policy slot breaks the previous exact-length RPC tuple
liveKey satisfies readonly [
  `effect-api-query:v2:${string}`,
  "rpc",
  "events",
  "watch",
  null,
  "live",
  unknown,
];
const inputlessCompatibilityKey = utils.events.audit.watch.liveKey();
// @ts-expect-error inputless default keys also expose the optional policy slot
inputlessCompatibilityKey satisfies readonly [
  `effect-api-query:v2:${string}`,
  "rpc",
  "events",
  "audit",
  "watch",
  null,
  "live",
];
const cachedLive = queryClient.getQueryData(liveKey);
cachedLive satisfies string | undefined;
void [liveHookData, liveResult];

const initializedStream = useQuery(
  utils.events.watch.streamedOptions({
    maxChunks: "unbounded",
    initialData: ["initial"],
    input: { channel: "news" },
    select: (values) => values.join(", "),
  })
);
initializedStream.data satisfies string;
const initializedLive = useQuery(
  utils.events.watch.liveOptions({
    initialData: "initial",
    input: { channel: "news" },
    select: (value) => value.length,
  })
);
initializedLive.data satisfies number;

const normalizedLiveGroup = RpcGroup.make(
  Rpc.make("values.undefined", { success: Schema.Undefined, stream: true }),
  Rpc.make("values.void", { success: Schema.Void, stream: true }),
  Rpc.make("values.null", { success: Schema.Null, stream: true }),
  Rpc.make("values.optional", {
    success: Schema.UndefinedOr(Schema.String),
    stream: true,
  })
);
declare const normalizedLiveClient: RpcClient.RpcClient.Flat<
  RpcGroup.Rpcs<typeof normalizedLiveGroup>
>;
const normalizedLiveUtils = createRpcQueryUtils(normalizedLiveGroup, {
  client: normalizedLiveClient,
  keyPrefix,
});
createRpcQueryUtils(normalizedLiveGroup, {
  client: normalizedLiveClient,
  keyPrefix,
  // @ts-expect-error Inputless RPC groups reject even an empty encoder map.
  keyEncoders: {},
});
true satisfies Assert<Equal<QueryData<string | undefined>, string | null>>;
true satisfies Assert<Equal<QueryData<void>, null>>;
const undefinedLiveResult = queryClient.query(
  normalizedLiveUtils.values.undefined.liveOptions()
);
true satisfies Assert<Equal<typeof undefinedLiveResult, Promise<null>>>;
const voidLiveResult = queryClient.query(
  normalizedLiveUtils.values.void.liveOptions()
);
true satisfies Assert<Equal<typeof voidLiveResult, Promise<null>>>;
const nullLiveResult = queryClient.query(
  normalizedLiveUtils.values.null.liveOptions()
);
true satisfies Assert<Equal<typeof nullLiveResult, Promise<null>>>;
const optionalLiveKey = normalizedLiveUtils.values.optional.liveKey();
const cachedOptionalLive = queryClient.getQueryData(optionalLiveKey);
true satisfies Assert<
  Equal<typeof cachedOptionalLive, string | null | undefined>
>;
const cachedUndefinedLive = queryClient.getQueryData(
  normalizedLiveUtils.values.undefined.liveKey()
);
true satisfies Assert<Equal<typeof cachedUndefinedLive, null | undefined>>;
queryClient.setQueryData(optionalLiveKey, null);
const initializedNormalizedLive = useQuery(
  normalizedLiveUtils.values.optional.liveOptions({
    initialData: null,
    select: (value) => {
      true satisfies Assert<Equal<typeof value, string | null>>;
      return value === null ? 0 : value.length;
    },
  })
);
true satisfies Assert<Equal<typeof initializedNormalizedLive.data, number>>;
const initializedUndefinedLive = useQuery(
  normalizedLiveUtils.values.undefined.liveOptions({ initialData: () => null })
);
true satisfies Assert<Equal<typeof initializedUndefinedLive.data, null>>;
const optionalNormalizedInitial = useQuery(
  normalizedLiveUtils.values.optional.liveOptions({
    initialData: () => undefined,
  })
);
true satisfies Assert<
  Equal<typeof optionalNormalizedInitial.data, string | null | undefined>
>;
const accumulatedUndefined = queryClient.query(
  normalizedLiveUtils.values.undefined.streamedOptions({
    maxChunks: "unbounded",
    initialData: [undefined],
  })
);
true satisfies Assert<
  Equal<typeof accumulatedUndefined, Promise<readonly undefined[]>>
>;

declare const clientFailureClient: RpcClient.RpcClient.Flat<
  Rpcs,
  "client-failure"
>;
const clientFailureUtils = createRpcQueryUtils<
  typeof group,
  typeof keyPrefix,
  "client-failure"
>(group, { client: clientFailureClient, keyPrefix });
clientFailureUtils.events.watch.streamedOptions({
  maxChunks: "unbounded",
  input: { channel: "news" },
  retry: (_count, error) => {
    error satisfies
      | EffectRpcQueryConfigError
      | EffectRpcQueryError<
          | "client-failure"
          | "unauthorized"
          | "watch-failure"
          | "watch-rpc-failure"
        >;
    return false;
  },
});

const skippedStreamed = utils.events.watch.streamedOptions({
  maxChunks: "unbounded",
  input: skipToken,
});
skippedStreamed.queryFn satisfies typeof queryCoreSkipToken;
const skippedLive = utils.events.watch.liveOptions({ input: skipToken });
skippedLive.queryFn satisfies typeof queryCoreSkipToken;
useQuery(skippedStreamed);
useQuery(skippedLive);
// @ts-expect-error suspense queries cannot use a skipped stream
useSuspenseQuery(skippedStreamed);
// @ts-expect-error suspense queries cannot use a skipped live stream
useSuspenseQuery(skippedLive);

const payloadlessStreamed = utils.events.audit.watch.streamedOptions({
  maxChunks: "unbounded",
});
const payloadlessLive = utils.events.audit.watch.liveOptions();
queryClient.query(payloadlessStreamed);
queryClient.query(payloadlessLive);

// @ts-expect-error payload-bearing streaming queries require input or skipToken
utils.events.watch.streamedOptions({ maxChunks: "unbounded" });
// @ts-expect-error payload-bearing live queries require input or skipToken
utils.events.watch.liveOptions({});
const payloadlessStreamInput = {
  maxChunks: "unbounded" as const,
  input: undefined,
};
// @ts-expect-error payloadless streaming queries omit input
utils.events.audit.watch.streamedOptions(payloadlessStreamInput);
// @ts-expect-error payloadless live queries omit input
utils.events.audit.watch.liveOptions({ input: undefined });
utils.events.watch.streamedOptions({
  maxChunks: "unbounded",
  input: { channel: "news" },
  // @ts-expect-error the package owns the streamed query function
  queryFn: async () => [],
});
utils.events.watch.liveOptions({
  input: { channel: "news" },
  // @ts-expect-error the package owns the live query key
  queryKey: ["custom"],
});
utils.events.watch.liveOptions({
  input: { channel: "news" },
  // @ts-expect-error live queries do not accept accumulated-stream refetch modes
  refetchMode: "append",
});

const infiniteOptions = utils.users.pages.infiniteOptions({
  getNextPageParam: (lastPage, allPages, lastPageParam, allPageParams) => {
    lastPage satisfies {
      readonly nextCursor: number | null;
      readonly users: ReadonlyArray<{
        readonly id: number;
        readonly name: string;
      }>;
    };
    allPages satisfies ReadonlyArray<typeof lastPage>;
    lastPageParam satisfies number;
    allPageParams satisfies ReadonlyArray<number>;
    return lastPage.nextCursor ?? undefined;
  },
  getPreviousPageParam: (
    _firstPage,
    _allPages,
    firstPageParam,
    allPageParams
  ) => {
    firstPageParam satisfies number;
    allPageParams satisfies ReadonlyArray<number>;
    return firstPageParam > 0 ? firstPageParam - 1 : undefined;
  },
  initialPageParam: 0,
  input: (cursor: number) => ({ cursor }),
  meta: { source: "fixture" },
  networkMode: "offlineFirst",
  retry: (_count, error) => {
    error satisfies
      | EffectRpcQueryError<"page-failure">
      | EffectRpcQueryKeyError;
    return false;
  },
  retryDelay: (attemptIndex, error) => {
    attemptIndex satisfies number;
    error satisfies
      | EffectRpcQueryError<"page-failure">
      | EffectRpcQueryKeyError;
    return 0;
  },
  select: (data) =>
    data.pages.flatMap((page) => page.users.map((user) => user.name)),
});
const infiniteHook = useInfiniteQuery(infiniteOptions);
const infiniteHookData: ReadonlyArray<string> | undefined = infiniteHook.data;
true satisfies Assert<
  Equal<
    typeof infiniteHook.error,
    EffectRpcQueryError<"page-failure"> | EffectRpcQueryKeyError | null
  >
>;
void infiniteHookData;

const fetchableInfiniteOptions = utils.users.pages.infiniteOptions({
  getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  initialPageParam: 0,
  input: (cursor: number) => ({ cursor }),
});
const fetchedPages: Promise<
  InfiniteData<
    {
      readonly nextCursor: number | null;
      readonly users: ReadonlyArray<{
        readonly id: number;
        readonly name: string;
      }>;
    },
    number
  >
> = queryClient.infiniteQuery(fetchableInfiniteOptions);
void fetchedPages;
usePrefetchInfiniteQuery(fetchableInfiniteOptions);

const initialInfiniteData = {
  pages: [{ nextCursor: null, users: [] }],
  pageParams: [0],
};
const initializedInfiniteOptions = utils.users.pages.infiniteOptions({
  getNextPageParam: () => undefined,
  initialData: () => initialInfiniteData,
  initialPageParam: 0,
  input: (cursor: number) => ({ cursor }),
  select: (data) => data.pages.length,
});
const initializedInfiniteHook = useInfiniteQuery(initializedInfiniteOptions);
true satisfies Assert<Equal<typeof initializedInfiniteHook.data, number>>;
const maybeInitialInfiniteData = ():
  | InfiniteData<Rpc.Success<typeof ListPages>, number>
  | undefined => undefined;
const maybeInitializedInfiniteHook = useInfiniteQuery(
  utils.users.pages.infiniteOptions({
    getNextPageParam: () => undefined,
    initialData: maybeInitialInfiniteData,
    initialPageParam: 0,
    input: (cursor: number) => ({ cursor }),
    select: (data) => data.pages.length,
  })
);
true satisfies Assert<
  Equal<typeof maybeInitializedInfiniteHook.data, number | undefined>
>;

const infiniteKey = utils.users.pages.infiniteKey({ input: { cursor: 0 } });
infiniteKey satisfies readonly [
  `effect-api-query:v2:${string}`,
  "rpc",
  "users",
  "pages",
  null,
  "infinite",
  unknown,
];
const cachedPages = queryClient.getQueryData(fetchableInfiniteOptions.queryKey);
cachedPages?.pageParams satisfies ReadonlyArray<number> | undefined;
cachedPages?.pages satisfies
  | ReadonlyArray<{
      readonly nextCursor: number | null;
      readonly users: ReadonlyArray<{
        readonly id: number;
        readonly name: string;
      }>;
    }>
  | undefined;
queryClient.invalidateQueries({ queryKey: infiniteKey });
queryClient.refetchQueries({ queryKey: fetchableInfiniteOptions.queryKey });

const skippedInfinite = utils.users.pages.infiniteOptions({
  getNextPageParam: () => undefined,
  initialPageParam: 0,
  input: skipToken,
});
skippedInfinite.queryFn satisfies typeof queryCoreSkipToken;
useInfiniteQuery(skippedInfinite);
// @ts-expect-error suspense infinite queries cannot use the skip sentinel
useSuspenseInfiniteQuery(skippedInfinite);
// @ts-expect-error prefetch-only infinite hooks cannot use the skip sentinel
usePrefetchInfiniteQuery(skippedInfinite);

const initializedSkippedInfiniteOptions = utils.users.pages.infiniteOptions({
  getNextPageParam: () => undefined,
  initialData: initialInfiniteData,
  initialPageParam: 0,
  input: skipToken,
  select: (data) => data.pages.length,
});
initializedSkippedInfiniteOptions.queryFn satisfies SkipToken;
const initializedSkippedInfiniteHook = useInfiniteQuery(
  initializedSkippedInfiniteOptions
);
true satisfies Assert<
  Equal<typeof initializedSkippedInfiniteHook.data, number>
>;

declare const canLoadPages: boolean;
const conditionalInfiniteOptions = utils.users.pages.infiniteOptions({
  getNextPageParam: (page, _pages, cursor) => {
    page satisfies Rpc.Success<typeof ListPages>;
    cursor satisfies number;
    return page.nextCursor ?? undefined;
  },
  initialPageParam: 0,
  input: canLoadPages ? (cursor: number) => ({ cursor }) : skipToken,
  retry: (_count, error) => {
    error satisfies
      | EffectRpcQueryError<"page-failure">
      | EffectRpcQueryKeyError;
    return false;
  },
  staleTime: (query) => {
    query.queryKey satisfies
      | readonly [
          `effect-api-query:v2:${string}`,
          "rpc",
          "users",
          "pages",
          null,
          "infinite",
        ]
      | readonly [
          `effect-api-query:v2:${string}`,
          "rpc",
          "users",
          "pages",
          null,
          "infinite",
          unknown,
        ];
    return 30_000;
  },
  select: (data) => data.pages.length,
});
conditionalInfiniteOptions.queryFn satisfies
  | QueryFunction<
      Rpc.Success<typeof ListPages>,
      typeof conditionalInfiniteOptions.queryKey,
      number
    >
  | SkipToken;
const conditionalInfiniteHook = useInfiniteQuery(conditionalInfiniteOptions);
true satisfies Assert<
  Equal<typeof conditionalInfiniteHook.data, number | undefined>
>;
new InfiniteQueryObserver(
  queryClient,
  conditionalInfiniteOptions
).getCurrentResult().data satisfies number | undefined;
// @ts-expect-error conditional input may produce a skipped query function
conditionalInfiniteOptions.queryFn satisfies QueryFunction<
  Rpc.Success<typeof ListPages>
>;
// @ts-expect-error suspense infinite queries require an executable query function
useSuspenseInfiniteQuery(conditionalInfiniteOptions);
// @ts-expect-error prefetch-only infinite hooks require an executable query function
usePrefetchInfiniteQuery(conditionalInfiniteOptions);

const initializedConditionalInfiniteHook = useInfiniteQuery(
  utils.users.pages.infiniteOptions({
    getNextPageParam: () => undefined,
    initialData: () => initialInfiniteData,
    initialPageParam: 0,
    input: canLoadPages ? (cursor: number) => ({ cursor }) : skipToken,
    select: (data) => data.pages.length,
  })
);
true satisfies Assert<
  Equal<typeof initializedConditionalInfiniteHook.data, number>
>;
declare const optionalInfiniteData:
  | InfiniteData<Rpc.Success<typeof ListPages>, number>
  | undefined;
const maybeInitializedConditionalInfiniteHook = useInfiniteQuery(
  utils.users.pages.infiniteOptions({
    getNextPageParam: () => undefined,
    initialData: optionalInfiniteData,
    initialPageParam: 0,
    input: canLoadPages ? (cursor: number) => ({ cursor }) : skipToken,
    select: (data) => data.pages.length,
  })
);
true satisfies Assert<
  Equal<typeof maybeInitializedConditionalInfiniteHook.data, number | undefined>
>;
const maybeInitializedSkippedInfiniteHook = useInfiniteQuery(
  utils.users.pages.infiniteOptions({
    getNextPageParam: () => undefined,
    initialData: maybeInitialInfiniteData,
    initialPageParam: 0,
    input: skipToken,
    select: (data) => data.pages.length,
  })
);
true satisfies Assert<
  Equal<typeof maybeInitializedSkippedInfiniteHook.data, number | undefined>
>;
declare const initialCursor: number | null;
const conditionalNullablePages = utils.users.pages.infiniteOptions({
  getNextPageParam: (page, _pages, cursor) => {
    true satisfies Assert<Equal<typeof cursor, number | null>>;
    return page.nextCursor;
  },
  initialPageParam: initialCursor,
  input: canLoadPages
    ? (cursor: number | null) => ({ cursor: cursor ?? 0 })
    : skipToken,
});
const conditionalNullableHook = useInfiniteQuery(conditionalNullablePages);
true satisfies Assert<
  Equal<
    typeof conditionalNullableHook.data,
    InfiniteData<Rpc.Success<typeof ListPages>, number | null> | undefined
  >
>;
// @ts-expect-error infinite-query input is consumed for conditional inputs
conditionalInfiniteOptions.input;
// @ts-expect-error infinite skipping requires object options with pagination fields
utils.users.pages.infiniteOptions(skipToken);

const payloadlessInfinite = utils.health.ping.infiniteOptions({
  getNextPageParam: () => undefined,
  initialPageParam: 0,
});
const payloadlessPages: Promise<InfiniteData<null, number>> =
  queryClient.infiniteQuery(payloadlessInfinite);
void payloadlessPages;
const initializedPayloadlessInfiniteHook = useInfiniteQuery(
  utils.health.ping.infiniteOptions({
    getNextPageParam: () => undefined,
    initialData: { pages: [null], pageParams: [0] },
    initialPageParam: 0,
  })
);
true satisfies Assert<
  Equal<
    typeof initializedPayloadlessInfiniteHook.data,
    InfiniteData<null, number>
  >
>;

// @ts-expect-error payload-bearing infinite queries require an input mapper or skipToken
utils.users.pages.infiniteOptions({
  getNextPageParam: () => undefined,
  initialPageParam: 0,
});
utils.health.ping.infiniteOptions({
  getNextPageParam: () => undefined,
  initialPageParam: 0,
  // @ts-expect-error payloadless infinite queries do not accept an input mapper
  input: () => undefined,
});
utils.health.ping.infiniteOptions({
  getNextPageParam: () => undefined,
  initialPageParam: 0,
  // @ts-expect-error payloadless infinite queries cannot be skipped
  input: skipToken,
});
const buildPages = utils.users.pages.infiniteOptions<number, never>;
const validPageOptions = {
  getNextPageParam: () => undefined,
  initialPageParam: 0,
  input: (cursor: number) => ({ cursor }),
};
const instantiatedPages = buildPages({
  ...validPageOptions,
  enabled: (query) => query.state.data?.pages.length !== 0,
  getPreviousPageParam: (_page, _pages, cursor) => cursor - 1,
  networkMode: "offlineFirst",
});
instantiatedPages.enabled;
instantiatedPages.getPreviousPageParam;
instantiatedPages.networkMode;
const explicitUnary = utils.users.get.queryOptions<string>({
  input: { id: 1 },
  enabled: (query) => query.state.data?.id !== 0,
  select: (user) => user.name,
  networkMode: "offlineFirst",
});
explicitUnary.enabled;
explicitUnary.networkMode;
true satisfies Assert<
  Equal<
    ReturnType<typeof explicitUnary.queryFn>,
    Rpc.Success<typeof GetUser> | Promise<Rpc.Success<typeof GetUser>>
  >
>;
useQuery(explicitUnary).data satisfies string | undefined;
const explicitInfinite = utils.users.pages.infiniteOptions<number, string[]>({
  ...validPageOptions,
  initialData: initialInfiniteData,
  select: (data) =>
    data.pages.flatMap((page) => page.users.map((user) => user.name)),
  enabled: (query) => query.state.data?.pages.length !== 0,
});
explicitInfinite.enabled;
const explicitInfiniteHook = useInfiniteQuery(explicitInfinite);
true satisfies Assert<Equal<typeof explicitInfiniteHook.data, string[]>>;
// @ts-expect-error infinite input mappers must return the RPC payload constructor input
buildPages({ ...validPageOptions, input: () => ({ cursor: "invalid" }) });
buildPages({
  ...validPageOptions,
  // @ts-expect-error the package owns the infinite-query function
  queryFn: async () => ({ nextCursor: null, users: [] }),
});
// @ts-expect-error the package owns the infinite-query key
buildPages({ ...validPageOptions, queryKey: ["custom"] });

const selected = utils.users.get.queryOptions({
  input: { id: 1 },
  initialData: { id: 1, name: "Ada" },
  select: (user) => user.name,
});
const definedInitialData:
  | { readonly id: number; readonly name: string }
  | (() => { readonly id: number; readonly name: string }) =
  selected.initialData;
void definedInitialData;
const selectedResult: Promise<string> = queryClient.query(selected);
void selectedResult;

const selectedHook = useQuery(selected);
const selectedHookData: string = selectedHook.data;
selectedHook.error satisfies EffectRpcQueryError<"not-found"> | null;
void selectedHookData;

const queryOptions = utils.users.get.queryOptions({
  enabled: (query) => query.state.data?.id !== 0,
  gcTime: 60_000,
  input: { id: 1 },
  meta: { source: "fixture" },
  networkMode: "offlineFirst",
  notifyOnChangeProps: ["data", "error"],
  placeholderData: (previous) => previous,
  refetchInterval: (query) => (query.state.data === undefined ? 1_000 : false),
  refetchOnMount: (query) => query.state.data === undefined,
  retry: (_count, error) => {
    error satisfies EffectRpcQueryError<"not-found">;
    return false;
  },
  retryDelay: (_attempt, error) => {
    _attempt satisfies number;
    error satisfies EffectRpcQueryError<"not-found">;
    return 0;
  },
  select: (user) => user.name,
  staleTime: (query) => (query.state.data?.name === "Ada" ? Infinity : 0),
  structuralSharing: false,
});
type ClientOwnedQueryHash = Assert<
  Equal<
    Extract<"queryKeyHashFn" | "queryHash", keyof typeof queryOptions>,
    never
  >
>;
const clientOwnedQueryHash: ClientOwnedQueryHash = true;

const queryHook = useQuery(queryOptions);
const queryHookData: string | undefined = queryHook.data;
queryHook.error satisfies EffectRpcQueryError<"not-found"> | null;
const suspenseHook = useSuspenseQuery(queryOptions);
const suspenseData: string = suspenseHook.data;
suspenseHook.error satisfies EffectRpcQueryError<"not-found"> | null;
usePrefetchQuery(queryOptions);

void [clientOwnedQueryHash, queryHookData, suspenseData];

const possiblyInitialized = utils.users.get.queryOptions({
  input: { id: 1, locale: "de" },
  initialData: () => undefined,
});
const possiblyUndefinedInitialData:
  | { readonly id: number; readonly name: string }
  | (() => { readonly id: number; readonly name: string } | undefined)
  | undefined = possiblyInitialized.initialData;
void possiblyUndefinedInitialData;

declare const directInitialData:
  | QueryData<Rpc.Success<typeof GetUser>>
  | undefined;
const possiblyDirectlyInitialized = utils.users.get.queryOptions({
  input: { id: 1 },
  initialData: directInitialData,
});
const possiblyDirectInitialData:
  | { readonly id: number; readonly name: string }
  | (() => { readonly id: number; readonly name: string } | undefined)
  | undefined = possiblyDirectlyInitialized.initialData;
void possiblyDirectInitialData;

const encoderGroup = RpcGroup.make(Serviceful, Secret);
type EncoderRpcs = RpcGroup.Rpcs<typeof encoderGroup>;
declare const encoderClient: RpcClient.RpcClient.Flat<EncoderRpcs>;
declare const encoderRunner: RunPromiseExit<EncodingService>;

// @ts-expect-error serviceful and redacted payloads require explicit key encoders
const missingEncoderOptions: CreateRpcQueryUtilsOptions<
  typeof encoderGroup,
  typeof keyPrefix
> = {
  client: encoderClient,
  keyPrefix,
  runtime: encoderRunner,
};
void missingEncoderOptions;

const encoderOptions: CreateRpcQueryUtilsOptions<
  typeof encoderGroup,
  typeof keyPrefix
> = {
  client: encoderClient,
  keyEncoders: {
    "encoding.serviceful": (payload) => payload,
    "secrets.read": () => ({ redacted: true }),
  },
  keyPrefix,
  runtime: encoderRunner,
};
createRpcQueryUtils(encoderGroup, encoderOptions);
// @ts-expect-error Key encoders do not satisfy residual RPC execution services.
createRpcQueryUtils(encoderGroup, {
  client: encoderClient,
  keyPrefix,
  keyEncoders: encoderOptions.keyEncoders,
});

const secretListGroup = RpcGroup.make(SecretList);
type SecretListRpcs = RpcGroup.Rpcs<typeof secretListGroup>;
declare const secretListClient: RpcClient.RpcClient.Flat<SecretListRpcs>;

// @ts-expect-error redacted values nested in a top-level array require an encoder
const missingSecretListEncoder: CreateRpcQueryUtilsOptions<
  typeof secretListGroup,
  typeof keyPrefix
> = {
  client: secretListClient,
  keyPrefix,
};
void missingSecretListEncoder;

const cachedUser: { readonly id: number; readonly name: string } | undefined =
  queryClient.getQueryData(utils.users.get.queryKey({ input: { id: 1 } }));
void cachedUser;

const concreteQueryKey = utils.users.get.queryKey({ input: { id: 1 } });
concreteQueryKey satisfies readonly [
  `effect-api-query:v2:${string}`,
  "rpc",
  "users",
  "get",
  null,
  "query",
  unknown,
];
const cachedState = queryClient.getQueryState(concreteQueryKey);
cachedState?.error satisfies
  | EffectRpcQueryError<"not-found">
  | null
  | undefined;

// @ts-expect-error Query builders accept options objects.
utils.users.get.queryOptions(skipToken);
// @ts-expect-error Stream builders accept options objects.
utils.events.watch.streamedOptions(skipToken);
// @ts-expect-error Live builders accept options objects.
utils.events.watch.liveOptions(skipToken);
const skipped = utils.users.get.queryOptions({ input: skipToken });
skipped.queryFn satisfies typeof queryCoreSkipToken;
const typedSkipToken: SkipToken = skipped.queryFn;
void typedSkipToken;
type ClientOwnedSkippedQueryHash = Assert<
  Equal<Extract<"queryKeyHashFn" | "queryHash", keyof typeof skipped>, never>
>;
const clientOwnedSkippedQueryHash: ClientOwnedSkippedQueryHash = true;
void clientOwnedSkippedQueryHash;
const skippedHook = useQuery(skipped);
const skippedData: { readonly id: number; readonly name: string } | undefined =
  skippedHook.data;
skippedHook.error satisfies EffectRpcQueryError<"not-found"> | null;
void skippedData;

// @ts-expect-error suspense queries cannot use the skip sentinel
useSuspenseQuery(skipped);
// @ts-expect-error prefetch-only hooks cannot use the skip sentinel
usePrefetchQuery(skipped);

const pingQuery: Promise<null> = queryClient.query(
  utils.health.ping.queryOptions()
);
void pingQuery;

const pingMutation = new MutationObserver(
  queryClient,
  utils.health.ping.mutationOptions()
);
const pingMutationResult: Promise<void> = pingMutation.mutate(undefined);
void pingMutationResult;

const getMutationOptions = utils.users.get.mutationOptions<{
  readonly previousName: string;
}>({
  gcTime: 60_000,
  retryDelay: (attemptIndex, error) => {
    attemptIndex satisfies number;
    error satisfies EffectRpcQueryError<"not-found">;
    return 0;
  },
  onError: (error, variables, onMutateResult) => {
    error satisfies EffectRpcQueryError<"not-found">;
    variables satisfies { readonly id: number; readonly locale?: string };
    onMutateResult satisfies { readonly previousName: string } | undefined;
  },
  onMutate: (variables) => {
    variables satisfies { readonly id: number; readonly locale?: string };
    return { previousName: "Grace" };
  },
  onSuccess: (data, variables, onMutateResult) => {
    data satisfies { readonly id: number; readonly name: string };
    variables satisfies { readonly id: number; readonly locale?: string };
    onMutateResult satisfies { readonly previousName: string };
  },
  throwOnError: (error) => {
    error satisfies EffectRpcQueryError<"not-found">;
    return false;
  },
});
getMutationOptions.mutationKey satisfies readonly [
  `effect-api-query:v2:${string}`,
  "rpc",
  "users",
  "get",
  null,
  "mutation",
];
getMutationOptions.throwOnError satisfies
  | boolean
  | ((error: EffectRpcQueryError<"not-found">) => boolean)
  | undefined;
const getMutation = new MutationObserver(queryClient, getMutationOptions);
const getMutationResult: Promise<{
  readonly id: number;
  readonly name: string;
}> = getMutation.mutate({ id: 1 });
void getMutationResult;

const inferredMutationOptions = utils.users.get.mutationOptions({
  onMutate: (variables) => {
    true satisfies Assert<
      Equal<typeof variables, { readonly id: number; readonly locale?: string }>
    >;
    return { previousId: variables.id };
  },
  onSuccess: (data, variables, onMutateResult) => {
    data satisfies { readonly id: number; readonly name: string };
    variables satisfies { readonly id: number; readonly locale?: string };
    onMutateResult.previousId satisfies number;
  },
  onError: (error, variables, onMutateResult) => {
    error satisfies EffectRpcQueryError<"not-found">;
    variables satisfies { readonly id: number; readonly locale?: string };
    onMutateResult?.previousId satisfies number | undefined;
  },
  onSettled: (data, error, variables, onMutateResult) => {
    data satisfies { readonly id: number; readonly name: string } | undefined;
    error satisfies EffectRpcQueryError<"not-found"> | null;
    variables satisfies { readonly id: number; readonly locale?: string };
    onMutateResult?.previousId satisfies number | undefined;
  },
});
new MutationObserver(queryClient, inferredMutationOptions).mutate({
  id: 1,
}) satisfies Promise<{
  readonly id: number;
  readonly name: string;
}>;

// @ts-expect-error mutation variables arrive at execution, not option construction
utils.users.get.mutationOptions({ input: { id: 1 } });
utils.users.get.mutationOptions({
  // @ts-expect-error the package owns the mutation function
  mutationFn: async () => ({ id: 1, name: "Grace" }),
});
utils.users.get.mutationOptions({
  // @ts-expect-error the package owns the mutation key
  mutationKey: ["custom"],
});

utils.admin.secure.queryOptions({
  retry: (_count, error) => {
    error satisfies EffectRpcQueryError<"unauthorized">;
    return false;
  },
});

// @ts-expect-error payload-bearing queries require input or skipToken
utils.users.get.queryOptions({});
// @ts-expect-error payloadless queries do not accept an input field
utils.health.ping.queryOptions({ input: undefined });
// @ts-expect-error payloadless queries do not accept the skip sentinel
utils.health.ping.queryOptions(skipToken);
// @ts-expect-error key builders never accept the skip sentinel
utils.users.get.queryKey({ input: skipToken });
// @ts-expect-error mutation builders never accept the skip sentinel
utils.users.get.mutationOptions(skipToken);
utils.users.get.queryOptions({
  input: { id: 1 },
  // @ts-expect-error the package owns the query function
  queryFn: queryCoreSkipToken,
});
utils.users.get.queryOptions({
  input: { id: 1 },
  // @ts-expect-error the package owns the query key
  queryKey: ["custom"],
});
utils.users.get.queryOptions({
  input: { id: 1 },
  // @ts-expect-error QueryClient defaults own hashing.
  queryKeyHashFn: JSON.stringify,
});
void utils.projects.watch.streamedOptions({ maxChunks: "unbounded" });
// @ts-expect-error streaming leaves do not expose unary query builders
void utils.projects.watch.queryOptions;
// @ts-expect-error unary leaves do not expose streaming query builders
void utils.projects["by-id"].find.streamedOptions;
// @ts-expect-error leaves expose no mutation cancellation helper
void utils.users.get.cancelMutation;

if (skipToken !== queryCoreSkipToken || skipToken !== reactQuerySkipToken) {
  throw new Error(
    "skipToken must preserve Query Core and React Query identity"
  );
}

const skippedQueryObject = utils.users.get.queryOptions({
  input: skipToken,
  select: (user) => user.name,
  staleTime: (query) => {
    query.queryKey satisfies readonly [
      `effect-api-query:v2:${string}`,
      "rpc",
      "users",
      "get",
      null,
      "query",
    ];
    return 30_000;
  },
  retry: (_count, error) => {
    error satisfies EffectRpcQueryError<"not-found">;
    return false;
  },
});
const skippedQueryResult = useQuery(skippedQueryObject);
skippedQueryResult.data satisfies string | undefined;
// @ts-expect-error no initial data guarantees a value
skippedQueryResult.data satisfies string;
new QueryObserver(queryClient, skippedQueryObject).getCurrentResult()
  .data satisfies string | undefined;
skippedQueryObject.queryFn satisfies SkipToken;
skippedQueryObject.queryKey satisfies readonly [
  `effect-api-query:v2:${string}`,
  "rpc",
  "users",
  "get",
  null,
  "query",
];
// @ts-expect-error package input is consumed
skippedQueryObject.input;
// @ts-expect-error suspense requires an executable query function
useSuspenseQuery(skippedQueryObject);
// @ts-expect-error prefetch-only hooks require an executable query function
usePrefetchQuery(skippedQueryObject);

const skippedStreamObject = utils.events.watch.streamedOptions({
  maxChunks: 50,
  input: skipToken,
  refetchMode: "append",
  select: (values) => values.join(", "),
});
useQuery(skippedStreamObject).data satisfies string | undefined;
new QueryObserver(queryClient, skippedStreamObject).getCurrentResult()
  .data satisfies string | undefined;
skippedStreamObject.queryFn satisfies SkipToken;
skippedStreamObject.queryKey satisfies readonly [
  `effect-api-query:v2:${string}`,
  "rpc",
  "events",
  "watch",
  null,
  "streamed",
];
// @ts-expect-error stream policy is consumed
skippedStreamObject.refetchMode;
// @ts-expect-error package input is consumed
skippedStreamObject.input;
// @ts-expect-error suspense requires an executable query function
useSuspenseQuery(skippedStreamObject);
// @ts-expect-error prefetch-only hooks require an executable query function
usePrefetchQuery(skippedStreamObject);

const skippedLiveObject = utils.events.watch.liveOptions({
  input: skipToken,
  select: (value) => value.length,
});
const skippedLiveResult = useQuery(skippedLiveObject);
skippedLiveResult.data satisfies number | undefined;
skippedLiveResult.error satisfies
  | EffectRpcQueryEmptyStreamError
  | WatchStreamError
  | null;
new QueryObserver(queryClient, skippedLiveObject).getCurrentResult()
  .data satisfies number | undefined;
skippedLiveObject.queryFn satisfies SkipToken;
skippedLiveObject.queryKey satisfies readonly [
  `effect-api-query:v2:${string}`,
  "rpc",
  "events",
  "watch",
  null,
  "live",
];
// @ts-expect-error package input is consumed
skippedLiveObject.input;
// @ts-expect-error suspense requires an executable query function
useSuspenseQuery(skippedLiveObject);
// @ts-expect-error prefetch-only hooks require an executable query function
usePrefetchQuery(skippedLiveObject);

const skippedInfiniteObject = utils.users.pages.infiniteOptions({
  input: skipToken,
  initialPageParam: 0,
  getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  select: (data) => data.pages.flatMap((page) => page.users).length,
});
useInfiniteQuery(skippedInfiniteObject).data satisfies number | undefined;
new InfiniteQueryObserver(queryClient, skippedInfiniteObject).getCurrentResult()
  .data satisfies number | undefined;
skippedInfiniteObject.queryFn satisfies SkipToken;
// @ts-expect-error package input is consumed
skippedInfiniteObject.input;

useQuery(
  utils.users.get.queryOptions({
    input: skipToken,
    initialData: { id: 1, name: "Ada" },
    select: (value) => value.name,
  })
).data satisfies string | undefined;
useQuery(
  utils.users.get.queryOptions({
    input: skipToken,
    initialData: () => ({ id: 1, name: "Ada" }),
    select: (value) => value.name,
  })
).data satisfies string | undefined;
declare const optionalQueryInitial: () =>
  | { id: number; name: string }
  | undefined;
const optionalQueryResult = useQuery(
  utils.users.get.queryOptions({
    input: skipToken,
    initialData: optionalQueryInitial,
  })
);
// @ts-expect-error an initial-data function may return undefined
optionalQueryResult.data satisfies { id: number; name: string };
declare const optionalQueryInitialValue:
  | { readonly id: number; readonly name: string }
  | undefined;
const optionalSkippedQueryValue = useQuery(
  utils.users.get.queryOptions({
    input: skipToken,
    initialData: optionalQueryInitialValue,
  })
);
true satisfies Assert<
  Equal<
    typeof optionalSkippedQueryValue.data,
    { readonly id: number; readonly name: string } | undefined
  >
>;
useQuery(
  utils.events.watch.streamedOptions({
    maxChunks: "unbounded",
    input: skipToken,
    initialData: ["first"],
    select: (values) => values.join(", "),
  })
).data satisfies string | undefined;
useQuery(
  utils.events.watch.streamedOptions({
    maxChunks: "unbounded",
    input: skipToken,
    initialData: () => ["first"],
    select: (values) => values.join(", "),
  })
).data satisfies string | undefined;
declare const optionalStreamedInitial: () => ReadonlyArray<string> | undefined;
const optionalStreamedResult = useQuery(
  utils.events.watch.streamedOptions({
    maxChunks: "unbounded",
    input: skipToken,
    initialData: optionalStreamedInitial,
  })
);
// @ts-expect-error an initial-data function may return undefined
optionalStreamedResult.data satisfies ReadonlyArray<string>;
declare const optionalStreamedInitialValue: ReadonlyArray<string> | undefined;
const optionalSkippedStreamedValue = useQuery(
  utils.events.watch.streamedOptions({
    maxChunks: "unbounded",
    input: skipToken,
    initialData: optionalStreamedInitialValue,
  })
);
true satisfies Assert<
  Equal<
    typeof optionalSkippedStreamedValue.data,
    ReadonlyArray<string> | undefined
  >
>;
useQuery(
  utils.events.watch.liveOptions({
    input: skipToken,
    initialData: "first",
    select: (value) => value.length,
  })
).data satisfies number | undefined;
useQuery(
  utils.events.watch.liveOptions({
    input: skipToken,
    initialData: () => "first",
    select: (value) => value.length,
  })
).data satisfies number | undefined;
declare const optionalLiveInitial: () => string | undefined;
const optionalLiveResult = useQuery(
  utils.events.watch.liveOptions({
    input: skipToken,
    initialData: optionalLiveInitial,
  })
);
// @ts-expect-error an initial-data function may return undefined
optionalLiveResult.data satisfies string;
declare const optionalLiveInitialValue: string | undefined;
const optionalSkippedLiveValue = useQuery(
  utils.events.watch.liveOptions({
    input: skipToken,
    initialData: optionalLiveInitialValue,
  })
);
true satisfies Assert<
  Equal<typeof optionalSkippedLiveValue.data, string | undefined>
>;
// @ts-expect-error skipping does not widen the supported builder inputs
utils.health.ping.queryOptions({ input: skipToken });
utils.health.ping.infiniteOptions({
  // @ts-expect-error payloadless infinite queries have no input
  input: skipToken,
  initialPageParam: 0,
  getNextPageParam: () => undefined,
});
const payloadlessSkippedInput = {
  maxChunks: "unbounded" as const,
  input: skipToken,
};
// @ts-expect-error skipping does not widen the supported builder inputs
utils.events.audit.watch.streamedOptions(payloadlessSkippedInput);
// @ts-expect-error skipping does not widen the supported builder inputs
utils.events.audit.watch.liveOptions({ input: skipToken });
// @ts-expect-error skipping does not widen the supported builder inputs
utils.events.audit.watch.streamedOptions(skipToken);
// @ts-expect-error skipping does not widen the supported builder inputs
utils.events.audit.watch.liveOptions(skipToken);
// @ts-expect-error skipping does not widen the supported builder inputs
utils.users.get.infiniteKey({ input: skipToken });
// @ts-expect-error skipping does not widen the supported builder inputs
utils.events.watch.streamedKey({ input: skipToken, maxChunks: "unbounded" });
// @ts-expect-error skipping does not widen the supported builder inputs
utils.events.watch.liveKey({ input: skipToken });
// @ts-expect-error skipping does not widen the supported builder inputs
utils.events.watch.liveOptions({ input: skipToken, refetchMode: "append" });
// @ts-expect-error skipping does not widen the supported builder inputs
utils.users.get.queryOptions({ input: skipToken, queryKey: [] });
utils.events.watch.streamedOptions({
  maxChunks: "unbounded",
  input: skipToken,
  // @ts-expect-error skipping does not widen the supported builder inputs
  queryFn: skipToken,
});
// @ts-expect-error skipping does not widen the supported builder inputs
utils.events.watch.liveOptions({ input: skipToken, queryKeyHashFn: () => "" });

const initializedSkippedQuery = utils.users.get.queryOptions({
  input: skipToken,
  initialData: { id: 1, name: "Ada" },
});
initializedSkippedQuery.initialData satisfies
  | { readonly id: number; readonly name: string }
  | (() => { readonly id: number; readonly name: string });
const initializedSkippedStream = utils.events.watch.streamedOptions({
  maxChunks: "unbounded",
  input: skipToken,
  initialData: () => ["first"],
});
initializedSkippedStream.initialData satisfies
  | ReadonlyArray<string>
  | (() => ReadonlyArray<string>);
const initializedSkippedLive = utils.events.watch.liveOptions({
  input: skipToken,
  initialData: "first",
});
initializedSkippedLive.initialData satisfies string | (() => string);
// @ts-expect-error React Query's defined-data overload excludes skipToken
useQuery(initializedSkippedQuery).data satisfies {
  readonly id: number;
  readonly name: string;
};
// @ts-expect-error React Query's defined-data overload excludes skipToken
useQuery(initializedSkippedStream).data satisfies ReadonlyArray<string>;
// @ts-expect-error React Query's defined-data overload excludes skipToken
useQuery(initializedSkippedLive).data satisfies string;

// @ts-expect-error accumulated-stream policy is consumed before returning Query Core options
streamedOptions.maxChunks;
// @ts-expect-error skipped options also consume the accumulation bound
skippedStreamObject.maxChunks;
// @ts-expect-error live queries retain only the latest value
utils.events.watch.liveOptions({ input: { channel: "news" }, maxChunks: 2 });
// @ts-expect-error skipped live queries have no accumulation policy
utils.events.watch.liveOptions({ input: skipToken, maxChunks: 2 });
const invalidHistoryBound = {
  input: { channel: "news" },
  maxChunks: "2" as const,
};
// @ts-expect-error accumulation bounds are numeric or explicitly unbounded
utils.events.watch.streamedOptions(invalidHistoryBound);
utils.events.audit.watch.streamedOptions({ maxChunks: 2, initialData: [] });
utils.events.watch.streamedOptions({
  input: skipToken,
  maxChunks: 2,
  initialData: [],
});

declare const conditionalStreamInput:
  | { readonly channel: string }
  | typeof skipToken;
const conditionalStreamOptions = utils.events.watch.streamedOptions({
  input: conditionalStreamInput,
  maxChunks: 5,
  refetchMode: "append",
  rpcOptions: { streamBufferSize: 8 },
  select: (values) => values.join(", "),
  staleTime: (query) => {
    query.queryKey satisfies
      | readonly [
          `effect-api-query:v2:${string}`,
          "rpc",
          "events",
          "watch",
          null,
          "streamed",
        ]
      | readonly [
          `effect-api-query:v2:${string}`,
          "rpc",
          "events",
          "watch",
          null,
          "streamed",
          ...unknown[],
        ];
    return 30_000;
  },
});
conditionalStreamOptions.queryFn satisfies
  | QueryFunction<
      ReadonlyArray<string>,
      typeof conditionalStreamOptions.queryKey
    >
  | SkipToken;
const conditionalStreamHook = useQuery(conditionalStreamOptions);
true satisfies Assert<
  Equal<typeof conditionalStreamHook.data, string | undefined>
>;
true satisfies Assert<
  Equal<typeof conditionalStreamHook.error, WatchStreamError | null>
>;
new QueryObserver(queryClient, conditionalStreamOptions).getCurrentResult()
  .data satisfies string | undefined;
// @ts-expect-error accumulated-stream policy is consumed for conditional inputs
conditionalStreamOptions.maxChunks;
// @ts-expect-error request-local options are consumed for conditional inputs
conditionalStreamOptions.rpcOptions;
// @ts-expect-error suspense requires an executable query function
useSuspenseQuery(conditionalStreamOptions);
// @ts-expect-error prefetch-only hooks require an executable query function
usePrefetchQuery(conditionalStreamOptions);

const conditionalLiveOptions = utils.events.watch.liveOptions({
  input: conditionalStreamInput,
  rpcOptions: { headers: { "x-request-id": "fixture" }, streamBufferSize: 8 },
  select: (value) => value.length,
});
conditionalLiveOptions.queryFn satisfies
  | QueryFunction<string, typeof conditionalLiveOptions.queryKey>
  | SkipToken;
const conditionalLiveHook = useQuery(conditionalLiveOptions);
true satisfies Assert<
  Equal<typeof conditionalLiveHook.data, number | undefined>
>;
true satisfies Assert<
  Equal<
    typeof conditionalLiveHook.error,
    EffectRpcQueryEmptyStreamError | WatchStreamError | null
  >
>;
// @ts-expect-error conditional live queries do not accept accumulation policy
utils.events.watch.liveOptions({ input: conditionalStreamInput, maxChunks: 2 });
// @ts-expect-error suspense requires an executable query function
useSuspenseQuery(conditionalLiveOptions);
// @ts-expect-error prefetch-only hooks require an executable query function
usePrefetchQuery(conditionalLiveOptions);

const initializedConditionalStreamOptions = utils.events.watch.streamedOptions({
  maxChunks: "unbounded",
  input: conditionalStreamInput,
  initialData: ["initial"],
  select: (values) => values.join(", "),
});
initializedConditionalStreamOptions.initialData satisfies
  | ReadonlyArray<string>
  | (() => ReadonlyArray<string>);
const initializedConditionalStreamHook = useQuery(
  initializedConditionalStreamOptions
);
true satisfies Assert<
  Equal<typeof initializedConditionalStreamHook.data, string | undefined>
>;
const initializedConditionalLiveOptions = utils.events.watch.liveOptions({
  input: conditionalStreamInput,
  initialData: () => "initial",
  select: (value) => value.length,
});
initializedConditionalLiveOptions.initialData satisfies string | (() => string);
const initializedConditionalLiveHook = useQuery(
  initializedConditionalLiveOptions
);
true satisfies Assert<
  Equal<typeof initializedConditionalLiveHook.data, number | undefined>
>;
const optionalConditionalStreamedValue = useQuery(
  utils.events.watch.streamedOptions({
    maxChunks: "unbounded",
    input: conditionalStreamInput,
    initialData: optionalStreamedInitialValue,
    select: (values) => values.length,
  })
);
true satisfies Assert<
  Equal<typeof optionalConditionalStreamedValue.data, number | undefined>
>;
const optionalConditionalLiveValue = useQuery(
  utils.events.watch.liveOptions({
    input: conditionalStreamInput,
    initialData: optionalLiveInitialValue,
    select: (value) => value.length,
  })
);
true satisfies Assert<
  Equal<typeof optionalConditionalLiveValue.data, number | undefined>
>;

declare const conditionalUserId: number | undefined;
const conditionalUserOptions = utils.users.get.queryOptions({
  input:
    conditionalUserId === undefined ? skipToken : { id: conditionalUserId },
  refetchInterval: (query) => {
    query.queryKey satisfies
      | readonly [
          `effect-api-query:v2:${string}`,
          "rpc",
          "users",
          "get",
          null,
          "query",
        ]
      | readonly [
          `effect-api-query:v2:${string}`,
          "rpc",
          "users",
          "get",
          null,
          "query",
          unknown,
        ];
    return false;
  },
  select: (user) => user.name,
  staleTime: 30_000,
});
useQuery(conditionalUserOptions).data satisfies string | undefined;
new QueryObserver(queryClient, conditionalUserOptions).getCurrentResult()
  .data satisfies string | undefined;
// @ts-expect-error conditional query functions may be skipped
useSuspenseQuery(conditionalUserOptions);
// @ts-expect-error conditional query functions may be skipped
usePrefetchQuery(conditionalUserOptions);

// @ts-expect-error package input is consumed for conditional options
conditionalUserOptions.input;
useQuery(conditionalUserOptions)
  .error satisfies EffectRpcQueryError<"not-found"> | null;
const initializedConditionalUser = utils.users.get.queryOptions({
  input:
    conditionalUserId === undefined ? skipToken : { id: conditionalUserId },
  initialData: { id: 1, name: "Ada" },
  select: (user) => user.name,
});
initializedConditionalUser.initialData satisfies
  | { readonly id: number; readonly name: string }
  | (() => { readonly id: number; readonly name: string });
useQuery(initializedConditionalUser).data satisfies string | undefined;
const optionalConditionalUser = useQuery(
  utils.users.get.queryOptions({
    input:
      conditionalUserId === undefined ? skipToken : { id: conditionalUserId },
    initialData: optionalQueryInitialValue,
    select: (user) => user.name,
  })
);
true satisfies Assert<
  Equal<typeof optionalConditionalUser.data, string | undefined>
>;

const unaryRpcOptions = {
  headers: { "x-request-id": "fixture" },
  context: Context.empty(),
} satisfies import("@ueberbrot/effect-api-query").UnaryRpcOptions;
const streamingRpcOptions = {
  ...unaryRpcOptions,
  streamBufferSize: 8,
} satisfies import("@ueberbrot/effect-api-query").StreamingRpcOptions;
const requestQuery = utils.users.get.queryOptions({
  input: { id: 1 },
  rpcOptions: unaryRpcOptions,
  select: (user) => user.name,
});
useQuery(requestQuery).data satisfies string | undefined;
const requestDefined = utils.users.get.queryOptions({
  input: { id: 1 },
  rpcOptions: unaryRpcOptions,
  initialData: { id: 1, name: "Ada" },
  select: (user) => user.name,
});
useQuery(requestDefined).data satisfies string;
const requestInfinite = utils.users.pages.infiniteOptions({
  input: (cursor: number) => ({ cursor }),
  initialPageParam: 0,
  getNextPageParam: (page) => page.nextCursor,
  rpcOptions: unaryRpcOptions,
});
useInfiniteQuery(requestInfinite).data satisfies
  | InfiniteData<
      {
        readonly nextCursor: number | null;
        readonly users: readonly {
          readonly id: number;
          readonly name: string;
        }[];
      },
      number
    >
  | undefined;
const requestMutation = utils.users.get.mutationOptions({
  rpcOptions: unaryRpcOptions,
  onMutate: (user) => user.id,
});
requestMutation.mutationFn({ id: 1 }) satisfies Promise<{
  readonly id: number;
  readonly name: string;
}>;
const requestStreamed = utils.events.watch.streamedOptions({
  maxChunks: "unbounded",
  input: { channel: "news" },
  rpcOptions: streamingRpcOptions,
  select: (values) => values.length,
});
useQuery(requestStreamed).data satisfies number | undefined;
const requestLive = utils.events.watch.liveOptions({
  input: { channel: "news" },
  rpcOptions: streamingRpcOptions,
  initialData: "ready",
  select: (value) => value.length,
});
useQuery(requestLive).data satisfies number;
utils.health.ping.queryOptions({ rpcOptions: unaryRpcOptions });
utils.health.ping.infiniteOptions({
  rpcOptions: unaryRpcOptions,
  initialPageParam: 0,
  getNextPageParam: () => undefined,
});
utils.health.ping.mutationOptions({ rpcOptions: unaryRpcOptions });
utils.events.audit.watch.streamedOptions({
  maxChunks: "unbounded",
  rpcOptions: streamingRpcOptions,
});
utils.events.audit.watch.liveOptions({ rpcOptions: streamingRpcOptions });
const requestSkipped = utils.users.get.queryOptions({
  input: skipToken,
  rpcOptions: unaryRpcOptions,
});
const requestSkippedInfinite = utils.users.pages.infiniteOptions({
  input: skipToken,
  rpcOptions: unaryRpcOptions,
  initialPageParam: 0,
  getNextPageParam: () => undefined,
});
const requestSkippedStreamed = utils.events.watch.streamedOptions({
  maxChunks: "unbounded",
  input: skipToken,
  rpcOptions: streamingRpcOptions,
});
const requestSkippedLive = utils.events.watch.liveOptions({
  input: skipToken,
  rpcOptions: streamingRpcOptions,
});
type RequestOutputs =
  | typeof requestQuery
  | typeof requestInfinite
  | typeof requestMutation
  | typeof requestStreamed
  | typeof requestLive
  | typeof requestSkipped
  | typeof requestSkippedInfinite
  | typeof requestSkippedStreamed
  | typeof requestSkippedLive;
type OutputKeys<T> = T extends unknown ? keyof T : never;
true satisfies Assert<
  Equal<Extract<OutputKeys<RequestOutputs>, "rpcOptions">, never>
>;
utils.users.get.queryOptions({
  input: { id: 1 },
  // @ts-expect-error unary requests do not have a stream buffer
  rpcOptions: { streamBufferSize: 8 },
});
const discardedInfiniteRequest = {
  input: (cursor: number) => ({ cursor }),
  initialPageParam: 0,
  getNextPageParam: () => undefined,
  rpcOptions: { discard: true },
};
// @ts-expect-error infinite requests require the unary result
utils.users.pages.infiniteOptions(discardedInfiniteRequest);
// @ts-expect-error mutation results cannot be discarded
utils.users.get.mutationOptions({ rpcOptions: { discard: true } });
utils.events.watch.streamedOptions({
  maxChunks: "unbounded",
  input: { channel: "news" },
  // @ts-expect-error stream adaptation owns queue conversion
  rpcOptions: { asQueue: true },
});
utils.events.watch.liveOptions({
  input: skipToken,
  // @ts-expect-error live adaptation owns queue conversion even when skipped
  rpcOptions: { asQueue: true },
});
utils.users.get.mutationOptions({
  // @ts-expect-error request options are static, not variable callbacks
  rpcOptions: (_variables: { id: number }) => unaryRpcOptions,
});
// @ts-expect-error headers must use Effect's header input type
utils.health.ping.queryOptions({ rpcOptions: { headers: 42 } });
// @ts-expect-error context must be an Effect Context
utils.health.ping.mutationOptions({ rpcOptions: { context: {} } });
// @ts-expect-error stream buffer sizes are numeric
utils.events.audit.watch.liveOptions({ rpcOptions: { streamBufferSize: "8" } });
const discardOptions = { ...unaryRpcOptions, discard: true };
// @ts-expect-error variables cannot bypass the result control restriction
utils.users.get.mutationOptions({ rpcOptions: discardOptions });

// @ts-expect-error A caller hash cannot override generated RPC cache identity.
utils.users.get.queryOptions({ input: skipToken, queryHash: "shared" });

true satisfies Assert<
  Equal<
    Extract<
      "queryKeyHashFn" | "queryHash",
      | keyof typeof infiniteOptions
      | keyof typeof skippedInfinite
      | keyof typeof conditionalInfiniteOptions
      | keyof typeof streamedOptions
      | keyof typeof liveOptions
    >,
    never
  >
>;

utils.events.watch.streamedOptions({
  maxChunks: "unbounded",
  input: { channel: "news" },
  // @ts-expect-error QueryClient defaults own hashing.
  queryHash: "shared",
});
utils.events.watch.liveOptions({
  input: { channel: "news" },
  // @ts-expect-error QueryClient defaults own hashing.
  queryKeyHashFn: JSON.stringify,
});
utils.users.pages.infiniteOptions({
  initialPageParam: 0,
  input: (cursor) => ({ cursor }),
  getNextPageParam: () => undefined,
  // @ts-expect-error QueryClient defaults own hashing.
  queryKeyHashFn: JSON.stringify,
});

const UnknownRead = Rpc.make("payload.unknown", {
  payload: Schema.Unknown,
  success: Schema.String,
});
const AnyRead = Rpc.make("payload.any", {
  payload: Schema.Any,
  success: Schema.String,
});
const OptionalRead = Rpc.make("payload.optional", {
  payload: Schema.Union([Schema.String, Schema.Void]),
  success: Schema.String,
});
const VoidRead = Rpc.make("payload.void", {
  payload: Schema.Void.annotate({ title: "Payloadless" }),
  success: Schema.String,
});
const UnknownWatch = Rpc.make("payload.unknownWatch", {
  payload: Schema.Unknown,
  success: Schema.String,
  stream: true,
});
const AnyWatch = Rpc.make("payload.anyWatch", {
  payload: Schema.Any,
  success: Schema.String,
  stream: true,
});
const OptionalWatch = Rpc.make("payload.optionalWatch", {
  payload: Schema.Union([Schema.String, Schema.Void]),
  success: Schema.String,
  stream: true,
});
const VoidWatch = Rpc.make("payload.voidWatch", {
  payload: Schema.Void,
  success: Schema.String,
  stream: true,
});
const broadPayloadGroup = RpcGroup.make(
  UnknownRead,
  AnyRead,
  OptionalRead,
  VoidRead,
  UnknownWatch,
  AnyWatch,
  OptionalWatch,
  VoidWatch
);
declare const broadPayloadClient: RpcClient.RpcClient.Flat<
  RpcGroup.Rpcs<typeof broadPayloadGroup>
>;
const broadPayloadUtils = createRpcQueryUtils(broadPayloadGroup, {
  client: broadPayloadClient,
  keyPrefix: ["payload"],
});
createRpcQueryUtils(broadPayloadGroup, {
  client: broadPayloadClient,
  keyPrefix: ["payload"],
  keyEncoders: {
    "payload.unknown": (payload) => {
      true satisfies Assert<Equal<typeof payload, unknown>>;
      return "unknown";
    },
    "payload.any": (payload) => {
      true satisfies Assert<Equal<typeof payload, any>>;
      return "any";
    },
    "payload.optional": (payload) => {
      true satisfies Assert<Equal<typeof payload, void | string>>;
      return payload ?? null;
    },
    "payload.unknownWatch": (payload) => {
      true satisfies Assert<Equal<typeof payload, unknown>>;
      return "unknown";
    },
    "payload.anyWatch": (payload) => {
      true satisfies Assert<Equal<typeof payload, any>>;
      return "any";
    },
    "payload.optionalWatch": (payload) => {
      true satisfies Assert<Equal<typeof payload, void | string>>;
      return payload ?? null;
    },
    // @ts-expect-error Void declarations have no payload identity encoder
    "payload.void": () => null,
  },
});
const unknownKey = broadPayloadUtils.payload.unknown.queryKey({
  input: { id: 1 },
});
const anyKey = broadPayloadUtils.payload.any.queryKey({ input: { id: 1 } });
const optionalKey = broadPayloadUtils.payload.optional.queryKey({
  input: "input",
});
unknownKey satisfies readonly [
  `effect-api-query:v2:${string}`,
  "rpc",
  "payload",
  "unknown",
  null,
  "query",
  unknown,
];
anyKey satisfies readonly [
  `effect-api-query:v2:${string}`,
  "rpc",
  "payload",
  "any",
  null,
  "query",
  unknown,
];
optionalKey satisfies readonly [
  `effect-api-query:v2:${string}`,
  "rpc",
  "payload",
  "optional",
  null,
  "query",
  unknown,
];
queryClient.getQueryData(unknownKey) satisfies string | undefined;
queryClient.getQueryData(anyKey) satisfies string | undefined;
queryClient.getQueryData(optionalKey) satisfies string | undefined;
broadPayloadUtils.payload.unknown.queryOptions({ input: { id: 1 } });
broadPayloadUtils.payload.any.queryOptions({ input: { id: 1 } });
broadPayloadUtils.payload.optional.queryOptions({ input: undefined });
// @ts-expect-error Unknown declarations require an input field
broadPayloadUtils.payload.unknown.queryOptions();
// @ts-expect-error Any declarations require an input field
broadPayloadUtils.payload.any.queryOptions();
// @ts-expect-error void-containing declarations require an input field
broadPayloadUtils.payload.optional.queryOptions();
// @ts-expect-error Unknown declarations require constructor input for keys
broadPayloadUtils.payload.unknown.queryKey();
// @ts-expect-error Any declarations require constructor input for keys
broadPayloadUtils.payload.any.queryKey();
// @ts-expect-error void-containing unions retain their declared constructor type
broadPayloadUtils.payload.optional.queryKey({ input: 1 });

const unknownMutation = broadPayloadUtils.payload.unknown.mutationOptions({
  onMutate: (input) => {
    true satisfies Assert<Equal<typeof input, unknown>>;
    return "unknown";
  },
});
const anyMutation = broadPayloadUtils.payload.any.mutationOptions({
  onMutate: (input) => {
    true satisfies Assert<Equal<typeof input, any>>;
    return "any";
  },
});
const optionalMutation = broadPayloadUtils.payload.optional.mutationOptions({
  onMutate: (input) => {
    true satisfies Assert<Equal<typeof input, void | string>>;
    return "optional";
  },
});
unknownMutation.mutationFn({ id: 1 }) satisfies Promise<string>;
anyMutation.mutationFn({ id: 1 }) satisfies Promise<string>;
optionalMutation.mutationFn("input") satisfies Promise<string>;
optionalMutation.mutationFn(undefined) satisfies Promise<string>;
// @ts-expect-error void-containing mutation variables retain their constructor type
optionalMutation.mutationFn(1);

const broadUnknownPages = broadPayloadUtils.payload.unknown.infiniteOptions({
  input: (page: number) => ({ page }),
  initialPageParam: 0,
  getNextPageParam: () => undefined,
});
const broadAnyPages = broadPayloadUtils.payload.any.infiniteOptions({
  input: (page: number) => ({ page }),
  initialPageParam: 0,
  getNextPageParam: () => undefined,
});
const broadOptionalPages = broadPayloadUtils.payload.optional.infiniteOptions({
  input: (page: number) => String(page),
  initialPageParam: 0,
  getNextPageParam: () => undefined,
});
queryClient.infiniteQuery(broadUnknownPages) satisfies Promise<
  InfiniteData<string, number>
>;
queryClient.infiniteQuery(broadAnyPages) satisfies Promise<
  InfiniteData<string, number>
>;
queryClient.infiniteQuery(broadOptionalPages) satisfies Promise<
  InfiniteData<string, number>
>;
broadPayloadUtils.payload.unknown.infiniteKey({
  input: { page: 0 },
}) satisfies readonly [
  `effect-api-query:v2:${string}`,
  "rpc",
  "payload",
  "unknown",
  null,
  "infinite",
  unknown,
];
broadPayloadUtils.payload.any.infiniteKey({
  input: { page: 0 },
}) satisfies readonly [
  `effect-api-query:v2:${string}`,
  "rpc",
  "payload",
  "any",
  null,
  "infinite",
  unknown,
];
broadPayloadUtils.payload.optional.infiniteKey({
  input: "0",
}) satisfies readonly [
  `effect-api-query:v2:${string}`,
  "rpc",
  "payload",
  "optional",
  null,
  "infinite",
  unknown,
];
// @ts-expect-error Unknown infinite queries require a page-input mapper
broadPayloadUtils.payload.unknown.infiniteOptions({
  initialPageParam: 0,
  getNextPageParam: () => undefined,
});
// @ts-expect-error Any infinite queries require a page-input mapper
broadPayloadUtils.payload.any.infiniteOptions({
  initialPageParam: 0,
  getNextPageParam: () => undefined,
});
// @ts-expect-error void-containing infinite queries require a page-input mapper
broadPayloadUtils.payload.optional.infiniteOptions({
  initialPageParam: 0,
  getNextPageParam: () => undefined,
});

const unknownStreamedKey = broadPayloadUtils.payload.unknownWatch.streamedKey({
  input: { id: 1 },
  maxChunks: "unbounded",
});
const anyStreamedKey = broadPayloadUtils.payload.anyWatch.streamedKey({
  input: { id: 1 },
  maxChunks: "unbounded",
});
const optionalStreamedKey = broadPayloadUtils.payload.optionalWatch.streamedKey(
  {
    input: "input",
    maxChunks: "unbounded",
  }
);
const unknownLiveKey = broadPayloadUtils.payload.unknownWatch.liveKey({
  input: { id: 1 },
});
const anyLiveKey = broadPayloadUtils.payload.anyWatch.liveKey({
  input: { id: 1 },
});
const broadOptionalLiveKey = broadPayloadUtils.payload.optionalWatch.liveKey({
  input: "input",
});
unknownStreamedKey satisfies readonly [
  `effect-api-query:v2:${string}`,
  "rpc",
  "payload",
  "unknownWatch",
  null,
  "streamed",
  ...unknown[],
];
anyStreamedKey satisfies readonly [
  `effect-api-query:v2:${string}`,
  "rpc",
  "payload",
  "anyWatch",
  null,
  "streamed",
  ...unknown[],
];
optionalStreamedKey satisfies readonly [
  `effect-api-query:v2:${string}`,
  "rpc",
  "payload",
  "optionalWatch",
  null,
  "streamed",
  ...unknown[],
];
unknownLiveKey satisfies readonly [
  `effect-api-query:v2:${string}`,
  "rpc",
  "payload",
  "unknownWatch",
  null,
  "live",
  unknown,
  unknown?,
];
anyLiveKey satisfies readonly [
  `effect-api-query:v2:${string}`,
  "rpc",
  "payload",
  "anyWatch",
  null,
  "live",
  unknown,
  unknown?,
];
broadOptionalLiveKey satisfies readonly [
  `effect-api-query:v2:${string}`,
  "rpc",
  "payload",
  "optionalWatch",
  null,
  "live",
  unknown,
  unknown?,
];
queryClient.getQueryData(unknownStreamedKey) satisfies
  | readonly string[]
  | undefined;
queryClient.getQueryData(anyStreamedKey) satisfies
  | readonly string[]
  | undefined;
queryClient.getQueryData(optionalStreamedKey) satisfies
  | readonly string[]
  | undefined;
const unknownBoundedStream = broadPayloadUtils.payload.unknownWatch.streamedKey(
  { input: { id: 1 }, maxChunks: 2, refetchMode: "append" }
);
queryClient.getQueryData(unknownBoundedStream) satisfies
  | readonly string[]
  | undefined;
broadPayloadUtils.payload.anyWatch.streamedKey({
  input: { id: 1 },
  maxChunks: 2,
});
broadPayloadUtils.payload.optionalWatch.streamedKey({
  input: undefined,
  maxChunks: "unbounded",
  refetchMode: "replace",
});
// @ts-expect-error Unknown accumulated keys require constructor input
broadPayloadUtils.payload.unknownWatch.streamedKey();
// @ts-expect-error Any accumulated keys require constructor input
broadPayloadUtils.payload.anyWatch.streamedKey();
queryClient.getQueryData(unknownLiveKey) satisfies string | undefined;
queryClient.getQueryData(anyLiveKey) satisfies string | undefined;
queryClient.getQueryData(broadOptionalLiveKey) satisfies string | undefined;
broadPayloadUtils.payload.unknownWatch.streamedOptions({
  maxChunks: "unbounded",
  input: { id: 1 },
});
broadPayloadUtils.payload.anyWatch.streamedOptions({
  maxChunks: "unbounded",
  input: { id: 1 },
});
broadPayloadUtils.payload.optionalWatch.streamedOptions({
  maxChunks: "unbounded",
  input: undefined,
});
broadPayloadUtils.payload.unknownWatch.liveOptions({ input: { id: 1 } });
broadPayloadUtils.payload.anyWatch.liveOptions({ input: { id: 1 } });
broadPayloadUtils.payload.optionalWatch.liveOptions({ input: undefined });
// @ts-expect-error Unknown accumulated queries require an input field
broadPayloadUtils.payload.unknownWatch.streamedOptions({
  maxChunks: "unbounded",
});
// @ts-expect-error Any accumulated queries require an input field
broadPayloadUtils.payload.anyWatch.streamedOptions({ maxChunks: "unbounded" });
// @ts-expect-error void-containing accumulated queries require an input field
broadPayloadUtils.payload.optionalWatch.streamedOptions({
  maxChunks: "unbounded",
});
// @ts-expect-error Unknown live queries require an input field
broadPayloadUtils.payload.unknownWatch.liveOptions();
// @ts-expect-error Any live queries require an input field
broadPayloadUtils.payload.anyWatch.liveOptions();
// @ts-expect-error void-containing live queries require an input field
broadPayloadUtils.payload.optionalWatch.liveOptions();

const unknownSkipped = broadPayloadUtils.payload.unknown.queryOptions({
  input: skipToken,
});
const anySkipped = broadPayloadUtils.payload.any.queryOptions({
  input: skipToken,
});
const optionalSkipped = broadPayloadUtils.payload.optional.queryOptions({
  input: skipToken,
});
const unknownStreamSkipped =
  broadPayloadUtils.payload.unknownWatch.streamedOptions({
    maxChunks: "unbounded",
    input: skipToken,
  });
const anyStreamSkipped = broadPayloadUtils.payload.anyWatch.streamedOptions({
  maxChunks: "unbounded",
  input: skipToken,
});
const optionalStreamSkipped =
  broadPayloadUtils.payload.optionalWatch.streamedOptions({
    maxChunks: "unbounded",
    input: skipToken,
  });
const unknownLiveSkipped = broadPayloadUtils.payload.unknownWatch.liveOptions({
  input: skipToken,
});
const anyLiveSkipped = broadPayloadUtils.payload.anyWatch.liveOptions({
  input: skipToken,
});
const optionalLiveSkipped = broadPayloadUtils.payload.optionalWatch.liveOptions(
  {
    input: skipToken,
  }
);
true satisfies Assert<Equal<typeof unknownSkipped.queryFn, SkipToken>>;
true satisfies Assert<Equal<typeof anySkipped.queryFn, SkipToken>>;
true satisfies Assert<Equal<typeof optionalSkipped.queryFn, SkipToken>>;
true satisfies Assert<Equal<typeof unknownStreamSkipped.queryFn, SkipToken>>;
true satisfies Assert<Equal<typeof anyStreamSkipped.queryFn, SkipToken>>;
true satisfies Assert<Equal<typeof optionalStreamSkipped.queryFn, SkipToken>>;
true satisfies Assert<Equal<typeof unknownLiveSkipped.queryFn, SkipToken>>;
true satisfies Assert<Equal<typeof anyLiveSkipped.queryFn, SkipToken>>;
true satisfies Assert<Equal<typeof optionalLiveSkipped.queryFn, SkipToken>>;

declare const broadUnknownInput: unknown;
declare const broadAnyInput: any;
const broadUnknownOptions = broadPayloadUtils.payload.unknown.queryOptions({
  input: broadUnknownInput,
});
const broadAnyOptions = broadPayloadUtils.payload.any.queryOptions({
  input: broadAnyInput,
});
true satisfies Assert<
  Equal<
    typeof broadUnknownOptions.queryFn,
    | (QueryFunction<string> &
        QueryFunction<string, typeof broadUnknownOptions.queryKey>)
    | SkipToken
  >
>;
true satisfies Assert<
  Equal<
    typeof broadAnyOptions.queryFn,
    | (QueryFunction<string> &
        QueryFunction<string, typeof broadAnyOptions.queryKey>)
    | SkipToken
  >
>;

broadPayloadUtils.payload.void.queryKey() satisfies readonly [
  `effect-api-query:v2:${string}`,
  "rpc",
  "payload",
  "void",
  null,
  "query",
];
broadPayloadUtils.payload.void.infiniteKey() satisfies readonly [
  `effect-api-query:v2:${string}`,
  "rpc",
  "payload",
  "void",
  null,
  "infinite",
];
broadPayloadUtils.payload.void.queryOptions();
broadPayloadUtils.payload.void.infiniteOptions({
  initialPageParam: 0,
  getNextPageParam: () => undefined,
});
broadPayloadUtils.payload.void
  .mutationOptions()
  .mutationFn() satisfies Promise<string>;
broadPayloadUtils.payload.voidWatch.streamedKey({
  maxChunks: "unbounded",
}) satisfies readonly [
  `effect-api-query:v2:${string}`,
  "rpc",
  "payload",
  "voidWatch",
  null,
  "streamed",
  ...unknown[],
];
broadPayloadUtils.payload.voidWatch.streamedKey({
  maxChunks: 2,
  refetchMode: "append",
});
broadPayloadUtils.payload.voidWatch.liveKey() satisfies readonly [
  `effect-api-query:v2:${string}`,
  "rpc",
  "payload",
  "voidWatch",
  null,
  "live",
  unknown?,
];
broadPayloadUtils.payload.voidWatch.streamedOptions({ maxChunks: "unbounded" });
broadPayloadUtils.payload.voidWatch.liveOptions();
// @ts-expect-error Void query declarations omit the input field
broadPayloadUtils.payload.void.queryOptions({ input: undefined });
const voidStreamInput = {
  maxChunks: "unbounded" as const,
  input: undefined,
};
// @ts-expect-error Void accumulated declarations omit the input field
broadPayloadUtils.payload.voidWatch.streamedOptions(voidStreamInput);
// @ts-expect-error Void live declarations omit the input field
broadPayloadUtils.payload.voidWatch.liveOptions({ input: undefined });
