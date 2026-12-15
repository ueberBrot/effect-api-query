import { startExampleRpcServer } from "@effect-api-query/server";
import type {
  RunningExampleRpcServer,
  StartExampleRpcServerOptions,
} from "@effect-api-query/server";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as Effect from "effect/Effect";
import * as Logger from "effect/Logger";

const serverOptions = {
  allowedOrigins: (process.env["EXAMPLE_ALLOWED_ORIGINS"] ?? "")
    .split(",")
    .map((origin) => origin.trim())
    .filter((origin) => origin !== ""),
  port: 3001,
  writeToken: process.env["EXAMPLE_WRITE_TOKEN"],
} satisfies StartExampleRpcServerOptions;

const developmentLogger = Logger.layer([
  Logger.consolePretty(),
  Logger.tracerLogger,
]);

const program = Effect.scoped(
  Effect.gen(function* () {
    const server: RunningExampleRpcServer =
      yield* startExampleRpcServer(serverOptions);

    yield* Effect.logInfo(`Example RPC server ready at ${server.rpcUrl}`);

    return yield* Effect.never;
  })
);

NodeRuntime.runMain(
  program.pipe(Effect.provide(developmentLogger), Effect.orDie)
);
