# HTTP setup and rules

To run this example, serve the same API at `http://localhost:3000`. The module creates the tree once and exports functions that read data and metadata, rename a user, and upload a file.

```ts
import { MutationObserver, QueryClient } from "@tanstack/query-core";
import {
  createHttpApiQueryUtils,
  retryExecutionError,
} from "@ueberbrot/effect-api-query";
import { Schema } from "effect";
import { FetchHttpClient, Multipart } from "effect/http";
import {
  HttpApi,
  HttpApiEndpoint,
  HttpApiGroup,
  HttpApiSchema,
} from "effect/http-api";

const UsersApi = HttpApiGroup.make("users").add(
  HttpApiEndpoint.get("get", "/users/:id", {
    params: { id: Schema.Int },
    success: Schema.Struct({ id: Schema.Int, name: Schema.String }),
  }),
  HttpApiEndpoint.post("rename", "/users/:id", {
    params: { id: Schema.Int },
    payload: Schema.Struct({ name: Schema.String }),
    success: Schema.Void,
  }),
  HttpApiEndpoint.post("upload", "/users/:id/files", {
    params: { id: Schema.Int },
    payload: Schema.Struct({ file: Multipart.SingleFileSchema }).pipe(
      HttpApiSchema.asMultipart()
    ),
    success: Schema.Struct({ name: Schema.String }),
  })
);

const OrdersApi = HttpApiGroup.make("orders").add(
  HttpApiEndpoint.get("list", "/users/:id/orders", {
    params: { id: Schema.Int },
    success: Schema.Array(Schema.Struct({ id: Schema.Int })),
  })
);

export const AppApi = HttpApi.make("app-api").add(UsersApi).add(OrdersApi);

export const http = createHttpApiQueryUtils(AppApi, {
  baseUrl: "http://localhost:3000",
  keyPrefix: ["users-app"],
  layer: FetchHttpClient.layer,
});

export const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: retryExecutionError() } },
});

export async function loadUser(id: number) {
  const input = { params: { id } };
  await queryClient.query(
    http.users.get.queryOptions({ input, staleTime: 30_000 })
  );
  const metadata = await queryClient.query(
    http.users.get.metadataOptions({ input })
  );
  return {
    name: metadata.data.name,
    status: metadata.status,
    etag: metadata.headers["etag"],
  };
}

export async function renameUser(id: number, name: string) {
  const rename = new MutationObserver(
    queryClient,
    http.users.rename.mutationOptions({
      onSuccess: async () => {
        await queryClient.invalidateQueries(http.users.queryFilter());
      },
    })
  );
  await rename.mutate({ params: { id }, payload: { name } });
}

export async function uploadNotes(id: number, notes: string) {
  const upload = new MutationObserver(
    queryClient,
    http.users.upload.mutationOptions({
      onSuccess: () => queryClient.invalidateQueries(http.users.queryFilter()),
    })
  );
  const payload = new FormData();
  payload.set("file", new Blob([notes], { type: "text/plain" }), "notes.txt");
  await upload.mutate({ params: { id }, payload });
}
```

Keep `http` and `queryClient` for the app's lifetime. Call `http.dispose()` only where [SKILL.md](../SKILL.md) lists, such as once after a script's, test's, or ending server's last request.

Use `transformClient` to change the `HttpClient` and `transformResponse` to wrap each response Effect.

If the app owns an HttpApiClient, pass `client` and an optional `runtime` instead of `layer`. Pass a ManagedRuntime when the client, encoder, or decoder needs services. Drain the tree before you release the client and runtime. The SSE and NDJSON examples below use this form.

## Authenticate requests

If the contract requires no client middleware, set `transformClient`. The function reads the token for each request.

```ts
const withToken = HttpClient.mapRequest((request) => {
  const token = sessionStorage.getItem("token");
  return token === null
    ? request
    : HttpClientRequest.bearerToken(request, token);
});
```

For a security scheme with `requiredForClient: true`, merge `HttpApiMiddleware.layerClientSecurity(Auth, "bearer", credential)` into the Layer. The credential Effect runs before each request and encodes the credential where the scheme declares it, so a new token applies to the next request. TypeScript rejects a Layer that lacks required client middleware. Keep tokens out of `keyPrefix` and input, because both enter the cache key.

When the token belongs to a different user, wait until `queryClient.isMutating()` is 0, change the token, then call `queryClient.resetQueries()`. Mounted queries load as the new user; `clear()` would leave the previous user on screen. A reset restores `initialData`, so replace the QueryClient and remount its consumers if that data belongs to a user. The reset skips mutations: a late callback can write old data, and an offline-paused write goes out with the new token. Leave the reset unawaited when an open stream is mounted, because it settles when the stream ends. If the Layer or an open connection fixes the credential, [switch trees](cache-workflows.md#switch-a-layer-owned-tree).

Declare a `clientError` on the middleware and fail the credential Effect with it when no user is signed in. The client then sends no request, the query fails with that typed error, and `retryExecutionError()` leaves it alone.

```ts
import { useQuery } from "@tanstack/react-query";
import {
  createHttpApiQueryUtils,
  getDeclaredError,
} from "@ueberbrot/effect-api-query";
import { Effect, Layer, Redacted, Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import {
  HttpApi,
  HttpApiEndpoint,
  HttpApiGroup,
  HttpApiMiddleware,
  HttpApiSecurity,
} from "effect/http-api";

export class SignedOut extends Schema.TaggedError<SignedOut>()(
  "SignedOut",
  {}
) {}

export class Auth extends HttpApiMiddleware.Service<
  Auth,
  { clientError: SignedOut }
>()("Auth", {
  requiredForClient: true,
  security: { bearer: HttpApiSecurity.bearer },
}) {}

export const AccountApi = HttpApi.make("account").add(
  HttpApiGroup.make("me")
    .add(
      HttpApiEndpoint.get("get", "/me", {
        success: Schema.Struct({ name: Schema.String }),
      })
    )
    .middleware(Auth)
);

const AuthClient = HttpApiMiddleware.layerClientSecurity(
  Auth,
  "bearer",
  Effect.suspend(() => {
    const token = sessionStorage.getItem("token");
    return token === null
      ? Effect.fail(new SignedOut())
      : Effect.succeed(Redacted.make(token));
  })
);

export const account = createHttpApiQueryUtils(AccountApi, {
  baseUrl: "http://localhost:3000",
  layer: Layer.merge(FetchHttpClient.layer, AuthClient),
});

export function useAccount() {
  const me = useQuery(account.me.get.queryOptions());
  return { me, signedOut: getDeclaredError(me.error)?._tag === "SignedOut" };
}
```

Show the sign-in screen while `signedOut` is `true`. After sign-in, refetch or invalidate the failed queries. To keep a screen from querying while signed out, pass `enabled: false`. A read that takes input also accepts `input: skipToken`; inputless builders such as `me.get` reject it.

## Tree and request semantics

Use `http[groupId][endpointId]` for an ordinary group and `http[endpointId]` for a top-level group. Keep dots in names as literal characters.

Pass each declared decoded `params`, `query`, `headers`, and `payload` object. An empty query still takes `{ query: {} }` if the declaration includes it. Pass a number for `Schema.FiniteFromString`. The client encodes it. Supply HTTP defaults yourself. Pass `FormData` for buffered multipart.

Pass the same decoded request as mutation variables. Leave out raw-response controls. Decoded text, binary, and declared header wrappers retain their types.

Buffered endpoints without multipart support queries, pagination, and mutations. If any buffered alternative is multipart, the leaf exposes only `key()`, `mutationKey()`, and `mutationOptions()`. This holds for any HTTP method. The client's request union still covers mixed plain and multipart input.

With `success: []`, ordinary and infinite queries cache `null`, metadata contains `data: null`, and mutations return the decoded `undefined`.

For one SSE or NDJSON success, use `streamedOptions` for an accumulated streamed query or `liveOptions` for a live query. Each view has its own key and preserves decoded header wrappers. Set `maxChunks` for accumulated history or inherit it through policy. For SSE, place `sseOptions` beside `input` or set [leaf policy defaults](cache-workflows.md#assemble-contract-associated-policies). Match local overrides when building keys. A live stream that completes before its first value raises `EffectHttpApiQueryEmptyStreamError`. An abort follows native cancellation. Live queries convert a whole `undefined` to `null`.

Use the Effect client directly for raw bytes, HTTP upgrades, mixed buffered and streamed successes, or streaming request payloads. The factory omits those endpoints, streamed successes with multipart inputs, and groups with no supported endpoints.

If the Schema accepts named events without a data line, set `sseOptions.dispatchEmptyNamedEvents: true`. This uses a different key in both views. Omitted and false share a key.

## Read buffered metadata

Use `metadataOptions` for decoded data with response status and raw headers. Use `metadataKey({ input })` for exact cache access. Its `metadata` segment separates it from the ordinary view. The leaf prefix matches both. This view is available only on query-capable buffered endpoints.

Fetched envelopes and header snapshots are frozen in the cache and on imperative fetch returns, including interceptor replacements and fallbacks. Default sharing preserves raw header names as own string properties across refetches. Decoded data and declared wrappers keep their own reference semantics. Only a whole `undefined` becomes `null`. The app owns initial, hydrated, manual, and selected values.

Global and prefix sharing policies apply to fetched snapshots. Selected values and manual writes use the local policy passed to `metadataOptions` or the [default comparison](cache-workflows.md#share-equivalent-decoded-values). A fresh-cache hit keeps the query's installed options. Use an observer or actual fetch to install a new policy. Native selection, defaults, skipping, and cancellation still apply.

Select public headers before persistence or hydration. Raw header strings have no inspection redaction.

## Consume decoded SSE

The function takes a ready client and returns a separate accumulated streamed query and live query. With a Layer-owned tree, call the same builders on the module-level tree.

```ts
import { createHttpApiQueryUtils } from "@ueberbrot/effect-api-query";
import { Schema } from "effect";
import {
  HttpApi,
  HttpApiEndpoint,
  HttpApiGroup,
  HttpApiSchema,
} from "effect/http-api";
import type { HttpApiClient } from "effect/http-api";

export const eventsApi = HttpApi.make("events-api").add(
  HttpApiGroup.make("events").add(
    HttpApiEndpoint.get("watch", "/events", {
      query: { channel: Schema.String },
      success: HttpApiSchema.StreamSse({ data: Schema.String }),
    })
  )
);

export function httpEventOptions(
  client: HttpApiClient.ForApi<typeof eventsApi>
) {
  const http = createHttpApiQueryUtils(eventsApi, {
    client,
    keyPrefix: ["events-app"],
  });
  const input = { query: { channel: "news" } };
  const policy = {
    maxChunks: 100,
    refetchMode: "append" as const,
    sseOptions: { maxEventSize: 1_048_576 },
  };
  return {
    history: http.events.watch.streamedOptions({ input, ...policy }),
    historyKey: http.events.watch.streamedKey({ input, ...policy }),
    latest: http.events.watch.liveOptions({
      input,
      sseOptions: policy.sseOptions,
    }),
  };
}
```

Accumulated keys include history and decoder policy. Live keys include decoder policy and any coalescing interval. The parser limit defaults to 10 × 1024 × 1024 JavaScript string code units. Set it separately from the history bound. Put resume state in the app. See [query patterns](query-patterns.md) for publication and [hydration](hydration-and-ssr.md) for capture.

## Consume decoded NDJSON

For one `HttpApiSchema.StreamNdjson` success, use ordinary streamed or live builders. Effect owns framing, decoding, and the declaration's `maxElementBytes`. Use `sseOptions` only for SSE. Keep declared `WithHeaders` wrappers.

```ts
import { createHttpApiQueryUtils } from "@ueberbrot/effect-api-query";
import { Schema } from "effect";
import {
  HttpApi,
  HttpApiEndpoint,
  HttpApiGroup,
  HttpApiSchema,
} from "effect/http-api";
import type { HttpApiClient } from "effect/http-api";

export const recordsApi = HttpApi.make("records-api").add(
  HttpApiGroup.make("records").add(
    HttpApiEndpoint.get("watch", "/records", {
      success: HttpApiSchema.StreamNdjson({
        schema: Schema.Struct({ id: Schema.FiniteFromString }),
        maxElementBytes: "1 MiB",
      }),
    })
  )
);

export function recordOptions(client: HttpApiClient.ForApi<typeof recordsApi>) {
  const http = createHttpApiQueryUtils(recordsApi, {
    client,
    keyPrefix: ["records-app"],
  });
  return {
    history: http.records.watch.streamedOptions({ maxChunks: 100 }),
    latest: http.records.watch.liveOptions(),
  };
}
```

Pass the options to native Query consumers. A record `{"id":"1"}` decodes to `{ id: 1 }`. HTTP and Schema failures keep their Cause. NDJSON uses the client's error channel. An empty accumulated query can succeed. Keep the client alive until local cleanup completes.

## Multipart mutations

The example's `users.upload` shows the call: pass `FormData` as `payload` with the other declared request parts. The client receives the original `FormData`. Mutation types and failures follow the ordinary contract. These endpoints need no `keyEncoders` entry, because their variables and files never enter keys.

## Key encoding

Default encoding uses the HTTP parse options for each labeled request part. It omits encoded `undefined` members and keeps array order and `null`. It lowercases header names. Duplicate names must have equivalent encoded values. Object key order does not affect that comparison. For URL-encoded request parts, default encoding also preserves repeated wire-parameter ordering when multiple entries flatten to the same serialized parameter name. A custom encoder defines its own shape.

Configure `keyEncoders: { groupId: { endpointId: encoder } }`, including for a top-level group. The encoder receives the complete decoded request. For queries, supply one for encoding services, opaque middleware, `Schema.Redacted` input, `HttpApi.RedactedNames` headers, query parameters, or path parameters, or multiple payload alternatives. Runtime validation also requires an encoder when TypeScript merges alternatives that share one decoded type. For binary values, project to JSON, for example an array of bytes.

Return strict JSON synchronously. Preserve body and content-type differences that affect results. Supply execution services separately through the Layer or the runner. Keep credentials in middleware and a safe identity in the prefix.

See [HTTP factory](https://ueberbrot.github.io/effect-api-query/reference/http-factory/) for endpoint support and [HTTP builders](https://ueberbrot.github.io/effect-api-query/reference/http-builders/) for shapes and failures.

Preparation errors throw before execution. For repeated inputs, see [prepared input](query-patterns.md#prepare-a-reused-input).
