import {
  createRpcQueryUtils,
  type CreateRpcQueryUtilsOptions,
  type EffectRpcQueryError,
  type InferQueryError,
  type RpcQueryUtils,
  type RunPromiseExit,
  type RuntimeInput,
} from "@ueberbrot/effect-api-query";
import { Context, Effect, Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import type { RpcClient } from "effect/rpc";

import type { Assert, Equal } from "./type-assertions.ts";

class EncodingService extends Context.Service<
  EncodingService,
  { readonly locale: string }
>()("rpc-cast-contract/EncodingService") {}

const payload = Schema.Struct({
  id: Schema.Int,
  locale: Schema.String.pipe(
    Schema.withConstructorDefault(Effect.succeed("en"))
  ),
});
const servicePayload = payload.pipe(
  Schema.middlewareEncoding<typeof payload, EncodingService>((encoding) =>
    Effect.flatMap(EncodingService, () => encoding)
  )
);

class Group extends RpcGroup.make(
  Rpc.make("records.read", {
    payload: servicePayload,
    success: Schema.UndefinedOr(Schema.Int),
    error: Schema.Literal("missing"),
  }),
  Rpc.make("records.watch", {
    payload: { id: Schema.String },
    success: Schema.UndefinedOr(Schema.String),
    error: Schema.Literal("stream-failed"),
    stream: true,
  }),
  Rpc.make("health.ping")
) {}

declare const client: RpcClient.RpcClient.Flat<
  RpcGroup.Rpcs<typeof Group>,
  "transport-failed"
>;
declare const runner: RunPromiseExit<EncodingService>;
const utils = createRpcQueryUtils(Group, {
  client,
  keyPrefix: ["cast-audit", 1],
  keyEncoders: {
    "records.read": (input) => {
      input.locale satisfies string;
      return { id: input.id, locale: input.locale };
    },
  },
  runtime: runner,
});

utils.records.read.queryOptions({ input: { id: 1 } });
utils.records.watch.liveOptions({ input: { id: "record" } });
utils.records.watch.streamedOptions({
  maxChunks: "unbounded",
  input: { id: "record" },
  rpcOptions: { streamBufferSize: 2 },
});
utils.health.ping.queryOptions();

true satisfies Assert<
  Equal<
    typeof utils,
    RpcQueryUtils<typeof Group, readonly ["cast-audit", 1], "transport-failed">
  >
>;
utils.health.ping.queryKey() satisfies readonly [
  `effect-api-query:v2:${string}`,
  "rpc",
  "health",
  "ping",
  null,
  "query",
];
true satisfies Assert<
  Equal<
    CreateRpcQueryUtilsOptions<
      typeof Group,
      readonly ["cast-audit"],
      "transport-failed"
    >["runtime"],
    RuntimeInput<EncodingService>
  >
>;

class IsolatedErrorsGroup extends RpcGroup.make(
  Rpc.make("alpha", {
    success: Schema.Any,
    error: Schema.Literal("only-a"),
  }),
  Rpc.make("beta", {
    success: Schema.String,
    error: Schema.Literal("only-b"),
  })
) {}

declare const standardObjectClient: RpcClient.RpcClient<
  RpcGroup.Rpcs<typeof IsolatedErrorsGroup>
>;
declare const subtypedObjectClient: RpcClient.RpcClient<
  RpcGroup.Rpcs<typeof IsolatedErrorsGroup>
> & { readonly marker?: true };
declare const customObjectClient: Pick<
  RpcClient.RpcClient<RpcGroup.Rpcs<typeof IsolatedErrorsGroup>, "extra-a">,
  "alpha"
> &
  Pick<RpcClient.RpcClient<RpcGroup.Rpcs<typeof IsolatedErrorsGroup>>, "beta">;

const prefixedObjectUtils = createRpcQueryUtils(IsolatedErrorsGroup, {
  client: standardObjectClient,
  keyPrefix: ["isolated"],
});
const subtypedObjectUtils = createRpcQueryUtils(IsolatedErrorsGroup, {
  client: subtypedObjectClient,
  keyPrefix: ["isolated-subtyped"],
});
const customObjectUtils = createRpcQueryUtils(IsolatedErrorsGroup, {
  client: customObjectClient,
  keyPrefix: ["isolated-custom"],
});

true satisfies Assert<
  Equal<
    InferQueryError<typeof prefixedObjectUtils.alpha>,
    EffectRpcQueryError<"only-a">
  >
>;
true satisfies Assert<
  Equal<
    InferQueryError<typeof subtypedObjectUtils.alpha>,
    EffectRpcQueryError<"only-a">
  >
>;
true satisfies Assert<
  Equal<
    InferQueryError<typeof customObjectUtils.alpha>,
    EffectRpcQueryError<"only-a" | "extra-a">
  >
>;
true satisfies Assert<
  Equal<
    InferQueryError<typeof customObjectUtils.beta>,
    EffectRpcQueryError<"only-b" | "extra-a">
  >
>;
