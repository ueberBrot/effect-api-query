import type {
  LayerOwnedUtils,
  RpcQueryUtils,
} from "@ueberbrot/effect-api-query";
import type { StreamConnectionState } from "@ueberbrot/effect-api-query/advanced";
import { Schema, type Cause, type Effect } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import type { RpcClientError } from "effect/rpc/RpcClientError";

const FeedEvent = Schema.Struct({ cursor: Schema.Int, message: Schema.String });
const group = RpcGroup.make(
  Rpc.make("events.watch", {
    payload: { feed: Schema.String, after: Schema.Int },
    success: FeedEvent,
    stream: true,
  })
);

export interface FeedApp {
  readonly rpc: LayerOwnedUtils<
    RpcQueryUtils<typeof group, readonly [], RpcClientError, "layer">
  >;
  readonly consumer: {
    readonly cursor: () => number;
    readonly deliver: (event: typeof FeedEvent.Type) => Effect.Effect<void>;
  };
  readonly isReplayExpired: (cause: Cause.Cause<RpcClientError>) => boolean;
  readonly refreshAndGetCursor: () => Effect.Effect<number>;
  readonly refreshGap: () => Effect.Effect<void>;
  readonly setConnectionState: (
    state: StreamConnectionState<RpcClientError>
  ) => void;
}
