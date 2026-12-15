import {
  exampleRpcGroup,
  ExampleAuthorization,
} from "@effect-api-query/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";

import { requireDemoWriter } from "./caller.ts";
import { ExampleDomain } from "./domain.ts";

const diagnosticStream = Stream.concat(
  Stream.make("Connection opened"),
  Stream.make("Permissions loaded", "Workspace synchronized", "Ready").pipe(
    Stream.schedule(Schedule.spaced("350 millis"))
  )
);

const handlersLayer = exampleRpcGroup.toLayer(
  Effect.gen(function* () {
    const { users, diagnostics, commands } = yield* ExampleDomain;

    return exampleRpcGroup.of({
      "commands.start": commands.start,
      "commands.reserve": commands.reserve,
      "commands.status": commands.status,
      "commands.cancel": commands.cancel,
      "diagnostics.cancel": Effect.fn("ExampleRpc.diagnostics.cancel")(
        ({ operationId }: { readonly operationId: string }) =>
          diagnostics.cancel(operationId)
      ),
      "diagnostics.fail": Effect.fn("ExampleRpc.diagnostics.fail")(
        () => diagnostics.fail
      ),
      "diagnostics.operationStatus": Effect.fn(
        "ExampleRpc.diagnostics.operationStatus"
      )(({ operationId }: { readonly operationId: string }) =>
        diagnostics.operationStatus(operationId)
      ),
      "diagnostics.slow": diagnostics.slow,
      "diagnostics.ping": () => Effect.void,
      "diagnostics.status": Effect.fn("ExampleRpc.diagnostics.status")(
        () => diagnostics.status
      ),
      "diagnostics.stream": () => diagnosticStream,
      "users.create": users.create,
      "users.delete": users.delete,
      "users.get": users.get,
      "users.list": users.list,
      "users.page": users.page,
    });
  })
);

const authorizationLayer = Layer.succeed(
  ExampleAuthorization,
  ExampleAuthorization.of((effect) => Effect.andThen(requireDemoWriter, effect))
);

export const exampleRpcHandlersLayer = Layer.mergeAll(
  handlersLayer,
  authorizationLayer
);
