import { makeExampleRpcClient } from "@effect-api-query/contracts/client";
import { startExampleRpcServer } from "@effect-api-query/server";
import { makeExampleWebHandler } from "@effect-api-query/server/web-handler";
import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as HttpStatus from "effect/http/HttpStatus";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { ExampleDomain } from "../src/domain.ts";

const maxBufferedRpcOperations = 16;
const maxBufferedRpcResponseBytes = 1024 * 1024;

const rpc = (id: number, tag: string, payload: Schema.Json = null) => ({
  _tag: "Request",
  id: String(id),
  tag,
  headers: [],
  payload,
});

type RpcRequest = ReturnType<typeof rpc>;

const postRpc = (messages: RpcRequest | readonly RpcRequest[]) =>
  new Request("http://localhost/rpc", {
    method: "POST",
    body: JSON.stringify(messages),
  });

const readReplies = (response: Response) =>
  Effect.promise(async () => await response.text()).pipe(
    Effect.flatMap(
      Schema.decodeUnknownEffect(
        Schema.fromJsonString(Schema.Array(Schema.Json))
      )
    )
  );

describe("example buffered RPC limits", () => {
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

        const handle = yield* makeExampleWebHandler(layer);

        const batch = Array.from(
          { length: maxBufferedRpcOperations + 1 },
          (_, index) => rpc(index, "users.list")
        );

        const refused = yield* Effect.promise(
          async () => await handle(postRpc(batch))
        );

        expect(refused.status).toBe(HttpStatus.fromLiteral("PayloadTooLarge"));
        expect(calls).toBe(0);

        const allowed = yield* Effect.promise(
          async () =>
            await handle(postRpc(batch.slice(0, maxBufferedRpcOperations)))
        );

        expect(allowed.status).toBe(HttpStatus.fromLiteral("OK"));
        const replies = yield* readReplies(allowed);
        expect(replies).toHaveLength(maxBufferedRpcOperations);
        expect(calls).toBe(maxBufferedRpcOperations);
      })
  );

  it.effect(
    "counts exact UTF-8 bytes across JSON replies, including escaping and separators",
    () =>
      Effect.gen(function* verifyResponseBytes() {
        const baseReply = 'é😀"\n';
        let padding = ["", ""];

        const layer = Layer.effect(
          ExampleDomain,
          Effect.gen(function* provideReplies() {
            const domain = yield* ExampleDomain;

            return {
              ...domain,
              diagnostics: {
                ...domain.diagnostics,
                slow: ({ operationId }: { readonly operationId?: string }) =>
                  Effect.sync(
                    () => baseReply + (padding[Number(operationId)] ?? "")
                  ),
              },
            };
          })
        ).pipe(Layer.provide(ExampleDomain.layer));

        const handle = yield* makeExampleWebHandler(layer);

        const batch = [
          rpc(0, "diagnostics.slow", { operationId: "0" }),
          rpc(1, "diagnostics.slow", { operationId: "1" }),
        ];

        const send = Effect.promise(async () => await handle(postRpc(batch)));

        const initial = yield* send;
        expect(initial.status).toBe(HttpStatus.fromLiteral("OK"));

        const baseline = yield* Effect.promise(
          async () => await initial.arrayBuffer()
        );

        const remainingBytes =
          maxBufferedRpcResponseBytes - baseline.byteLength;

        const fill = "é".repeat(Math.floor(remainingBytes / 4));
        const remainder = remainingBytes - 4 * fill.length;
        const secondReplyPadding = fill + "a".repeat(remainder);
        padding = [fill, secondReplyPadding];
        const exact = yield* send;
        expect(exact.status).toBe(HttpStatus.fromLiteral("OK"));

        const bytes = yield* Effect.promise(
          async () => await exact.clone().arrayBuffer()
        );

        expect(bytes.byteLength).toBe(maxBufferedRpcResponseBytes);
        expect(yield* readReplies(exact)).toHaveLength(2);

        padding = [fill, `${secondReplyPadding}a`];

        const refused = yield* Effect.promise(
          async () => await handle(postRpc(batch))
        );

        const message = yield* Effect.promise(async () => await refused.text());
        expect({ status: refused.status, message }).toStrictEqual({
          status: HttpStatus.fromLiteral("PayloadTooLarge"),
          message: "RPC response exceeds the byte limit",
        });
      })
  );

  it.effect(
    "interrupts pending RPC work on overflow and leaves the host available",
    () =>
      Effect.gen(function* verifyOverflowCleanup() {
        const started = yield* Deferred.make<null>();
        const finished = yield* Deferred.make<null>();

        const layer = Layer.effect(
          ExampleDomain,
          Effect.gen(function* observePendingWork() {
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
                  Effect.as(
                    Deferred.await(started),
                    "é".repeat(maxBufferedRpcResponseBytes / 2)
                  ),
              },
            };
          })
        ).pipe(Layer.provide(ExampleDomain.layer));

        const handle = yield* makeExampleWebHandler(layer);

        const received = yield* Effect.promise(
          async () =>
            await handle(
              postRpc([
                rpc(0, "users.get", { id: 1 }),
                rpc(1, "diagnostics.slow", {}),
              ])
            )
        );

        expect(received.status).toBe(HttpStatus.fromLiteral("PayloadTooLarge"));
        yield* Deferred.await(finished);

        const subsequent = yield* Effect.promise(
          async () => await handle(postRpc(rpc(2, "diagnostics.ping")))
        );

        expect(subsequent.status).toBe(HttpStatus.fromLiteral("OK"));
        const replies = yield* readReplies(subsequent);
        expect(replies).toStrictEqual([
          {
            _tag: "Exit",
            requestId: "2",
            exit: { _tag: "Success", value: null },
          },
        ]);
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

  it.effect("limits the operations and response bytes of NDJSON requests", () =>
    Effect.gen(function* limitStreamedRequests() {
      const layer = Layer.effect(
        ExampleDomain,
        Effect.gen(function* provideLargeReply() {
          const domain = yield* ExampleDomain;

          return {
            ...domain,
            diagnostics: {
              ...domain.diagnostics,
              slow: () =>
                Effect.succeed("a".repeat(maxBufferedRpcResponseBytes)),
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

      const messages = Array.from(
        { length: maxBufferedRpcOperations + 1 },
        (_, index) => `${JSON.stringify(rpc(index, "diagnostics.ping"))}\n`
      );

      const refused = yield* Effect.promise(
        async () =>
          await fetch(server.rpcUrl, {
            method: "POST",
            headers: { "content-type": "application/x-ndjson" },
            body: messages.join(""),
          })
      );

      expect(refused.status).toBe(HttpStatus.fromLiteral("PayloadTooLarge"));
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
                ).pipe(Effect.as("a".repeat(maxBufferedRpcResponseBytes))),
            },
          };
        })
      ).pipe(Layer.provide(ExampleDomain.layer));

      const handle = yield* makeExampleWebHandler(layer);

      const messages = [
        rpc(0, "diagnostics.ping"),
        rpc(1, "users.get", { id: 1 }),
        rpc(2, "diagnostics.slow", {}),
      ];

      const response = yield* Effect.promise(
        async () =>
          await handle(
            new Request("http://localhost/rpc", {
              method: "POST",
              headers: { "content-type": "application/x-ndjson" },
              body: messages
                .map((message) => `${JSON.stringify(message)}\n`)
                .join(""),
            })
          )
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
