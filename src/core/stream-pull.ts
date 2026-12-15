import * as Effect from "effect/Effect";
import * as Pull from "effect/Pull";
import * as Scope from "effect/Scope";

export const closeScopeOnPullEnd = <A, E, Done, R>(
  scope: Scope.Closeable,
  pull: Pull.Pull<A, E, Done, R>
) =>
  Effect.onError(pull, (cause) =>
    Scope.close(scope, Pull.doneExitFromCause(cause))
  );
