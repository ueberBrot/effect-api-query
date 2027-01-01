import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as Iterable from "effect/Iterable";
import * as Schema from "effect/Schema";

import {
  queryEffects,
  QueryClientService,
  QueryClientOperationError,
} from "#effect-api-query/advanced";

import { makeHydrationClients } from "./hydration";

export const CacheAction = Schema.Literals([
  "native",
  "put",
  "add",
  "skip",
  "throw",
  "predicate",
  "stale",
  "drop",
  "reset",
  "all",
]);

export const CacheSide = Schema.Literals(["server", "browser"]);
const UserId = Schema.Literals([1, 2]);

const Change = Schema.Struct({
  side: CacheSide,
  id: UserId,
  action: CacheAction,
  amount: Schema.Int.check(Schema.isBetween({ minimum: -20, maximum: 20 })),
});

export const CacheHistory = Schema.Array(Change).check(Schema.isMaxLength(12));

const keys = CacheSide.literals.flatMap((side) =>
  UserId.literals.map((id) => ({ side, id }))
);

interface Entry {
  readonly data: number | undefined;
  readonly updatedAt: number;
  readonly writes: number;
  readonly stale: boolean;
}

const write = (
  old: Entry | undefined,
  amount: number,
  increment: boolean,
  updatedAt: number
) => ({
  data: increment ? (old?.data ?? 0) + amount : amount,
  updatedAt,
  writes: (old?.writes ?? 0) + 1,
  stale: false,
});

export const expectedCache = (steps: typeof CacheHistory.Type) => {
  const caches = {
    server: new Map<number, Entry>(),
    browser: new Map<number, Entry>(),
  };

  const returned: (number | "rejected" | null)[] = [];

  const history = steps.map(({ side, id, amount, action }, index) => {
    const cache = caches[side];
    const old = cache.get(id);
    let result: number | "rejected" | undefined;

    switch (action) {
      case "native":
      case "put":
      case "add": {
        const next = write(old, amount, action === "add", index + 1);
        cache.set(id, next);
        result = next.data;
        break;
      }

      case "drop": {
        cache.delete(id);
        break;
      }

      case "reset": {
        if (old) {
          cache.set(id, {
            data: undefined,
            updatedAt: 0,
            writes: 0,
            stale: false,
          });
        }

        break;
      }

      case "all":
      case "stale": {
        for (const [key, value] of cache) {
          if (action === "all" || key === id) {
            cache.set(key, { ...value, stale: true });
          }
        }

        break;
      }

      case "throw":
      case "predicate": {
        result = action === "throw" || cache.size > 0 ? "rejected" : undefined;
        break;
      }

      case "skip": {
        break;
      }

      default: {
        throw new Error("Unknown cache change");
      }
    }

    returned.push(result ?? null);

    return keys.map(({ side: client, id: user }) => {
      const entry = caches[client].get(user);

      if (entry === undefined) {
        return null;
      }

      return {
        ...entry,
        status: entry.data === undefined ? "pending" : "success",
        consistent: true,
      };
    });
  });

  return { returned, history };
};

const userKey = (id: number) => ["directory", id] as const;

const applyChange = Effect.fnUntraced(function* applyChange(
  { id, amount, action }: typeof Change.Type,
  index: number
) {
  const queryKey = userKey(id);
  const stamp = { updatedAt: index + 1 };
  const exact = { queryKey, exact: true };

  switch (action) {
    case "native": {
      const client = yield* QueryClientService;

      return client.setQueryData<number>(queryKey, amount, stamp);
    }

    case "put": {
      return yield* queryEffects.setData<number>(queryKey, amount, stamp);
    }

    case "add": {
      return yield* queryEffects.setData<number>(
        queryKey,
        (old) => (old ?? 0) + amount,
        stamp
      );
    }

    case "skip": {
      return yield* queryEffects.setData<number>(
        queryKey,
        Function.constUndefined,
        stamp
      );
    }

    case "throw":
    case "predicate": {
      const failed = new Error("operation failed");

      const fail = (): never => {
        throw failed;
      };

      const operation =
        action === "throw"
          ? Effect.asVoid(queryEffects.setData<number>(queryKey, fail, stamp))
          : queryEffects.invalidate({ predicate: fail });

      const result = yield* Effect.result(operation);

      if (result._tag === "Success") {
        return result.success;
      }

      return result.failure instanceof QueryClientOperationError &&
        result.failure.cause === failed
        ? "rejected"
        : "unexpected";
    }

    case "stale": {
      return yield* queryEffects.invalidate({ ...exact, refetchType: "none" });
    }

    case "all": {
      return yield* queryEffects.invalidate({
        queryKey: ["directory"],
        refetchType: "none",
      });
    }

    case "drop": {
      return yield* queryEffects.remove(exact);
    }

    case "reset": {
      return yield* queryEffects.reset(exact);
    }

    default: {
      throw new Error("Unknown change");
    }
  }
});

const readEntry = Effect.fnUntraced(function* readEntry(id: number) {
  const client = yield* QueryClientService;
  const queryKey = userKey(id);
  const data = yield* queryEffects.getData<number>(queryKey);
  const state = yield* queryEffects.getState<number>(queryKey);

  if (
    state === undefined &&
    data === undefined &&
    client.getQueryState(queryKey) === undefined
  ) {
    return null;
  }

  return {
    data,
    updatedAt: state?.dataUpdatedAt,
    writes: state?.dataUpdateCount,
    stale: state?.isInvalidated,
    status: state?.status,
    consistent: data === state?.data && data === client.getQueryData(queryKey),
  };
});

export const observeCache = Effect.fnUntraced(function* observeCache(
  steps: typeof CacheHistory.Type
) {
  const clients = yield* makeHydrationClients();
  const returned: (number | string | null)[] = [];

  const inspect = Effect.all(
    Function.pipe(
      keys,
      Iterable.map(({ side, id }) =>
        readEntry(id).pipe(
          Effect.provideService(QueryClientService, clients[side])
        )
      )
    )
  );

  const history: Effect.Success<typeof inspect>[] = [];

  for (const [index, step] of steps.entries()) {
    const output = yield* applyChange(step, index).pipe(
      Effect.provideService(QueryClientService, clients[step.side])
    );

    returned.push(output ?? null);
    history.push(yield* inspect);
  }

  return { returned, history };
}, Effect.orDie);
