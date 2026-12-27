import { QueryClient, QueryObserver } from "@tanstack/query-core";
import {
  createRpcQueryUtils,
  getDeclaredError,
  isRetryableFailure,
} from "@ueberbrot/effect-api-query";
import type { InferDeclaredError } from "@ueberbrot/effect-api-query";
import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import type { RpcClient } from "effect/rpc";

class NotFound extends Schema.TaggedError<NotFound>()(
  "NotFound",
  { id: Schema.Int },
  { httpApiStatus: 404 }
) {}

const usersRpc = RpcGroup.make(
  Rpc.make("users.get", {
    payload: { id: Schema.Int },
    success: Schema.Struct({ id: Schema.Int, name: Schema.String }),
    error: NotFound,
  })
);

declare const client: RpcClient.RpcClient.Flat<RpcGroup.Rpcs<typeof usersRpc>>;
const rpc = createRpcQueryUtils(usersRpc, { client });
const queryClient = new QueryClient();
const user = new QueryObserver(
  queryClient,
  rpc.users.get.queryOptions({ input: { id: 1 } })
).getCurrentResult();

const failure = getDeclaredError(user.error);
if (failure?._tag === "NotFound") {
  console.log(`No user has ID ${failure.id}`);
}

type UserFailure = InferDeclaredError<typeof rpc.users.get>;

const canRetry = failure !== undefined && isRetryableFailure(failure);

const describeFailure = (failure: UserFailure) =>
  `No user has ID ${failure.id}`;

void describeFailure;
void canRetry;
