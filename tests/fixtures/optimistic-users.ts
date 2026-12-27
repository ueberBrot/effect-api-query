import {
  CommandStatus,
  ExampleAuthorization,
  ExampleHttpAuthorization,
  User,
  UserPage,
  exampleHttpApi,
  exampleRpcGroup,
} from "@effect-api-query/contracts";
import type { CommandPayload } from "@effect-api-query/contracts";
import type { ExampleRpcClient } from "@effect-api-query/contracts/client";
import type { QueryClientConfig } from "@tanstack/query-core";
import { acquireQueryOwner } from "@ueberbrot/effect-api-query/advanced";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as HttpApiTest from "effect/http-api/HttpApiTest";
import * as HttpServer from "effect/http/HttpServer";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as RpcTest from "effect/rpc/RpcTest";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import { prepareViteReactApplication } from "../../examples/vite-react/src/lib/application.ts";
import type { ViteReactApplication } from "../../examples/vite-react/src/lib/application.ts";

export interface CreateRequest {
  readonly name: string;
  readonly succeed: (user: User) => Promise<void>;
  readonly fail: () => Promise<void>;
}

export interface DeleteRequest {
  readonly id: number;
  readonly succeed: () => Promise<void>;
  readonly fail: () => Promise<void>;
}

export interface ListRequest {
  readonly succeed: (users: readonly User[]) => Promise<void>;
}

export interface ControlledUserWrites extends AsyncDisposable {
  readonly application: ViteReactApplication;
  readonly nextCreate: () => Promise<CreateRequest>;
  readonly nextDelete: () => Promise<DeleteRequest>;
  readonly nextList: () => Promise<ListRequest>;
  readonly holdLists: () => void;
  readonly seed: (users: readonly User[]) => void;
  readonly retire: () => void;
}

export const makeControlledUserWrites = Effect.fnUntraced(
  function* makeControlledUserWrites(
    cacheConfig?: QueryClientConfig,
    commandHandlers?: {
      readonly start?: (input: CommandPayload) => Effect.Effect<CommandStatus>;
      readonly reserve?: () => Effect.Effect<void>;
      readonly status: (input: {
        readonly operationId: string;
      }) => Effect.Effect<CommandStatus | null, "operation-not-found">;
    }
  ): Effect.fn.Return<ControlledUserWrites> {
    const lifecycle = yield* Effect.promise(
      async () =>
        await acquireQueryOwner(
          async () => await Promise.resolve(null),
          cacheConfig
        )
    );

    const scope = yield* Scope.make();
    const run = Effect.runPromiseWith(yield* Effect.context());
    const creates = yield* Queue.unbounded<CreateRequest>();
    const deletes = yield* Queue.unbounded<DeleteRequest>();
    const lists = yield* Queue.unbounded<ListRequest>();
    let holdLists = false;
    let users: readonly User[] = [];

    const create = Effect.fnUntraced(function* create({
      name,
    }: {
      readonly name: string;
    }) {
      const gate = yield* Deferred.make<User>();
      yield* Queue.offer(creates, {
        name,
        succeed: async (user) => {
          users = [
            ...users.filter((existing) => existing.id !== user.id),
            user,
          ];
          await run(Deferred.succeed(gate, user));
        },
        fail: async () => {
          await run(Deferred.interrupt(gate));
        },
      });

      return yield* Deferred.await(gate);
    });

    const remove = Effect.fnUntraced(function* remove({
      id,
      revision,
    }: Pick<User, "id" | "revision">) {
      const gate = yield* Deferred.make<boolean, "user-not-found">();
      yield* Queue.offer(deletes, {
        id,
        succeed: async () => {
          users = users.filter(
            (user) => user.id !== id || user.revision !== revision
          );
          await run(Deferred.succeed(gate, true));
        },
        fail: async () => {
          await run(Deferred.fail(gate, "user-not-found"));
        },
      });
      yield* Deferred.await(gate);
    });

    const list = Effect.fnUntraced(function* list() {
      if (!holdLists) {
        return users;
      }

      const gate = yield* Deferred.make<readonly User[]>();
      yield* Queue.offer(lists, {
        succeed: async (snapshot) => {
          await run(Deferred.succeed(gate, snapshot));
        },
      });

      return yield* Deferred.await(gate);
    });

    const page = ({
      cursor,
      pageSize,
    }: {
      readonly cursor: number;
      readonly pageSize: number;
    }) =>
      Effect.succeed(
        new UserPage({
          users: users.slice(cursor, cursor + pageSize),
          total: users.length,
          nextCursor:
            cursor + pageSize < users.length ? cursor + pageSize : null,
        })
      );

    const get = ({
      id,
      locale,
    }: {
      readonly id: number;
      readonly locale?: string | undefined;
    }) => {
      const user = users.find((candidate) => candidate.id === id);

      return user === undefined
        ? Effect.fail("user-not-found" as const)
        : Effect.succeed(
            new User({
              id: user.id,
              name: user.name,
              revision: user.revision,
              locale: locale ?? "en",
            })
          );
    };

    const rpcClient: ExampleRpcClient = yield* RpcTest.makeClient(
      exampleRpcGroup
    ).pipe(
      Effect.provide(
        exampleRpcGroup.toLayer({
          "users.create": create,
          "users.delete": remove,
          "users.list": list,
          "users.get": get,
          "users.page": page,
          "diagnostics.stream": () => Stream.empty,
          "diagnostics.fail": () => Effect.die("unused diagnostic"),
          "diagnostics.cancel": () => Effect.void,
          "diagnostics.ping": () => Effect.void,
          "diagnostics.slow": () => Effect.succeed("done"),
          "diagnostics.status": () =>
            Effect.succeed({ started: 0, interrupted: 0 }),
          "diagnostics.operationStatus": () =>
            Effect.succeed({ started: 0, interrupted: 0, completed: 0 }),
          "commands.start":
            commandHandlers?.start ??
            (({ operationId, steps }) =>
              Effect.succeed(
                new CommandStatus({
                  operationId,
                  totalSteps: steps,
                  completedSteps: steps,
                  state: "completed",
                })
              )),
          "commands.status":
            commandHandlers?.status ?? (() => Effect.succeed(null)),
          "commands.reserve": commandHandlers?.reserve ?? (() => Effect.void),
          "commands.cancel": ({ operationId }) =>
            Effect.succeed(
              new CommandStatus({
                operationId,
                totalSteps: 0,
                completedSteps: 0,
                state: "cancelled",
              })
            ),
        })
      ),
      Effect.provideService(
        ExampleAuthorization,
        ExampleAuthorization.of((effect) => effect)
      ),
      Scope.provide(scope)
    );

    const httpHandlers = HttpApiBuilder.group(
      exampleHttpApi,
      "users",
      (group) =>
        group
          .handle("create", ({ payload }) => create(payload))
          .handle("delete", ({ params, query }) =>
            remove({ ...params, ...query })
          )
          .handle("get", ({ params, query }) => get({ ...params, ...query }))
          .handle("list", list)
          .handle("page", ({ query }) => page(query))
    );

    const diagnostics = HttpApiBuilder.group(
      exampleHttpApi,
      "diagnostics",
      (group) =>
        group
          .handle("fail", () => Effect.die("unused diagnostic"))
          .handle("slow", () => Effect.succeed("done"))
          .handle("status", () =>
            Effect.succeed({ started: 0, interrupted: 0 })
          )
          .handle("operationStatus", () =>
            Effect.succeed({ started: 0, interrupted: 0, completed: 0 })
          )
    );

    const httpClient = yield* HttpApiTest.groups(exampleHttpApi, [
      "users",
      "diagnostics",
    ]).pipe(
      Effect.provide(
        Layer.mergeAll(httpHandlers, diagnostics, HttpServer.layerServices)
      ),
      Effect.provideService(
        ExampleHttpAuthorization,
        ExampleHttpAuthorization.of((effect) => effect)
      ),
      Scope.provide(scope)
    );

    const assembled = prepareViteReactApplication({})(lifecycle, {
      rpc: { client: rpcClient, runtime: Effect.runPromiseExit },
      http: { client: httpClient, runtime: Effect.runPromiseExit },
    });

    const dispose = async () => {
      try {
        await assembled.dispose();
      } finally {
        await run(Scope.close(scope, Exit.void));
      }
    };

    return {
      application: { ...assembled, dispose },
      [Symbol.asyncDispose]: dispose,
      nextCreate: async () => await run(Queue.take(creates)),
      nextDelete: async () => await run(Queue.take(deletes)),
      nextList: async () => await run(Queue.take(lists)),
      holdLists: () => {
        holdLists = true;
      },
      seed: (data: readonly User[]) => {
        users = data;
      },
      retire: () => {
        void assembled.dispose();
      },
    };
  }
);
