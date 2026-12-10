import dns from "node:dns";
import { request as nodeRequest } from "node:http";

import { exampleRpcGroup, SeedUser } from "@effect-api-query/contracts";
import type { DiagnosticStatus } from "@effect-api-query/contracts";
import {
  makeExampleRpcClient,
  startExampleRpcClient,
} from "@effect-api-query/contracts/client";
import type { ExampleRpcClient } from "@effect-api-query/contracts/client";
import { startExampleRpcServer } from "@effect-api-query/server";
import { describe, expect, it, vi } from "@effect/vitest";
import {
  Cause,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Logger,
  Predicate,
  Result,
  Schema,
  Scope,
  Stream,
} from "effect";
import { FetchHttpClient, HttpStatus } from "effect/http";
import { RpcClient } from "effect/rpc";

import { VerifiedCaller } from "../src/caller.ts";
import { makeDiagnosticOperations } from "../src/diagnostic-operations.ts";
import { startExampleServerFixture } from "./fixtures/example-server.ts";
import { openOperationSession } from "./fixtures/operation-session.ts";

const waitForStatus = Effect.fn("TestExampleRpc.waitForStatus")(
  function* waitForStatus(
    client: ExampleRpcClient,
    predicate: (status: DiagnosticStatus) => boolean
  ) {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      // oxlint-disable-next-line unicorn/no-useless-undefined
      const status = yield* client["diagnostics.status"](undefined);
      if (predicate(status)) {
        return status;
      }
      yield* Effect.sleep("10 millis");
    }
    return yield* Effect.die(
      new Error("Timed out waiting for diagnostic status")
    );
  }
);

describe("example RPC server", () => {
  it("keeps fixture operations out of the shared public RPC contract", () => {
    expect(exampleRpcGroup.requests.has("users.list")).toBe(true);
    expect(exampleRpcGroup.requests.has("testing.seed")).toBe(false);
    expect(exampleRpcGroup.requests.has("testing.reset")).toBe(false);
  });

  it.effect(
    "keeps captured diagnostic statuses intact across later operations and reset",
    () =>
      Effect.gen(function* retainDiagnosticSnapshots() {
        const diagnostics = yield* makeDiagnosticOperations;
        const unused = yield* Effect.flip(diagnostics.operationStatus("first"));
        yield* diagnostics.slow({ operationId: "first", durationMs: 0 });
        const first = yield* diagnostics.operationStatus("first");
        const total = yield* diagnostics.status;
        yield* diagnostics.slow({ operationId: "first", durationMs: 0 });
        yield* diagnostics.slow({ operationId: "second", durationMs: 0 });
        expect({
          first: yield* diagnostics.operationStatus("first"),
          second: yield* diagnostics.operationStatus("second"),
          total: yield* diagnostics.status,
        }).toStrictEqual({
          first: { started: 2, interrupted: 0, completed: 2 },
          second: { started: 1, interrupted: 0, completed: 1 },
          total: { started: 3, interrupted: 0 },
        });
        yield* diagnostics.reset;
        expect({
          first: yield* Effect.flip(diagnostics.operationStatus("first")),
          total: yield* diagnostics.status,
        }).toStrictEqual({
          first: "operation-not-found",
          total: { started: 0, interrupted: 0 },
        });
        expect({ unused, first, total }).toStrictEqual({
          unused: "operation-not-found",
          first: { started: 1, interrupted: 0, completed: 1 },
          total: { started: 1, interrupted: 0 },
        });
      }).pipe(
        Effect.provideService(VerifiedCaller, {
          writerId: null,
          operationOwner: "test",
        })
      )
  );

  it.live(
    "rejects oversized chunked bodies before the client finishes sending",
    () =>
      Effect.gen(function* rejectChunkedOverflow() {
        const server = yield* startExampleRpcServer();
        const status = yield* Effect.promise(
          async () =>
            // oxlint-disable-next-line promise/avoid-new
            await new Promise<number | undefined>((resolve, reject) => {
              const request = nodeRequest(
                server.rpcUrl,
                { method: "POST" },
                (response) => {
                  response.resume();
                  response.once("end", () => {
                    request.destroy();
                    resolve(response.statusCode);
                  });
                }
              );
              request.once("error", reject);
              request.setTimeout(1000, () => {
                request.destroy(new Error("Request timed out"));
              });
              request.write(" ".repeat(1024 * 1024 + 1));
            })
        );
        expect(status).toBe(HttpStatus.fromLiteral("PayloadTooLarge"));
        expect(
          (yield* Effect.promise(
            async () => await fetch(`${server.url}/health`)
          )).status
        ).toBe(HttpStatus.fromLiteral("OK"));
      })
  );

  for (const scenario of [
    "accepted",
    "chunked overflow",
    "declared overflow",
  ] as const) {
    it.live(`handles Expect: 100-continue for ${scenario}`, () =>
      Effect.gen(function* continueRequest() {
        const server = yield* startExampleRpcServer();
        const result = yield* Effect.tryPromise(
          async () =>
            // oxlint-disable-next-line promise/avoid-new
            await new Promise<{
              readonly cacheControl: string | undefined;
              readonly continues: number;
              readonly status: number | undefined;
            }>((resolve, reject) => {
              const body = JSON.stringify({ name: "Grace Hopper" });
              const headers = {
                "content-type": "application/json",
                expect: "100-continue",
                ...(scenario === "chunked overflow"
                  ? { "transfer-encoding": "chunked" }
                  : {
                      "content-length": String(
                        scenario === "accepted"
                          ? Buffer.byteLength(body)
                          : 1024 * 1024 + 1
                      ),
                    }),
              };
              let continues = 0;
              const request = nodeRequest(
                `${server.httpApiUrl}/users`,
                { headers, method: "POST" },
                (response) => {
                  response.resume();
                  response.once("end", () => {
                    request.destroy();
                    resolve({
                      cacheControl: response.headers["cache-control"],
                      continues,
                      status: response.statusCode,
                    });
                  });
                }
              );
              request.once("error", reject);
              request.setTimeout(1000, () => {
                request.destroy(new Error("Request timed out"));
              });
              request.on("continue", () => {
                continues += 1;
                if (scenario === "chunked overflow") {
                  request.write(" ".repeat(1024 * 1024 + 1));
                } else if (scenario === "accepted") {
                  request.end(body);
                }
              });
              request.flushHeaders();
            })
        );
        expect(result).toStrictEqual({
          cacheControl:
            scenario === "declared overflow" ? "no-store" : undefined,
          continues: scenario === "declared overflow" ? 0 : 1,
          status:
            scenario === "accepted"
              ? HttpStatus.fromLiteral("OK")
              : HttpStatus.fromLiteral("PayloadTooLarge"),
        });
      })
    );
  }

  it.live(
    "keeps origin-form paths local and rejects invalid request targets",
    () =>
      Effect.gen(function* rejectMalformedTargets() {
        const server = yield* startExampleRpcServer();
        for (const [path, expectedStatus] of [
          ["//[", HttpStatus.fromLiteral("NotFound")],
          ["//localhost/rpc", HttpStatus.fromLiteral("NotFound")],
          ["http://[", HttpStatus.fromLiteral("BadRequest")],
          [
            "http://user:password@localhost/rpc",
            HttpStatus.fromLiteral("BadRequest"),
          ],
        ] as const) {
          const status = yield* Effect.promise(
            async () =>
              // oxlint-disable-next-line promise/avoid-new
              await new Promise<number | undefined>((resolve, reject) => {
                const request = nodeRequest(
                  server.url,
                  { method: "POST", path },
                  (response) => {
                    response.resume();
                    response.once("end", () => {
                      resolve(response.statusCode);
                    });
                  }
                );
                request.once("error", reject);
                request.setTimeout(1000, () => {
                  request.destroy(new Error("Request timed out"));
                });
                request.end();
              })
          );
          expect({ path, status }).toStrictEqual({
            path,
            status: expectedStatus,
          });
        }
        expect(
          (yield* Effect.promise(
            async () => await fetch(`${server.url}/health`)
          )).status
        ).toBe(HttpStatus.fromLiteral("OK"));
        const client = yield* makeExampleRpcClient(server.rpcUrl);
        // oxlint-disable-next-line unicorn/no-useless-undefined
        expect(yield* client["users.list"](undefined)).toHaveLength(12);
      })
  );

  it.effect("exposes readiness and returns 404 for unknown paths", () =>
    Effect.gen(function* exposeReadiness() {
      const server = yield* startExampleRpcServer();

      const readiness = yield* Effect.promise(
        async () => await fetch(`${server.url}/health`)
      );
      expect(readiness.status).toBe(HttpStatus.fromLiteral("OK"));
      const healthJson: unknown = yield* Effect.promise(async () => {
        const json: unknown = await readiness.json();
        return json;
      });
      expect(
        yield* Schema.decodeUnknownEffect(
          Schema.Struct({ status: Schema.Literal("ready") })
        )(healthJson)
      ).toStrictEqual({ status: "ready" });

      const missing = yield* Effect.promise(
        async () => await fetch(`${server.url}/missing`)
      );
      expect(missing.status).toBe(HttpStatus.fromLiteral("NotFound"));
    })
  );

  it.live("advertises usable IPv6 URLs while binding the original host", () =>
    Effect.gen(function* ipv6Urls() {
      const server = yield* startExampleRpcServer({ host: "::1" });
      const origin = `http://[::1]:${String(server.port)}`;
      expect(server.host).toBe("::1");
      expect(new URL(server.url).origin).toBe(origin);
      expect(new URL(server.httpApiUrl).href).toBe(`${origin}/api`);
      expect(new URL(server.rpcUrl).href).toBe(`${origin}/rpc`);
      const response = yield* Effect.promise(
        async () => await fetch(`${server.url}/health`)
      );
      expect(response.status).toBe(HttpStatus.fromLiteral("OK"));
    })
  );

  it.effect("omits CORS permission by default for RPC and HTTP", () =>
    Effect.gen(function* denyDefaultCors() {
      const server = yield* startExampleRpcServer();
      const origin = "http://127.0.0.1:5173";
      for (const url of [server.rpcUrl, `${server.httpApiUrl}/users`]) {
        const preflight = yield* Effect.promise(
          async () =>
            await fetch(url, {
              headers: {
                "access-control-request-headers": "content-type",
                "access-control-request-method": "POST",
                origin,
              },
              method: "OPTIONS",
            })
        );
        expect(preflight.status).toBe(HttpStatus.fromLiteral("NoContent"));
        expect(preflight.headers.get("access-control-allow-origin")).toBeNull();
        expect(
          preflight.headers.get("access-control-allow-methods")
        ).toBeNull();
      }
      const response = yield* Effect.promise(
        async () =>
          await fetch(`${server.httpApiUrl}/users`, { headers: { origin } })
      );
      expect(response.status).toBe(HttpStatus.fromLiteral("OK"));
      expect(response.headers.get("access-control-allow-origin")).toBeNull();
    })
  );

  for (const origin of ["*", "null", "https://example.com/"]) {
    it.effect(`rejects non-origin CORS configuration ${origin}`, () =>
      Effect.gen(function* rejectInvalidOrigin() {
        const error = yield* Effect.flip(
          startExampleRpcServer({ allowedOrigins: [origin] })
        );
        expect(error.message).toBe(
          "Example RPC server requires serialized HTTP(S) CORS origins"
        );
      })
    );
  }

  it.effect("logs structured HTTP response metadata for RPC requests", () => {
    const entries: {
      readonly annotations: unknown;
      readonly message: unknown;
    }[] = [];
    // oxlint-disable-next-line typescript/no-invalid-void-type
    const collectingLogger = Logger.make<unknown, void>((options) => {
      const entry = Logger.formatStructured.log(options);
      const annotations: unknown = entry.annotations;
      const message: unknown = entry.message;
      entries.push({ annotations, message });
    });

    return Effect.gen(function* collectRpcResponseMetadata() {
      const server = yield* startExampleRpcServer();
      const client = yield* makeExampleRpcClient(server.rpcUrl);

      // oxlint-disable-next-line unicorn/no-useless-undefined
      yield* client["users.list"](undefined);

      const expectedAnnotations: unknown = expect.objectContaining({
        "http.method": "POST",
        "http.status": HttpStatus.fromLiteral("OK"),
        "http.url": "/rpc/",
      });
      expect(entries).toContainEqual({
        annotations: expectedAnnotations,
        message: "Sent HTTP response",
      });
    }).pipe(Effect.provide(Logger.layer([collectingLogger])));
  });

  it.effect(
    "restores the public user directory through the trusted fixture",
    () =>
      Effect.gen(function* resetUserDirectory() {
        const { server, reset } = yield* startExampleServerFixture();
        const client = yield* makeExampleRpcClient(server.rpcUrl);

        // oxlint-disable-next-line unicorn/no-useless-undefined
        const initialDirectory = yield* client["users.list"](undefined);
        expect({
          count: initialDirectory.length,
          first: initialDirectory[0],
          last: initialDirectory[11],
        }).toMatchObject({
          count: 12,
          first: { id: 1, locale: "en", name: "Ada Lovelace" },
          last: { id: 12, locale: "en", name: "James Gosling" },
        });

        expect(
          yield* client["users.create"]({ name: "Grace Hopper" })
        ).toMatchObject({ id: 13, locale: "en", name: "Grace Hopper" });

        yield* reset;
        // oxlint-disable-next-line unicorn/no-useless-undefined
        const resetDirectory = yield* client["users.list"](undefined);
        expect(
          resetDirectory.map(({ id, locale, name }) => ({ id, locale, name }))
        ).toStrictEqual(
          initialDirectory.map(({ id, locale, name }) => ({ id, locale, name }))
        );
        expect(resetDirectory[0]?.revision).not.toBe(
          initialDirectory[0]?.revision
        );
      })
  );

  it.live("seeds the public directory through the trusted fixture", () =>
    Effect.gen(function* seedUserDefaults() {
      const { server, seed } = yield* startExampleServerFixture();
      const client = yield* makeExampleRpcClient(server.rpcUrl);

      const seeded = yield* seed({
        users: [
          new SeedUser({ name: "Grace Hopper" }),
          new SeedUser({ locale: "nl", name: "Dijkstra" }),
        ],
      });
      expect(seeded).toMatchObject([
        { id: 1, locale: "en", name: "Grace Hopper" },
        { id: 2, locale: "nl", name: "Dijkstra" },
      ]);
      expect(yield* client["users.get"]({ id: 1 })).toStrictEqual(seeded[0]);
    })
  );

  it.live("requires authorization to delete a seeded user", () =>
    Effect.gen(function* authorizeUserDeletion() {
      const { server, seed, writeToken } = yield* startExampleServerFixture();
      const client = yield* makeExampleRpcClient(server.rpcUrl);
      const seeded = yield* seed({
        users: [
          new SeedUser({ name: "Grace Hopper" }),
          new SeedUser({ locale: "nl", name: "Dijkstra" }),
        ],
      });

      const { id, revision } = yield* client["users.get"]({ id: 1 });
      const input = { id, revision };
      const unauthorized = yield* Effect.flip(client["users.delete"](input));
      expect(unauthorized).toMatchObject({
        _tag: "ExampleAuthorizationError",
        reason: "missing-example-authorization",
      });
      const metadataOnly = yield* Effect.flip(
        RpcClient.withHeaders(client["users.delete"](input), {
          authorization: `Bearer ${writeToken}`,
        })
      );
      expect(metadataOnly).toMatchObject({ _tag: "ExampleAuthorizationError" });

      expect(
        yield* client["users.delete"](input).pipe(
          Effect.provideService(FetchHttpClient.RequestInit, {
            headers: { authorization: `Bearer ${writeToken}` },
          })
        )
      ).toBeUndefined();
      // oxlint-disable-next-line unicorn/no-useless-undefined
      expect(yield* client["users.list"](undefined)).toStrictEqual([seeded[1]]);
    })
  );

  it.live("preserves declared diagnostic failures", () =>
    Effect.gen(function* declaredDiagnosticFailure() {
      const server = yield* startExampleRpcServer();
      const client = yield* makeExampleRpcClient(server.rpcUrl);

      const declaredFailure = yield* Effect.exit(
        // oxlint-disable-next-line unicorn/no-useless-undefined
        client["diagnostics.fail"](undefined)
      );
      expect(Exit.isFailure(declaredFailure)).toBe(true);
      if (Exit.isSuccess(declaredFailure)) {
        return yield* Effect.die("Expected diagnostics.fail to fail");
      }
      expect(
        Result.getOrThrow(Cause.findError(declaredFailure.cause))
      ).toMatchObject({
        _tag: "DiagnosticFailure",
        reason: "requested-failure",
      });
      return yield* Effect.void;
    })
  );

  it.live("emits diagnostic stream messages in order", () =>
    Effect.gen(function* orderedDiagnosticStream() {
      const server = yield* startExampleRpcServer();
      const client = yield* makeExampleRpcClient(server.rpcUrl);

      const streamed = yield* Stream.runCollect(
        // oxlint-disable-next-line unicorn/no-useless-undefined
        client["diagnostics.stream"](undefined)
      );
      expect([...streamed]).toStrictEqual([
        "Connection opened",
        "Permissions loaded",
        "Workspace synchronized",
        "Ready",
      ]);
    })
  );

  it.live("reports slow-operation interruption through the RPC interface", () =>
    Effect.gen(function* reportSlowInterruption() {
      const server = yield* startExampleRpcServer();
      const session = yield* Effect.promise(
        async () => await openOperationSession(server.url)
      );
      const client = yield* makeExampleRpcClient(server.rpcUrl, session.fetch);

      const slow = yield* client["diagnostics.slow"]({
        durationMs: 60_000,
      }).pipe(Effect.forkChild);

      expect(
        yield* waitForStatus(client, ({ started }) => started === 1)
      ).toStrictEqual({
        interrupted: 0,
        started: 1,
      });
      yield* Fiber.interrupt(slow);
      expect(
        yield* waitForStatus(client, ({ interrupted }) => interrupted === 1)
      ).toStrictEqual({
        interrupted: 1,
        started: 1,
      });
    })
  );

  it.live("finishes active client fibers before closing their RPC scope", () =>
    Effect.gen(function* disposeActiveClient() {
      const server = yield* startExampleRpcServer();
      const session = yield* Effect.promise(
        async () => await openOperationSession(server.url)
      );
      const subject = yield* Effect.acquireRelease(
        Effect.promise(
          async () => await startExampleRpcClient(server.rpcUrl, session.fetch)
        ),
        (client) =>
          Effect.promise(async () => {
            await client.dispose();
          }).pipe(Effect.orDie)
      );
      const observer = yield* makeExampleRpcClient(
        server.rpcUrl,
        session.fetch
      );

      const running = subject.runtime(
        subject.client["diagnostics.slow"]({
          durationMs: 60_000,
          operationId: "dispose-active-client",
        })
      );

      expect(
        yield* waitForStatus(observer, ({ started }) => started === 1)
      ).toStrictEqual({
        interrupted: 0,
        started: 1,
      });

      yield* Effect.promise(async () => {
        await subject.dispose();
      });
      expect(
        Exit.isFailure(yield* Effect.promise(async () => await running))
      ).toBe(true);
      expect(
        yield* waitForStatus(observer, ({ interrupted }) => interrupted === 1)
      ).toStrictEqual({
        interrupted: 1,
        started: 1,
      });
    })
  );

  it.live("tracks interruptions from independently created clients", () =>
    Effect.gen(function* interruptIndependentClients() {
      const server = yield* startExampleRpcServer();
      const session = yield* Effect.promise(
        async () => await openOperationSession(server.url)
      );
      const firstClient = yield* makeExampleRpcClient(
        server.rpcUrl,
        session.fetch
      );
      const secondClient = yield* makeExampleRpcClient(
        server.rpcUrl,
        session.fetch
      );

      const firstSlow = yield* firstClient["diagnostics.slow"]({
        durationMs: 60_000,
      }).pipe(Effect.forkChild);
      const secondSlow = yield* secondClient["diagnostics.slow"]({
        durationMs: 60_000,
      }).pipe(Effect.forkChild);

      expect(
        yield* waitForStatus(firstClient, ({ started }) => started === 2)
      ).toStrictEqual({
        interrupted: 0,
        started: 2,
      });
      yield* Fiber.interrupt(firstSlow);
      expect(
        yield* waitForStatus(
          firstClient,
          ({ interrupted }) => interrupted === 1
        )
      ).toStrictEqual({
        interrupted: 1,
        started: 2,
      });
      yield* Fiber.interrupt(secondSlow);
      expect(
        yield* waitForStatus(
          firstClient,
          ({ interrupted }) => interrupted === 2
        )
      ).toStrictEqual({
        interrupted: 2,
        started: 2,
      });
    })
  );

  it.live("stops accepting requests when its owner closes the Scope", () =>
    Effect.gen(function* closeServerScope() {
      const scope = yield* Scope.make();
      const server = yield* startExampleRpcServer().pipe(Scope.provide(scope));

      expect(
        (yield* Effect.promise(async () => await fetch(`${server.url}/health`)))
          .status
      ).toBe(HttpStatus.fromLiteral("OK"));
      yield* Scope.close(scope, Exit.void);
      yield* Effect.promise(async () => {
        await expect(fetch(`${server.url}/health`)).rejects.toThrow(
          "fetch failed"
        );
      });
    })
  );

  it.live("releases its listener when the owning fiber is interrupted", () =>
    Effect.gen(function* releaseInterruptedListener() {
      const listening = yield* Deferred.make<number>();
      const starting = yield* startExampleRpcServer().pipe(
        Effect.tap((server) => Deferred.succeed(listening, server.port)),
        Effect.andThen(Effect.never),
        Effect.scoped,
        Effect.forkChild
      );
      const port = yield* Deferred.await(listening);
      yield* Fiber.interrupt(starting);

      const replacement = yield* startExampleRpcServer({ port });
      expect(replacement.port).toBe(port);
      expect(
        (yield* Effect.promise(
          async () => await fetch(`${replacement.url}/health`)
        )).status
      ).toBe(HttpStatus.fromLiteral("OK"));
    })
  );

  it.live(
    "releases its listener when startup is interrupted during hostname resolution",
    () =>
      Effect.gen(function* interruptHostnameResolution() {
        const reservation = yield* Scope.make();
        const reserved = yield* startExampleRpcServer().pipe(
          Scope.provide(reservation)
        );
        const { port } = reserved;
        yield* Scope.close(reservation, Exit.void);

        const lookupRequested = yield* Deferred.make<() => void>();
        const lookup = yield* Effect.acquireRelease(
          Effect.sync(() => vi.spyOn(dns, "lookup")),
          (spy) =>
            Effect.sync(() => {
              spy.mockRestore();
            })
        );
        /* oxlint-disable promise/prefer-await-to-callbacks */
        lookup.mockImplementationOnce(
          (
            _hostname,
            optionsOrCallback:
              | dns.LookupOptions
              | ((
                  error: NodeJS.ErrnoException | null,
                  address: string,
                  family: number
                ) => void),
            callback?: (
              error: NodeJS.ErrnoException | null,
              addresses: dns.LookupAddress[]
            ) => void
          ) => {
            Deferred.doneUnsafe(
              lookupRequested,
              Effect.succeed(() => {
                if (Predicate.isFunction(optionsOrCallback)) {
                  optionsOrCallback(null, "127.0.0.1", 4);
                  return;
                }
                callback?.(null, [{ address: "127.0.0.1", family: 4 }]);
              })
            );
          }
        );
        /* oxlint-enable promise/prefer-await-to-callbacks */
        const starting = yield* startExampleRpcServer({
          host: "localhost",
          port,
        }).pipe(Effect.scoped, Effect.forkChild);
        const completeLookup = yield* Deferred.await(lookupRequested);
        const interruption = yield* Fiber.interrupt(starting).pipe(
          Effect.forkChild({ startImmediately: true })
        );
        yield* Effect.yieldNow;
        yield* Effect.sync(completeLookup);
        yield* Fiber.join(interruption);

        const replacement = yield* startExampleRpcServer({ port });
        expect(replacement.port).toBe(port);
      })
  );
});
