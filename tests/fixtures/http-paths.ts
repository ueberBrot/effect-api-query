import * as Effect from "effect/Effect";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";

import { createHttpApiQueryUtils } from "#effect-api-query";

import { makeUnusedHttpClient } from "./http-client";

const topLevel = HttpApiGroup.make("top", { topLevel: true }).add(
  HttpApiEndpoint.get("users", "/top")
);

const nested = HttpApiGroup.make("users").add(
  HttpApiEndpoint.get("read", "/users")
);

const another = HttpApiGroup.make("another", { topLevel: true }).add(
  HttpApiEndpoint.get("users", "/another")
);

const declarations = {
  parent: [topLevel, nested],
  descendant: [nested, topLevel],
  duplicate: [topLevel, another],
} as const;

export const collisions = [
  { order: "parent", group: "users", endpoint: "read", path: ["users"] },
  {
    order: "descendant",
    group: "top",
    endpoint: "users",
    path: ["users", "read"],
  },
  { order: "duplicate", group: "another", endpoint: "users", path: ["users"] },
] as const;

export type Collision = (typeof collisions)[number];

export const collisionFixture = ({ order }: Collision) => {
  const api = HttpApi.make("collision").add(...declarations[order]);

  const options = {
    client: Effect.runSync(makeUnusedHttpClient(api)),
    keyPrefix: ["test"],
  } as const;

  return {
    options,
    build: () => createHttpApiQueryUtils(api, options),
  };
};
