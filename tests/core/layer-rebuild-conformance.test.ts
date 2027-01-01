import { setImmediate } from "node:timers/promises";

import { QueryClient } from "@tanstack/query-core";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import { describe, expect, it } from "vite-plus/test";
import { createTrace } from "vitest-spock";

import { getExecutionCause } from "#effect-api-query";

import { captureFailure, gate } from "../fixtures/async";
import { makeStatusTree } from "../fixtures/layer-rebuild";
import { checkTrace } from "../fixtures/spec-trace";

describe("layer rebuild spec", () => {
  it("a failed build is replaced once and released before dispose ends, as the spec allows", async () => {
    const acquiring = gate();
    const acquired = gate();
    const closing = gate();
    const trace = createTrace({ current: 0, disposed: false, closed: false });
    const thirdEnded = gate();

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

    const http = makeStatusTree({
      acquire: Effect.promise(async () => {
        acquiring.open();
        await acquired.promise;
      }),
      release,
      ready: (build) => {
        if (build === 0) {
          trace.step("fail_build", [build]);
          throw new Error("build failed");
        }

        trace.step("build", [build]);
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
