import { setImmediate } from "node:timers/promises";

import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import { createHttpApiQueryUtils } from "#effect-api-query";

import { captureFailure, gate } from "./async";
import { fetchLayer } from "./in-process-server";
import { makeQueryClient } from "./query-cache";

const statusApi = HttpApi.make("status-api").add(
  HttpApiGroup.make("status").add(
    HttpApiEndpoint.get("read", "/status", { success: Schema.String })
  )
);

export const makeStatusTree = ({
  acquire = Effect.void,
  missingClient = false,
  release,
  ready,
}: {
  readonly acquire?: Effect.Effect<void>;
  readonly missingClient?: boolean;
  readonly release: (build: number) => Promise<void>;
  readonly ready: (build: number) => void;
}) => {
  let resources = 0;
  let clients = 0;

  const resource = Effect.acquireRelease(
    Effect.sync(() => {
      resources += 1;

      return resources - 1;
    }),
    (build) =>
      Effect.promise(async () => {
        await release(build);
      })
  ).pipe(Effect.andThen(acquire));

  const options = {
    baseUrl: "https://example.test",
    layer: Layer.merge(
      fetchLayer(async () => await Promise.resolve(Response.json("ok"))),
      Layer.effectDiscard(resource)
    ),
  };

  if (missingClient) {
    Reflect.set(options, "layer", Layer.effectDiscard(resource));
  }

  return createHttpApiQueryUtils(statusApi, {
    ...options,
    transformClient: (client) => {
      clients += 1;
      ready(clients - 1);

      return client;
    },
  });
};

export const RebuildCase = Schema.Struct({
  retries: Schema.Literals([1, 2, 3]),
  oldFirst: Schema.Boolean,
  failOld: Schema.Boolean,
  failCurrent: Schema.Boolean,
});

export type ReleasePlan = typeof RebuildCase.Type;

export const expectedReleases = ({
  retries,
  failOld,
  failCurrent,
  oldFirst,
}: ReleasePlan) => {
  const first = failOld && (oldFirst || !failCurrent) ? "old" : "current";
  const result = failOld || failCurrent ? first : "ok";

  return {
    response: "ok",
    releases: Array.from({ length: retries + 1 }, (_, i) =>
      oldFirst ? i : retries - i
    ),
    finishedAtReturn: retries + 1,
    result,
    later: result,
  };
};

export const observeReleases = Effect.fnUntraced(function* observeReleases({
  retries,
  failOld,
  failCurrent,
  oldFirst,
}: ReleasePlan) {
  const old = new Error("old Layer release");
  const current = new Error("current Layer release");
  const releases: number[] = [];

  const builds = Array.from({ length: retries + 1 }, () => ({
    closing: gate(),
    finish: gate(),
  }));

  const http = makeStatusTree({
    ready: (build) => {
      if (build < retries) {
        throw new Error("build failed");
      }
    },
    release: async (build) => {
      const { closing, finish } = Arr.getUnsafe(builds, build);
      closing.open();
      await finish.promise;
      releases.push(build);

      if (build === 0 && failOld) {
        throw old;
      }

      if (build === retries && failCurrent) {
        throw current;
      }
    },
  });

  const pending: Promise<unknown>[] = [];

  for (const { closing } of builds.slice(0, retries)) {
    const client = yield* makeQueryClient();
    pending.push(
      captureFailure(
        client.query(http.status.read.queryOptions({ retry: false }))
      )
    );
    yield* Effect.promise(async () => {
      await closing.promise;
    });
  }

  const dispose = async () => {
    const result = await captureFailure(http.dispose());

    if (result === old || result === current) {
      return result === old ? "old" : "current";
    }

    return result === undefined ? "ok" : "unexpected";
  };

  const response = yield* Effect.promise(
    async () => await http.status.read.call()
  );

  const disposed = dispose().then((result) => ({
    result,
    finishedAtReturn: releases.length,
  }));

  yield* Effect.promise(async () => {
    await Arr.getUnsafe(builds, retries).closing.promise;
  });

  for (const build of oldFirst ? builds : Arr.reverse(builds)) {
    build.finish.open();
    yield* Effect.promise(async () => {
      await setImmediate();
    });
  }

  return yield* Effect.promise(async () => {
    await Promise.all(pending);
    const { finishedAtReturn, result } = await disposed;

    return {
      response,
      releases,
      finishedAtReturn,
      result,
      later: await dispose(),
    };
  });
});
