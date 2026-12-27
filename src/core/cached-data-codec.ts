import * as EffectArray from "effect/Array";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as HttpApiSchema from "effect/http-api/HttpApiSchema";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as SchemaAST from "effect/SchemaAST";
import * as SchemaParser from "effect/SchemaParser";
import * as SchemaTransformation from "effect/SchemaTransformation";

import { HydrationCodecError } from "./hydration";
import type { QueryView } from "./inference";

const copyAst = <AST extends SchemaAST.AST>(
  ast: AST,
  changes: Partial<AST>
): AST => {
  const prototype: unknown = Object.getPrototypeOf(ast);
  const copy = {};
  Object.setPrototypeOf(copy, Predicate.isObject(prototype) ? prototype : null);

  return Object.assign(copy, ast, changes);
};

const childrenOf = (ast: SchemaAST.AST): readonly SchemaAST.AST[] => {
  if (SchemaAST.isDeclaration(ast)) {
    return ast.typeParameters;
  }

  if (SchemaAST.isArrays(ast)) {
    return [...ast.elements, ...ast.rest];
  }

  if (SchemaAST.isObjects(ast)) {
    return [
      ...ast.propertySignatures.map(({ type }) => type),
      ...ast.indexSignatures.flatMap(({ parameter, type }) => [
        parameter,
        type,
      ]),
    ];
  }

  if (SchemaAST.isUnion(ast)) {
    return ast.types;
  }

  return SchemaAST.isSuspend(ast) ? [ast.thunk()] : [];
};

const someNode = (
  ast: SchemaAST.AST,
  matches: (ast: SchemaAST.AST) => boolean,
  next: (ast: SchemaAST.AST) => readonly SchemaAST.AST[],
  seen = new Set<SchemaAST.AST>()
): boolean => {
  if (seen.has(ast)) {
    return false;
  }

  seen.add(ast);

  return (
    matches(ast) ||
    next(ast).some((child) => someNode(child, matches, next, seen))
  );
};

const representationId = ({ annotations }: SchemaAST.AST): string => {
  const representation = annotations?.["representation"];

  return Predicate.hasProperty(representation, "id") &&
    Predicate.isString(representation.id)
    ? representation.id
    : "";
};

const isRedacted = (ast: SchemaAST.AST): boolean =>
  representationId(ast) === "effect/schema/Redacted";

/** Effect links a crypto key to `Unknown` with a transformation that always fails. */
const isUnencodedCryptoKey = (ast: SchemaAST.AST): boolean =>
  representationId(ast).startsWith("effect/crypto/") &&
  (ast.encoding?.some(({ to }) => SchemaAST.isUnknown(to)) ?? true);

const containsRedacted = ({ ast }: Schema.Top): boolean =>
  someNode(ast, isRedacted, (node) => [
    ...childrenOf(node),
    ...(node.encoding ?? []).map(({ to }) => to),
  ]);

const isOpaque = (ast: SchemaAST.AST): boolean =>
  SchemaAST.isAny(ast) ||
  SchemaAST.isUnknown(ast) ||
  SchemaAST.isObjectKeyword(ast) ||
  (SchemaAST.isDeclaration(ast) &&
    !Predicate.isFunction(ast.annotations?.["toCodecJson"]) &&
    !Predicate.isFunction(ast.annotations?.["toCodec"]));

const hasJsonForm = ({ ast }: Schema.Top): boolean =>
  !someNode(
    ast,
    (node) =>
      isUnencodedCryptoKey(node) ||
      (node.encoding === undefined && isOpaque(node)),
    (node) =>
      node.encoding === undefined
        ? childrenOf(node)
        : [EffectArray.lastNonEmpty(node.encoding).to]
  );

const hasEmptyWire = ({ ast }: Schema.Top): boolean => {
  const wire = SchemaAST.toEncoded(ast);

  return SchemaAST.isVoid(wire) || SchemaAST.isNull(wire);
};

/**
 * Describes the decoded value, because that is what the cache holds. An opaque
 * type has no JSON form of its own, so it keeps the encoding of the contract.
 */
const cachedSchema = (success: Schema.Top): Schema.Top => {
  if (HttpApiSchema.isWithHeaders(success)) {
    return Schema.Struct({
      [HttpApiSchema.WithHeadersValueTypeId]: Schema.Literal(
        HttpApiSchema.WithHeadersValueTypeId
      ),
      body: cachedSchema(success.schema),
      headers: cachedSchema(success.headers),
    });
  }

  if (containsRedacted(success)) {
    throw new TypeError("The schema contains a Redacted value");
  }

  const type = Schema.toType(success);

  if (hasJsonForm(type)) {
    return type;
  }

  const { ast } = success;

  if (SchemaAST.isUnion(ast) && ast.encoding === undefined) {
    const types = ast.types.map(
      (member) => cachedSchema(Schema.make<Schema.Top>(member)).ast
    );

    return Schema.make<Schema.Top>(copyAst(ast, { types }));
  }

  if (
    !hasJsonForm(success) ||
    hasEmptyWire(success) ||
    HttpApiSchema.getEncodeToWithHeadersParts(success) !== undefined
  ) {
    throw new TypeError("The schema contains a type without a JSON form");
  }

  return success;
};

const flattenUnion = (ast: SchemaAST.AST): readonly SchemaAST.AST[] =>
  SchemaAST.isUnion(ast) &&
  ast.encoding === undefined &&
  ast.checks === undefined
    ? ast.types.flatMap(flattenUnion)
    : [ast];

interface Discriminator {
  readonly key: PropertyKey;
  readonly literal: SchemaAST.LiteralValue;
}

const isDiscriminators = Schema.is(
  Schema.Array(
    Schema.Struct({
      key: Schema.PropertyKey,
      literal: Schema.Union([
        Schema.String,
        Schema.Finite,
        Schema.Boolean,
        Schema.BigInt,
      ]),
    })
  )
);

/** The literal fields of a member, such as `_tag`. A class lists its own in an annotation. */
const discriminatorsOf = (ast: SchemaAST.AST): readonly Discriminator[] => {
  if (SchemaAST.isDeclaration(ast)) {
    const listed = ast.annotations?.["~sentinels"];

    return isDiscriminators(listed) ? listed : [];
  }

  return SchemaAST.isObjects(ast)
    ? ast.propertySignatures.flatMap(({ name, type }) =>
        SchemaAST.isLiteral(type) && !SchemaAST.isOptional(type)
          ? [{ key: name, literal: type.literal }]
          : []
      )
    : [];
};

interface UnionMember {
  readonly ast: SchemaAST.AST;
  readonly discriminators: readonly Discriminator[];
  readonly decode: ReturnType<
    typeof Schema.decodeUnknownOption<Schema.Codec<unknown>>
  >;
}

/**
 * Prefers a member that knows every key, and a class over a struct with the
 * same keys. A class accepts an instance of its subclass, but encodes only its
 * own fields, so the longest encoding wins. A primitive takes the first member
 * that can encode it.
 */
const selectMember = (
  union: readonly UnionMember[],
  value: Parameters<UnionMember["decode"]>[0]
): UnionMember | undefined => {
  const members = union.filter(({ discriminators }) =>
    discriminators.every(
      ({ key, literal }) =>
        Predicate.hasProperty(value, key) && value[key] === literal
    )
  );

  const [only, ...others] = members;

  if (
    only !== undefined &&
    others.length === 0 &&
    only.discriminators.length > 0
  ) {
    return only;
  }

  const isExact = ({ decode }: UnionMember) =>
    Option.isSome(decode(value, { onExcessProperty: "error" }));

  const encode = ({ ast }: UnionMember) =>
    Schema.encodeUnknownOption(Schema.make<Schema.Codec<unknown>>(ast))(value);

  if (!Predicate.isObjectOrArray(value)) {
    return (
      members.find(
        (member) => isExact(member) && Option.isSome(encode(member))
      ) ?? members.find(isExact)
    );
  }

  const exact = members.filter(isExact);

  if (exact.length === 0) {
    return members.find(({ decode }) => Option.isSome(decode(value)));
  }

  const classes = exact.filter(({ ast }) =>
    SchemaAST.isDeclaration(SchemaAST.toType(ast))
  );

  const rivals = classes.length > 0 ? classes : exact;
  let [selected] = rivals;

  if (rivals.length > 1) {
    let longest = 0;

    for (const rival of rivals) {
      const { length } = Option.match(encode(rival), {
        onNone: () => "",
        onSome: (encoded) => JSON.stringify(encoded),
      });

      if (length > longest) {
        longest = length;
        selected = rival;
      }
    }
  }

  return selected;
};

/** Stores which member accepts the decoded value, exactly if possible. */
const tagMembers = (union: SchemaAST.Union): SchemaAST.AST => {
  const members = union.types.flatMap(flattenUnion);

  const candidates = members.map((member) => ({
    ast: member,
    discriminators: discriminatorsOf(SchemaAST.toType(member)),
    decode: Schema.decodeUnknownOption(
      SchemaAST.isVoid(member)
        ? Schema.Undefined
        : Schema.make<Schema.Codec<unknown>>(SchemaAST.toType(member))
    ),
  }));

  const explainMismatch = SchemaParser.decodeUnknownEffect(
    Schema.make<Schema.Codec<unknown>>(SchemaAST.toType(union))
  );

  const { ast } = Schema.Union(
    members.map((member, index) =>
      Schema.Tuple([
        Schema.Literal(index),
        Schema.make<Schema.Top>(tagUnions(member)),
      ])
    )
  ).pipe(
    Schema.decodeTo(
      Schema.Unknown,
      SchemaTransformation.transformEffect({
        decode: ([, value]: readonly [number, unknown]) =>
          Effect.succeed(value),
        encode: (value) => {
          const selected = selectMember(candidates, value);

          return selected === undefined
            ? explainMismatch(value).pipe(
                Effect.map((member) => [-1, member] as const)
              )
            : Effect.succeed([candidates.indexOf(selected), value] as const);
        },
      })
    )
  );

  const tagged = copyAst(ast, { checks: union.checks });

  return SchemaAST.isOptional(union)
    ? Schema.optionalKey(Schema.make<Schema.Top>(tagged)).ast
    : tagged;
};

/** Effect parses declared keys with the index signature too, where a tag cannot match. */
const undeclaredKeys = (
  parameter: SchemaAST.IndexSignature["parameter"],
  declared: readonly SchemaAST.PropertySignature[]
): SchemaAST.AST => {
  if (
    declared.length === 0 ||
    !(SchemaAST.isString(parameter) || SchemaAST.isTemplateLiteral(parameter))
  ) {
    return parameter;
  }

  const names = new Set<PropertyKey>(declared.map(({ name }) => name));
  const accepts = Schema.is(Schema.make<Schema.Top>(parameter));

  return Schema.String.check(
    Schema.makeFilter((key) => !names.has(key) && accepts(key))
  ).ast;
};

const tagUnions: (ast: SchemaAST.AST) => SchemaAST.AST =
  /* @__PURE__ */
  Function.memoize((ast: SchemaAST.AST): SchemaAST.AST => {
    if (ast.encoding !== undefined) {
      const { to, transformation } = EffectArray.lastNonEmpty(ast.encoding);

      return copyAst(ast, {
        encoding: EffectArray.append(
          ast.encoding.slice(0, -1),
          new SchemaAST.Link(tagUnions(to), transformation)
        ),
      });
    }

    if (SchemaAST.isObjects(ast)) {
      return copyAst(ast, {
        propertySignatures: ast.propertySignatures.map(
          ({ name, type }) =>
            new SchemaAST.PropertySignature(name, tagUnions(type))
        ),
        indexSignatures: ast.indexSignatures.map(
          ({ parameter, type }) =>
            new SchemaAST.IndexSignature(
              undeclaredKeys(parameter, ast.propertySignatures),
              tagUnions(type)
            )
        ),
      });
    }

    if (SchemaAST.isArrays(ast)) {
      return copyAst(ast, {
        elements: ast.elements.map(tagUnions),
        rest: ast.rest.map(tagUnions),
      });
    }

    if (SchemaAST.isSuspend(ast)) {
      return copyAst(ast, { thunk: () => tagUnions(ast.thunk()) });
    }

    return SchemaAST.isUnion(ast) ? tagMembers(ast) : ast;
  });

/**
 * Derives the JSON codec that restores what one view caches from the success
 * schemas of a contract. An empty list caches `null`, like an undefined success.
 */
export const cachedDataCodec = (
  successes: readonly Schema.Top[],
  path: string,
  view: QueryView
): Schema.Top => {
  try {
    const members = successes.map(cachedSchema);

    const cachesNull =
      view !== "streamed" &&
      (members.length === 0 ||
        members.some((member) => Schema.is(Schema.toType(member))(undefined)));

    const cached = cachesNull ? [Schema.Null, ...members] : members;
    const [first] = cached;

    const value =
      cached.length === 1 && first !== undefined ? first : Schema.Union(cached);

    const json = Schema.toCodecJson(
      view === "streamed" ? Schema.Array(value) : value
    );

    if (!hasJsonForm(json)) {
      throw new TypeError("A custom JSON codec has no JSON form");
    }

    return Schema.make<Schema.Top>(tagUnions(json.ast));
  } catch (error) {
    throw new HydrationCodecError("UnencodableSchema", {
      path,
      view,
      message: `Schema for "${path}" (${view}) is not JSON-encodable; provide a custom codec override or disable it with false`,
      cause: error,
    });
  }
};
