import type { QueryKey } from "@tanstack/query-core";

export interface KeyedNode {
  readonly key: () => QueryKey;
}

export const isLazyLeafProperty = (target: KeyedNode, key: string) => {
  const descriptor = Object.getOwnPropertyDescriptor(target, key);

  return (
    descriptor?.enumerable === true &&
    descriptor.configurable === false &&
    descriptor.get !== undefined
  );
};
