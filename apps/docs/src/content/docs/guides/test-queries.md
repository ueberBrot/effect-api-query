---
title: Test Queries
description: Test components and cache workflows with seeded data, in-process Effect handlers, or an in-memory client.
---

The package needs no test mode. Your tests use the same utility tree as your app, and you choose how much of the stack runs:

| Test | What runs | Use it for |
| --- | --- | --- |
| [Seed the cache](#seed-the-cache) | The component | What a component shows for known data |
| [Answer fetch with your handlers](#answer-fetch-with-your-handlers) | The component, the HTTP client, the codecs, and the handlers | Loading states, declared errors, and requests |
| [Use an in-memory client](#use-an-in-memory-client) | The utility tree, the client, and the handlers | Mutations and cache rules without a component |

The examples use Vitest. The component tests also use React Testing Library, a `jsdom` environment, and the `api.ts` and `user-card.tsx` files from the [Next.js guide](/effect-api-query/guides/nextjs/#create-the-shared-module). The in-memory tests use `@effect/vitest`.

## Create a QueryClient for each test

Tests that share a QueryClient also share its cached data. Create a new one in each test.

```tsx
const makeTestClient = () =>
  new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });

const renderUser = (id: number, queryClient = makeTestClient()) =>
  render(
    <QueryClientProvider client={queryClient}>
      <UserCard id={id} />
    </QueryClientProvider>
  );
```

- `retry: false` shows an error at once. Without it, TanStack Query retries three times in the browser.
- `staleTime: Infinity` stops the refetch of seeded data when the component mounts.

## Seed the cache

Write the data under the key that the utility tree makes. TypeScript checks the data against the contract.

```tsx
it("shows a cached user", () => {
  const queryClient = makeTestClient();
  queryClient.setQueryData(
    http.users.get.queryKey({ input: { params: { id: 7 } } }),
    { id: 7, name: "Ada" }
  );

  renderUser(7, queryClient);

  expect(screen.getByRole("heading").textContent).toBe("Ada");
});
```

`setQueryData` takes the decoded value. If the contract declares a `Date` or a class, pass a `Date` or an instance of that class. The test sends no request, because the data is fresh.

## Answer fetch with your handlers

`FetchHttpClient` reads `globalThis.fetch` for each request. Replace it in the test, and the utility tree of your app talks to handlers in the same process. No server and no port are necessary.

Write handlers for the test, or use the ones of your server:

```tsx
const handlers = Layer.mergeAll(
  HttpApiBuilder.group(AppApi, "users", (users) =>
    users.handle("get", ({ params }) =>
      params.id === 7
        ? Effect.succeed({ id: 7, name: "Ada" })
        : Effect.fail("user-not-found" as const)
    )
  ),
  HttpApiBuilder.group(AppApi, "orders", (orders) =>
    orders.handle("list", () => Effect.succeed([{ id: 1, total: 20 }]))
  )
);

const server = HttpRouter.toWebHandler(
  HttpApiBuilder.layer(AppApi).pipe(
    Layer.provide([handlers, HttpServer.layerServices])
  ),
  { disableLogger: true }
);
```

Import `HttpRouter` and `HttpServer` from `effect/http`, and `HttpApiBuilder` from `effect/http-api`. Send each request to the web handler:

```tsx
beforeAll(() => {
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) =>
    server.handler(new Request(input, init))
  );
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await server.dispose();
});
```

Now the component loads its data through the real codecs, and a declared error arrives as it does in your app:

```tsx
it("loads a user from the handlers", async () => {
  renderUser(7);

  expect((await screen.findByRole("heading")).textContent).toBe("Ada");
});

it("shows the declared error", async () => {
  renderUser(8);

  expect((await screen.findByRole("alert")).textContent).toBe(
    "No user has ID 8."
  );
});
```

For RPC over HTTP, use `RpcServer.layerHttp({ group, path: "/rpc", protocol: "http" })` instead of `HttpApiBuilder.layer`. Provide it with your handlers and the same `RpcSerialization` Layer as the client. A mock library that replaces `fetch`, such as MSW, works too.

## Use an in-memory client

Effect has test clients that call the handlers directly. Pass one as `client` to test a cache rule without a component. `it.effect` from `@effect/vitest` closes the client when the test ends.

### Test RPC

Create the handlers with `toLayer`. Import `RpcTest` from `effect/rpc`.

```ts
const rpcHandlers = AppRpcs.toLayer({
  "users.get": ({ id }) => Effect.succeed({ id, name: "Ada" }),
  "users.create": ({ name }) => Effect.succeed({ id: 8, name }),
  "orders.list": () => Effect.succeed([{ id: 1, total: 20 }]),
});
```

This test runs a query and a mutation. It checks that the mutation [invalidates](/effect-api-query/guides/query-defaults/#invalidate-queries-after-a-mutation) the query:

```ts
it.effect("marks the user as stale after a create", () =>
  Effect.gen(function* () {
    const client = yield* RpcTest.makeClient(AppRpcs, { flatten: true });
    const rpc = createRpcQueryUtils(AppRpcs, { client });
    const createUser = configureUtils(rpc.users.create, {
      mutation: { invalidates: [rpc.users.get] },
    });

    const queryClient = new QueryClient();
    const options = rpc.users.get.queryOptions({ input: { id: 7 } });
    const user = yield* Effect.promise(() => queryClient.query(options));
    expect(user.name).toBe("Ada");

    const mutation = new MutationObserver(
      queryClient,
      createUser.mutationOptions()
    );
    yield* Effect.promise(() => mutation.mutate({ name: "Grace" }));

    expect(queryClient.getQueryState(options.queryKey)?.isInvalidated).toBe(
      true
    );
  }).pipe(Effect.provide(rpcHandlers))
);
```

`flatten: true` is required, because `createRpcQueryUtils` takes a flat client. `RpcTest` does not encode the messages. To test the encoding, [answer fetch with your handlers](#answer-fetch-with-your-handlers).

### Test HttpApi

`HttpApiTest.groups` needs handlers only for the groups that you name. A call to another group fails with a defect. Import `HttpApiTest` from `effect/http-api`.

```ts
const usersHandlers = HttpApiBuilder.group(AppApi, "users", (users) =>
  users.handle("get", ({ params }) =>
    Effect.succeed({ id: params.id, name: "Ada" })
  )
);

it.effect("reads a user", () =>
  Effect.gen(function* () {
    const client = yield* HttpApiTest.groups(AppApi, ["users"]);
    const http = createHttpApiQueryUtils(AppApi, { client });

    const queryClient = new QueryClient();
    const user = yield* Effect.promise(() =>
      queryClient.query(
        http.users.get.queryOptions({ input: { params: { id: 7 } } })
      )
    );

    expect(user).toStrictEqual({ id: 7, name: "Ada" });
  }).pipe(Effect.provide([usersHandlers, HttpServer.layerServices]))
);
```

## Dispose trees that you create

If a test creates a tree with a `layer`, dispose the tree at the end. Write `await using rpc = createRpcQueryUtils(...)`, or call `await rpc.dispose()`. A tree with a ready `client` has nothing to dispose. See [client lifecycle](/effect-api-query/concepts/client-lifecycle/).

The complete files are in the repository: [component tests](https://github.com/ueberBrot/effect-api-query/blob/main/tests/types/docs-test-queries.test.tsx) and [in-memory tests](https://github.com/ueberBrot/effect-api-query/blob/main/tests/types/docs-test-queries-clients.test.ts).
