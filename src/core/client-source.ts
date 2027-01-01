import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Latch from "effect/Latch";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import type { LeafOwner } from "./attempt";
import type { RuntimeCallback } from "./configure";
import { linkRunner } from "./linked-abort";
import { resolveRuntime } from "./runtime";
import { maxTimerDelayMs } from "./timer";
import type { DisposeOptions, RunPromiseExit, RuntimeInput } from "./types";

export interface ClientSource<BuildError> {
  readonly bindEffect: <Args extends readonly unknown[], A, E, R>(
    // oxlint-disable-next-line anti-slop/no-unknown-parameters
    prepare: (client: unknown) => (...args: Args) => Effect.Effect<A, E, R>
  ) => (...args: Args) => Effect.Effect<A, E | BuildError, R>;
  readonly bindStream: <Args extends readonly unknown[], A, E, R>(
    // oxlint-disable-next-line anti-slop/no-unknown-parameters
    prepare: (client: unknown) => (...args: Args) => Stream.Stream<A, E, R>
  ) => (...args: Args) => Stream.Stream<A, E | BuildError, R>;
  readonly leafRunners: (wrap?: LeafOwner["wrapRunner"]) => LeafRunners;
  readonly dispose: ((options?: DisposeOptions) => Promise<void>) | undefined;
}

/** Tells whether a client only inherits this method from `Object.prototype`, such as `toString`. */
export const isObjectPrototypeMethod = (
  method: RuntimeCallback,
  name: string
): boolean =>
  method === Object.getOwnPropertyDescriptor(Object.prototype, name)?.value;

export interface LeafRunners {
  readonly query: RunPromiseExit<unknown>;
  readonly call: RunPromiseExit<unknown>;
  /** Runs a mutation from its first interceptor on, so that dispose can wait for it. */
  readonly mutation: <A>(
    attempt: (run: RunPromiseExit<unknown>) => Promise<A>
  ) => Promise<A>;
}

export interface ClientSourceOptions<LayerError> {
  readonly client?: unknown;
  readonly runtime?: RuntimeInput | undefined;
  readonly layer?: Layer.Layer<never, LayerError> | undefined;
}

export interface ClientSetup<Identifier, Service, MakeError> {
  readonly service: Context.Key<Identifier, Service>;
  readonly make: (
    service: Service,
    context: Context.Context<never>
  ) => Effect.Effect<unknown, MakeError, Scope.Scope>;
  readonly missingService: () => Error;
  readonly disposed: () => Error;
  // oxlint-disable-next-line anti-slop/no-unknown-parameters
  readonly checkClient?: (client: unknown) => void;
}

interface BuiltClient {
  readonly client: unknown;
  readonly context: Context.Context<never>;
}

interface Generation<BuildError> {
  readonly runtime: ManagedRuntime.ManagedRuntime<never, BuildError>;
  readonly acquire: Effect.Effect<BuiltClient, BuildError>;
  readonly isBuilt: () => boolean;
}

const resolveRunner = (
  runtime: RuntimeInput | undefined
): RunPromiseExit<unknown> => {
  const runner: RunPromiseExit =
    runtime === undefined ? Effect.runPromiseExit : resolveRuntime(runtime);

  // oxlint-disable-next-line anti-slop/require-safety-comment-for-type-assertion, typescript/no-unsafe-type-assertion, typescript/consistent-type-assertions -- Effect services are type-only; the public overloads require a runtime for every service the client Effects need and R = never when none is supplied.
  return runner as RunPromiseExit<unknown>;
};

const classifyRunners =
  (
    interruptOnDispose: RunPromiseExit<unknown>,
    awaitOnDispose: RunPromiseExit<unknown>,
    mutation: LeafRunners["mutation"]
  ) =>
  (wrap?: LeafOwner["wrapRunner"]): LeafRunners => ({
    query: wrap?.(interruptOnDispose) ?? interruptOnDispose,
    call: wrap?.(awaitOnDispose) ?? awaitOnDispose,
    mutation,
  });

/** Names the tree that holds the running mutation, so that only this tree still accepts its requests after dispose. */
const HoldingTree = Context.Reference<AbortSignal | null>(
  "effect-api-query/HoldingTree",
  { defaultValue: () => null }
);

const readySource = (
  // oxlint-disable-next-line anti-slop/no-unknown-parameters
  client: unknown,
  runtime: RuntimeInput | undefined
): ClientSource<never> => {
  const runner = resolveRunner(runtime);

  return {
    bindEffect: (prepare) => {
      const invoke = prepare(client);

      return (...args) => Effect.suspend(() => invoke(...args));
    },
    bindStream: (prepare) => {
      const invoke = prepare(client);

      return (...args) => Stream.suspend(() => invoke(...args));
    },
    leafRunners: classifyRunners(
      runner,
      runner,
      async (attempt) => await attempt(runner)
    ),
    dispose: undefined,
  };
};

const disposeDeadlineMs = (options: DisposeOptions | undefined) => {
  const timeoutMs = options?.timeoutMs ?? Number.POSITIVE_INFINITY;

  if (timeoutMs === Number.POSITIVE_INFINITY) {
    return timeoutMs;
  }

  if (
    !Predicate.isNumber(timeoutMs) ||
    !(timeoutMs >= 0 && timeoutMs <= maxTimerDelayMs)
  ) {
    throw new TypeError(
      `timeoutMs must be Infinity or a number of milliseconds from 0 to ${maxTimerDelayMs}`
    );
  }

  return timeoutMs;
};

/** How long dispose waits for finalizers when nothing else limits them. */
const finalizerLimitMs = 5000;

const startTimer = (delayMs: number, onEnd: () => void) =>
  delayMs === Number.POSITIVE_INFINITY ? undefined : setTimeout(onEnd, delayMs);

const makeLimit = () => {
  const reached = Latch.makeUnsafe();

  return {
    reach: () => {
      reached.openUnsafe();
    },
    settledOrReached: async (executions: Iterable<Promise<unknown>>) => {
      await Effect.runPromise(
        Effect.raceFirst(
          reached.await,
          Effect.promise(async () => {
            await Promise.allSettled(executions);
          })
        )
      );
    },
  };
};

const track = async <A>(
  executions: Set<Promise<unknown>>,
  execution: Promise<A>
) => {
  executions.add(execution);

  try {
    return await execution;
  } finally {
    executions.delete(execution);
  }
};

const layerSource = <LayerError, Identifier, Service, MakeError>(
  layer: Layer.Layer<never, LayerError>,
  setup: ClientSetup<Identifier, Service, MakeError>
): ClientSource<LayerError | MakeError> => {
  const candidate: unknown = layer;

  if (!Layer.isLayer(candidate)) {
    throw new TypeError("layer must be an Effect Layer");
  }

  const start = (): Generation<LayerError | MakeError> => {
    const runtime = ManagedRuntime.make(layer);
    let built = false;

    const build = runtime.contextEffect.pipe(
      Effect.flatMap((context) => {
        const service = Context.getOption(context, setup.service);

        if (Option.isNone(service)) {
          return Effect.die(setup.missingService());
        }

        return setup.make(service.value, context).pipe(
          Scope.provide(runtime.scope),
          Effect.map((client) => {
            built = true;

            return { client, context };
          })
        );
      })
    );

    let building: Fiber.Fiber<BuiltClient, LayerError | MakeError> | undefined;

    return {
      runtime,
      acquire: Effect.contextWith((context: Context.Context<never>) => {
        building ??= Effect.runForkWith(context)(
          build.pipe(
            Effect.tapCause(() => Effect.promise(async () => retire(runtime)))
          )
        );

        return Fiber.join(building);
      }),
      isBuilt: () => built,
    };
  };

  let refusesHeld = false;
  let disposal: Promise<void> | undefined;
  let current: Generation<LayerError | MakeError> | undefined;
  const retiring = new Set<Promise<void>>();
  const draining = new Set<Promise<unknown>>();
  const stopping = new Set<Promise<unknown>>();
  const held = new Set<Promise<unknown>>();
  const closing = new AbortController();
  const forcing = new AbortController();
  const heldLimit = makeLimit();
  const stoppingLimit = makeLimit();
  const drainingLimit = makeLimit();

  const retire = async (
    failed: Generation<LayerError | MakeError>["runtime"]
  ) => {
    current = undefined;
    await track(retiring, failed.dispose());
  };

  const closeAll = async () => {
    const isBuilt = current?.isBuilt() ?? false;

    if (isBuilt) {
      await Promise.all([
        heldLimit.settledOrReached(held),
        stoppingLimit.settledOrReached(stopping),
      ]);
    }

    refusesHeld = true;

    if (isBuilt) {
      await drainingLimit.settledOrReached(draining);
    }

    const releases = [...retiring];

    if (current !== undefined) {
      releases.push(current.runtime.dispose());
    }

    try {
      await Promise.all(releases);
    } catch (error) {
      await Promise.allSettled(releases);
      throw error;
    }
  };

  const run = resolveRunner(undefined);

  const trackedRunner = (
    interrupt: AbortSignal,
    executions: Set<Promise<unknown>>
  ): RunPromiseExit<unknown> => {
    const runner = linkRunner(run, interrupt);

    // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- The erased runner accepts every client Effect; the public overloads type its services.
    return async (effect, options) =>
      // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- The erased runner accepts every client Effect; the public overloads type its services.
      await track(executions, runner(effect, options));
  };

  const interruptOnDispose = trackedRunner(closing.signal, stopping);
  const awaitOnDispose = trackedRunner(forcing.signal, draining);

  const mutation: LeafRunners["mutation"] = async (attempt) => {
    if (disposal !== undefined) {
      return await attempt(awaitOnDispose);
    }

    const settled = Latch.makeUnsafe();
    void track(held, Effect.runPromise(settled.await));

    try {
      // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- The erased runner accepts every client Effect; the public overloads type its services.
      return await attempt(async (effect, options) => {
        try {
          return await awaitOnDispose(
            // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- The erased runner accepts every client Effect; the public overloads type its services.
            Effect.provideService(effect, HoldingTree, closing.signal),
            options
          );
        } finally {
          settled.openUnsafe();
        }
      });
    } finally {
      settled.openUnsafe();
    }
  };

  const acquire = HoldingTree.pipe(
    Effect.flatMap((tree) => {
      if (tree === closing.signal ? refusesHeld : disposal !== undefined) {
        return Effect.die(setup.disposed());
      }

      current ??= start();

      return current.acquire;
    })
  );

  return {
    bindEffect:
      (prepare) =>
      (...args) =>
        acquire.pipe(
          Effect.flatMap(({ client, context }) =>
            prepare(client)(...args).pipe(Effect.provideContext(context))
          )
        ),
    bindStream:
      (prepare) =>
      (...args) =>
        Stream.unwrap(
          acquire.pipe(
            Effect.map(({ client, context }) =>
              prepare(client)(...args).pipe(Stream.provideContext(context))
            )
          )
        ),
    leafRunners: classifyRunners(interruptOnDispose, awaitOnDispose, mutation),
    dispose: async (options) => {
      const deadlineMs = disposeDeadlineMs(options);

      if (disposal === undefined) {
        disposal = Promise.resolve().then(closeAll);
        closing.abort();
      }

      const timers = [
        startTimer(
          options?.timeoutMs === undefined ? finalizerLimitMs : deadlineMs,
          stoppingLimit.reach
        ),
        startTimer(deadlineMs, () => {
          refusesHeld = true;
          forcing.abort();
          heldLimit.reach();
          timers.push(startTimer(finalizerLimitMs, drainingLimit.reach));
        }),
      ];

      try {
        await disposal;
      } finally {
        for (const timer of timers) {
          clearTimeout(timer);
        }
      }
    },
  };
};

export const makeClientSource = <LayerError, Identifier, Service, MakeError>(
  options: ClientSourceOptions<LayerError>,
  setup: ClientSetup<Identifier, Service, MakeError>
): ClientSource<LayerError | MakeError> => {
  if (options.layer === undefined) {
    setup.checkClient?.(options.client);

    return readySource(options.client, options.runtime);
  }

  if (options.client !== undefined || options.runtime !== undefined) {
    throw new TypeError(
      "Pass either a layer or a ready client with its runtime, not both"
    );
  }

  return layerSource(options.layer, setup);
};

export const provideLayerContext = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  context: Context.Context<never>
): Effect.Effect<A, E> =>
  Effect.provideContext(
    effect,
    // oxlint-disable-next-line anti-slop/require-safety-comment-for-type-assertion, typescript/no-unsafe-type-assertion, typescript/consistent-type-assertions -- The public overloads prove that the Layer provides every service the client needs.
    context as Context.Context<R>
  );
