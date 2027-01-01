import { differs, pass } from "@tanstack/oracles";
import type { Observation } from "@tanstack/oracles";
import { QueryClient } from "@tanstack/query-core";
import type { QueryFilters, QueryKey } from "@tanstack/query-core";

import { makeCollidingQueryClient } from "./query-cache";

export type FilterOptions = Pick<QueryFilters, "exact" | "predicate">;

export const filterChecks = <History extends { exact: boolean }>(
  id: string,
  enumerated: History[],
  model: (history: History) => string[],
  setup: (
    history: History,
    seed: (key: QueryKey, label: string) => void
  ) => (options: FilterOptions) => QueryFilters,
  {
    collides,
    nativePrefix,
  }: {
    collides?: (history: History) => boolean;
    nativePrefix?: (history: History) => boolean;
  } = {}
) => {
  const driver = (
    history: History,
    observe: (
      name: string,
      value: string[] | number[] | string | boolean
    ) => void
  ) => {
    const client =
      collides?.(history) === true
        ? makeCollidingQueryClient()
        : new QueryClient();

    try {
      const { exact } = history;

      const select = setup(history, (key, label) => {
        client.setQueryData(key, label);
      });

      const filter = select({ exact });
      observe(
        "matches",
        client.getQueriesData(filter).map(([, data]) => String(data))
      );
      let calls = 0;

      const predicate = () => {
        calls += 1;

        return false;
      };

      const veto = select({ exact, predicate });

      if (nativePrefix !== undefined) {
        observe(
          "native prefix",
          filter.predicate === undefined && veto.predicate === predicate
        );
      }

      const remaining = client.getQueriesData(veto).length;
      observe("veto", [calls, remaining]);
    } catch (error) {
      observe("error", String(error));
    } finally {
      client.clear();
    }
  };

  return {
    id,
    model,
    driver,
    histories: { enumerated, states: ["exact", "prefix"] },
    label: (history: History) => JSON.stringify(history),
    reached: ({ exact }: History) => [exact ? "exact" : "prefix"],
    check: (
      history: History,
      trace: readonly Observation[],
      expected: string[]
    ) =>
      differs("matches", id, trace, [
        { checkpoint: "matches", value: expected },
        ...(nativePrefix === undefined
          ? []
          : [{ checkpoint: "native prefix", value: nativePrefix(history) }]),
        { checkpoint: "veto", value: [expected.length, 0] },
      ]) ?? pass,
    calibrations: [
      {
        name: "foreign entry",
        law: id,
        history: { enumerated: 0 },
        corrupt: () => [{ checkpoint: "matches", value: ["foreign"] }],
      },
    ],
  };
};
