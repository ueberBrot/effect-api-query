import { useQuery } from "@tanstack/react-query";
import {
  createRpcQueryUtils,
  type InferQueryError,
} from "@ueberbrot/effect-api-query";
import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import type { RpcClient } from "effect/rpc";

const Message = Schema.Struct({ id: Schema.Int, text: Schema.String });
const Chat = RpcGroup.make(
  Rpc.make("chat.watch", {
    payload: { room: Schema.String, after: Schema.Int },
    success: Message,
    stream: true,
  })
);
declare const client: RpcClient.RpcClient.Flat<RpcGroup.Rpcs<typeof Chat>>;
const rpc = createRpcQueryUtils(Chat, { client });

function useChat(room: string) {
  const from = (after: number) =>
    rpc.chat.watch.streamedOptions({
      input: { room, after },
      maxChunks: 100,
      refetchMode: "append",
      retry: true,
      retryDelay: 1000,
    });
  const feed = from(0);

  return useQuery({
    ...feed,
    queryFn: (context) => {
      const last = context.client.getQueryData(feed.queryKey)?.at(-1);
      return from(last?.id ?? 0).queryFn(context);
    },
  });
}

const chat = useChat("general");
chat.data satisfies readonly (typeof Message.Type)[] | undefined;
// @ts-expect-error decoded messages expose only declared fields
void chat.data?.[0]?.missing;
chat.error satisfies InferQueryError<typeof rpc.chat.watch, "streamed"> | null;
