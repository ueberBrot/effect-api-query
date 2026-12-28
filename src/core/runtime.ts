import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Predicate from "effect/Predicate";

import type { BufferedOperation, ExecutableOperation } from "./operation";
import type { RunPromiseExit, RuntimeInput } from "./types";

export const resolveRuntime = <R>(
  runtime: RuntimeInput<R>
): RunPromiseExit<R> => {
  if (Predicate.isFunction(runtime)) {
    return runtime;
  }

  if (
    Predicate.hasProperty(runtime, "runPromiseExit") &&
    Predicate.isFunction(runtime.runPromiseExit)
  ) {
    return async (effect, options) => runtime.runPromiseExit(effect, options);
  }

  throw new TypeError(
    "runtime must be a runPromiseExit function or an object with a runPromiseExit method"
  );
};

export const executeBuffered = async <Operation extends string>(
  description: ExecutableOperation<Operation>,
  operation: Operation,
  input: Parameters<BufferedOperation["invoke"]>[0],
  runPromiseExit: RunPromiseExit<unknown>,
  requestOptions?: Parameters<BufferedOperation["invoke"]>[1],
  signal?: AbortSignal
) => {
  const exit = await runPromiseExit(
    signal?.aborted === true
      ? Effect.interrupt
      : // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context
        description.invoke(input, requestOptions),
    signal === undefined ? undefined : { signal }
  );

  if (Exit.isFailure(exit)) {
    throw description.errors.execution(operation, exit.cause);
  }

  return operation !== "call" &&
    operation !== "mutation" &&
    exit.value === undefined
    ? null
    : exit.value;
};
