---
title: RPC Factory
description: Create an RPC utility tree from an RPC group and a Layer or a ready client.
---

## `createRpcQueryUtils(group, options)`

Pass an Effect RPC group to build a frozen utility tree for unary and streaming RPCs. Pass the whole group that the server serves at one endpoint. Merge domain groups with `RpcGroup.merge` first. The tree builds each leaf on first access.

Dots in a tag become nested properties: `users.get` becomes `rpc.users.get`. Other characters stay as written, so `projects.by-id.find` becomes `rpc.projects["by-id"].find`. Choose tags that leave room for method names such as `key` and `queryOptions`.

The factory takes one of two option shapes. With `layer`, the tree builds and owns its client. With `client`, your app owns the client.

### Layer options

| Option | Meaning |
| --- | --- |
| `layer` | Layer that provides `RpcClient.Protocol`, the client middleware, and the services that payload Schemas need. The tree builds it on the first execution. |
| `clientOptions` | Optional `RpcLayerClientOptions` for `RpcClient.make`: `spanPrefix`, `spanAttributes`, and `disableTracing`. |
| `keyPrefix` | Optional non-empty, JSON-safe tuple. Omit it to use the empty namespace for RPC keys. |
| `keyEncoders` | Synchronous encoders keyed by literal RPC tags. |

```ts
const rpc = createRpcQueryUtils(AppRpcs, { layer: protocol });
```

The result has the type `LayerOwnedUtils<RpcQueryUtils<Group, Prefix, Error, "layer">>`. The Layer provides the services that the Schemas need, so `effect()` and `toStream()` need no services. The result adds `dispose(options?: DisposeOptions): Promise<void>` and `Symbol.asyncDispose`, so `await using` can release it. See [when to call dispose()](/effect-api-query/concepts/client-lifecycle/#when-to-call-dispose). See [what dispose does](/effect-api-query/concepts/client-lifecycle/#what-dispose-does) for `timeoutMs` and the order of cleanup.

The option type is `CreateRpcQueryUtilsLayerOptions`. The error type of each execution adds `RpcClientError` and the error type of the Layer. If the Layer fails to build, the execution error carries the Layer error in its Cause. If the Layer lacks the protocol at runtime, the Cause contains an `EffectRpcQueryConfigError` defect with code `InvalidRpcClient`.

Passing `layer` together with `client` or `runtime` is a type error, and the factory throws a `TypeError`. In the Layer form, a top-level path segment named `dispose` throws `EffectRpcQueryConfigError` with code `RpcPathCollision`.

### Ready-client options

| Option | Meaning |
| --- | --- |
| `client` | Ready tag-keyed client from `RpcClient.make(group)`. A flat client also works. The caller owns the client and its Scope. |
| `keyPrefix` | Optional non-empty, JSON-safe tuple. Omit it to use the empty namespace for RPC keys. |
| `runtime` | Pass a ManagedRuntime with no layer initialization error, or a compatible runner function. Supply it when execution needs services. The default runner handles service-free Effects. |
| `keyEncoders` | Synchronous encoders keyed by literal RPC tags. Payloads that need encoding services or contain redacted values require them. Runtime inspection also requires them for opaque encoding middleware. |

```ts
const rpcQuery = createRpcQueryUtils(AppRpcs, {
  client,
  keyPrefix: ["web", "v1"] as const,
  runtime,
});
```

The factory validates prefixes, paths, encoders, and the methods of tag-keyed clients without making a request. Branches are frozen. Each leaf is built and frozen on first access. Invalid configuration throws `EffectRpcQueryConfigError`.

Keep the input retained by query options unchanged. See [input ownership](/effect-api-query/concepts/data-normalization/#keep-captured-inputs-unchanged) for the rules.
