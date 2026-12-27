import { useQuery } from "@tanstack/react-query";
import type {
  HttpApiQueryUtils,
  RpcQueryUtils,
} from "@ueberbrot/effect-api-query";
import { skipToken } from "@ueberbrot/effect-api-query";

type User = { id: number; name: string };

const displayOptions = { staleTime: 30_000, select: (user: User) => user.name };

const userOptions = rpcQuery.users.get.queryOptions({
  ...displayOptions,
  input: userId === undefined ? skipToken : { id: userId },
});

const user = useQuery(userOptions);

const draftId = Number(draft);

const draftUserOptions = rpcQuery.users.get.queryOptions({
  input:
    Number.isSafeInteger(draftId) && draftId > 0 ? { id: draftId } : skipToken,
});

const httpUserOptions = http.users.get.queryOptions({
  input: userId === undefined ? skipToken : { params: { id: userId } },
  staleTime: 30_000,
  select: (user) => user.name,
});

rpcQuery.events.watch.streamedOptions({
  maxChunks: 100,
  input: channel === undefined ? skipToken : { channel },
  refetchMode: "append",
  staleTime: 30_000,
});
rpcQuery.events.watch.liveOptions({
  input: channel === undefined ? skipToken : { channel },
  select: (value) => value.length,
});

declare const rpcQuery: RpcQueryUtils<
  typeof import("./docs-conditional-queries-contract.ts").AppRpcs
>;
declare const http: HttpApiQueryUtils<
  typeof import("./docs-conditional-queries-contract.ts").AppApi
>;
declare const userId: number | undefined;
declare const draft: string;
declare const channel: string | undefined;
