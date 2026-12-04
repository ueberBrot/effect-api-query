import { Context, Effect, Option } from "effect";
import type { Layer } from "effect";
import { RpcClient } from "effect/rpc";
import type { RpcClientError, RpcGroup } from "effect/rpc";

import type { CheckedConfiguration } from "../core/configure-utils";
import type { RuntimeKeyEncoder } from "../core/operation";
import { ownClient } from "../core/owned-client";
import type { ClientSource } from "../core/owned-client";
import type {
  KeyPrefix,
  OptionalKeyPrefix,
  OwnedUtils,
  RuntimeInput,
} from "../core/types";
import { createUtilityTree } from "../core/utility-tree";
import { EffectRpcQueryConfigError } from "./errors";
import { extractRpcs, isRpcGroup, rpcTreeErrors } from "./operation";
import type {
  CreateRpcQueryUtilsClientOptions,
  CreateRpcQueryUtilsLayerOptions,
  CreateRpcQueryUtilsOptions,
  RpcLayerClientOptions,
  ExtractRpcClientError,
  ReadyRpcClient,
  RpcQueryUtils,
  RpcsOf,
} from "./types";

/**
 * Derives a frozen TanStack Query utility tree with lazy-memoized leaves from an Effect RPC group.
 *
 * Dotted RPC tags become nested properties with unary or streaming utility leaves.
 * Pass a `layer` to let the tree build its client on first use and release it with `dispose`.
 * Pass a ready tag-keyed `RpcClient` or `RpcClient.Flat` client to keep its Scope and lifecycle.
 *
 * @throws {@link EffectRpcQueryConfigError} if the client, prefix, paths, or encoders are invalid.
 */
export function createRpcQueryUtils<
  const Group extends RpcGroup.Any,
  LayerError = never,
>(
  group: Group,
  options: CreateRpcQueryUtilsLayerOptions<Group, readonly [], LayerError>
): OwnedUtils<
  RpcQueryUtils<Group, readonly [], RpcClientError.RpcClientError | LayerError>
>;
export function createRpcQueryUtils<
  const Group extends RpcGroup.Any,
  const Prefix extends KeyPrefix,
  LayerError = never,
>(
  group: Group,
  options: CreateRpcQueryUtilsLayerOptions<Group, Prefix, LayerError>
): OwnedUtils<
  RpcQueryUtils<Group, Prefix, RpcClientError.RpcClientError | LayerError>
>;
export function createRpcQueryUtils<
  const Group extends RpcGroup.Any,
  const Prefix extends KeyPrefix,
  ClientError = never,
>(
  group: Group,
  options: CreateRpcQueryUtilsOptions<Group, Prefix, ClientError>
): RpcQueryUtils<Group, Prefix, ClientError>;
export function createRpcQueryUtils<
  const Group extends RpcGroup.Any,
  // oxlint-disable-next-line typescript/no-generated-empty-object-type -- Generic RPC groups can have no tags.
  Client extends ReadyRpcClient<RpcsOf<Group>, unknown>,
>(
  group: Group,
  options: CreateRpcQueryUtilsClientOptions<Group, readonly [], Client>
): RpcQueryUtils<Group, readonly [], ExtractRpcClientError<Group, Client>>;
export function createRpcQueryUtils<
  const Group extends RpcGroup.Any,
  const Prefix extends KeyPrefix,
  Client extends ReadyRpcClient<RpcsOf<Group>, unknown>,
>(
  group: Group,
  options: CreateRpcQueryUtilsClientOptions<Group, Prefix, Client>
): RpcQueryUtils<Group, Prefix, ExtractRpcClientError<Group, Client>>;
export function createRpcQueryUtils(
  group: RpcGroup.Any,
  options: {
    readonly client?: object | undefined;
    readonly layer?: Layer.Layer<never, unknown> | undefined;
    readonly clientOptions?: RpcLayerClientOptions | undefined;
    readonly keyPrefix?: OptionalKeyPrefix | undefined;
    readonly keyEncoders?:
      | Readonly<Record<string, RuntimeKeyEncoder | undefined>>
      | undefined;
    readonly runtime?: RuntimeInput | undefined;
  }
): object {
  if (options.layer === undefined) {
    return buildRpcTree(group, options, {
      source: { _tag: "Ready", client: options.client },
      // oxlint-disable-next-line anti-slop/require-safety-comment-for-type-assertion, typescript/no-unsafe-type-assertion, typescript/consistent-type-assertions -- The public overloads require a runtime for every service the client Effects need.
      runtime: options.runtime as RuntimeInput<unknown> | undefined,
      dispose: undefined,
    });
  }
  if (options.client !== undefined || options.runtime !== undefined) {
    throw new TypeError(
      "Pass either a layer or a ready client with its runtime, not both"
    );
  }
  if (!isRpcGroup(group)) {
    throw new TypeError("Expected an Effect RPC group with a request map");
  }
  const { clientOptions } = options;
  const owned = ownClient(
    // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context
    options.layer,
    (context) =>
      Option.match(Context.getOption(context, RpcClient.Protocol), {
        onNone: () =>
          Effect.die(
            new EffectRpcQueryConfigError(
              "InvalidRpcClient",
              "The layer must provide RpcClient.Protocol"
            )
          ),
        onSome: (protocol) =>
          RpcClient.make(group, { ...clientOptions, flatten: true }).pipe(
            Effect.provideContext(context),
            Effect.provideService(RpcClient.Protocol, protocol)
          ),
      }),
    () =>
      new EffectRpcQueryConfigError(
        "UtilsDisposed",
        "The RPC utility tree was disposed"
      )
  );
  return buildRpcTree(group, options, {
    // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context
    source: { _tag: "Owned", acquire: owned.acquire },
    runtime: undefined,
    dispose: owned.dispose,
  });
}

const buildRpcTree = (
  group: RpcGroup.Any,
  options: {
    readonly keyPrefix?: OptionalKeyPrefix | undefined;
    readonly keyEncoders?:
      | Readonly<Record<string, RuntimeKeyEncoder | undefined>>
      | undefined;
  },
  execution: {
    readonly source: ClientSource;
    readonly runtime: RuntimeInput<unknown> | undefined;
    readonly dispose: (() => Promise<void>) | undefined;
  }
): object => {
  const rpcs = extractRpcs(group, execution.source);
  const keyEncoders = new Map<string, RuntimeKeyEncoder>();
  for (const [tag, encoder] of Object.entries(options.keyEncoders ?? {})) {
    if (encoder !== undefined) {
      keyEncoders.set(tag, encoder);
    }
  }
  return createUtilityTree(rpcs, {
    prefixOptions: options,
    keyNamespace: ["rpc"],
    keyEncoders,
    runtime: execution.runtime,
    errors: rpcTreeErrors,
    dispose: execution.dispose,
  });
};

interface DefineRpcPolicy<ClientError> {
  <const Group extends RpcGroup.Any, const Configuration extends object>(
    group: Group,
    configuration: CheckedConfiguration<
      RpcQueryUtils<Group, readonly [], ClientError>,
      Configuration
    >
  ): Configuration;
  <
    const Group extends RpcGroup.Any,
    const Prefix extends KeyPrefix,
    const Configuration extends object,
  >(
    group: Group,
    configuration: CheckedConfiguration<
      RpcQueryUtils<Group, Prefix, ClientError>,
      Configuration
    >,
    options: { readonly keyPrefix: Prefix }
  ): Configuration;
}

const rpcPolicy =
  <ClientError>(): DefineRpcPolicy<ClientError> =>
  <const Configuration extends object>(
    _group: RpcGroup.Any,
    configuration: Configuration
  ) =>
    configuration;

/** Checks a reusable policy map against an RPC group without acquiring a client. */
export const defineRpcPolicy =
  /* @__PURE__ */
  (() =>
    Object.assign(rpcPolicy<RpcClientError.RpcClientError>(), {
      withClientError: rpcPolicy,
    }))();
