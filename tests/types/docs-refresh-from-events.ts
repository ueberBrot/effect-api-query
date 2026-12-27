import { Effect, Stream } from "effect";

import { queryClient, rpc } from "./docs-rpc-quick-start-api.ts";

const refreshUsers = <A, E, R>(events: Stream.Stream<A, E, R>) =>
  Stream.runForEach(events, () =>
    Effect.promise(async () => {
      const userReads = rpc.users.queryFilter({ view: "query" });

      await queryClient.cancelQueries(userReads);
      void queryClient.invalidateQueries(userReads);
    })
  );
