import { setImmediate } from "node:timers/promises";

import { QueryClient } from "@tanstack/query-core";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";
import { createTrace } from "vitest-spock";

import { createHttpApiQueryUtils, getExecutionCause } from "#effect-api-query";

import { captureFailure, gate } from "../fixtures/async";
import { fetchLayer } from "../fixtures/in-process-server";
import { checkTrace } from "../fixtures/spec-trace";

const statusApi = HttpApi.make("status-api").add(
  HttpApiGroup.make("status").add(
    HttpApiEndpoint.get("read", "/status", { success: Schema.String })
  )
);

describe("layer rebuild spec", () => {
  it("a failed build is replaced once and released before dispose ends, as the spec allows", async () => {
    const acquiring = gate();
    const acquired = gate();
    const closing = gate();
    const trace = createTrace({ current: 0, disposed: false, closed: false });
    const thirdEnded = gate();
    let resources = 0;
    let clients = 0;

    const record = async (caller: string, run: () => Promise<string>) => {
      trace.step("call", [caller]);
      const result = await captureFailure(run());
      const cause = getExecutionCause(result);

      if (cause !== undefined && Cause.hasInterruptsOnly(cause)) {
        trace.step("leave", [caller]);
      } else {
        trace.saw({
          [`calls[${caller}]`]: result === "ok" ? "Finished" : "Failed",
        });
      }
    };

    const release = async (build: number) => {
      if (build === 0) {
        void (async () => {
          await record("third", async () => await http.status.read.call());
          thirdEnded.open();
        })();

        await closing.promise;
      }

      trace.step("release", [build], { [`builds[${build}]`]: "Closed" });
    };

    const resource = Effect.acquireRelease(
      Effect.sync(() => {
        acquiring.open();
        resources += 1;

        return resources - 1;
      }),
      (build) =>
        Effect.promise(async () => {
          await release(build);
        })
    ).pipe(
      Effect.andThen(
        Effect.promise(async () => {
          await acquired.promise;
        })
      )
    );

    const http = createHttpApiQueryUtils(statusApi, {
      baseUrl: "https://example.test",
      layer: Layer.merge(
        fetchLayer(async () => await Promise.resolve(Response.json("ok"))),
        Layer.effectDiscard(resource)
      ),
      transformClient: (client) => {
        const build = clients;
        clients += 1;

        if (build === 0) {
          trace.step("fail_build", [build]);
          throw new Error("build failed");
        }

        trace.step("build", [build]);

        return client;
      },
    });

    const query = async () =>
      await new QueryClient().query(
        http.status.read.queryOptions({ gcTime: Infinity, retry: false })
      );

    const first = record("first", query);
    const second = record("second", query);
    const leaving = new AbortController();

    const fourth = record(
      "fourth",
      async () => await http.status.read.call({ signal: leaving.signal })
    );

    await acquiring.promise;
    leaving.abort();
    await fourth;
    acquired.open();
    await thirdEnded.promise;
    trace.step("dispose", { disposed: true });

    const disposed = http.dispose().then(() => trace.step("close"));
    await Promise.all([first, second]);
    await setImmediate();
    closing.open();
    await disposed;

    await expect(
      checkTrace("layer_rebuild", "rebuild", trace)
    ).resolves.toStrictEqual({ kind: "matches" });
  });
});
