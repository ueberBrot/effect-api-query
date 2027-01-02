import { oracleProperty } from "@tanstack/oracles";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import {
  EffectRpcQueryConfigError,
  getExecutionCause,
  isEffectRpcQueryError,
} from "#effect-api-query";

import { captureFailure, gate } from "../fixtures/async";
import {
  effectChecks,
  corruptObservation,
} from "../fixtures/oracle-checkpoints";
import { useQueryHash } from "../fixtures/query-cache";
import { finalizerStyles, withFinalizer } from "../fixtures/stream-finalizers";
import { makeStreamRun } from "../fixtures/stream-run";

const owns = ["src/core/streamed-query.ts#makeStreamQuery"];
const views = ["live", "streamed"] as const;

type View = (typeof views)[number];

const data = (view: View, value: number) => (view === "live" ? value : [value]);

const hashing = "stream-hash-change";
const schedules = ["settled", "overlap"] as const;
const selections = ["same", "fresh"] as const;

const changes = views.flatMap((view) =>
  schedules.flatMap((schedule) =>
    selections.map((selection) => ({ view, schedule, selection }))
  )
);

type HashChange = (typeof changes)[number];

const unsupported = "UnsupportedQueryHash";

const expectedHashChange = ({ view, schedule, selection }: HashChange) => {
  const overlap = schedule === "overlap";
  const shared = view === "live" || selection === "same";
  const blocked = overlap && shared;
  const first = data(view, 1);
  const second = data(view, 2);

  return {
    priorRefetch: overlap ? undefined : unsupported,
    current: blocked ? unsupported : second,
    original: overlap ? unsupported : first,
    laterRefetch: unsupported,
    executions: blocked ? 1 : 2,
    entries: [first, blocked ? undefined : second],
  };
};

const hashResult = async (request: Promise<unknown>) => {
  const value = await captureFailure(request);

  return {
    value: value instanceof EffectRpcQueryConfigError ? value.code : value,
  };
};

const observeHashChange = Effect.fnUntraced(function* observeHashChange({
  view,
  schedule,
  selection,
}: HashChange) {
  const release = gate();
  let executions = 0;

  const source = Stream.suspend(() => {
    executions += 1;
    const first = Stream.succeed(executions);

    return executions === 1 && schedule === "overlap"
      ? Stream.concat(
          first,
          Stream.fromEffect(
            Effect.as(
              Effect.promise(async () => {
                await release.promise;
              }),
              3
            )
          )
        )
      : first;
  });

  const { client, watch } = yield* makeStreamRun(source);
  const cache = client.getQueryCache();

  const makeFetch = () => {
    if (view === "live") {
      const options = watch.liveOptions({ retry: false });

      return async () => await client.query(options);
    }

    const options = watch.streamedOptions({ maxChunks: 3, retry: false });

    return async () => await client.query(options);
  };

  const fetch = makeFetch();
  const original = hashResult(fetch());
  const [old] = cache.getAll();

  if (old === undefined) {
    throw new Error("Missing original stream entry");
  }

  const refetch = Effect.promise(async () => await hashResult(old.fetch()));
  const settled = schedule === "settled";

  if (settled) {
    yield* Effect.promise(async () => await original);
  }

  useQueryHash(client, "new");
  const priorRefetch = settled ? (yield* refetch).value : undefined;
  const next = selection === "same" ? fetch : makeFetch();

  const current = yield* Effect.promise(
    async () => await hashResult(next())
  ).pipe(Effect.ensuring(Effect.sync(release.open)));

  const initial = yield* Effect.promise(async () => await original);
  const later = yield* refetch;

  return {
    priorRefetch,
    current: current.value,
    original: initial.value,
    laterRefetch: later.value,
    executions,
    entries: cache.getAll().map((query) => query.state.data),
  };
});

oracleProperty({
  owns,
  law: {
    statement:
      "After hashing changes, old refetches and further publications into an old entry fail. A new fetch succeeds unless the old entry still runs with the same key object. Neither fetch can move data across entries.",
    authority: "ADR 0072, key ownership and hash changes.",
    limits:
      "One inputless live or accumulated RPC, two hash functions, identical or freshly generated options. Inputless live options share a key object.",
  },
  histories: {
    enumerated: changes,
    states: [...views, ...schedules, ...selections],
  },
  label: ({ view, schedule, selection }) => `${view}-${schedule}-${selection}`,
  reached: ({ view, schedule, selection }) => [view, schedule, selection],
  ...effectChecks(hashing, expectedHashChange, observeHashChange),
  calibrations: [
    corruptObservation(hashing, "streamed-overlap-fresh", {
      name: "the last old emission leaked into the new entry",
      checkpoint: "entries",
      value: [[1], [2, 3]],
    }),
    corruptObservation(hashing, "live-overlap-fresh", {
      name: "two concurrent fetches shared a key object",
      checkpoint: "executions",
      value: 2,
    }),
  ],
});

const writing = "stream-write-failure";

const writes = views.flatMap((view) =>
  finalizerStyles.flatMap((style) =>
    [1, 2].flatMap((at) =>
      [false, true].map((cleanupFails) => ({ view, at, cleanupFails, style }))
    )
  )
);

type Write = (typeof writes)[number];

const expectedWrite = ({ view, at, cleanupFails }: Write) => ({
  pulls: at,
  closes: 1,
  cached: at === 1 ? undefined : data(view, 1),
  operation: cleanupFails ? view : null,
  failure: cleanupFails ? ["write", "cleanup"] : "write",
});

const observeWrite = Effect.fnUntraced(function* observeWrite({
  view,
  at,
  cleanupFails,
  style,
}: Write) {
  const failure = new Error("write");
  const cleanup = new Error("cleanup");
  let closes = 0;
  let pulls = 0;
  let attempts = 0;

  const source = withFinalizer(
    style,
    Stream.make(1, 2, 3).pipe(
      Stream.tap(() =>
        Effect.sync(() => {
          pulls += 1;
        })
      )
    ),
    Effect.sync(() => {
      closes += 1;
    }).pipe(Effect.andThen(cleanupFails ? Effect.die(cleanup) : Effect.void))
  );

  const { client, watch } = yield* makeStreamRun(source);

  const structuralSharing = <T>(_: T | undefined, incoming: T) => {
    attempts += 1;

    if (attempts === at) {
      throw failure;
    }

    return incoming;
  };

  const options = { retry: false, structuralSharing };
  const live = watch.liveOptions();
  const streamed = watch.streamedOptions({ maxChunks: 3 });

  const request =
    view === "live"
      ? client.query({ ...live, ...options })
      : client.query({ ...streamed, ...options });

  const result = yield* Effect.promise(
    async () => await captureFailure(request)
  );

  const reasons = getExecutionCause(result)
    ?.reasons.filter((reason) => !Cause.isInterruptReason(reason))
    .map((reason) => {
      if (
        reason._tag === "Die" &&
        (reason.defect === failure || reason.defect === cleanup)
      ) {
        return reason.defect === failure ? "write" : "cleanup";
      }

      return reason._tag;
    });

  const { queryKey } = view === "live" ? live : streamed;

  return {
    pulls,
    closes,
    cached: client.getQueryData(queryKey),
    operation: isEffectRpcQueryError(result) ? result.operation : null,
    failure: result === failure ? "write" : reasons,
  };
});

oracleProperty({
  owns: [
    ...owns,
    "src/core/streamed-query.ts#makeQuery",
    "src/core/streamed-query.ts#prepareLivePolicy",
    "src/core/streamed-query.ts#prepareAccumulatedPolicy",
  ],
  law: {
    statement:
      "A failed cache publication stops the source, closes it once and leaves the previous value intact. The original write error is rethrown. When cleanup also fails, the RPC error identifies its view and its cause preserves both defects in order.",
    authority: "ADRs 0037 and 0072, publication and cleanup failures.",
    limits:
      "Synchronous RPC emissions. A native sharing callback rejects the first or second write. Ignore internal interruption reasons when comparing defects.",
  },
  histories: {
    enumerated: writes,
    states: [...views, ...finalizerStyles, "first", "later", "clean", "failed"],
  },
  label: ({ view, at, cleanupFails, style }) =>
    `${view}-${at}-${cleanupFails}-${style}`,
  reached: ({ view, at, cleanupFails, style }) => [
    view,
    style,
    at === 1 ? "first" : "later",
    cleanupFails ? "failed" : "clean",
  ],
  ...effectChecks(writing, expectedWrite, observeWrite),
  calibrations: [
    corruptObservation(writing, "live-2-true-ensuring", {
      name: "cleanup hid the publication defect",
      checkpoint: "failure",
      value: ["cleanup"],
    }),
  ],
});
