import { describe, expect, it } from "@effect/vitest";
import { CancelledError, QueryClient } from "@tanstack/query-core";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";

import { createRpcQueryUtils, isEffectRpcQueryError } from "#effect-api-query";

import { makeServerLocalRpcClient } from "../../examples/server/src/server-local-rpc.ts";
import { captureFailure } from "../fixtures/async.ts";
import { makeQueryClient } from "../fixtures/query-cache.ts";
import { Authorization } from "../fixtures/server-local-authorization";

const RequestOwner = Context.Service<{ readonly name: string }>(
  "effect-api-query/tests/ServerLocalRequestOwner"
);

const localClient = Effect.fnUntraced(function* localClient<
  Rpcs extends Rpc.Any,
>(group: RpcGroup.RpcGroup<Rpcs>) {
  const client = yield* makeServerLocalRpcClient(group);
  const queryClient = yield* makeQueryClient();

  return { queryClient, connection: { client, keyPrefix: ["local"] as const } };
});

describe("server-local ready-client construction", () => {
  it.live("executes a production decoded-message client", () =>
    Effect.gen(function* readProfile() {
      class Profile extends Schema.Class<
        Profile,
        { readonly brand: unique symbol }
      >("ServerLocalProfile")({
        name: Schema.String,
      }) {
        greeting(): string {
          return `Hello, ${this.name}`;
        }
      }

      const Read = Rpc.make("profiles.read", {
        payload: {
          name: Schema.String.pipe(
            Schema.withConstructorDefault(Effect.succeed("Ada"))
          ),
        },
        success: Profile,
      });

      const group = RpcGroup.make(Read);

      const handlers = group.toLayer({
        "profiles.read": ({ name }) => Effect.succeed(new Profile({ name })),
      });

      const { queryClient, connection } = yield* localClient(group).pipe(
        Effect.provide(handlers)
      );

      const utils = createRpcQueryUtils(group, connection);

      const profile = yield* Effect.promise(
        async () =>
          await queryClient.query(
            utils.profiles.read.queryOptions({ input: {} })
          )
      );

      expect(profile.greeting()).toBe("Hello, Ada");
    })
  );

  it("isolates server-owned services and authenticated headers between concurrent local request scopes", async () => {
    const Read = Rpc.make("owner.read", { success: Schema.String }).middleware(
      Authorization
    );

    const group = RpcGroup.make(Read);

    const handlers = group.toLayer({
      "owner.read": Effect.fnUntraced(function* readRequestOwner() {
        return (yield* RequestOwner).name;
      }),
    });

    const authorization = Layer.effect(
      Authorization,
      Effect.gen(function* authorizeRequestOwner() {
        const owner = yield* RequestOwner;

        return Authorization.of((effect, { headers }) =>
          headers["x-owner"] === owner.name
            ? effect
            : Effect.fail("unauthorized" as const)
        );
      })
    );

    const firstScope = Scope.makeUnsafe();
    const secondScope = Scope.makeUnsafe();

    const openRequest = async (
      scope: Scope.Scope,
      name: string,
      caller: string
    ) => {
      const client = await Effect.runPromise(
        makeServerLocalRpcClient(group).pipe(
          Effect.provide(Layer.mergeAll(handlers, authorization)),
          Effect.provideService(RequestOwner, { name }),
          Scope.provide(scope)
        )
      );

      const utils = createRpcQueryUtils(group, {
        client,
        keyPrefix: ["local", name],
        runtime: async (effect, options) =>
          await Effect.runPromiseExit(
            RpcClient.withHeaders(effect, { "x-owner": name }).pipe(
              Effect.provideService(RequestOwner, { name: caller })
            ),
            options
          ),
      });

      return { client, queryClient: new QueryClient(), utils };
    };

    try {
      const first = await openRequest(
        firstScope,
        "first-owner",
        "second-owner"
      );

      const second = await openRequest(
        secondScope,
        "second-owner",
        "first-owner"
      );

      await expect(
        Promise.all([
          first.queryClient.query(first.utils.owner.read.queryOptions()),
          second.queryClient.query(second.utils.owner.read.queryOptions()),
        ])
      ).resolves.toStrictEqual(["first-owner", "second-owner"]);
      expect(
        second.queryClient.getQueryData(
          first.utils.owner.read.queryOptions().queryKey
        )
      ).toBeUndefined();
      await expect(
        Promise.all([
          Effect.runPromise(Effect.flip(first.client["owner.read"](undefined))),
          Effect.runPromise(
            Effect.flip(
              first.client["owner.read"](undefined, {
                headers: { "x-owner": "second-owner" },
              })
            )
          ),
        ])
      ).resolves.toStrictEqual(["unauthorized", "unauthorized"]);

      await Effect.runPromise(Scope.close(firstScope, Exit.void));

      const disposed = await Effect.runPromiseExit(
        first.client["owner.read"](undefined, {
          headers: { "x-owner": "first-owner" },
        })
      );

      expect(
        Exit.isFailure(disposed) && Cause.hasInterrupts(disposed.cause)
      ).toBe(true);
      await expect(
        Effect.runPromise(
          second.client["owner.read"](undefined, {
            headers: { "x-owner": "second-owner" },
          })
        )
      ).resolves.toBe("second-owner");
    } finally {
      await Promise.all([
        Effect.runPromise(Scope.close(firstScope, Exit.void)),
        Effect.runPromise(Scope.close(secondScope, Exit.void)),
      ]);
    }
  });

  it.live(
    "keeps a declared failure, a defect and an interruption in the local query Cause",
    () =>
      Effect.gen(function* observeCause() {
        const Fail = Rpc.make("diagnostics.fail", {
          success: Schema.String,
          error: Schema.Literal("declared-failure"),
        });

        const group = RpcGroup.make(Fail);

        const cause = Cause.combine(
          Cause.fail("declared-failure" as const),
          Cause.combine(Cause.die("fatal defect"), Cause.interrupt(123))
        );

        const { queryClient, connection } = yield* localClient(group).pipe(
          Effect.provide(
            group.toLayer({
              "diagnostics.fail": () => Effect.failCause(cause),
            })
          )
        );

        const utils = createRpcQueryUtils(group, connection);

        const error = yield* Effect.promise(
          async () =>
            await captureFailure(
              queryClient.query(utils.diagnostics.fail.queryOptions())
            )
        );

        if (!isEffectRpcQueryError(error)) {
          throw new Error("Expected a query execution error");
        }

        expect(error.cause.reasons.map((reason) => reason._tag)).toStrictEqual([
          "Fail",
          "Die",
          "Interrupt",
        ]);
        expect(Cause.interruptors(error.cause)).toStrictEqual(new Set([123]));
      })
  );

  it.live(
    "delivers query cancellation to a local handler and releases its request-owned resource",
    () =>
      Effect.gen(function* cancelLocalRead() {
        const started = yield* Deferred.make<boolean>();
        const released = yield* Deferred.make<boolean>();

        const group = RpcGroup.make(
          Rpc.make("diagnostics.wait", { success: Schema.String })
        );

        const { queryClient, connection } = yield* localClient(group).pipe(
          Effect.provide(
            group.toLayer({
              "diagnostics.wait": () =>
                Effect.acquireRelease(Deferred.succeed(started, true), () =>
                  Deferred.succeed(released, true)
                ).pipe(Effect.andThen(Effect.never)),
            })
          )
        );

        const utils = createRpcQueryUtils(group, connection);
        const options = utils.diagnostics.wait.queryOptions();
        const failure = captureFailure(queryClient.query(options));
        yield* Deferred.await(started);

        const error = yield* Effect.promise(async () => {
          await queryClient.cancelQueries({
            queryKey: options.queryKey,
            exact: true,
          });

          return await failure;
        });

        expect(error).toBeInstanceOf(CancelledError);
        yield* Deferred.await(released);
      })
  );
});
