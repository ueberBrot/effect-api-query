import type {
  MutationObserverOptions,
  MutationFunctionContext,
  QueryFunctionContext,
  QueryKey,
  QueryObserverOptions,
} from "@tanstack/query-core";
import * as EffectArray from "effect/Array";
import * as Order from "effect/Order";
import * as Predicate from "effect/Predicate";

import type { RuntimeOptions, RuntimeViewConfiguration } from "./configure";
import type {
  InferInput,
  InferMutationData,
  MutationLeaf,
  QueryView,
  SupportedQueryView,
} from "./inference";
import type { MutationInterceptor, QueryInterceptor } from "./interceptor";
import {
  configurationViews,
  hasLeafViews,
  materializeLeaf,
  readLeafRecipe,
} from "./leaf-recipe";
import type {
  ConfigurationLayer,
  ConfigurationView,
  RuntimeConfiguration,
} from "./leaf-recipe";
import { snapshotInvalidation } from "./mutation-invalidation";
import type { MutationInvalidation } from "./mutation-invalidation";
import type {
  LocalQueryOption,
  MutationPolicy,
  MutationPolicyOptions,
  QueryPolicy,
} from "./policy";
import { isStreamPolicyOption } from "./streamed-query";
import type {
  OwnedMutationOption,
  ParentPrefixes,
  StreamedPolicyOptions,
  LivePolicyOptions,
  ExactKeys,
  KeysOfUnion,
  UnaryQueryBuilder,
  UnaryQueryBuilderDescriptor,
  UnionProperty,
  utilityPaths,
} from "./types";
import {
  isUtilityNode,
  mapUtilityChildren,
  readUtilityChild,
} from "./utility-node";
import type { RuntimeUtilityNode, UtilityNode } from "./utility-node";

export type StreamViewPolicy<View extends "streamed" | "live"> =
  View extends "streamed" ? Partial<StreamedPolicyOptions> : LivePolicyOptions;

export type StreamKeyPolicy<Leaf, View extends "streamed" | "live"> =
  Leaf extends Record<`${View}Key`, (...args: infer Args) => unknown>
    ? Required<Args> extends readonly [infer Options]
      ? Partial<Omit<NonNullable<Options>, "input">>
      : StreamViewPolicy<View>
    : StreamViewPolicy<View>;

export type QueryConfiguration<
  Leaf,
  View extends SupportedQueryView<Leaf>,
> = QueryPolicy<Leaf, View> &
  (View extends "streamed" | "live" ? StreamKeyPolicy<Leaf, View> : unknown) & {
    readonly interceptors?: readonly QueryInterceptor<Leaf, View>[];
  };

export type MutationConfiguration<Leaf> = MutationPolicy<Leaf> &
  MutationPolicyOptions & {
    readonly interceptors?: readonly MutationInterceptor<Leaf>[];
    /** Queries to invalidate after each success. The mutation does not wait for the refetches. */
    readonly invalidates?: MutationInvalidation<
      InferMutationData<Leaf>,
      InferInput<Leaf>
    >;
  };

export type SharedQueryInterceptor<View extends QueryView> = <Data>(execution: {
  readonly context: QueryFunctionContext<
    QueryKey,
    View extends "infinite" ? unknown : never
  >;
  readonly next: () => Promise<Data>;
}) => Promise<Data>;

export type SharedMutationInterceptor = <Data>(execution: {
  readonly input: unknown;
  readonly context: MutationFunctionContext | undefined;
  readonly next: () => Promise<Data>;
}) => Promise<Data>;

export type SharedQueryConfiguration<View extends QueryView> = Omit<
  QueryObserverOptions<unknown, unknown>,
  LocalQueryOption
> &
  (View extends "streamed" | "live" ? StreamViewPolicy<View> : unknown) & {
    readonly interceptors?: readonly SharedQueryInterceptor<View>[];
  };

export type SharedMutationConfiguration = Omit<
  MutationObserverOptions<unknown, unknown, unknown>,
  OwnedMutationOption | "onMutate"
> &
  MutationPolicyOptions & {
    readonly interceptors?: readonly SharedMutationInterceptor[];
    /** Queries to invalidate after each success. The mutation does not wait for the refetches. */
    readonly invalidates?: MutationInvalidation<unknown, unknown>;
  };

export type InheritedMethods = {
  readonly [
    Key in
      | "toString"
      | "toLocaleString"
      | "valueOf"
      | "hasOwnProperty"
      | "isPrototypeOf"
      | "propertyIsEnumerable"
  ]: (...args: never[]) => unknown;
};

export type IsLeaf<Node> = Node extends
  | { readonly queryOptions: unknown }
  | { readonly streamedOptions: unknown }
  | { readonly mutationOptions: unknown }
  ? true
  : false;

export type NodePaths<Node> = Node extends {
  readonly [utilityPaths]?: infer Paths extends string;
}
  ? Paths
  : never;

export type LookupPath<Node, Path extends string> = Path extends keyof Node
  ? Node[Path]
  : LookupDescendant<Node, Path>;

export type LookupDescendant<
  Node,
  Path extends string,
  Prefix extends string = "",
> = Path extends `${infer Head}.${infer Tail}`
  ? `${Prefix}${Head}` extends keyof Node
    ? LookupPath<Node[`${Prefix}${Head}`], Tail> extends infer Child
      ? [Child] extends [never]
        ? LookupDescendant<Node, Tail, `${Prefix}${Head}.`>
        : Child
      : never
    : LookupDescendant<Node, Tail, `${Prefix}${Head}.`>
  : never;

export type NodeViews<Node> =
  IsLeaf<Node> extends true
    ? {
        readonly [View in QueryView]?: View extends SupportedQueryView<Node>
          ? QueryConfiguration<Node, Extract<View, SupportedQueryView<Node>>>
          : never;
      } & {
        readonly mutation?: Node extends MutationLeaf
          ? MutationConfiguration<Node>
          : never;
      }
    : {
        readonly [View in QueryView]?: SharedQueryConfiguration<View>;
      } & {
        readonly mutation?: SharedMutationConfiguration;
      };

export type PathConfigurations<Node> = [NodePaths<Node>] extends [never]
  ? never
  : {
      readonly [Path in NodePaths<Node>]?:
        | NodeViews<LookupPath<Node, Path>>
        | (Path extends keyof InheritedMethods
            ? InheritedMethods[Path]
            : never);
    };

/** Typed defaults and ordered interceptors for a generated tree, branch, or leaf. */
export type UtilsConfiguration<Node> = NodeViews<Node> & {
  readonly paths?: IsLeaf<Node> extends true ? never : PathConfigurations<Node>;
};

export type ExactViews<Node, Actual> = {
  readonly [View in KeysOfUnion<Actual> & keyof NodeViews<Node>]?: ExactKeys<
    NonNullable<UnionProperty<Actual, View>>,
    keyof NonNullable<NodeViews<Node>[View]>
  >;
};

export type ExactPathViews<Node, Path, Actual> =
  Path extends keyof InheritedMethods
    ? [Exclude<Actual, InheritedMethods[Path]>] extends [never]
      ? never
      : | ExactPathConfiguration<Node, Exclude<Actual, InheritedMethods[Path]>>
        | Extract<Actual, InheritedMethods[Path]>
    : ExactPathConfiguration<Node, Actual>;

export type ExactPathConfiguration<Node, Actual> = ExactKeys<
  Actual,
  keyof NodeViews<Node>
> &
  ExactViews<Node, Actual>;

export type ExactPaths<Node, Paths> = ExactKeys<Paths, NodePaths<Node>> & {
  readonly [Path in KeysOfUnion<Paths> & NodePaths<Node>]?: ExactPathViews<
    LookupPath<Node, Path>,
    Path,
    NonNullable<UnionProperty<Paths, Path>>
  >;
};

export type ExactConfiguration<Node, Actual> = ExactViews<Node, Actual> &
  ExactKeys<
    Actual,
    keyof NodeViews<Node> | (IsLeaf<Node> extends true ? never : "paths")
  > & {
    readonly paths?: "paths" extends KeysOfUnion<Actual>
      ? ExactPaths<Node, NonNullable<UnionProperty<Actual, "paths">>>
      : unknown;
  };

export type HasRetention<Configuration> = [Configuration] extends [never]
  ? false
  : [Configuration] extends [
        {
          readonly streamed: {
            readonly maxChunks: StreamedPolicyOptions["maxChunks"];
          };
        },
      ]
    ? true
    : false;

export type ConfigPaths<Configuration> = [Configuration] extends [
  {
    readonly paths: infer Paths;
  },
]
  ? Paths
  : object;

export type WithDefaultRetention<Builder> =
  UnaryQueryBuilderDescriptor<Builder> extends infer Descriptor
    ? Descriptor extends {
        readonly input: infer Input;
        readonly data: infer Data;
        readonly error: infer Error;
        readonly key: infer Key extends QueryKey;
        readonly skippedKey: infer SkippedKey extends QueryKey;
        readonly adapterOptions: (options: infer AdapterOptions) => void;
        readonly inputless: infer Inputless extends boolean;
      }
      ? UnaryQueryBuilder<
          Input,
          Data,
          Error,
          Key,
          SkippedKey,
          Omit<AdapterOptions, "maxChunks"> & {
            readonly maxChunks?: StreamedPolicyOptions["maxChunks"];
          },
          Inputless
        >
      : Builder
    : Builder;

export type WithDefaultKeyRetention<KeyBuilder> = KeyBuilder extends (
  options: infer Options
) => infer Key
  ? "input" extends keyof NonNullable<Options>
    ? (
        options: Omit<NonNullable<Options>, "maxChunks"> & {
          readonly maxChunks?: StreamedPolicyOptions["maxChunks"];
        }
      ) => Key
    : (
        options?: Omit<NonNullable<Options>, "maxChunks"> & {
          readonly maxChunks?: StreamedPolicyOptions["maxChunks"];
        }
      ) => Key
  : KeyBuilder;

export type FilterWithDefaultRetention<Options> = Options extends {
  readonly view: "streamed";
  readonly maxChunks: infer Retention;
}
  ? Omit<Options, "maxChunks"> & { readonly maxChunks?: Retention }
  : Options;

export type WithDefaultFilterRetention<Filter> = Filter extends (
  options?: infer Options
) => infer Result
  ? (options?: FilterWithDefaultRetention<Options>) => Result
  : Filter;

export type JoinPath<
  Prefix extends string,
  Key extends string,
> = Prefix extends "" ? Key : `${Prefix}.${Key}`;

export type RetentionPathKeys<Paths> = {
  [Path in keyof Paths & string]-?: HasRetention<Paths[Path]> extends true
    ? Path
    : never;
}[keyof Paths & string];

export type ActiveRetentionPaths<Paths> =
  RetentionPathKeys<Paths> extends infer Matching extends string
    ? Matching | ParentPrefixes<Matching>
    : never;

export type ApplyRetentionTree<
  Node,
  Paths,
  Inherited extends boolean,
  Prefix extends string = "",
  ActivePaths extends string = ActiveRetentionPaths<Paths>,
> = {
  readonly [Key in keyof Node]: Key extends string
    ? Key extends "streamedOptions"
      ? Inherited extends true
        ? WithDefaultRetention<Node[Key]>
        : Node[Key]
      : Key extends "streamedKey"
        ? Inherited extends true
          ? WithDefaultKeyRetention<Node[Key]>
          : Node[Key]
        : Key extends "queryFilter"
          ? Inherited extends true
            ? WithDefaultFilterRetention<Node[Key]>
            : Node[Key]
          : Inherited extends true
            ? Node[Key] extends
                | { readonly queryOptions: unknown }
                | { readonly mutationOptions: unknown }
              ? Node[Key]
              : Node[Key] extends UtilityNode
                ? ApplyRetentionTree<
                    Node[Key],
                    Paths,
                    true,
                    JoinPath<Prefix, Key>,
                    ActivePaths
                  >
                : Node[Key]
            : JoinPath<Prefix, Key> extends ActivePaths
              ? Node[Key] extends UtilityNode
                ? ApplyRetentionTree<
                    Node[Key],
                    Paths,
                    JoinPath<Prefix, Key> extends keyof Paths
                      ? HasRetention<Paths[JoinPath<Prefix, Key>]>
                      : false,
                    JoinPath<Prefix, Key>,
                    ActivePaths
                  >
                : Node[Key]
              : Node[Key]
    : Node[Key];
};

/** Preserves leaf builders and makes configured stream retention optional at call sites. */
export type ConfiguredUtils<Node, Configuration> =
  HasRetention<Configuration> extends true
    ? ApplyRetentionTree<Node, ConfigPaths<Configuration>, true, "", never>
    : ConfigPaths<Configuration> extends infer Paths
      ? ActiveRetentionPaths<Paths> extends infer Active extends string
        ? [Active] extends [never]
          ? Node
          : ApplyRetentionTree<Node, Paths, false, "", Active>
        : Node
      : Node;

export type RuntimePolicyMap = Partial<
  Record<ConfigurationView, RuntimeOptions>
> & {
  readonly paths?: Readonly<Record<string, RuntimePolicyMap | undefined>>;
};

const configureLeafNode = (
  node: RuntimeUtilityNode,
  configurations: readonly ConfigurationLayer[]
): RuntimeUtilityNode => {
  const recipe = readLeafRecipe(node);

  if (recipe === undefined) {
    throw new TypeError("Expected a generated utility leaf");
  }

  return materializeLeaf({
    ...recipe,
    layers: EffectArray.sortWith(
      [...recipe.layers, ...configurations],
      (layer) => layer.depth,
      Order.Number
    ),
  });
};

const snapshotPolicy = (
  view: ConfigurationView,
  policy: RuntimeOptions
): RuntimeOptions => {
  const snapshot = { ...policy };
  const { sseOptions } = snapshot;

  if (
    (view === "live" || view === "streamed") &&
    Predicate.isObject(sseOptions)
  ) {
    const { maxEventSize, dispatchEmptyNamedEvents } = sseOptions;
    snapshot["sseOptions"] = Object.freeze({
      maxEventSize,
      dispatchEmptyNamedEvents,
    });
  }

  return Object.freeze(snapshot);
};

const queryOptions = new Set<string>([
  "_defaulted",
  "_optimisticResults",
  "_type",
  "behavior",
  "enabled",
  "gcTime",
  "meta",
  "networkMode",
  "notifyOnChangeProps",
  "persister",
  "refetchInterval",
  "refetchIntervalInBackground",
  "refetchOnMount",
  "refetchOnReconnect",
  "refetchOnWindowFocus",
  "retry",
  "retryDelay",
  "retryOnMount",
  "staleTime",
  "structuralSharing",
  "suspense",
  "throwOnError",
] satisfies readonly (keyof Omit<QueryObserverOptions, LocalQueryOption>)[]);

const mutationOptions = new Set<string>([
  "_defaulted",
  "gcTime",
  "meta",
  "networkMode",
  "onError",
  "onSettled",
  "onSuccess",
  "retry",
  "retryDelay",
  "scope",
  "throwOnError",
] satisfies readonly (keyof Omit<
  MutationObserverOptions,
  OwnedMutationOption | "onMutate"
>)[]);

const validateViewOption = (view: ConfigurationView, name: string) => {
  const valid =
    name === "interceptors" ||
    (view === "mutation"
      ? name === "callbacks" ||
        name === "invalidates" ||
        mutationOptions.has(name)
      : queryOptions.has(name) ||
        ((view === "streamed" || view === "live") &&
          isStreamPolicyOption(view, name)));

  if (!valid) {
    throw new TypeError(`Unknown ${view} configuration option: ${name}`);
  }
};

const snapshotView = (
  view: ConfigurationView,
  entry: RuntimeOptions
): RuntimeViewConfiguration | undefined => {
  if (!Predicate.isObject(entry) || Array.isArray(entry)) {
    throw new TypeError(`${view} configuration must be an object`);
  }

  for (const name of Object.keys(entry)) {
    validateViewOption(view, name);
  }

  const { interceptors, callbacks, invalidates, ...policy } = entry;

  if (
    interceptors !== undefined &&
    (!Array.isArray(interceptors) || !interceptors.every(Predicate.isFunction))
  ) {
    throw new TypeError(`${view} interceptors must be functions`);
  }

  if (
    callbacks !== undefined &&
    callbacks !== "replace" &&
    callbacks !== "compose"
  ) {
    throw new TypeError('Mutation callbacks must use "replace" or "compose"');
  }

  const hasPolicy = Object.keys(policy).length > 0;
  const hasInterceptors = interceptors !== undefined && interceptors.length > 0;

  if (
    !hasPolicy &&
    !hasInterceptors &&
    callbacks === undefined &&
    invalidates === undefined
  ) {
    return undefined;
  }

  return Object.freeze({
    policy: hasPolicy ? snapshotPolicy(view, policy) : undefined,
    interceptors: hasInterceptors
      ? Object.freeze([...interceptors])
      : undefined,
    callbacks,
    invalidates:
      invalidates === undefined ? undefined : snapshotInvalidation(invalidates),
  });
};

const snapshotConfiguration = (
  configuration: RuntimePolicyMap,
  allowPaths: boolean
): RuntimeConfiguration | undefined => {
  if (!Predicate.isObject(configuration) || Array.isArray(configuration)) {
    throw new TypeError("Utility configuration must be an object");
  }

  for (const name of Object.keys(configuration)) {
    if (
      !(allowPaths && name === "paths") &&
      !configurationViews.some((view) => view === name)
    ) {
      throw new TypeError(`Unknown utility configuration option: ${name}`);
    }
  }

  let snapshot: RuntimeConfiguration | undefined;

  for (const view of configurationViews) {
    if (!Object.hasOwn(configuration, view)) {
      continue;
    }

    const entry = configuration[view];
    const policy = entry === undefined ? undefined : snapshotView(view, entry);

    if (policy !== undefined) {
      snapshot ??= {};
      snapshot[view] = policy;
    }
  }

  return snapshot === undefined ? undefined : Object.freeze(snapshot);
};

interface ConfigurationPlan {
  options?: RuntimeConfiguration | undefined;
  readonly children: Map<string, ConfigurationPlan>;
}

const resolvePath = (
  node: RuntimeUtilityNode,
  path: string
): readonly (readonly string[])[] => {
  const matches: string[][] = [];

  if (readUtilityChild(node, path) !== undefined) {
    matches.push([path]);
  }

  for (
    let dot = path.indexOf(".");
    dot !== -1;
    dot = path.indexOf(".", dot + 1)
  ) {
    const child = readUtilityChild(node, path.slice(0, dot));

    if (child?.kind === "branch") {
      for (const tail of resolvePath(child.node, path.slice(dot + 1))) {
        matches.push([path.slice(0, dot), ...tail]);
      }
    }
  }

  return matches;
};

const planConfiguration = (
  node: RuntimeUtilityNode,
  configuration: RuntimePolicyMap
): ConfigurationPlan => {
  const plan: ConfigurationPlan = {
    options: snapshotConfiguration(configuration, !hasLeafViews(node)),
    children: new Map(),
  };

  const { paths } = configuration;

  if (paths === undefined) {
    return plan;
  }

  if (!Predicate.isObject(paths) || Array.isArray(paths)) {
    throw new TypeError("Utility paths must be an object");
  }

  for (const [path, settings] of Object.entries(paths)) {
    const [segments, ambiguous] = resolvePath(node, path);

    if (segments === undefined || ambiguous !== undefined) {
      throw new TypeError(
        `${ambiguous === undefined ? "Unknown" : "Ambiguous"} utility path: ${path}`
      );
    }

    const snapshot =
      settings === undefined
        ? undefined
        : snapshotConfiguration(settings, false);

    if (snapshot === undefined) {
      continue;
    }

    let target = plan;

    for (const segment of segments) {
      let child = target.children.get(segment);

      if (child === undefined) {
        child = { children: new Map() };
        target.children.set(segment, child);
      }

      target = child;
    }

    target.options = snapshot;
  }

  return plan;
};

const configureNode = (
  node: RuntimeUtilityNode,
  inherited: readonly ConfigurationLayer[],
  plan: ConfigurationPlan | undefined
): RuntimeUtilityNode => {
  const configurations =
    plan?.options === undefined
      ? inherited
      : [...inherited, { depth: node.key().length, options: plan.options }];

  const names =
    configurations.length === 0
      ? [...(plan?.children.keys() ?? [])]
      : Object.keys(node);

  if (names.length === 0) {
    return node;
  }

  if (hasLeafViews(node)) {
    return configureLeafNode(node, configurations);
  }

  return (
    mapUtilityChildren(
      node,
      (child, name) =>
        configureNode(child, configurations, plan?.children.get(name)),
      (slot, name) => {
        const childOptions = plan?.children.get(name)?.options;

        const leafConfigurations =
          childOptions === undefined
            ? configurations
            : [
                ...configurations,
                { depth: node.key().length + 2, options: childOptions },
              ];

        return leafConfigurations.length === 0
          ? slot
          : {
              materialize: () =>
                configureLeafNode(slot.materialize(), leafConfigurations),
              ownerToken: slot.ownerToken,
            };
      },
      names
    ) ?? node
  );
};

/** Applies root, branch, and leaf configuration while preserving generated cache identity. */
export function configureUtils<
  Node extends UtilityNode,
  const Configuration extends object,
>(
  tree: Node,
  configuration: CheckedConfiguration<Node, Configuration>
): ConfiguredUtils<Node, Configuration>;
export function configureUtils(
  tree: UtilityNode,
  configuration: RuntimePolicyMap
): RuntimeUtilityNode {
  if (!isUtilityNode(tree)) {
    throw new TypeError("Expected a generated utility tree, branch, or leaf");
  }

  return configureNode(tree, [], planConfiguration(tree, configuration));
}

export type CheckedConfiguration<Node, Configuration> = Configuration &
  NoInfer<UtilsConfiguration<Node>> &
  NoInfer<ExactConfiguration<Node, Configuration>>;
