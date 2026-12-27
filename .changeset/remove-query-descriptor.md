---
"@ueberbrot/effect-api-query": minor
---

**Breaking:** `createQueryDescriptor` and its types are gone. Return the input from the loader and pass it to the builder: `rpc.read.queryOptions({ input: Route.useLoaderData() })`.
