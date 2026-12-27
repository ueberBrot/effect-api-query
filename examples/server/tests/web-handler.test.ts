import { randomUUID } from "node:crypto";

import { User } from "@effect-api-query/contracts";
import { makeExampleHost } from "@effect-api-query/server/web-handler";
import type { ExampleHost } from "@effect-api-query/server/web-handler";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as HttpStatus from "effect/http/HttpStatus";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";

const ndjson = { "content-type": "application/x-ndjson" };

const streamingRequest = (
  url: string,
  init: RequestInit & { readonly duplex?: "half" }
) => new Request(url, init);

describe("example RPC request body limit", () => {
  it.effect(
    "rejects failed and aborted uploads without waiting for more bytes",
    () =>
      Effect.gen(function* rejectFailedUploads() {
        const { handleRequest: handler } = yield* makeExampleHost();

        const failed = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.error(new Error("Upload failed"));
          },
        });

        const failedResponse = yield* Effect.promise(
          async () =>
            await handler(
              streamingRequest("http://localhost/rpc", {
                method: "POST",
                body: failed,
                duplex: "half",
              })
            )
        );

        expect(failedResponse.status).toBe(
          HttpStatus.fromLiteral("BadRequest")
        );

        // @effect-diagnostics-next-line abortControllerInEffect:off
        const controller = new AbortController();
        let cancelled = false;

        const body = new ReadableStream<Uint8Array>({
          cancel() {
            cancelled = true;
          },
        });

        const response = handler(
          streamingRequest("http://localhost/rpc", {
            method: "POST",
            body,
            signal: controller.signal,
            duplex: "half",
          })
        );

        controller.abort();
        expect((yield* Effect.promise(async () => await response)).status).toBe(
          HttpStatus.fromLiteral("BadRequest")
        );
        expect(cancelled).toBe(true);
      })
  );

  it.effect("accepts bodies up to one MiB and rejects the next byte", () =>
    Effect.gen(function* enforceBodyByteBoundary() {
      const { handleRequest: handler } = yield* makeExampleHost();

      for (const size of [1024 * 1024 - 1, 1024 * 1024, 1024 * 1024 + 1]) {
        const response = yield* Effect.promise(
          async () =>
            await handler(
              streamingRequest("http://localhost/rpc", {
                method: "POST",
                headers: ndjson,
                body: "[]\n".padEnd(size),
              })
            )
        );

        expect(response.status).toBe(
          size > 1024 * 1024
            ? HttpStatus.fromLiteral("PayloadTooLarge")
            : HttpStatus.fromLiteral("OK")
        );
        yield* Effect.promise(async () => await response.arrayBuffer());
      }
    })
  );

  it.effect(
    "preserves earlier upload bytes when a producer reuses its chunk buffer",
    () =>
      Effect.gen(function* retainReusedChunkBytes() {
        const { handleRequest: handler } = yield* makeExampleHost();
        const bytes = new Uint8Array(1024);
        let chunks = 0;

        const body = new ReadableStream<Uint8Array>(
          {
            pull(controller) {
              if (chunks === 5) {
                controller.close();

                return;
              }

              bytes.fill(32);

              if (chunks === 0) {
                bytes.set(new TextEncoder().encode("[]\n"));
              }

              controller.enqueue(bytes);
              chunks += 1;
            },
          },
          { highWaterMark: 0 }
        );

        const response = yield* Effect.promise(
          async () =>
            await handler(
              streamingRequest("http://localhost/rpc", {
                method: "POST",
                headers: ndjson,
                body,
                duplex: "half",
              })
            )
        );

        expect(response.status).toBe(HttpStatus.fromLiteral("OK"));
        yield* Effect.promise(async () => await response.arrayBuffer());
      })
  );

  it.effect(
    "counts streamed bytes despite missing or misleading lengths and cancels overflow",
    () =>
      Effect.gen(function* countStreamedUploadBytes() {
        const { handleRequest: handler } = yield* makeExampleHost();

        for (const headers of [{}, { "content-length": "2" }]) {
          let cancelled = false;

          const body = new ReadableStream<Uint8Array>({
            pull(controller) {
              controller.enqueue(
                new TextEncoder().encode("é".repeat(128 * 1024))
              );
            },
            cancel() {
              cancelled = true;
            },
          });

          const response = yield* Effect.promise(
            async () =>
              await handler(
                streamingRequest("http://localhost/rpc", {
                  method: "POST",
                  body,
                  headers,
                  duplex: "half",
                })
              )
          );

          expect(response.status).toBe(
            HttpStatus.fromLiteral("PayloadTooLarge")
          );
          expect(cancelled).toBe(true);
        }
      })
  );
});

type Handler = ExampleHost["handleRequest"];

describe("verified demo write sessions", () => {
  it.effect("allows same-origin writes until the issued session expires", () =>
    Effect.gen(function* verifySession() {
      const writeToken = randomUUID();
      const { handleRequest: handle } = yield* makeExampleHost({ writeToken });
      const origin = "https://example.test";

      const issued = yield* Effect.promise(
        async () =>
          await handle(
            new Request(`${origin}/api/demo-access`, {
              method: "POST",
              headers: { origin, authorization: `Bearer ${writeToken}` },
            })
          )
      );

      expect(issued.status).toBe(HttpStatus.fromLiteral("NoContent"));
      const cookie = issued.headers.get("set-cookie");
      expect(cookie).toMatch(
        /; HttpOnly; SameSite=Strict; Max-Age=3600; Secure$/u
      );

      if (cookie === null) {
        throw new Error("The host did not issue a session");
      }

      const { json } = yield* Effect.promise(async () => {
        const response = await handle(new Request(`${origin}/api/users`));
        const payload: unknown = await response.json();

        return { json: payload };
      });

      const directory = yield* Schema.decodeUnknownEffect(
        Schema.NonEmptyArray(User)
      )(json);

      const [first, second] = directory;

      if (second === undefined) {
        throw new Error("Expected a second user");
      }

      const remove = ({ id, revision }: User, requestOrigin: string) =>
        Effect.promise(
          async () =>
            await handle(
              new Request(
                `${origin}/api/users/${String(id)}?revision=${revision}`,
                {
                  method: "DELETE",
                  headers: {
                    origin: requestOrigin,
                    cookie: cookie.split(";")[0] ?? "",
                  },
                }
              )
            )
        );

      const crossOrigin = yield* remove(first, "https://other.example.test");
      expect(crossOrigin.status).toBe(HttpStatus.fromLiteral("Unauthorized"));
      const authorized = yield* remove(first, origin);
      expect(authorized.status).toBe(HttpStatus.fromLiteral("NoContent"));

      yield* TestClock.adjust("1 hour");
      const expired = yield* remove(second, origin);
      expect(expired.status).toBe(HttpStatus.fromLiteral("Unauthorized"));
    })
  );

  it.effect("keeps the sessions of two hosts on one hostname apart", () =>
    Effect.gen(function* verifyBothHosts() {
      const writeToken = randomUUID();
      const jar = new Map<string, string>();

      const send = async (
        host: { readonly origin: string; readonly handle: Handler },
        path: string,
        init: RequestInit
      ) => {
        const headers = new Headers(init.headers);
        headers.set("origin", host.origin);
        headers.set(
          "cookie",
          [...jar].map(([name, value]) => `${name}=${value}`).join("; ")
        );

        const response = await host.handle(
          new Request(`${host.origin}${path}`, { ...init, headers })
        );

        const [name, value] =
          response.headers.get("set-cookie")?.split(";")[0]?.split("=") ?? [];

        if (name !== undefined && value !== undefined) {
          jar.set(name, value);
        }

        return response;
      };

      const hosts = [];

      for (const origin of ["http://127.0.0.1:5173", "http://127.0.0.1:3000"]) {
        const { handleRequest: handle } = yield* makeExampleHost({
          writeToken,
        });

        const host = { origin, handle };
        hosts.push(host);

        const issued = yield* Effect.promise(
          async () =>
            await send(host, "/api/demo-access", {
              method: "POST",
              headers: { authorization: `Bearer ${writeToken}` },
            })
        );

        expect(issued.status).toBe(HttpStatus.fromLiteral("NoContent"));
      }

      for (const host of hosts) {
        const missing = yield* Effect.promise(
          async () =>
            await send(host, "/api/users/1?revision=stale", {
              method: "DELETE",
            })
        );

        expect(missing.status).toBe(HttpStatus.fromLiteral("NotFound"));
      }
    })
  );
});
