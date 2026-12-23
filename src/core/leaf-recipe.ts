import { configureMutation, configureQuery } from "./configure";
import type {
  RuntimeMutationBuilder,
  RuntimeOptions,
  RuntimeQueryBuilder,
  RuntimeViewConfiguration,
} from "./configure";
import type { QueryView } from "./inference";
import { configureInvalidation } from "./mutation-invalidation";
import type { RuntimeInvalidation } from "./mutation-invalidation";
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

export type ConfigurationView = QueryView | "mutation";

export const configurationViews: readonly ConfigurationView[] = [
  ...queryViews,
  "mutation",
];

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
  Record<ConfigurationView, RuntimeViewConfiguration>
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

export type StreamDefaults = Partial<
  Record<"live" | "streamed", RuntimeOptions | undefined>
>;

export interface LeafRecipe {
  readonly rebuild: (
    wrapRunner?: RunnerWrapper,
    streamDefaults?: StreamDefaults
  ) => GeneratedLeaf;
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
        invalidates: entry.invalidates ?? previous?.invalidates,
      };
    }

    scopes.set(depth, scope);
  }

  return [...scopes.values()];
};

const configurationsForView = (
  configurations: readonly RuntimeConfiguration[],
  view: ConfigurationView
) =>
  configurations.flatMap((entry) =>
    entry[view] === undefined ? [] : [entry[view]]
  );

const inheritedPolicy = (
  configurations: readonly RuntimeConfiguration[],
  view: QueryView
) => {
  const inherited = configurationsForView(configurations, view);
  const policy: RuntimeOptions = {};

  for (const entry of inherited) {
    Object.assign(policy, entry.policy);
  }

  return inherited.length === 0
    ? undefined
    : {
        policy,
        interceptors: inherited.flatMap((entry) => entry.interceptors ?? []),
      };
};

const streamDefaultsOf = (
  configurations: readonly RuntimeConfiguration[]
): StreamDefaults | undefined => {
  const live = inheritedPolicy(configurations, "live")?.policy;
  const streamed = inheritedPolicy(configurations, "streamed")?.policy;

  return live === undefined && streamed === undefined
    ? undefined
    : { live, streamed };
};

const configureLeaf = (
  node: GeneratedLeaf,
  configurations: readonly RuntimeConfiguration[]
): GeneratedLeaf => {
  const configured = { ...node };

  for (const { view, name, builder } of queryBuilders(node)) {
    const inherited = inheritedPolicy(configurations, view);

    if (inherited !== undefined) {
      configured[name] = configureQuery(builder, view, inherited);
    }
  }

  const mutations = configurationsForView(configurations, "mutation");

  let { mutationOptions } = node;

  if (mutationOptions !== undefined && mutations.length > 0) {
    let invalidates: RuntimeInvalidation | undefined;

    for (const entry of mutations) {
      invalidates = entry.invalidates ?? invalidates;
      mutationOptions = configureMutation(mutationOptions, {
        policy: entry.policy,
        callbacks: entry.callbacks,
      });
    }

    const interceptors = mutations.flatMap((entry) => entry.interceptors ?? []);

    if (interceptors.length > 0) {
      mutationOptions = configureMutation(mutationOptions, { interceptors });
    }

    if (invalidates !== undefined) {
      mutationOptions = configureInvalidation(mutationOptions, invalidates);
    }

    configured.mutationOptions = mutationOptions;
  }

  return configured;
};

export const materializeLeaf = (recipe: LeafRecipe): RuntimeUtilityNode => {
  const { layers, owner } = recipe;
  const configurations = scopeConfigurations(layers);

  const base = recipe.rebuild(
    owner?.wrapRunner,
    streamDefaultsOf(configurations)
  );

  const configured =
    layers.length === 0 ? base : configureLeaf(base, configurations);

  const derived =
    owner === undefined ? configured : owner.wrapExecution(configured);

  const leaf = derived === base ? base : Object.freeze(derived);
  recipes.set(leaf, recipe);

  return leaf;
};
