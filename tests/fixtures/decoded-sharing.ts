import { QueryClient } from "@tanstack/query-core";
import * as Effect from "effect/Effect";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";

import { createRpcQueryUtils } from "#effect-api-query";

import { Weight } from "../types/docs-structural-sharing";
import { makeUnusedRpcClient, makeRpcTestClient } from "./effect-rpc";

const group = RpcGroup.make(Rpc.make("read", { success: Schema.Unknown }));

export type SharedResponse = readonly number[] | { readonly id: number } | Date;

export const makeRead = Effect.fnUntraced(function* makeRead(
  data: SharedResponse | string | number
) {
  const client = yield* makeRpcTestClient(group, {
    read: () => Effect.succeed(data),
  });

  return createRpcQueryUtils(group, { client }).read;
});

const { read } = createRpcQueryUtils(group, {
  client: makeUnusedRpcClient(group),
});

export const cacheTwice = <Data>(previous: Data, incoming: Data) => {
  const client = new QueryClient();

  try {
    const query = client.getQueryCache().build(client, read.queryOptions());
    query.setData(previous);
    query.setData(incoming);

    return query.state;
  } finally {
    client.clear();
  }
};

export class TaggedList extends Array<number> {
  readonly #tag: string;

  constructor(tag: string) {
    super();
    this.#tag = tag;
    this.push(1);
  }

  override toString() {
    return this.#tag;
  }
}

export const sparseArray = () => {
  const list = [5, 1];
  Reflect.deleteProperty(list, 0);

  return list;
};

export const opaqueChild = new Proxy(
  {},
  {
    ownKeys() {
      throw new Error("Cannot enumerate this record");
    },
  }
);

export const unreadable: PropertyDescriptor = {
  get: () => {
    throw new Error("The getter was read");
  },
};

export const weight = (unit: string) => new Weight({ grams: 5 }).shownIn(unit);

export const cyclicList = () => {
  const list: unknown[] = [];
  list.push(list);

  return list;
};
