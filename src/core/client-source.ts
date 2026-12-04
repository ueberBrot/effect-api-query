import {
  Cause,
  Context,
  Effect,
  Layer,
  ManagedRuntime,
  Option,
  Scope,
  Stream,
} from "effect";

import { resolveRuntime } from "./runtime";
import type { RunPromiseExit, RuntimeInput } from "./types";

export interface ClientSource<BuildError> {
  readonly bindEffect: <Args extends readonly unknown[], A, E, R>(
    // oxlint-disable-next-line anti-slop/no-unknown-parameters
    prepare: (client: unknown) => (...args: Args) => Effect.Effect<A, E, R>
  ) => (...args: Args) => Effect.Effect<A, E | BuildError, R>;
  readonly bindStream: <Args extends readonly unknown[], A, E, R>(
    // oxlint-disable-next-line anti-slop/no-unknown-parameters
    prepare: (client: unknown) => (...args: Args) => Stream.Stream<A, E, R>
  ) => (...args: Args) => Stream.Stream<A, E | BuildError, R>;
  readonly runner: RunPromiseExit<unknown>;
  readonly dispose: (() => Promise<void>) | undefined;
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
}

const resolveRunner = (
  runtime: RuntimeInput | undefined
): RunPromiseExit<unknown> => {
  const runner: RunPromiseExit =
    runtime === undefined ? Effect.runPromiseExit : resolveRuntime(runtime);
  // oxlint-disable-next-line anti-slop/require-safety-comment-for-type-assertion, typescript/no-unsafe-type-assertion, typescript/consistent-type-assertions -- Effect services are type-only; the public overloads require a runtime for every service the client Effects need and R = never when none is supplied.
  return runner as RunPromiseExit<unknown>;
};

const readySource = (
  // oxlint-disable-next-line anti-slop/no-unknown-parameters
  client: unknown,
  runtime: RuntimeInput | undefined
): ClientSource<never> => ({
  bindEffect: (prepare) => {
    const invoke = prepare(client);
    return (...args) => Effect.suspend(() => invoke(...args));
  },
  bindStream: (prepare) => {
    const invoke = prepare(client);
    return (...args) => Stream.suspend(() => invoke(...args));
  },
  runner: resolveRunner(runtime),
  dispose: undefined,
});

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
      )
    );
    return { runtime, acquire: Effect.runSync(Effect.cached(build)) };
  };
  let disposed = false;
  let disposal: Promise<void> | undefined;
  let current = start();
  const retiring = new Set<Promise<void>>();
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
    await Promise.all([current.runtime.dispose(), ...retiring]);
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
    runner: resolveRunner(undefined),
    dispose: async () => {
      disposed = true;
      disposal ??= closeAll();
      await disposal;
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
