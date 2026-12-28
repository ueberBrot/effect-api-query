import * as Effect from "effect/Effect";
import type * as Exit from "effect/Exit";
import * as Stream from "effect/Stream";

import { QueryClientService } from "./query-effects";
import type { QueryOwner } from "./query-owner";
import type { RuntimeInput } from "./types";

export interface QueryEventsOptions<
  A,
  E,
  R,
  HandlerError = never,
  HandlerServices = never,
> {
  readonly onEvent: (
    event: A
  ) => Effect.Effect<void, HandlerError, HandlerServices>;
  /** Runs before consuming; this is not a transport connection acknowledgement. */
  readonly onStart?: Effect.Effect<void, HandlerError, HandlerServices>;
  /** Runs after stream cleanup, including failure or interruption. */
  readonly onExit?: (
    exit: Exit.Exit<void, E | HandlerError>
  ) => Effect.Effect<void, never, R | HandlerServices>;
}

/**
 * Runs sequential event handlers against the originating owner's native cache.
 * Compose recoverStream before calling; the application owns cursor and domain policy.
 * The runtime must honor AbortSignal and await local Effect finalizers.
 * Retirement interrupts the entire consumption (including recovery hooks) and drains it.
 * Returns the complete Exit; owner admission and runner rejections remain Promise failures.
 */
export const runQueryEvents = async <A, E, R, HE, HR>(
  owner: Pick<QueryOwner<unknown>, "queryClient" | "wrapRunner">,
  source: Stream.Stream<A, E, R>,
  options: QueryEventsOptions<A, E, R, HE, HR>,
  runtime: RuntimeInput<Exclude<R | HR, QueryClientService>>
): Promise<Exit.Exit<void, E | HE>> =>
  owner.wrapRunner(runtime, { interruptOnRetire: true })(
    (options.onStart ?? Effect.void).pipe(
      Effect.andThen(Stream.runForEach(source, options.onEvent)),
      Effect.onExit((exit) => options.onExit?.(exit) ?? Effect.void),
      Effect.provideService(QueryClientService, owner.queryClient)
    )
  );
