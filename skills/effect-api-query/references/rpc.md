# RPC setup and rules

Use the app's whole RPC contract and its protocol. The example needs a server at `http://localhost:3000/rpc` that implements the same contract. The module creates the tree once and exports functions that read and rename a user.

```ts
import { MutationObserver, QueryClient } from "@tanstack/query-core";
import { createRpcQueryUtils } from "@ueberbrot/effect-api-query";
import { Layer, Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import { Rpc, RpcClient, RpcGroup, RpcSerialization } from "effect/rpc";

const User = Schema.Struct({ id: Schema.Int, name: Schema.String });

const UsersRpcs = RpcGroup.make(
  Rpc.make("users.get", { payload: { id: Schema.Int }, success: User }),
  Rpc.make("users.rename", {
    payload: { id: Schema.Int, name: Schema.String },
    success: Schema.Void,
  })
);

const OrdersRpcs = RpcGroup.make(
  Rpc.make("orders.list", {
    payload: { userId: Schema.Int },
    success: Schema.Array(Schema.Struct({ id: Schema.Int })),
  })
);

export const AppRpcs = UsersRpcs.merge(OrdersRpcs);

const protocol = RpcClient.layerProtocolHttp({
  url: "http://localhost:3000/rpc",
}).pipe(Layer.provide([RpcSerialization.layerJson, FetchHttpClient.layer]));

export const rpc = createRpcQueryUtils(AppRpcs, { layer: protocol });
export const queryClient = new QueryClient();

export async function loadUserName(id: number) {
  const input = { id };
  await queryClient.query(
    rpc.users.get.queryOptions({ input, staleTime: 30_000 })
  );
  return queryClient.getQueryData(rpc.users.get.queryKey({ input }))?.name;
}

export async function renameUser(id: number, name: string) {
  const rename = new MutationObserver(
    queryClient,
    rpc.users.rename.mutationOptions({
      onSuccess: async () => {
        await queryClient.invalidateQueries(rpc.users.queryFilter());
      },
    })
  );
  await rename.mutate({ id, name });
}
```

Keep `rpc` and `queryClient` for the app's lifetime. Components pass generated options to native hooks. App code does not call `rpc.dispose()`. A script, a test, or a server process that ends calls it once after its last request, as [SKILL.md](../SKILL.md) describes.

The Layer must provide `RpcClient.Protocol`, any client middleware, and the services that payload Schemas need. TypeScript rejects a Layer that lacks them. Pass `clientOptions` with `spanPrefix`, `spanAttributes`, or `disableTracing` to configure `RpcClient.make`.

## Pass a ready client

If the app already owns the client in its own Scope, pass it as `client`. The tree has no `dispose`. Release the Scope after queries, local stream cleanup, and accepted mutations finish.

```ts
import { createRpcQueryUtils } from "@ueberbrot/effect-api-query";
import { Effect, Exit, Layer, Schema, Scope } from "effect";
import { FetchHttpClient } from "effect/http";
import { Rpc, RpcClient, RpcGroup, RpcSerialization } from "effect/rpc";

const UsersRpcs = RpcGroup.make(
  Rpc.make("users.get", {
    payload: { id: Schema.Int },
    success: Schema.Struct({ id: Schema.Int, name: Schema.String }),
  })
);

const protocol = RpcClient.layerProtocolHttp({
  url: "http://localhost:3000/rpc",
}).pipe(Layer.provide([RpcSerialization.layerJson, FetchHttpClient.layer]));

export const acquireScopedRpc = async () => {
  const scope = await Effect.runPromise(Scope.make());
  const client = await Effect.runPromise(
    RpcClient.make(UsersRpcs).pipe(
      Effect.provide(protocol),
      Scope.provide(scope)
    )
  );
  return {
    rpc: createRpcQueryUtils(UsersRpcs, { client }),
    release: () => Effect.runPromise(Scope.close(scope, Exit.void)),
  };
};
```

## Tree and payload semantics

The Layer form builds a tag-keyed client. A ready client can be tag-keyed from `RpcClient.make(group)` or an existing flat client. Factories validate paths and object-client methods up front and build each frozen leaf on first access. Dotted tags become nested paths, so `users.get` becomes `rpc.users.get`. Use brackets for a segment with a hyphen. The factory rejects colliding paths and reserved names. In the Layer form, a top-level path named `dispose` collides with the root method.

Pass payload constructor input. Preparation applies Schema defaults before it builds the key. If the locale defaults to `'en'`, omitted and explicit English values match the same query. The client constructs the normalized payload again during execution. Use a query-stable Schema so both constructions have the same encoded meaning.

Keep retained execution input and nested values unchanged. The library freezes the encoded key. Rebuild options with new values when the input changes. Supply time-dependent or random values explicitly.

If a constructor increments `id`, input 1 can build a key for 2 and send a request for 3. Move the conversion to the handler of an RPC with a stable struct input. A key encoder or prepared input leaves client construction unchanged.

Preparation errors throw synchronously, including from `prepareInput`. `PayloadConstructionFailed` identifies the RPC constructor. Schema encoding, custom encoding, and invalid JSON have separate key error codes. Execution errors arrive later as failed Exits.

Pass raw constructor input to a mutation. The client constructs it once at execution. A mutation key identifies the operation and skips variable encoding. Constructor-sensitive Schemas can still serve mutations.

## Request-local options

Set local `headers` or `context` through `rpcOptions`. Streams also accept `streamBufferSize`. Each options object fixes these values for retries and pages. The builder strips them from Query options and leaves them out of the key.

If a header changes the result, include a safe identity in the payload or prefix. Set `streamBufferSize` for the client queue and `maxChunks` for cached history. Use the client's normal result or stream form. Leave out `discard` and `asQueue`.

## Custom key encoders

Use the original literal tag as the key, for example `'secrets.read'`. The encoder receives the payload after defaults. Supply one if encoding needs services, contains redacted values, or uses opaque middleware. The runtime applies this rule even for synchronous, service-free middleware.

Return a strict `JsonValue` synchronously. Use finite numbers, strings, booleans, null, dense arrays, and plain objects with defined values. Encode or project dates and bytes first. Undefined entries, cycles, and unsafe property names fail.

Preserve every difference that changes a result. Use safe identifiers for secrets. Execution still uses the original input and the services from the Layer or runtime.

See [RPC builders](https://ueberbrot.github.io/effect-api-query/reference/generated-builders/).

Reuse the tree within one owner. Factories can reuse declaration analysis, but each tree binds its own client, runner, prefix, and encoders. A Layer-owned tree builds exactly one client.
