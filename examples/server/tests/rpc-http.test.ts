import { makeExampleRpcClient } from "@effect-api-query/contracts/client";
import { startExampleRpcServer } from "@effect-api-query/server";
import { makeExampleHost } from "@effect-api-query/server/web-handler";
import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as HttpStatus from "effect/http/HttpStatus";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { ExampleDomain } from "../src/domain.ts";

const maxRpcOperations = 16;
const maxRpcResponseBytes = 1024 * 1024;

const rpc = (id: number, tag: string, payload: Schema.Json = null) => ({
  _tag: "Request",
  id: String(id),
  tag,
  headers: [],
  payload,
});

const postRpc = (messages: readonly ReturnType<typeof rpc>[]) =>
  new Request("http://localhost/rpc", {
    method: "POST",
    headers: { "content-type": "application/x-ndjson" },
    body: messages.map((message) => `${JSON.stringify(message)}\n`).join(""),
  });

describe("example RPC limits", () => {
  it.effect(
    "accepts the operation limit and rejects the next operation before dispatch",
    () =>
      Effect.gen(function* verifyOperationCount() {
        let calls = 0;

        const layer = Layer.effect(
          ExampleDomain,
          Effect.gen(function* countListCalls() {
            const domain = yield* ExampleDomain;

            return {
              ...domain,
              users: {
                ...domain.users,
                list: () =>
                  Effect.sync(() => {
                    calls += 1;

                    return [];
                  }),
              },
            };
          })
        ).pipe(Layer.provide(ExampleDomain.layer));

        const { handleRequest: handle } = yield* makeExampleHost({
          domainLayer: layer,
        });

        const batch = Array.from({ length: maxRpcOperations + 1 }, (_, index) =>
          rpc(index, "users.list")
        );

        const refused = yield* Effect.promise(
          async () => await handle(postRpc(batch))
        );

        expect(refused.status).toBe(HttpStatus.fromLiteral("PayloadTooLarge"));
        expect(calls).toBe(0);

        const allowed = yield* Effect.promise(
          async () => await handle(postRpc(batch.slice(0, maxRpcOperations)))
        );

        expect(allowed.status).toBe(HttpStatus.fromLiteral("OK"));
        yield* Effect.promise(async () => await allowed.text());
        expect(calls).toBe(maxRpcOperations);
      })
  );

  it.effect("delivers each stream value before the next one is due", () =>
    Effect.gen(function* deliverFirstValue() {
      const server = yield* startExampleRpcServer();
      const client = yield* makeExampleRpcClient(server.rpcUrl);

      const first = yield* client["diagnostics.stream"]().pipe(
        Stream.runHead,
        Effect.timeoutOption("5 seconds"),
        TestClock.withLive
      );

      expect(first).toStrictEqual(
        Option.some(Option.some("Connection opened"))
      );
    })
  );

  it.effect("limits the bytes of a single reply and serves the next call", () =>
    Effect.gen(function* limitReplyBytes() {
      const layer = Layer.effect(
        ExampleDomain,
        Effect.gen(function* provideLargeReply() {
          const domain = yield* ExampleDomain;

          return {
            ...domain,
            diagnostics: {
              ...domain.diagnostics,
              slow: () => Effect.succeed("a".repeat(maxRpcResponseBytes)),
            },
          };
        })
      ).pipe(Layer.provide(ExampleDomain.layer));

      const server = yield* startExampleRpcServer({ domainLayer: layer });
      const client = yield* makeExampleRpcClient(server.rpcUrl);

      expect(
        Exit.isFailure(yield* Effect.exit(client["diagnostics.slow"]({})))
      ).toBe(true);
      expect(yield* client["diagnostics.ping"]()).toBeUndefined();
    })
  );

  it.effect("rejects a request that is not NDJSON", () =>
    Effect.gen(function* rejectJson() {
      const { handleRequest: handle } = yield* makeExampleHost();

      const refused = yield* Effect.promise(
        async () =>
          await handle(
            new Request("http://localhost/rpc", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(rpc(0, "diagnostics.ping")),
            })
          )
      );

      expect(refused.status).toBe(
        HttpStatus.fromLiteral("UnsupportedMediaType")
      );
    })
  );

  it.effect("ends a streamed response that passes the byte limit", () =>
    Effect.gen(function* limitStreamedBytes() {
      const started = yield* Deferred.make<null>();
      const finished = yield* Deferred.make<null>();
      const read = yield* Deferred.make<null>();

      const layer = Layer.effect(
        ExampleDomain,
        Effect.gen(function* provideDelayedReply() {
          const domain = yield* ExampleDomain;

          return {
            ...domain,
            users: {
              ...domain.users,
              get: () =>
                Effect.andThen(
                  Deferred.succeed(started, null),
                  Effect.never
                ).pipe(Effect.ensuring(Deferred.succeed(finished, null))),
            },
            diagnostics: {
              ...domain.diagnostics,
              slow: () =>
                Effect.andThen(
                  Deferred.await(started),
                  Deferred.await(read)
                ).pipe(Effect.as("a".repeat(maxRpcResponseBytes))),
            },
          };
        })
      ).pipe(Layer.provide(ExampleDomain.layer));

      const { handleRequest: handle } = yield* makeExampleHost({
        domainLayer: layer,
      });

      const messages = [
        rpc(0, "diagnostics.ping"),
        rpc(1, "users.get", { id: 1 }),
        rpc(2, "diagnostics.slow", {}),
      ];

      const response = yield* Effect.promise(
        async () => await handle(postRpc(messages))
      );

      expect(response.status).toBe(HttpStatus.fromLiteral("OK"));
      yield* Deferred.succeed(read, null);

      const body = yield* Effect.exit(
        Effect.tryPromise(async () => await response.text())
      );

      expect(Exit.isFailure(body)).toBe(true);
      yield* Deferred.await(finished);
    })
  );
});
