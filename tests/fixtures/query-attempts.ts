import * as Effect from "effect/Effect";

import { createRpcQueryUtils } from "#effect-api-query";

import { makeClient, group } from "./effect-rpc";

export const makeReadApp = Effect.fnUntraced(function* makeReadApp(
  failFirst: boolean
) {
  let requests = 0;

  const client = yield* makeClient({
    "users.get": ({ id, locale }) =>
      Effect.suspend(() => {
        requests += 1;

        return failFirst && requests === 1
          ? Effect.fail("not-found" as const)
          : Effect.succeed({ id, locale: locale ?? "en", name: "Ada" });
      }),
  });

  const rpc = createRpcQueryUtils(group, {
    client,
    keyPrefix: ["interceptors"],
  });

  return { get: rpc.users.get, requests: () => requests };
});
