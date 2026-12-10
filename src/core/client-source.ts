import {
  Cause,
  Context,
  Deferred,
  Effect,
  Exit,
  Layer,
  ManagedRuntime,
  Option,
  Predicate,
  Scope,
  Stream,
} from "effect";

import type { RunnerWrapper } from "./leaf-recipe";
import { resolveRuntime } from "./runtime";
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
  readonly untilDisposed: <A, E, R>(
    stream: Stream.Stream<A, E, R>
  ) => Stream.Stream<A, E, R>;
  readonly leafRunners: (wrap?: RunnerWrapper) => LeafRunners;
  readonly dispose: ((options?: DisposeOptions) => Promise<void>) | undefined;
}

export interface LeafRunners {
  readonly query: RunPromiseExit<unknown>;
  readonly call: RunPromiseExit<unknown>;
  readonly mutation: RunPromiseExit<unknown>;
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
    awaitOnDispose: RunPromiseExit<unknown>
  ) =>
  (wrap?: RunnerWrapper): LeafRunners => ({
    query: wrap?.(interruptOnDispose) ?? interruptOnDispose,
    call: wrap?.(awaitOnDispose) ?? awaitOnDispose,
    mutation: awaitOnDispose,
  });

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
    untilDisposed: (stream) => stream,
    leafRunners: classifyRunners(runner, runner),
    dispose: undefined,
  };
};

const perBuild = <Invoker>(
  // oxlint-disable-next-line anti-slop/no-unknown-parameters
  prepare: (client: unknown) => Invoker
) => {
  const invokers = new WeakMap<BuiltClient, Invoker>();
  return (built: BuiltClient): Invoker => {
    const cached = invokers.get(built);
    if (cached !== undefined) {
      return cached;
    }
    const invoker = prepare(built.client);
    invokers.set(built, invoker);
    return invoker;
  };
};

const linkSignals = (
  controller: AbortController,
  signals: readonly (AbortSignal | undefined)[]
) => {
  const abort = () => {
    controller.abort();
  };
  for (const signal of signals) {
    if (signal?.aborted === true) {
      abort();
    }
    signal?.addEventListener("abort", abort, { once: true });
  }
  return () => {
    for (const signal of signals) {
      signal?.removeEventListener("abort", abort);
    }
  };
};

const maxTimerDelayMs = 2_147_483_647;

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
      Effect.flatMap((context) =>
        Option.match(Context.getOption(context, setup.service), {
          onNone: () => Effect.die(setup.missingService()),
          onSome: (service) =>
            setup.make(service, context).pipe(
              Scope.provide(runtime.scope),
              Effect.map((client): BuiltClient => ({ client, context }))
            ),
        })
      ),
      Effect.tap(() =>
        Effect.sync(() => {
          built = true;
        })
      )
    );
    return {
      runtime,
      acquire: Effect.runSync(Effect.cached(build)),
      isBuilt: () => built,
    };
  };
  let disposed = false;
  let disposal: Promise<void> | undefined;
  let current = start();
  const retiring = new Set<Promise<void>>();
  const draining = new Set<Promise<unknown>>();
  const closing = new AbortController();
  const forcing = new AbortController();
  const streamsClosed = Deferred.makeUnsafe<never>();
  const retire = async (failed: Generation<LayerError | MakeError>) => {
    if (!disposed && current === failed) {
      current = start();
    }
    const retirement = failed.runtime.dispose();
    retiring.add(retirement);
    try {
      await retirement;
    } finally {
      retiring.delete(retirement);
    }
  };
  const closeAll = async () => {
    closing.abort();
    Deferred.doneUnsafe(streamsClosed, Exit.interrupt());
    if (current.isBuilt()) {
      await Promise.allSettled(draining);
    }
    await Promise.all([current.runtime.dispose(), ...retiring]);
  };
  const run = resolveRunner(undefined);
  const runLinked = (
    onDispose: "interrupt" | "await"
  ): RunPromiseExit<unknown> => {
    const control = onDispose === "interrupt" ? closing.signal : forcing.signal;
    // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- The erased runner accepts every client Effect; the public overloads type its services.
    return async (effect, options) => {
      const controller = new AbortController();
      const unlink = linkSignals(controller, [control, options?.signal]);
      // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- The erased runner accepts every client Effect; the public overloads type its services.
      const execution = run(effect, { signal: controller.signal });
      if (onDispose === "await") {
        draining.add(execution);
      }
      try {
        return await execution;
      } finally {
        draining.delete(execution);
        unlink();
      }
    };
  };
  const acquire = Effect.suspend(() => {
    if (disposed) {
      return Effect.die(setup.disposed());
    }
    const generation = current;
    return generation.acquire.pipe(
      Effect.tapCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.void
          : Effect.promise(async () => retire(generation))
      )
    );
  });
  return {
    bindEffect: (prepare) => {
      const invokerFor = perBuild(prepare);
      return (...args) =>
        acquire.pipe(
          Effect.flatMap((built) =>
            invokerFor(built)(...args).pipe(
              Effect.provideContext(built.context)
            )
          )
        );
    },
    bindStream: (prepare) => {
      const invokerFor = perBuild(prepare);
      return (...args) =>
        Stream.unwrap(
          acquire.pipe(
            Effect.map((built) =>
              invokerFor(built)(...args).pipe(
                Stream.provideContext(built.context)
              )
            )
          )
        );
    },
    untilDisposed: (stream) =>
      stream.pipe(Stream.interruptWhen(Deferred.await(streamsClosed))),
    leafRunners: classifyRunners(runLinked("interrupt"), runLinked("await")),
    dispose: async (options) => {
      const deadlineMs = disposeDeadlineMs(options);
      disposed = true;
      disposal ??= closeAll();
      const deadline =
        deadlineMs === Number.POSITIVE_INFINITY
          ? undefined
          : setTimeout(() => {
              forcing.abort();
            }, deadlineMs);
      try {
        await disposal;
      } finally {
        clearTimeout(deadline);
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
