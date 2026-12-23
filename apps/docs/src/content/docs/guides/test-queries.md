---
title: Test Queries
description: Test components and cache workflows with seeded data, in-process Effect handlers, or an in-memory client.
---

Your tests use the same utility tree as your app. Choose how much of the stack each test runs:

| Test | What runs | Use it for |
| --- | --- | --- |
| [Seed the cache](#seed-the-cache) | The component | What a component shows for known data |
| [Answer fetch with your handlers](#answer-fetch-with-your-handlers) | The component, the HTTP client, the codecs, and the handlers | Loading states, declared errors, and requests |
| [Use an in-memory client](#use-an-in-memory-client) | The utility tree, the client, and the handlers | Mutations and cache rules without a component |

Install Vitest. For component tests, add React Testing Library and `jsdom`. For in-memory tests, add `@effect/vitest`. `AppApi`, `http`, and `UserCard` come from the [Next.js guide](/effect-api-query/guides/nextjs/#create-the-shared-module).

## Create a QueryClient for each test

Tests that share a QueryClient also share its cache. Create a new one in each test.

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

With `retry: false`, an error shows at once. By default, TanStack Query first retries three times. With `staleTime: Infinity`, the component does not refetch the seeded data when it mounts.

## Seed the cache

Write the data under the key from the utility tree. TypeScript checks the data against the contract.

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

`setQueryData` takes the decoded value. If the contract declares a `Date` or a class, pass a `Date` or an instance of that class.

## Answer fetch with your handlers

`FetchHttpClient` reads `globalThis.fetch` for each request. If you replace `fetch` in the test, your app calls handlers in the same process. You do not need a server or a port.

Write handlers for the test, or use the ones from your server:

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

The component now loads its data through the real codecs. A declared error arrives as it does in your app:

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

For RPC over HTTP, use `RpcServer.layerHttp({ group, path: "/rpc", protocol: "http" })` instead of `HttpApiBuilder.layer`. Give it your handlers and the same `RpcSerialization` Layer as the client.

## Use an in-memory client

The test clients in Effect call the handlers directly. Pass one as `client` to test a cache rule without a component. `it.effect` closes the client when the test ends.

### Test RPC

Create the handlers with `toLayer`. Import `RpcTest` from `effect/rpc`.

```ts
const rpcHandlers = AppRpcs.toLayer({
  "users.get": ({ id }) => Effect.succeed({ id, name: "Ada" }),
  "users.create": ({ name }) => Effect.succeed({ id: 8, name }),
  "orders.list": () => Effect.succeed([{ id: 1, total: 20 }]),
});
```

The mutation in this test [invalidates](/effect-api-query/guides/query-defaults/#invalidate-queries-after-a-mutation) the query that ran before it:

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

Set `flatten: true`, because `createRpcQueryUtils` takes a flat client. `RpcTest` does not encode the messages. To test the encoding, [answer fetch with your handlers](#answer-fetch-with-your-handlers).

### Test HttpApi

`HttpApiTest.groups` needs handlers only for the groups that you name. A call to any other group fails. Import `HttpApiTest` from `effect/http-api`.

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

If a test creates a tree with a `layer` instead of a `client`, [dispose the tree](/effect-api-query/concepts/client-lifecycle/) when the test ends.
