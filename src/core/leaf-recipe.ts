import type { LeafOwner, LeafSettings } from "./attempt";
import type { RuntimeViewConfiguration } from "./configure";
import type { QueryView } from "./inference";
import { isUtilityNode } from "./utility-node";
import type { RuntimeUtilityNode, UtilityNode } from "./utility-node";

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

const hasLeafViews = (node: RuntimeUtilityNode) =>
  configurationViews.some((view) => Object.hasOwn(node, `${view}Options`));

export type RuntimeConfiguration = Partial<
  Record<ConfigurationView, RuntimeViewConfiguration>
>;

export interface ConfigurationLayer {
  readonly height: number;
  readonly options: RuntimeConfiguration;
}

export interface LeafRecipe {
  readonly build: (settings: LeafSettings) => RuntimeUtilityNode;
  /** Broadest scope first. */
  readonly layers: readonly ConfigurationLayer[];
  readonly owner?: LeafOwner | undefined;
}

const recipes = new WeakMap<object, LeafRecipe>();

const mergeView = (
  previous: RuntimeViewConfiguration | undefined,
  entry: RuntimeViewConfiguration
): RuntimeViewConfiguration => ({
  policy: { ...previous?.policy, ...entry.policy },
  interceptors: [
    ...(previous?.interceptors ?? []),
    ...(entry.interceptors ?? []),
  ],
  callbacks: entry.callbacks ?? previous?.callbacks,
  invalidates: entry.invalidates ?? previous?.invalidates,
});

const materializeLeaf = (recipe: LeafRecipe): RuntimeUtilityNode => {
  const queries: Partial<Record<QueryView, RuntimeViewConfiguration>> = {};
  const mutations = new Map<number, RuntimeViewConfiguration>();

  for (const { height, options } of recipe.layers) {
    for (const view of queryViews) {
      const entry = options[view];

      if (entry !== undefined) {
        queries[view] = mergeView(queries[view], entry);
      }
    }

    if (options.mutation !== undefined) {
      mutations.set(height, mergeView(mutations.get(height), options.mutation));
    }
  }

  const leaf = Object.freeze(
    recipe.build({
      queries,
      mutations: [...mutations.values()],
      owner: recipe.owner,
    })
  );

  recipes.set(leaf, recipe);

  return leaf;
};

export const defineLeaf = (recipe: LeafRecipe): PropertyDescriptor => {
  let leaf: RuntimeUtilityNode | undefined;
  const get = () => (leaf ??= materializeLeaf(recipe));

  recipes.set(get, recipe);

  return { enumerable: true, get };
};

export type LeafEdit = (
  recipe: LeafRecipe,
  path: readonly string[]
) => LeafRecipe;

const mapNode = (
  node: RuntimeUtilityNode,
  edit: LeafEdit,
  path: readonly string[]
): RuntimeUtilityNode => {
  const recipe = recipes.get(node);

  if (recipe !== undefined) {
    const next = edit(recipe, path);

    return next === recipe ? node : materializeLeaf(next);
  }

  if (hasLeafViews(node)) {
    throw new TypeError("Expected a generated utility leaf");
  }

  const descriptors = Object.getOwnPropertyDescriptors(node);
  let changed = false;

  // oxlint-disable-next-line typescript/unbound-method
  for (const [name, { get, value }] of Object.entries(descriptors)) {
    const slot = get && recipes.get(get);

    if (slot !== undefined) {
      const next = edit(slot, [...path, name]);

      if (next !== slot) {
        descriptors[name] = defineLeaf(next);
        changed = true;
      }
    } else if (isUtilityNode(value)) {
      const next = mapNode(value, edit, [...path, name]);

      if (next !== value) {
        descriptors[name] = { value: next, enumerable: true };
        changed = true;
      }
    }
  }

  return changed
    ? Object.freeze(Object.defineProperties({ key: node.key }, descriptors))
    : node;
};

/** Edits the recipe of every leaf at or below a node, and builds no leaf of a branch. */
export const mapLeaves = (
  node: UtilityNode,
  edit: LeafEdit
): RuntimeUtilityNode => {
  if (!isUtilityNode(node)) {
    throw new TypeError("Expected a generated utility tree, branch, or leaf");
  }

  return mapNode(node, edit, []);
};
