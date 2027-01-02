import { oracleProperty } from "@tanstack/oracles";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Latch from "effect/Latch";

import {
  corruptObservation,
  effectChecks,
} from "../fixtures/oracle-checkpoints";
import { makeHydrationClients } from "../fixtures/query-cache";

const id = "query-effects-service";
const owners = ["server", "browser"] as const;

const histories = owners.flatMap((outer) =>
  owners.map((inner) => ({ outer, inner }))
);

type Scope = (typeof histories)[number];

const model = ({ outer, inner }: Scope) => {
  const initial = { server: 1, browser: 2 };
  const final = { ...initial, [inner]: initial[inner] + 10 };

  return {
    read: [initial[outer], final[inner], final[outer]],
    retained: final,
  };
};

const observe = Effect.fnUntraced(function* observe({ outer, inner }: Scope) {
  const clients = yield* makeHydrationClients();
  const key = ["stock"];
  clients.server.setQueryData(key, 1);
  clients.browser.setQueryData(key, 2);

  const { queryEffects, QueryClientService } = yield* Effect.promise(
    async () => await import("#effect-api-query/advanced")
  );

  const read = queryEffects.getData<number>(key);
  const ready = yield* Latch.make();

  const program = Effect.gen(function* checkScope() {
    const first = yield* read;

    const child = yield* Effect.forkChild(Effect.andThen(ready.await, read), {
      startImmediately: true,
    });

    const nested = yield* queryEffects
      .setData<number>(key, (data) => (data ?? 0) + 10)
      .pipe(
        Effect.provideService(QueryClientService, clients[inner]),
        Effect.scoped
      );

    yield* ready.open;
    const last = yield* Fiber.join(child);

    return [first, nested, last];
  });

  const reads = yield* program.pipe(
    Effect.provideService(QueryClientService, clients[outer]),
    Effect.scoped
  );

  return {
    read: reads,
    retained: {
      server: clients.server.getQueryData(key),
      browser: clients.browser.getQueryData(key),
    },
  };
}, Effect.orDie);

oracleProperty({
  owns: [
    "src/core/query-effects.ts#QueryClientServiceBase",
    "src/core/query-effects.ts#getData",
    "src/core/query-effects.ts#setData",
  ],
  law: {
    statement:
      "A lazily loaded cache operation uses the client from its execution scope. A nested provider changes only its own cache. A suspended child retains the outer client. Neither provider clears the application cache on exit.",
    authority: "ADR 0052 and Use native cache operations in Effect.",
    limits:
      "Provide one or two existing clients to the same read. A child suspends while the inner scope writes one key.",
  },
  histories: {
    enumerated: histories,
    states: ["shared", "distinct", ...owners],
  },
  label: ({ outer, inner }) => [outer, inner].join("-"),
  reached: ({ outer, inner }) => [
    outer,
    outer === inner ? "shared" : "distinct",
  ],
  ...effectChecks(id, model, observe),
  calibrations: [
    corruptObservation(id, "server-browser", {
      name: "read from a nested provider in an outer fiber",
      checkpoint: "read",
      value: [1, 12, 12],
    }),
    corruptObservation(id, "browser-browser", {
      name: "cleared the provided client at scope close",
      checkpoint: "retained",
      value: { server: 1, browser: undefined },
    }),
  ],
});
