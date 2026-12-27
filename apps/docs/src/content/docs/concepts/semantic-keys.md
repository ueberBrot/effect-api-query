---
title: Semantic Keys
description: Learn how normalized payloads produce stable cache identity.
---

The library constructs an RPC payload before it builds the query key. The key includes values supplied by constructor defaults.

```ts
rpcQuery.users.get.queryKey({ input: { id: 1 } });
rpcQuery.users.get.queryKey({ input: { id: 1, locale: "en" } });
```

If the RPC payload Schema supplies `locale: 'en'` as a constructor default, both calls produce the same canonical key.

The library builds the key in four steps.

1. Construct the payload from the input.
2. Encode the payload synchronously with its Schema.
3. Drop object members with value `undefined` and sort object keys at every level.
4. Store that value at the end of the query key.

Configure key hashing on QueryClient before adding cache entries. Generated builders reject individual `queryKeyHashFn` and `queryHash` overrides. Fetches, stream publications, and native cache reads and writes then use the same entry. After a hashing change, a new stream fetch uses a new entry, and a refetch of the old entry fails with `UnsupportedQueryHash`. Stop open live streams first: while one runs, a new fetch with the same key object fails too.

Key objects cannot contain `__proto__` or `constructor` properties at any depth. Prefixes, Schema output, and custom encoder output all follow this restriction.

Keys begin with one versioned string containing the canonical JSON of the complete caller tuple. The next segment is `rpc` or `http`. HTTP keys add the HttpApi identifier. Omit `keyPrefix` when the adapter and declaration path provide enough separation.

A `null` segment marks the end of the leaf path. The next segment identifies the operation as `query`, `infinite`, `streamed`, `live`, `metadata`, or `mutation`. Exact query keys also include the encoded payload, if present. The public payload slot is `unknown`. Use builders for exact keys and explicit projections for partial filters. The library validates and freezes each payload. A root, branch, or RPC prefix matches the operations below it.

An accumulated stream key includes the retention and refetch settings. Use a finite `maxChunks` or `"unbounded"`, either at the call site or through a policy. Pass the same settings to `streamedKey` and `streamedOptions` for exact cache access. Use the endpoint prefix to match every view.

When upgrading from the original flat prefix format, bump your persisted-cache version or buster and discard old TanStack snapshots before restoring. Deploy matching versions on both sides of SSR. The old tuples can be ambiguous and have no automatic migration. See [Switch Cache Owners](/effect-api-query/guides/switch-cache-owners/).

RPC keys use the Schema-encoded payload. The library drops `undefined` object members and freezes the JSON, so `{}` and `{ id: undefined }` share a key. If your handler returns different results for them, add a custom key encoder. Unsupported values, failed construction, and failed encoding raise `EffectRpcQueryKeyError` before network execution. Payloads that need encoding services or contain redacted values require a [custom key encoder](/effect-api-query/guides/custom-key-encoders/).

HTTP keys use decoded request input. The library encodes each declared part, normalizes header names, and follows the same rules for `undefined` members and key order. Labels keep the query and payload distinct even if both add URL parameters. The key reflects the declared request and its encoding rules.

If middleware changes results by user, tenant, or another identity, include a safe identifier in the prefix. See [HTTP cache identity](/effect-api-query/reference/http-builders/#cache-identity-and-failures) and [HTTP key encoders](/effect-api-query/guides/custom-key-encoders/#http-requests).
