import { describe, expect, it } from "@effect/vitest";
import {
  InfiniteQueryObserver,
  QueryClient,
  QueryObserver,
} from "@tanstack/query-core";
import * as BigDecimal from "effect/BigDecimal";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Redacted from "effect/Redacted";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { configureUtils, createRpcQueryUtils } from "#effect-api-query";

import { sparseArray, cyclicList } from "../fixtures/array-values";
import { DecodedRecord } from "../fixtures/decoded-record";
import {
  cacheTwice,
  TaggedList,
  unreadable,
  weight,
} from "../fixtures/decoded-sharing";
import { makeRpcTestClient } from "../fixtures/effect-rpc";
import { makeQueryClient } from "../fixtures/query-cache";
import { Reading, Report } from "../fixtures/sensor-report";
import { ZonedDate } from "../fixtures/zoned-date";

const group = RpcGroup.make(
  Rpc.make("report", { success: Report }),
  Rpc.make("page", { payload: { cursor: Schema.Int }, success: Report }),
  Rpc.make("watch", { success: Report, stream: true })
);

const report = (revision: number, secondValue = 2) => ({
  revision,
  observedAt: new Date(0),
  updatedAt: DateTime.makeUnsafe(0),
  source: new URL("https://example.com/reports"),
  checksum: new Uint8Array([1, 2, 3]),
  labels: new Set(["indoor", "calibrated"]),
  readings: [1, secondValue].map(
    (value, index) =>
      new Reading({
        id: index,
        note: Option.some("calibrated"),
        values: new Map([["temperature", value]]),
      })
  ),
});

const reportPages = {
  input: (cursor: number) => ({ cursor }),
  initialPageParam: 0,
  getNextPageParam: () => null,
};

const makeReports = Effect.fnUntraced(function* makeReports(
  read: () => typeof Report.Type
) {
  const client = yield* makeRpcTestClient(group, {
    report: () => Effect.sync(read),
    page: () => Effect.sync(read),
    watch: () => Stream.fromEffect(Effect.sync(read)),
  });

  return createRpcQueryUtils(group, { client });
});

const makeReportRefetch = Effect.fnUntraced(function* makeReportRefetch() {
  let reads = 0;

  const rpc = yield* makeReports(() => {
    reads += 1;

    return report(1);
  });

  const queryClient = yield* makeQueryClient({
    defaultOptions: { queries: { structuralSharing: false } },
  });

  const refetch = (options: ReturnType<typeof rpc.report.queryOptions>) =>
    Effect.promise(async () => {
      const previous = reads;
      await queryClient.query(options);
      const first = queryClient.getQueryData(options.queryKey);
      await queryClient.query(options);
      const second = queryClient.getQueryData(options.queryKey);
      queryClient.clear();

      return { first, second, reads: reads - previous };
    });

  return { rpc, queryClient, refetch };
});

class Counter {
  readonly label = "count";
  readonly #count: number;

  constructor(count: number) {
    this.#count = count;
  }

  isPositive() {
    return this.#count > 0;
  }
}

const withHidden = (hidden: number) =>
  Object.defineProperty({ shown: 1 }, "hidden", { value: hidden });

const hiddenTag = Symbol("tag");

const weights = (first: string) => [
  weight(first),
  Option.some(weight("oz")),
  new Map([["today", weight("oz")]]),
];

const zoned = (timeZone: string) => DateTime.makeZonedUnsafe(0, { timeZone });

const reusedPairs = (levels: number) => {
  let pair = Option.some<readonly unknown[]>([1, 1]);

  for (let level = 0; level < levels; level += 1) {
    pair = Option.some([pair, pair]);
  }

  return pair;
};

const RowIds = Schema.NonEmptyArray(
  Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 3 }))
).check(Schema.isMaxLength(12));

const indexRows = (ids: typeof RowIds.Type) => {
  const entries = Array.from({ length: 4 }, () => ({ name: "row" }));
  const rows = ids.map((id) => entries[id]);

  return { rows, lookup: new Map([[rows[0], "first"]]) };
};

const byStatus = (...statuses: readonly string[]) => {
  const groups = Object.fromEntries(
    statuses.map((status) => [status, [{ status }]])
  );

  Object.setPrototypeOf(groups, null);

  return groups;
};

const readingFields = () => ({
  id: 1,
  note: Option.none(),
  values: new Map<string, number>(),
});

const ReportJson = Schema.toCodecJson(Report);

const decodeAgain = (value: typeof Report.Type) =>
  Schema.decodeSync(ReportJson)(Schema.encodeSync(ReportJson)(value));

const keepIncoming = <Data>(_previous: Data | undefined, incoming: Data) =>
  incoming;

describe("sharing of decoded query data", () => {
  it.effect("replaces only the values that changed", () =>
    Effect.gen(function* refetchChangedData() {
      let next = report(1);
      const rpc = yield* makeReports(() => next);
      const queryClient = new QueryClient();
      const options = rpc.report.queryOptions();
      yield* Effect.promise(async () => await queryClient.query(options));
      const first = queryClient.getQueryData(options.queryKey);
      next = report(2, 3);
      yield* Effect.promise(async () => await queryClient.query(options));
      const second = queryClient.getQueryData(options.queryKey);
      expect(second).toStrictEqual(next);
      expect(second?.observedAt).toBe(first?.observedAt);
      expect(second?.readings[0]).toBe(first?.readings[0]);
      expect(second?.readings[1]).not.toBe(first?.readings[1]);
    })
  );

  it.effect("keeps infinite pages and live snapshots that did not change", () =>
    Effect.gen(function* refetchOtherViews() {
      const rpc = yield* makeReports(() => report(1));
      const queryClient = new QueryClient();

      const pages = rpc.page.infiniteOptions(reportPages);

      const live = rpc.watch.liveOptions();

      const observer = new InfiniteQueryObserver(queryClient, {
        ...pages,
        enabled: false,
      });

      const stop = observer.subscribe(() => {});
      yield* Effect.promise(async () => await observer.refetch());
      const firstPages = queryClient.getQueryData(pages.queryKey);
      yield* Effect.promise(async () => await observer.refetch());
      expect(firstPages).toBeDefined();
      expect(queryClient.getQueryData(pages.queryKey)).toBe(firstPages);
      stop();

      const previous = report(1);
      queryClient.getQueryCache().build(queryClient, live).setData(previous);
      queryClient.setQueryData(live.queryKey, report(1));
      expect(queryClient.getQueryData(live.queryKey)).toBe(previous);
    })
  );

  it.effect("shares a live snapshot while its persister is still running", () =>
    Effect.gen(function* shareLiveSnapshot() {
      const rpc = yield* makeReports(() => report(1));
      const replacement = report(2);

      const client = yield* makeQueryClient({
        defaultOptions: { queries: { structuralSharing: () => replacement } },
      });

      let published: unknown;

      const options = rpc.watch.liveOptions({
        persister: async (run, context) => {
          const fetched = await run(context);
          published = client.getQueryData(context.queryKey);

          return fetched;
        },
      });

      yield* Effect.promise(async () => await client.query(options));
      expect(published).toBe(replacement);
      expect(client.getQueryData(options.queryKey)).toBe(replacement);
    })
  );

  it.each([
    ["false", false, 2],
    ["a function", keepIncoming, 2],
    ["true", true, 1],
  ] as const)(
    "applies a QueryClient default of %s to every fetched view",
    async (_name, structuralSharing, references) => {
      const queryClient = new QueryClient({
        defaultOptions: { queries: { structuralSharing } },
      });

      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* applyClientDefault() {
            const base = yield* makeReports(() => report(1));

            const intercepted = configureUtils(base.report, {
              query: {
                interceptors: [async ({ next }) => ({ ...(await next()) })],
              },
            });

            for (const options of [
              base.report.queryOptions(),
              intercepted.queryOptions(),
            ]) {
              const seen = new Set<unknown>();

              for (const _attempt of [1, 2]) {
                yield* Effect.promise(
                  async () => await queryClient.query(options)
                );
                seen.add(
                  queryClient.getQueryData(options.queryKey)?.readings[0]
                );
              }

              expect(seen.size).toBe(references);
              queryClient.clear();
            }

            const pages = base.page.infiniteOptions(reportPages);

            const seenPages = new Set<unknown>();

            for (const _attempt of [1, 2]) {
              yield* Effect.promise(
                async () => await queryClient.infiniteQuery(pages)
              );
              seenPages.add(
                queryClient.getQueryData(pages.queryKey)?.pages[0]?.readings[0]
              );
            }

            expect(seenPages.size).toBe(references);
          })
        )
      );
    }
  );

  it.each([
    ["URLSearchParams", new URLSearchParams("a=1"), new URLSearchParams("a=2")],
    ["Headers", new Headers({ a: "1" }), new Headers({ a: "2" })],
    ["a URL", new URL("https://a.test/1"), new URL("https://a.test/2")],
    ["a class with private state", new Counter(0), new Counter(1)],
    [
      "a reordered Map",
      new Map([
        ["a", 1],
        ["b", 2],
      ]),
      new Map([
        ["b", 2],
        ["a", 1],
      ]),
    ],
    ["a reordered Set", new Set([1, 2]), new Set([2, 1])],
    ["bytes", new Uint8Array([1]), new Uint8Array([2])],
    ["an Option", Option.some(1), Option.some(2)],
    [
      "an Option of URLSearchParams",
      Option.some(new URLSearchParams("a=1")),
      Option.some(new URLSearchParams("a=2")),
    ],
    ["a Date subclass", new ZonedDate("UTC"), new ZonedDate("Asia/Tokyo")],
    [
      "a sparse array in a Map",
      new Map([["a", sparseArray()]]),
      new Map([["a", [5, 1]]]),
    ],
    ["the name of a time zone", zoned("US/Eastern"), zoned("America/New_York")],
    [
      "the scale of a BigDecimal",
      BigDecimal.make(15n, 1),
      BigDecimal.make(150n, 2),
    ],
    [
      "a property on a Date",
      Object.assign(new Date(0), { revision: 1 }),
      Object.assign(new Date(0), { revision: 2 }),
    ],
    [
      "a sparse array with a named property in a Set",
      new Set([Object.assign(sparseArray(), { note: "x" })]),
      new Set([[5, 1]]),
    ],
    [
      "a redacted value",
      Redacted.make(new URLSearchParams("a=1")),
      Redacted.make(new URLSearchParams("a=2")),
    ],
    ["an invalid Date", new Date(0), new Date(Number.NaN)],
    ["negative zero", 0, -0],
    [
      "the private state of an Array subclass",
      new TaggedList("a"),
      new TaggedList("b"),
    ],
    ["a hidden property", withHidden(1), withHidden(2)],
    ["a symbol property", { [hiddenTag]: 1 }, { [hiddenTag]: 2 }],
    ["private state that Equal compares", weight("g"), weight("oz")],
    [
      "private state inside an Option",
      Option.some(weight("g")),
      Option.some(weight("oz")),
    ],
    ["a different class", new Reading(readingFields()), readingFields()],
  ])(
    "never keeps an old value when %s changed",
    (_name, previous, incoming) => {
      expect(cacheTwice<unknown>(previous, incoming).data).toBe(incoming);
      expect(cacheTwice<unknown>([previous], [incoming]).data).toSatisfy(
        (cached) => Array.isArray(cached) && Object.is(cached[0], incoming)
      );
    }
  );

  it.effect("lets a call turn sharing on over a QueryClient default", () =>
    Effect.gen(function* overrideClientDefault() {
      const { rpc, refetch } = yield* makeReportRefetch();

      for (const options of [
        rpc.report.queryOptions({ structuralSharing: true }),
        // @ts-expect-error Only code without exactOptionalPropertyTypes can pass undefined.
        rpc.report.queryOptions({ structuralSharing: undefined }),
      ]) {
        const { first, second, reads } = yield* refetch(options);
        expect(reads).toBe(2);
        expect(first).toBeDefined();
        expect(second).toBe(first);
      }
    })
  );

  it.effect("lets a key default hide a QueryClient default", () =>
    Effect.gen(function* hideClientDefault() {
      const { rpc, queryClient, refetch } = yield* makeReportRefetch();

      // @ts-expect-error Only code without exactOptionalPropertyTypes can pass undefined.
      queryClient.setQueryDefaults(rpc.report.key(), {
        structuralSharing: undefined,
      });

      const { first, second, reads } = yield* refetch(
        rpc.report.queryOptions()
      );

      expect(reads).toBe(2);
      expect(first).toBeDefined();
      expect(second).toBe(first);
    })
  );

  it.effect("never runs the sharing function of another QueryClient", () =>
    Effect.gen(function* keepsClientsApart() {
      const rpc = yield* makeReports(() => report(1));
      const calls: string[] = [];

      const makeClient = (name: string) =>
        new QueryClient({
          defaultOptions: {
            queries: {
              structuralSharing: (_previous, incoming) => {
                calls.push(name);

                return incoming;
              },
            },
          },
        });

      const first = makeClient("first");
      const second = makeClient("second");
      const options = rpc.report.queryOptions();

      const fetched = yield* Effect.promise(async () => [
        await first.query(options),
        await first.query(
          rpc.report.queryOptions({ structuralSharing: false })
        ),
        await second.query(options),
      ]);

      for (const data of fetched) {
        second.setQueryData(options.queryKey, data);
      }

      expect(calls).toStrictEqual(["first", "second"]);
    })
  );

  it.effect("reads no getter of selected pages when sharing is off", () =>
    Effect.gen(function* selectsViews() {
      const rpc = yield* makeReports(() => report(1));

      const views = [
        Object.defineProperty({}, "pages", unreadable),
        { pages: Object.defineProperty([], 0, unreadable) },
        { pages: Object.defineProperty([], "keys", unreadable) },
      ];

      const refetchView = async (view: (typeof views)[number]) => {
        const observer = new QueryObserver(
          new QueryClient(),
          rpc.report.queryOptions({
            select: () => view,
            structuralSharing: false,
          })
        );

        const { error } = await observer.refetch();

        return error;
      };

      const errors = yield* Effect.promise(
        async () => await Promise.all(views.map(refetchView))
      );

      expect(errors).toStrictEqual([null, null, null]);
    })
  );

  it("keeps equal objects without a prototype", () => {
    const previous = byStatus("open");
    expect(cacheTwice(previous, byStatus("open")).data).toBe(previous);

    const incoming = byStatus("open", "done");
    const cached: unknown = cacheTwice(previous, incoming).data;
    expect(cached).toStrictEqual(incoming);
    expect(cached).toSatisfy(
      (value) => Predicate.isObject(value) && value["open"] === previous["open"]
    );

    const ordinary = structuredClone(previous);
    expect(cacheTwice(previous, ordinary).data).toBe(ordinary);
  });

  it("keeps equal private state that Equal compares", () => {
    const previous = weights("g");
    expect(cacheTwice(previous, weights("g")).data).toBe(previous);

    const cached: unknown = cacheTwice(previous, weights("oz")).data;
    expect(
      Array.isArray(cached) &&
        cached.map((value, index) => Object.is(value, previous[index]))
    ).toStrictEqual([false, true, true]);
  });

  it("compares an object that is reused on many paths once", () => {
    const previous = reusedPairs(200);
    expect(cacheTwice(previous, reusedPairs(200)).data).toBe(previous);
  });

  it("stops at cyclic data", () => {
    const incoming = cyclicList();
    expect(cacheTwice(cyclicList(), incoming).data).toBe(incoming);
  });

  it.prop(
    "preserves the identities of equal rows used as lookup keys",
    { previous: RowIds, incoming: RowIds },
    ({ previous, incoming }) => {
      const { data } = cacheTwice(indexRows(previous), indexRows(incoming));

      if (
        !Predicate.isObject(data) ||
        !Array.isArray(data["rows"]) ||
        !(data["lookup"] instanceof Map)
      ) {
        throw new TypeError("Missing indexed rows");
      }

      const lookup: ReadonlyMap<unknown, unknown> = data["lookup"];
      const rows: readonly unknown[] = data["rows"];

      expect(rows.map((row) => lookup.has(row))).toStrictEqual(
        incoming.map((id) => id === incoming[0])
      );
      expect(new Set(rows).size).toBe(new Set(incoming).size);
    },
    { arbitrary: { runs: 50 } }
  );

  it.prop(
    "shares frozen decimal amounts without normalizing their source",
    {
      value: Schema.BigInt,
      scale: Schema.Int.check(Schema.isBetween({ minimum: -8, maximum: 8 })),
    },
    ({ value, scale }) => {
      const sample = () => {
        const amount = Object.freeze(BigDecimal.make(value, scale));

        return [
          amount,
          { amount },
          new Set([amount]),
          Option.some(amount),
          new DecodedRecord({ value: amount }),
        ];
      };

      const previous = sample();
      const incoming = sample();

      for (const [index, item] of previous.entries()) {
        expect(cacheTwice(item, incoming[index]).data).toBe(item);
      }
    },
    { arbitrary: { runs: 50 } }
  );

  it.prop(
    "keeps the cached report for an equal response and otherwise caches the response",
    { previous: Report, incoming: Report },
    ({ previous, incoming }) => {
      const cached = decodeAgain(previous);
      expect(cacheTwice(cached, decodeAgain(previous)).data).toBe(cached);
      expect(cacheTwice(previous, incoming).data).toStrictEqual(incoming);
    },
    { arbitrary: { runs: 50 } }
  );

  it.prop(
    "keeps equal JSON values and caches changed ones",
    { previous: Schema.Json, incoming: Schema.Json },
    ({ previous, incoming }) => {
      const cached = structuredClone(previous);
      expect(cacheTwice(cached, structuredClone(previous)).data).toBe(cached);
      expect(cacheTwice(previous, incoming).data).toStrictEqual(incoming);
    },
    { arbitrary: { runs: 50 } }
  );
});
