import {
  QueryClient,
  useInfiniteQuery,
  useMutation,
} from "@tanstack/react-query";
import { createRpcQueryUtils } from "@ueberbrot/effect-api-query";
import { Schema } from "effect";
import { HttpApiEndpoint } from "effect/http-api";
import { Rpc, RpcGroup } from "effect/rpc";
import type { RpcClient } from "effect/rpc";

const User = Schema.Struct({ id: Schema.Int, name: Schema.String });
const UserPage = Schema.Struct({
  users: Schema.Array(User),
  nextCursor: Schema.NullOr(Schema.Int),
});
const rpcPage = Rpc.make("users.page", {
  payload: { cursor: Schema.Int, pageSize: Schema.Int },
  success: UserPage,
});
const httpPage = HttpApiEndpoint.get("page", "/users/page", {
  query: { cursor: Schema.Int, pageSize: Schema.Int },
  success: UserPage,
});
const group = RpcGroup.make(
  Rpc.make("users.create", { payload: { name: Schema.String }, success: User }),
  rpcPage
);

declare const client: RpcClient.RpcClient.Flat<RpcGroup.Rpcs<typeof group>>;
const rpc = createRpcQueryUtils(group, { client });
const queryClient = new QueryClient();

const CreateUser = () => {
  const createUser = useMutation(
    rpc.users.create.mutationOptions({
      onSuccess: () =>
        queryClient.invalidateQueries({ queryKey: rpc.users.key() }),
    })
  );
  return (
    <>
      <button
        disabled={createUser.isPending}
        onClick={() => {
          createUser.mutate({ name: "Ada" });
        }}
      >
        Add Ada
      </button>
      {createUser.isError ? <p role="alert">Could not add the user.</p> : null}
    </>
  );
};

const UserList = () => {
  const users = useInfiniteQuery(
    rpc.users.page.infiniteOptions({
      initialPageParam: 0,
      input: (cursor) => ({ cursor, pageSize: 20 }),
      getNextPageParam: (page) => page.nextCursor ?? undefined,
    })
  );
  if (users.isPending) {
    return <p>Loading…</p>;
  }
  if (users.isLoadingError) {
    return <p role="alert">Could not load the users.</p>;
  }
  return (
    <>
      <ul>
        {users.data.pages
          .flatMap((page) => page.users)
          .map((user) => (
            <li key={user.id}>{user.name}</li>
          ))}
      </ul>
      {users.hasNextPage ? (
        <button
          onClick={() => {
            void users.fetchNextPage();
          }}
        >
          Load more
        </button>
      ) : null}
    </>
  );
};

void httpPage;
void CreateUser;
void UserList;
