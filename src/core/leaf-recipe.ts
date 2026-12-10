import { Predicate } from "effect";

import { configureMutation, configureQuery, isCallback } from "./configure";
import type {
  RuntimeMutationBuilder,
  RuntimeOptions,
  RuntimeQueryBuilder,
  RuntimeViewConfiguration,
} from "./configure";
import type { QueryView } from "./inference";
import { inputKind } from "./prepared-input";
import type { RunPromiseExit } from "./types";
import type { RuntimeUtilityNode, UtilityNode } from "./utility-node";

export type GeneratedLeaf = RuntimeUtilityNode & {
  readonly [View in QueryView as `${View}Options`]?: RuntimeQueryBuilder;
} & {
  readonly mutationOptions?: RuntimeMutationBuilder;
};

export type RunnerWrapper = (
  runner: RunPromiseExit<unknown>
) => RunPromiseExit<unknown>;

const queryViews: readonly QueryView[] = [
  "query",
  "infinite",
  "metadata",
  "live",
  "streamed",
];
export const configurationViews = [...queryViews, "mutation"] as const;

export const hasLeafViews = (node: RuntimeUtilityNode) =>
  configurationViews.some((view) => Object.hasOwn(node, `${view}Options`));

export interface QueryBuilderEntry {
  readonly view: QueryView;
  readonly name: `${QueryView}Options`;
  readonly builder: RuntimeQueryBuilder;
}

export const queryBuilders = (leaf: GeneratedLeaf): QueryBuilderEntry[] =>
  queryViews.flatMap((view) => {
    const name = `${view}Options` as const;
    const builder = leaf[name];
    return builder === undefined ? [] : [{ view, name, builder }];
  });

export type RuntimeConfiguration = Partial<
  Record<QueryView | "mutation", RuntimeViewConfiguration>
>;

export interface ConfigurationLayer {
  readonly depth: number;
  readonly options: RuntimeConfiguration;
}

export interface LeafOwner {
  readonly token: symbol;
  readonly wrapRunner: RunnerWrapper;
  readonly wrapExecution: (leaf: GeneratedLeaf) => GeneratedLeaf;
}

export interface LeafRecipe {
  readonly rebuild: (wrapRunner?: RunnerWrapper) => GeneratedLeaf;
  readonly layers: readonly ConfigurationLayer[];
  readonly owner?: LeafOwner | undefined;
}

const recipes = new WeakMap<UtilityNode, LeafRecipe>();

export const readLeafRecipe = (node: UtilityNode): LeafRecipe | undefined =>
  recipes.get(node);

const scopeConfigurations = (
  layers: readonly ConfigurationLayer[]
): readonly RuntimeConfiguration[] => {
  const scopes = new Map<number, RuntimeConfiguration>();
  for (const { depth, options } of layers) {
    const scope = scopes.get(depth) ?? {};
    for (const view of configurationViews) {
      const entry = options[view];
      if (entry === undefined) {
        continue;
      }
      const previous = scope[view];
      scope[view] = {
        policy: { ...previous?.policy, ...entry.policy },
        interceptors: [
          ...(previous?.interceptors ?? []),
          ...(entry.interceptors ?? []),
        ],
        callbacks: entry.callbacks ?? previous?.callbacks,
      };
    }
    scopes.set(depth, scope);
  }
  return [...scopes.values()];
};

const configureLeaf = (
  node: GeneratedLeaf,
  configurations: readonly RuntimeConfiguration[]
): GeneratedLeaf => {
  const configured = { ...node };
  const streamPolicies: Partial<Record<"live" | "streamed", RuntimeOptions>> =
    {};
  for (const { view, name, builder } of queryBuilders(node)) {
    const inherited = configurations.flatMap((entry) =>
      entry[view] === undefined ? [] : [entry[view]]
    );
    if (inherited.length === 0) {
      continue;
    }
    const policy: RuntimeOptions = {};
    for (const entry of inherited) {
      Object.assign(policy, entry.policy);
    }
    configured[name] = configureQuery(builder, view, {
      policy,
      interceptors: inherited.flatMap((entry) => entry.interceptors ?? []),
    });
    if (view === "streamed" || view === "live") {
      streamPolicies[view] = policy;
      const keyName = view === "live" ? "liveKey" : "streamedKey";
      const buildKey = node[keyName];
      if (!isCallback(buildKey)) {
        throw new TypeError("Streamed queries require a key builder");
      }
      const optionsOptional = inputKind(node.key) === "Inputless";
      configured[keyName] = (options?: RuntimeOptions) => {
        if (
          !(optionsOptional && options === undefined) &&
          !Predicate.isObject(options)
        ) {
          throw new TypeError("Query key options must be an object");
        }
        return buildKey({ ...policy, ...options });
      };
    }
  }
  const { queryFilter } = node;
  if (
    (streamPolicies.live !== undefined ||
      streamPolicies.streamed !== undefined) &&
    isCallback(queryFilter)
  ) {
    configured["queryFilter"] = (options?: RuntimeOptions) =>
      queryFilter(options, streamPolicies);
  }
  const mutations = configurations.flatMap((entry) =>
    entry.mutation === undefined ? [] : [entry.mutation]
  );
  let { mutationOptions } = node;
  if (mutationOptions !== undefined && mutations.length > 0) {
    for (const entry of mutations) {
      mutationOptions = configureMutation(mutationOptions, {
        policy: entry.policy,
        callbacks: entry.callbacks,
      });
    }
    const interceptors = mutations.flatMap((entry) => entry.interceptors ?? []);
    if (interceptors.length > 0) {
      mutationOptions = configureMutation(mutationOptions, { interceptors });
    }
    configured.mutationOptions = mutationOptions;
  }
  return configured;
};

export const materializeLeaf = (recipe: LeafRecipe): RuntimeUtilityNode => {
  const { layers, owner } = recipe;
  const base = recipe.rebuild(owner?.wrapRunner);
  const configured =
    layers.length === 0
      ? base
      : configureLeaf(base, scopeConfigurations(layers));
  const derived =
    owner === undefined ? configured : owner.wrapExecution(configured);
  const leaf = derived === base ? base : Object.freeze(derived);
  recipes.set(leaf, recipe);
  return leaf;
};
