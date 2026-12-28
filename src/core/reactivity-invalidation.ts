import type {
  InvalidateOptions,
  InvalidateQueryFilters,
} from "@tanstack/query-core";
import * as Arr from "effect/Array";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as Latch from "effect/Latch";
import * as Predicate from "effect/Predicate";
import type * as Reactivity from "effect/reactivity/Reactivity";
import * as Record from "effect/Record";
import type * as Scope from "effect/Scope";

import { queryEffects } from "./query-effects";
import type { QueryClientService } from "./query-effects";

/** Maps Effect Reactivity keys to explicit TanStack Query filters. */
export interface ReactivityInvalidationBinding {
  readonly keys: Reactivity.KeysInput;
  readonly filter: InvalidateQueryFilters | readonly InvalidateQueryFilters[];
  readonly options?: InvalidateOptions;
}

/** Controls invalidations for a scoped Reactivity binding. */
export interface ReactivityInvalidationOptions {
  /** Default options for bindings that supply no options of their own. */
  readonly invalidateOptions?: InvalidateOptions;
  /** Use a query owner's guard to stop new invalidations at retirement. */
  readonly isActive?: () => boolean;
  /** Receives the original QueryClient failure. */
  readonly onError?: (error: unknown) => void;
}

const definedKeys = (
  keys:
    | readonly unknown[]
    | Record.ReadonlyRecord<string, readonly unknown[] | undefined>
) =>
  Arr.isArray<typeof keys>(keys)
    ? keys
    : Function.pipe(keys, Record.filter(Predicate.isNotUndefined));

const reportFailure = (
  onError: ((error: unknown) => void | PromiseLike<void>) | undefined,
  error: unknown
): Effect.Effect<void> =>
  onError === undefined
    ? Effect.void
    : Effect.tryPromise(async () => {
        await onError(error);
      }).pipe(Effect.ignore);

/**
 * Loads Effect Reactivity and subscribes the current QueryClient until the Scope closes.
 * Run the returned flush Effect to wait for queued invalidations and native refetches.
 */
export const bindReactivityInvalidation: (
  bindings: readonly ReactivityInvalidationBinding[],
  options?: ReactivityInvalidationOptions
) => Effect.Effect<
  { readonly flush: Effect.Effect<void> },
  never,
  Scope.Scope | Reactivity.Reactivity | QueryClientService
> =
  /* @__PURE__ */
  Effect.fnUntraced(function* bindReactivityInvalidation(
    bindings: readonly ReactivityInvalidationBinding[],
    options?: ReactivityInvalidationOptions
  ) {
    const { Reactivity: tag } = yield* Effect.promise(
      async () => await import("effect/reactivity/Reactivity")
    );

    const reactivity = yield* tag;

    const ready = yield* Latch.make();
    const idle = yield* Latch.make(true);
    const pending = new Set<ReactivityInvalidationBinding>();
    const unregister: (() => void)[] = [];
    let inFlight = 0;
    let closed = false;

    const isActive = () => !closed && options?.isActive?.() !== false;

    const onError: ((error: unknown) => void | PromiseLike<void>) | undefined =
      options?.onError;

    const invalidateFilter = (
      filter: InvalidateQueryFilters,
      invalidateOptions: InvalidateOptions | undefined
    ): Effect.Effect<void, never, QueryClientService> =>
      Effect.try(isActive).pipe(
        Effect.flatMap((active) =>
          active
            ? queryEffects.invalidate(filter, invalidateOptions)
            : Effect.void
        ),
        Effect.catch(({ cause }) => reportFailure(onError, cause))
      );

    const runPass = (
      batch: readonly ReactivityInvalidationBinding[]
    ): Effect.Effect<void, never, QueryClientService> =>
      // oxlint-disable-next-line unicorn/no-array-for-each
      Effect.forEach(
        batch,
        (binding) =>
          Effect.suspend(() => {
            const invalidateOptions =
              binding.options ?? options?.invalidateOptions;

            // oxlint-disable-next-line unicorn/no-array-for-each
            return Effect.forEach(
              Arr.ensure<InvalidateQueryFilters>(binding.filter),
              (filter) => invalidateFilter(filter, invalidateOptions),
              { concurrency: "unbounded", discard: true }
            );
          }).pipe(
            Effect.catchCause((cause) =>
              reportFailure(onError, Cause.squash(cause))
            )
          ),
        { concurrency: "unbounded", discard: true }
      );

    const isIdle = () => pending.size === 0 && inFlight === 0;

    const signalIdle = () => {
      if (isIdle()) {
        idle.openUnsafe();
      }
    };

    const dispatch = Effect.suspend(() => {
      ready.closeUnsafe();

      const batch = [...pending];
      pending.clear();
      inFlight += 1;

      return runPass(batch).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            inFlight -= 1;
            signalIdle();
          })
        ),
        Effect.forkDetach({ startImmediately: true }),
        Effect.asVoid
      );
    }).pipe(Effect.uninterruptible);

    yield* ready.await.pipe(
      Effect.andThen(dispatch),
      Effect.forever({ disableYield: true }),
      Effect.forkScoped({ startImmediately: true })
    );

    const enqueue = (binding: ReactivityInvalidationBinding): void => {
      if (!isActive()) {
        return;
      }

      if (pending.size === 0) {
        queueMicrotask(() => {
          ready.openUnsafe();
        });
      }

      pending.add(binding);
      idle.closeUnsafe();
    };

    const close = Effect.sync(() => {
      closed = true;
      pending.clear();

      for (const release of unregister) {
        release();
      }

      signalIdle();
    });

    yield* Effect.acquireRelease(
      Effect.sync(() => {
        for (const binding of bindings) {
          unregister.push(
            reactivity.registerUnsafe(definedKeys(binding.keys), () => {
              enqueue(binding);
            })
          );
        }
      }).pipe(Effect.onError(() => close)),
      () => close
    );

    const flush: Effect.Effect<void> = Effect.suspend(() =>
      isIdle() ? Effect.void : idle.await.pipe(Effect.andThen(flush))
    );

    return { flush };
  });
