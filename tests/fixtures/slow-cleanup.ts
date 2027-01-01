import { setImmediate } from "node:timers/promises";

import { MutationObserver, QueryClient } from "@tanstack/query-core";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as HttpApiSchema from "effect/http-api/HttpApiSchema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { vi } from "vite-plus/test";

import { createHttpApiQueryUtils, getExecutionCause } from "#effect-api-query";

import { gate, captureFailure, dieDefect } from "./async";

const reportsApi = HttpApi.make("slow-cleanup").add(
  HttpApiGroup.make("reports").add(
    HttpApiEndpoint.post("save", "/save", { success: Schema.String }),
    HttpApiEndpoint.get("read", "/read", { success: Schema.String }),
    HttpApiEndpoint.get("watch", "/watch", {
      success: HttpApiSchema.StreamSse({ data: Schema.Finite }),
    })
  )
);

export const makeReportTree = (
  client: HttpClient.HttpClient,
  record: (event: "opened" | "closed") => void,
  beforeReady: Effect.Effect<void> = Effect.void
) =>
  createHttpApiQueryUtils(reportsApi, {
    baseUrl: "http://test.local",
    layer: Layer.effect(
      HttpClient.HttpClient,
      Effect.acquireRelease(
        Effect.sync(() => {
          record("opened");

          return client;
        }),
        () =>
          Effect.sync(() => {
            record("closed");
          })
      ).pipe(Effect.tap(() => beforeReady))
    ),
  });

export const makeSlowCleanupUtils = (
  record: (event: "opened" | "cleaned" | "closed") => void,
  onRequest: () => void = Function.constVoid,
  onInterrupt: () => void = Function.constVoid
) => {
  const entered = gate();
  const released = gate();

  const clean = async () => {
    onInterrupt();
    await released.promise;
    record("cleaned");
  };

  const enter = () => {
    entered.open();
    onRequest();
  };

  const hang = Effect.sync(enter).pipe(
    Effect.andThen(Effect.never),
    Effect.onInterrupt(() => Effect.promise(clean))
  );

  const client = HttpClient.make((request) =>
    request.url.endsWith("/watch")
      ? Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            new Response(
              new ReadableStream<Uint8Array>({
                pull: async () => {
                  enter();
                  await released.promise;
                },
                cancel: clean,
              }),
              { headers: { "content-type": "text/event-stream" } }
            )
          )
        )
      : hang
  );

  const http = makeReportTree(client, record);

  return { entered, released, http };
};

export const isInterrupted = async (execution: Promise<unknown>) => {
  const cause = getExecutionCause(await captureFailure(execution));

  return cause !== undefined && Cause.hasInterruptsOnly(cause);
};

export const queryViews = ["query", "metadata", "live", "streamed"] as const;

export type Execution = (typeof queryViews)[number] | "call" | "mutation";

export const interruptReport = async (
  view: Execution,
  http: ReturnType<typeof makeReportTree>
) => {
  const { read, watch, save } = http.reports;
  const queryClient = new QueryClient();

  const start = {
    query: async () =>
      await queryClient.query(read.queryOptions({ retry: false })),
    metadata: async () =>
      await queryClient.query(read.metadataOptions({ retry: false })),
    live: async () =>
      await queryClient.query(watch.liveOptions({ retry: false })),
    streamed: async () =>
      await queryClient.query(
        watch.streamedOptions({ maxChunks: 10, retry: false })
      ),
    call: async () => await read.call({ signal: new AbortController().signal }),
    mutation: async () =>
      await new MutationObserver(queryClient, save.mutationOptions()).mutate(),
  };

  return await isInterrupted(start[view]()).finally(() => {
    queryClient.clear();
  });
};

export const startSlowCleanup = async (view: Execution) => {
  const events: string[] = [];

  const { entered, released, http } = makeSlowCleanupUtils((event) => {
    events.push(event);
  });

  const interrupted = interruptReport(view, http);
  await entered.promise;

  return { events, http, interrupted, released };
};

export const withDisposalClock = async <A>(run: () => Promise<A> | A) => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

  try {
    return await run();
  } finally {
    vi.useRealTimers();
  }
};

export const resumeAtDeadline = async (
  dispose: (options: { timeoutMs: number }) => Promise<void>,
  timeoutMs: number,
  resume: () => void
) => {
  await withDisposalClock(async () => {
    const closing = dispose({ timeoutMs });
    vi.advanceTimersByTime(timeoutMs);
    resume();
    await closing;
  });
};

export const disposeWithFakeTimers = async (
  dispose: () => Promise<void>,
  limitMs: number,
  events: readonly string[]
) =>
  await withDisposalClock(async () => {
    const disposed = dispose();
    await vi.advanceTimersByTimeAsync(limitMs - 1);
    await setImmediate();
    const before = [...events];
    await vi.advanceTimersByTimeAsync(1);
    await setImmediate();

    return { disposed, before, after: [...events], timers: vi.getTimerCount() };
  });

export const disposedCode = async (execution: Promise<unknown>) => {
  const defect = dieDefect(await captureFailure(execution));

  return defect instanceof Error && "code" in defect ? defect.code : undefined;
};

export const ReleaseCase = Schema.Struct({
  nested: Schema.Boolean,
  fail: Schema.Boolean,
  repeat: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 5 })),
});

export const expectedRelease = ({ fail, repeat }: typeof ReleaseCase.Type) => ({
  events: ["opened", "cleaned", "closed"],
  interrupted: true,
  results: Array.from({ length: repeat + 2 }, () =>
    fail ? "failed" : "released"
  ),
});

export const observeSharedRelease = (scenario: typeof ReleaseCase.Type) =>
  Effect.promise(async () => {
    const failure = new Error("Layer release failed");
    const events: string[] = [];
    const results: Promise<unknown>[] = [];

    const { http, entered, released } = makeSlowCleanupUtils(
      (event) => {
        events.push(event);

        if (event === "closed" && scenario.fail) {
          throw failure;
        }
      },
      undefined,
      () => {
        if (scenario.nested) {
          results.push(captureFailure(http.dispose()));
        }
      }
    );

    const interrupted = interruptReport("query", http);
    await entered.promise;
    const first = captureFailure(http.dispose());

    for (let i = scenario.nested ? 1 : 0; i < scenario.repeat; i += 1) {
      results.push(captureFailure(http.dispose()));
    }

    released.open();
    const outcomes = await Promise.all([first, ...results]);
    outcomes.push(await captureFailure(http.dispose()));

    return {
      events,
      interrupted: await interrupted,
      results: outcomes.map((outcome) => {
        if (outcome === failure) {
          return "failed";
        }

        return outcome === undefined ? "released" : "unexpected";
      }),
    };
  });
