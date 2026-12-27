# effect-api-query

Use your Effect API with TanStack Query. This package builds typed options and cache keys from your RPC or HttpApi contract. Pass those options to a QueryClient or your framework's Query hooks.

> [!WARNING]
> This package is pre-1.0. Minor releases can include breaking changes, so read the [changelog](https://github.com/ueberBrot/effect-api-query/blob/main/CHANGELOG.md) before you upgrade.

## Install

```sh
pnpm add @ueberbrot/effect-api-query @tanstack/query-core
```

Use Effect `>=4.2.0 <4.3.0` and Query Core `>=5.108.4 <6`. See [installation](https://ueberbrot.github.io/effect-api-query/getting-started/installation/) for compiler and framework requirements.

## Fetch a user

With React, also install `@tanstack/react-query`. Start with `AppApi`, the whole HttpApi that your server serves, with a `users` group that defines `get`. Create the QueryClient and the utility tree at module level. Pass a Layer that provides the HTTP client. The tree builds the client on the first request.

```tsx
const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: retryExecutionError() } },
});
const http = createHttpApiQueryUtils(AppApi, {
  baseUrl: "http://localhost:3000",
  layer: FetchHttpClient.layer,
});

const UserName = ({ id }: { readonly id: number }) => {
  const user = useQuery(
    http.users.get.queryOptions({ input: { params: { id } } })
  );
  return <p>{user.data?.name ?? "Loading…"}</p>;
};

const App = () => (
  <QueryClientProvider client={queryClient}>
    <UserName id={1} />
  </QueryClientProvider>
);
```

`retryExecutionError()` retries a failed query only after a transient failure: a lost connection, a timeout, or an HTTP status of 408, 429, 500, 502, 503, or 504. A declared error, which the contract lists, shows at once. `QueryClientProvider` is the standard TanStack Query provider. effect-api-query needs no provider of its own. Without a framework, pass the same options to `queryClient.query`.

For the complete files, follow the [HTTP quick start](https://ueberbrot.github.io/effect-api-query/getting-started/http-quick-start/) or the [RPC quick start](https://ueberbrot.github.io/effect-api-query/getting-started/quick-start/).

## Documentation

- [Supported operations](https://ueberbrot.github.io/effect-api-query/getting-started/feature-support/) for reads, writes, pagination, and streams.
- [Framework integrations](https://ueberbrot.github.io/effect-api-query/integrations/) for hooks, providers, and server rendering.
- [Runnable examples](https://ueberbrot.github.io/effect-api-query/examples/) for Vite React and TanStack Start.
- [API reference](https://ueberbrot.github.io/effect-api-query/reference/public-exports/) for package exports.

## Agent skill

Install the usage skill from GitHub with the Skills CLI.

```sh
npx skills add ueberBrot/effect-api-query --full-depth --skill effect-api-query
```

The npm package includes the same skill. Run `npx @tanstack/intent@latest install` after you install the library. Enable `@ueberbrot/effect-api-query` to load the skill for your installed version.

```sh
npx @tanstack/intent@latest load @ueberbrot/effect-api-query#effect-api-query
```

OpenAI Codex does not read `node_modules`. Link or copy the skill to `.agents/skills/effect-api-query` in your repository. See [use the skill in OpenAI Codex](https://ueberbrot.github.io/effect-api-query/getting-started/installation/#use-the-skill-in-openai-codex).
