import { Effect, Stream } from "effect";

import { queryClient, rpc } from "./docs-rpc-quick-start-api.ts";

const refreshUsers = <A, E, R>(events: Stream.Stream<A, E, R>) =>
  Stream.runForEach(events, () =>
    Effect.sync(() => {
      void queryClient.invalidateQueries(
        rpc.users.queryFilter({ view: "query" })
      );
    })
  );
