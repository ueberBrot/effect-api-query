import { QueryClient } from "@tanstack/query-core";
import {
  createHttpApiQueryUtils,
  type InferMutationData,
  type InferQueryData,
} from "@ueberbrot/effect-api-query";
import { HttpApi, HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import type { HttpApiClient } from "effect/http-api";

import type { Assert, Equal } from "./type-assertions.ts";

const api = HttpApi.make("empty-success").add(
  HttpApiGroup.make("responses").add(
    HttpApiEndpoint.get("empty", "/empty", { success: [] })
  )
);
declare const client: HttpApiClient.ForApi<typeof api>;
const http = createHttpApiQueryUtils(api, {
  client,
  keyPrefix: ["empty-success"],
});
const queryClient = new QueryClient();
const empty = http.responses.empty;

type BufferedBuilder =
  | "call"
  | "effect"
  | "key"
  | "queryFilter"
  | "queryKey"
  | "queryOptions"
  | "metadataKey"
  | "metadataOptions"
  | "infiniteKey"
  | "infiniteOptions"
  | "mutationKey"
  | "mutationOptions";

true satisfies Assert<Equal<keyof typeof empty, BufferedBuilder>>;
true satisfies Assert<Equal<InferQueryData<typeof empty>, null>>;
true satisfies Assert<Equal<InferMutationData<typeof empty>, void>>;
true satisfies Assert<
  Equal<InferQueryData<typeof empty, "metadata">["data"], null>
>;

const emptyQuery = queryClient.query(empty.queryOptions());
true satisfies Assert<Equal<Awaited<typeof emptyQuery>, null>>;
const emptyMetadata = queryClient.query(empty.metadataOptions());
true satisfies Assert<Equal<Awaited<typeof emptyMetadata>["data"], null>>;
const emptyCall = empty.call();
true satisfies Assert<Equal<Awaited<typeof emptyCall>, void>>;
const emptyMutation = empty.mutationOptions().mutationFn();
true satisfies Assert<Equal<Awaited<typeof emptyMutation>, void>>;
empty.infiniteOptions({
  initialPageParam: 0,
  getNextPageParam: () => undefined,
});
