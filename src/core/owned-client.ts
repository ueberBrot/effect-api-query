import { Cause, Effect, Layer, ManagedRuntime, Scope } from "effect";
import type { Context } from "effect";

export interface ReadyOwnedClient<Client> {
  readonly client: Client;
  readonly context: Context.Context<never>;
}

export type ClientSource =
  | { readonly _tag: "Ready"; readonly client: unknown }
  | {
      readonly _tag: "Owned";
      readonly acquire: Effect.Effect<ReadyOwnedClient<unknown>, unknown>;
    };

export interface OwnedClient<Client, Error> {
  readonly acquire: Effect.Effect<ReadyOwnedClient<Client>, Error>;
  readonly dispose: () => Promise<void>;
}

interface Generation<Client, Error> {
  readonly runtime: ManagedRuntime.ManagedRuntime<never, Error>;
  readonly acquire: Effect.Effect<ReadyOwnedClient<Client>, Error>;
}

export const ownClient = <Client, LayerError, MakeError>(
  layer: Layer.Layer<never, LayerError>,
  make: (
    context: Context.Context<never>
  ) => Effect.Effect<Client, MakeError, Scope.Scope>,
  disposedError: () => Error
): OwnedClient<Client, LayerError | MakeError> => {
  const candidate: unknown = layer;
  if (!Layer.isLayer(candidate)) {
    throw new TypeError("layer must be an Effect Layer");
  }
  const start = (): Generation<Client, LayerError | MakeError> => {
    const runtime = ManagedRuntime.make(layer);
    const build = runtime.contextEffect.pipe(
      Effect.flatMap((context) =>
        make(context).pipe(
          Scope.provide(runtime.scope),
          Effect.map((client) => ({ client, context }))
        )
      )
    );
    return { runtime, acquire: Effect.runSync(Effect.cached(build)) };
  };
  let disposed = false;
  let current = start();
  const retire = async (failed: Generation<Client, LayerError | MakeError>) => {
    if (!disposed && current === failed) {
      current = start();
    }
    await failed.runtime.dispose();
  };
  const acquire = Effect.suspend(() => {
    if (disposed) {
      return Effect.die(disposedError());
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
    acquire,
    dispose: async () => {
      disposed = true;
      await current.runtime.dispose();
    },
  };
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
