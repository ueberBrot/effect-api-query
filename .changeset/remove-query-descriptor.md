---
"@ueberbrot/effect-api-query": minor
---

**Breaking:** `createQueryDescriptor`, `QueryDescriptorError`, and their types are gone. Return the input from the loader and pass it to the builder: `rpc.read.queryOptions({ input: Route.useLoaderData() })`. A descriptor also rejected input from another contract version, so check a stored input yourself.
