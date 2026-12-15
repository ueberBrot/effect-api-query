import { createHash } from "node:crypto";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { QueryClient } from "@tanstack/query-core";
import * as EffectArray from "effect/Array";
import * as Config from "effect/Config";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { afterAll } from "vite-plus/test";

import { createRpcQueryUtils } from "#effect-api-query";

import { decodeUtf8 } from "../fixtures/decode-utf8.ts";
import { makeRpcTestClient } from "../fixtures/effect-rpc.ts";

const SampleSchema = Schema.Struct({
  version: Schema.Finite,
  reading: Schema.Struct({
    unit: Schema.Literal("items"),
    value: Schema.Finite,
  }),
  labels: Schema.Array(Schema.String),
});

type Sample = typeof SampleSchema.Type;

type Value = number | Sample;

type Data = Value | null | readonly Value[];

const Watch = Rpc.make("samples.watch", {
  payload: { workload: Schema.Literals(["numbers", "objects"]) },
  success: Schema.Union([Schema.Finite, SampleSchema]),
  stream: true,
});

const group = RpcGroup.make(Watch);

const values = [0, 1, 2, 3, 4, 5, 6, 7].flatMap((value) =>
  Array.from({ length: 8 }, () => value)
);

const modes = [
  { view: "unlimited", maxChunks: undefined },
  { view: "bounded-4", maxChunks: 4 },
  { view: "bounded-16", maxChunks: 16 },
  { view: "live", maxChunks: undefined },
] as const;

const cases = (["numbers", "objects"] as const).flatMap((workload) =>
  modes.flatMap((mode) =>
    ([true, false] as const).map((structuralSharing) => ({
      workload,
      ...mode,
      structuralSharing,
    }))
  )
);

type Case = (typeof cases)[number];

const retainedValues = (data: Data | undefined): readonly Value[] => {
  if (data === undefined || data === null) {
    return [];
  }

  return EffectArray.isArray<Data>(data) ? data : [data];
};

const versionOf = (value: Value) =>
  Predicate.isNumber(value) ? value : value.version;

const observedObjects = () => {
  const samples = new WeakSet<Sample>();
  const readings = new WeakSet<Sample["reading"]>();
  const labels = new WeakSet<Sample["labels"]>();
  let sampleReferences = 0;
  let readingReferences = 0;
  let labelArrayReferences = 0;

  const observe = (data: Data | undefined) => {
    for (const value of retainedValues(data)) {
      if (!Predicate.isNumber(value)) {
        if (!samples.has(value)) {
          samples.add(value);
          sampleReferences += 1;
        }

        if (!readings.has(value.reading)) {
          readings.add(value.reading);
          readingReferences += 1;
        }

        if (!labels.has(value.labels)) {
          labels.add(value.labels);
          labelArrayReferences += 1;
        }
      }
    }
  };

  return {
    observe,
    result: () => ({
      sampleReferences,
      readingReferences,
      labelArrayReferences,
    }),
  };
};

const measure = Effect.fnUntraced(function* measure(scenario: Case) {
  let sourceEmissions = 0;
  let finalized = false;

  const client = yield* makeRpcTestClient(group, {
    "samples.watch": ({ workload }) =>
      Stream.fromIterable(values).pipe(
        Stream.map((version): Value => {
          sourceEmissions += 1;

          return workload === "numbers"
            ? version
            : {
                version,
                reading: { unit: "items", value: version },
                labels: ["west", "current"],
              };
        }),
        Stream.ensuring(
          Effect.sync(() => {
            finalized = true;
          })
        )
      ),
  });

  const queryClient = new QueryClient();

  const leaf = createRpcQueryUtils(group, {
    client,
    keyPrefix: ["stream-baseline"],
  }).samples.watch;

  const input = { workload: scenario.workload };

  const queryKey =
    scenario.view === "live"
      ? leaf.liveKey({ input })
      : leaf.streamedKey({
          input,
          maxChunks: scenario.maxChunks ?? "unbounded",
        });

  const objects = observedObjects();
  let cacheNotifications = 0;
  let cacheUpdates = 0;
  let dataWrites = 0;
  let manualDataWrites = 0;
  let fetchCompletionWrites = 0;
  let dataReferenceChanges = 0;
  let publishedArrayReferences = 0;
  let changedReferenceElementSlots = 0;
  let dataWriteElementSlots = 0;
  let maxRetainedValues = 0;
  let previous: Data | undefined;
  let firstPublication: Data | undefined;
  const arrays = new WeakSet<readonly Value[]>();

  const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
    cacheNotifications += 1;

    if (event.type === "updated") {
      cacheUpdates += 1;

      if (event.action.type === "success") {
        dataWrites += 1;

        if (event.action.manual === true) {
          manualDataWrites += 1;
        } else {
          fetchCompletionWrites += 1;
        }

        const current = queryClient.getQueryData<Data>(queryKey);
        firstPublication ??= current;
        const retained = retainedValues(current).length;
        dataWriteElementSlots += retained;
        maxRetainedValues = Math.max(maxRetainedValues, retained);

        if (!Object.is(previous, current)) {
          dataReferenceChanges += 1;
          changedReferenceElementSlots += retained;

          if (
            EffectArray.isArray<Data | undefined>(current) &&
            !arrays.has(current)
          ) {
            arrays.add(current);
            publishedArrayReferences += 1;
          }
        }

        objects.observe(current);
        previous = current;
      }
    }
  });

  try {
    const data = yield* Effect.promise(async () =>
      scenario.view === "live"
        ? await queryClient.query(
            leaf.liveOptions({
              input,
              structuralSharing: scenario.structuralSharing,
            })
          )
        : await queryClient.query(
            leaf.streamedOptions({
              input,
              maxChunks: scenario.maxChunks ?? "unbounded",
              structuralSharing: scenario.structuralSharing,
            })
          )
    );

    const retained = retainedValues(data);

    return {
      ...scenario,
      data,
      sourceEmissions,
      finalized,
      cacheNotifications,
      cacheUpdates,
      dataWrites,
      manualDataWrites,
      fetchCompletionWrites,
      dataReferenceChanges,
      lifecycleUpdates: cacheUpdates - dataWrites,
      equalReferenceWrites: dataWrites - dataReferenceChanges,
      publishedArrayReferences,
      changedReferenceElementSlots,
      dataWriteElementSlots,
      maxRetainedValues,
      retainedValues: retained.length,
      retainedVersions: retained.map(versionOf),
      firstPublicationVersions: retainedValues(firstPublication).map(versionOf),
      ...objects.result(),
      retainedSampleReferences: new Set(
        retained.filter((value) => !Predicate.isNumber(value))
      ).size,
    };
  } finally {
    unsubscribe();
    queryClient.clear();
  }
});

const baselineCase = {
  workload: "numbers",
  view: "bounded-4",
  maxChunks: 4,
  structuralSharing: true,
} as const;

const manifestVersion = Effect.fnUntraced(function* manifestVersion(
  name: string
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const manifest = yield* Schema.decodeEffect(
    Schema.fromJsonString(Schema.Struct({ version: Schema.String }))
  )(
    decodeUtf8(
      yield* fs.readFile(
        yield* path.fromFileUrl(
          new URL(`../../node_modules/${name}/package.json`, import.meta.url)
        )
      )
    )
  );

  return manifest.version;
});

const context = Effect.fnUntraced(function* context() {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const directory = yield* path.fromFileUrl(
    new URL("../../src/", import.meta.url)
  );

  const sources = EffectArray.sort(
    (yield* fs.readDirectory(directory, { recursive: true })).filter((source) =>
      source.endsWith(".ts")
    ),
    (left: string, right: string) => Order.Number(left.localeCompare(right), 0)
  );

  const parts: Uint8Array[] = [];

  for (const source of sources) {
    parts.push(
      new TextEncoder().encode(source),
      yield* fs.readFile(path.join(directory, source))
    );
  }

  const bytes = new Uint8Array(
    parts.reduce((size, part) => size + part.byteLength, 0)
  );

  let offset = 0;

  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.byteLength;
  }

  return {
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    effect: yield* manifestVersion("effect"),
    queryCore: yield* manifestVersion("@tanstack/query-core"),
    vitest: yield* manifestVersion("vitest"),
    sourceSha256: createHash("sha256").update(bytes).digest("hex"),
    fixtureSha256: createHash("sha256")
      .update(
        yield* fs.readFile(yield* path.fromFileUrl(new URL(import.meta.url)))
      )
      .digest("hex"),
    readyClient:
      "RpcTest.makeClient, in-memory no-serialization, default stream buffer",
    execution:
      "fresh QueryClient, finite initial fetch, default reset policy, no observers",
    workload: "64 emissions: versions 0 through 7, each repeated eight times",
  };
});

const reports: Omit<Effect.Success<ReturnType<typeof measure>>, "data">[] = [];

describe("stream baseline", () => {
  afterAll(async () => {
    await Effect.runPromise(
      Effect.gen(function* writeMeasurements() {
        const output = Option.getOrUndefined(
          yield* Config.String("STREAM_MEASURE")
            .pipe(Config.option)
            .parse(ConfigProvider.fromEnv({ preserveEmptyStrings: true }))
        );

        if (output !== undefined && output !== "") {
          const fs = yield* FileSystem.FileSystem;
          yield* fs.writeFileString(
            output,
            `${JSON.stringify({ context: yield* context(), measurements: reports }, null, 2)}\n`
          );
        }
      }).pipe(Effect.provide(NodeServices.layer))
    );
  });
  it.live(
    "does not treat structurally equal history writes as new data references",
    () =>
      Effect.scoped(
        Effect.gen(function* reuseEqualHistoryReferences() {
          const measurement = yield* measure(baselineCase);
          expect(measurement.dataReferenceChanges).toBeLessThan(
            measurement.dataWrites
          );
        })
      )
  );
  describe.each(cases)(
    "$workload $view structuralSharing=$structuralSharing",
    (scenario) => {
      it.live("preserves publication, retention, and cleanup", () =>
        Effect.scoped(
          Effect.gen(function* verifyStreamBaseline() {
            const measurement = yield* measure(scenario);
            let expected = values;

            if (scenario.view === "live") {
              expected = [7];
            } else if (scenario.maxChunks === 4) {
              expected = [7, 7, 7, 7];
            } else if (scenario.maxChunks === 16) {
              expected = [6, 6, 6, 6, 6, 6, 6, 6, 7, 7, 7, 7, 7, 7, 7, 7];
            }

            expect(measurement.retainedVersions).toStrictEqual(expected);
            expect(measurement.firstPublicationVersions).toStrictEqual([0]);
            expect(measurement.sourceEmissions).toBe(64);
            expect(measurement.finalized).toBe(true);
            expect(measurement.maxRetainedValues).toBe(expected.length);

            if (
              Option.isSome(
                yield* Config.String("STREAM_MEASURE")
                  .pipe(Config.option)
                  .parse(ConfigProvider.fromEnv({ preserveEmptyStrings: true }))
              )
            ) {
              const { data: _data, ...report } = measurement;
              reports.push(report);
            }
          })
        )
      );
    }
  );
});
