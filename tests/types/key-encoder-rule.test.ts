import { expect, it } from "@effect/vitest";
import {
  createHttpApiQueryUtils,
  createRpcQueryUtils,
  type CreateHttpApiQueryUtilsOptions,
  type CreateRpcQueryUtilsOptions,
} from "@ueberbrot/effect-api-query";
import { Effect, Record, Redacted, Schema } from "effect";
import { HttpApi, HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import { Rpc, RpcGroup } from "effect/rpc";

import { makeUnusedRpcClient } from "../fixtures/effect-rpc.ts";
import { makeUnusedHttpClient } from "../fixtures/http-client.ts";

const Secret = Schema.Redacted(Schema.String);

interface Tree {
  readonly name: string;
  readonly children: readonly Tree[];
}

const Tree = Schema.Struct({
  name: Schema.String,
  children: Schema.Array(Schema.suspend((): Schema.Codec<Tree> => Tree)),
});

class Plain extends Schema.Class<Plain>("Plain")({ id: Schema.Int }) {}
class Login extends Schema.Class<Login>("Login")({ password: Secret }) {}

/** Yields a secret that its Schema does not declare, so the key contains only the `id`. */
class Search extends Schema.Class<Search>("Search")({ id: Schema.String }) {
  *[Symbol.iterator]() {
    yield Redacted.make(this.id);
  }
}

/** Computes a secret from its elements, which its Schema does not declare either. */
class Tags extends Set<string> {
  get masked() {
    return Redacted.make([...this].join(" "));
  }
}

const payloads = {
  any: Schema.Any,
  unknown: Schema.Unknown,
  anyField: Schema.Struct({ value: Schema.Any }),
  anyMap: Schema.ReadonlyMap(Schema.String, Schema.Any),
  unknownField: Schema.Struct({ value: Schema.Unknown }),
  tree: Tree,
  plainClass: Plain,
  plainMap: Schema.ReadonlyMap(Schema.String, Plain),
  plainSet: Schema.ReadonlySet(Schema.String),
  plainOption: Schema.Option(Schema.Date),
  iterableClass: Search,
  collectionClass: Schema.instanceOf(Tags),
  secret: Secret,
  secretField: Schema.Struct({ value: Schema.optional(Secret) }),
  secretArray: Schema.Array(Secret),
  secretTuple: Schema.Tuple([Schema.String, Secret]),
  secretClass: Login,
  secretMapKey: Schema.ReadonlyMap(Secret, Schema.String),
  secretMapValue: Schema.ReadonlyMap(Schema.String, Secret),
  secretSet: Schema.ReadonlySet(Login),
  secretHashMap: Schema.HashMap(Schema.String, Secret),
  secretHashSet: Schema.HashSet(Secret),
  secretChunk: Schema.Chunk(Secret),
  secretOption: Schema.Option(Schema.ReadonlySet(Secret)),
};

type Payloads = typeof payloads;

const rpcGroup = <S extends Schema.Top>(payload: S) =>
  RpcGroup.make(Rpc.make("read", { payload }));

const httpApi = <S extends Schema.Top>(payload: S) =>
  HttpApi.make("api").add(
    HttpApiGroup.make("group").add(
      HttpApiEndpoint.post("read", "/read", { payload })
    )
  );

type NeedsEncoder<Options> = Options extends { readonly keyEncoders: object }
  ? true
  : false;

type EncoderPayloads = {
  readonly [Name in keyof Payloads]: readonly [
    rpc: NeedsEncoder<
      CreateRpcQueryUtilsOptions<ReturnType<typeof rpcGroup<Payloads[Name]>>>
    >,
    http: NeedsEncoder<
      CreateHttpApiQueryUtilsOptions<ReturnType<typeof httpApi<Payloads[Name]>>>
    >,
  ];
};

const needsEncoder: EncoderPayloads = {
  any: [false, false],
  unknown: [false, false],
  anyField: [false, false],
  anyMap: [false, false],
  unknownField: [false, false],
  tree: [false, false],
  plainClass: [false, false],
  plainMap: [false, false],
  plainSet: [false, false],
  plainOption: [false, false],
  iterableClass: [false, false],
  collectionClass: [false, false],
  secret: [true, true],
  secretField: [true, true],
  secretArray: [true, true],
  secretTuple: [true, true],
  secretClass: [true, true],
  secretMapKey: [true, true],
  secretMapValue: [true, true],
  secretSet: [true, true],
  secretHashMap: [true, true],
  secretHashSet: [true, true],
  secretChunk: [true, true],
  secretOption: [true, true],
};

const refuses = (build: () => unknown) => {
  try {
    build();
    return false;
  } catch (error) {
    expect(error).toMatchObject({ code: "MissingKeyEncoder" });
    return true;
  }
};

it("asks for a key encoder in the types when the factory does", () => {
  const refused = Record.map(
    payloads,
    (payload: Schema.Codec<unknown, unknown>) => {
      const group = rpcGroup(payload);
      const api = httpApi(payload);

      return [
        refuses(() =>
          createRpcQueryUtils(group, { client: makeUnusedRpcClient(group) })
        ),
        refuses(() =>
          createHttpApiQueryUtils(api, {
            client: Effect.runSync(makeUnusedHttpClient(api)),
          })
        ),
      ];
    }
  );

  expect(refused).toStrictEqual(needsEncoder);
});
