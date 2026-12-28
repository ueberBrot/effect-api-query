import { recoverStream } from "@ueberbrot/effect-api-query/advanced";
import { Cause, Effect, Stream } from "effect";

const delivery = recoverStream({
  connect: (after) =>
    rpc.events.watch.toStream({ input: { feed: "news", after } }),
  cursor: (event) => event.cursor,
  initialCursor: consumer.cursor(),
  retryDelay: (cause, attempt) =>
    Cause.hasDies(cause) || attempt > 3
      ? undefined
      : Math.min(250 * 2 ** (attempt - 1), 5000),
  isReplayExpired,
  onReplayExpired: refreshAndGetCursor,
  onGap: refreshGap,
  onState: (state) => Effect.sync(() => setConnectionState(state)),
});

const consume = delivery.pipe(Stream.runForEach(consumer.deliver));

type App = import("./docs-reconnect-streams-app.ts").FeedApp;
declare const rpc: App["rpc"];
declare const consumer: App["consumer"];
declare const isReplayExpired: App["isReplayExpired"];
declare const refreshAndGetCursor: App["refreshAndGetCursor"];
declare const refreshGap: App["refreshGap"];
declare const setConnectionState: App["setConnectionState"];
