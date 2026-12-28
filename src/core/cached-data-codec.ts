import * as EffectArray from "effect/Array";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as SchemaAST from "effect/SchemaAST";
import * as SchemaParser from "effect/SchemaParser";
import * as SchemaTransformation from "effect/SchemaTransformation";

function mapOrSame<A>(
  items: EffectArray.NonEmptyReadonlyArray<A>,
  f: (item: A) => A
): EffectArray.NonEmptyReadonlyArray<A>;
function mapOrSame<A>(items: readonly A[], f: (item: A) => A): readonly A[];
function mapOrSame<A>(items: readonly A[], f: (item: A) => A): readonly A[] {
  const mapped = items.map(f);

  return mapped.every((item, index) => item === items[index]) ? items : mapped;
}

const UndefinedElementCodec =
  /* @__PURE__ */
  (() =>
    Schema.Tuple([Schema.Literal("undefined")]).pipe(
      Schema.decodeTo(
        Schema.Undefined,
        SchemaTransformation.transform({
          decode: Function.constUndefined,
          encode: () => ["undefined"] as const,
        })
      )
    ))();

const acceptsTag = (
  ast: SchemaAST.AST,
  tags: ReadonlySet<SchemaAST.AST["_tag"]>,
  seen: Set<SchemaAST.AST>
): boolean => {
  if (seen.has(ast)) {
    return false;
  }

  seen.add(ast);

  if (tags.has(ast._tag)) {
    return true;
  }

  if (SchemaAST.isUnion(ast)) {
    return ast.types.some((member) => acceptsTag(member, tags, seen));
  }

  if (SchemaAST.isSuspend(ast)) {
    return acceptsTag(ast.thunk(), tags, seen);
  }

  return false;
};

const undefinedTags = new Set<SchemaAST.AST["_tag"]>(["Undefined", "Void"]);
const nullTags = new Set<SchemaAST.AST["_tag"]>(["Null"]);

const acceptsUndefined = (ast: SchemaAST.AST): boolean =>
  acceptsTag(ast, undefinedTags, new Set());

const acceptsNull = (ast: SchemaAST.AST): boolean =>
  acceptsTag(ast, nullTags, new Set());

const stripTopLevelUndefined = (
  ast: SchemaAST.AST
): SchemaAST.AST | undefined => {
  if (undefinedTags.has(ast._tag)) {
    return undefined;
  }

  if (SchemaAST.isSuspend(ast)) {
    return new SchemaAST.Suspend(
      () => stripTopLevelUndefined(ast.thunk()) ?? Schema.Never.ast,
      ast.annotations,
      ast.checks,
      ast.encoding,
      ast.context
    );
  }

  if (SchemaAST.isUnion(ast)) {
    const remaining = ast.types
      .map(stripTopLevelUndefined)
      .filter(Predicate.isNotUndefined);

    if (remaining.length === 0) {
      return undefined;
    }

    return new SchemaAST.Union(
      remaining,
      ast.options,
      ast.annotations,
      ast.checks,
      ast.encoding,
      ast.context,
      ast.encodingChecks
    );
  }

  return ast;
};

const tagCodec = (tag: number | string, codec: Schema.Top): Schema.Top =>
  Schema.Tuple([Schema.Literal(tag), codec]).pipe(
    Schema.decodeTo(
      Schema.toType(codec),
      SchemaTransformation.transform({
        decode: ([, value]) => value,
        encode: (value) => [tag, value] as const,
      })
    )
  );

const acceptsExactly = (member: Schema.Top) => {
  const type = SchemaAST.isVoid(member.ast)
    ? Schema.Undefined
    : Schema.make<Schema.Codec<unknown>>(SchemaAST.toType(member.ast));

  return Schema.decodeUnknownOption(type, { onExcessProperty: "error" });
};

/**
 * Encodes with the first member that can, among those whose type has every key
 * of the value, because the encoded output does not show what a member dropped.
 * If none of these can encode it, encoding fails rather than drop a key.
 */
const preferExactMembers = (
  union: SchemaAST.Union,
  members: readonly Schema.Top[]
): Schema.Top => {
  const codecOf = (types: readonly SchemaAST.AST[]) =>
    Schema.make<Schema.Codec<unknown>>(
      new SchemaAST.Union(
        types,
        union.options,
        union.annotations,
        union.checks,
        undefined,
        undefined,
        union.encodingChecks
      )
    );

  const encodeAny = SchemaParser.encodeUnknownEffect(codecOf(union.types));

  const candidates = union.types.map((type, index) => ({
    accepts: acceptsExactly(members[index] ?? Schema.Never),
    encode: SchemaParser.encodeUnknownEffect(codecOf([type])),
  }));

  return Schema.Unknown.pipe(
    Schema.decodeTo(
      Schema.Unknown,
      SchemaTransformation.transformEffect({
        decode: SchemaParser.decodeUnknownEffect(codecOf(union.types)),
        encode: (value, options) => {
          const encodeFrom = (
            start: number
          ): ReturnType<typeof encodeAny> | undefined => {
            const index = candidates.findIndex(
              ({ accepts }, position) =>
                position >= start && Option.isSome(accepts(value))
            );

            return candidates[index]?.encode(value, options).pipe(
              Effect.matchEffect({
                onSuccess: Effect.succeed,
                onFailure: (issue) =>
                  encodeFrom(index + 1) ?? Effect.fail(issue),
              })
            );
          };

          return encodeFrom(0) ?? encodeAny(value, options);
        },
      })
    )
  );
};

const excludeKeys = (
  parameter: SchemaAST.AST,
  declared: ReadonlySet<PropertyKey>
): SchemaAST.AST => {
  if (
    !(SchemaAST.isString(parameter) || SchemaAST.isTemplateLiteral(parameter))
  ) {
    return parameter;
  }

  const matches = SchemaParser.is(Schema.make<Schema.Top>(parameter));

  return Schema.String.check(
    Schema.makeFilter((key) => !declared.has(key) && matches(key))
  ).ast;
};

const copyCodecAst = (
  ast: SchemaAST.AST,
  fields: Partial<Pick<SchemaAST.AST, "context" | "encoding">>
): SchemaAST.AST => {
  const prototype: unknown = Object.getPrototypeOf(ast);
  const copy = {};
  Object.setPrototypeOf(copy, Predicate.isObject(prototype) ? prototype : null);

  return Object.assign(copy, ast, fields);
};

export const protectUnion = (codec: Schema.Top): Schema.Top => {
  const preserveUnionMembers = Function.memoize(
    (ast: SchemaAST.AST): SchemaAST.AST => {
      if (ast.encoding !== undefined) {
        const link = EffectArray.lastNonEmpty(ast.encoding);
        const encoded = preserveUnionMembers(link.to);

        return encoded === link.to
          ? ast
          : copyCodecAst(ast, {
              encoding: EffectArray.append(
                ast.encoding.slice(0, -1),
                new SchemaAST.Link(encoded, link.transformation)
              ),
            });
      }

      if (SchemaAST.isObjects(ast)) {
        const properties = mapOrSame(ast.propertySignatures, (property) => {
          const type = preserveUnionMembers(property.type);

          return type === property.type
            ? property
            : new SchemaAST.PropertySignature(property.name, type);
        });

        const declared = new Set(
          ast.propertySignatures.map((property) => property.name)
        );

        const indexes = mapOrSame(ast.indexSignatures, (index) => {
          const type = preserveUnionMembers(index.type);

          return type === index.type
            ? index
            : new SchemaAST.IndexSignature(
                declared.size === 0
                  ? index.parameter
                  : excludeKeys(index.parameter, declared),
                type
              );
        });

        return properties === ast.propertySignatures &&
          indexes === ast.indexSignatures
          ? ast
          : new SchemaAST.Objects(
              properties,
              indexes,
              ast.annotations,
              ast.checks,
              undefined,
              ast.context,
              ast.encodingChecks
            );
      }

      if (SchemaAST.isArrays(ast)) {
        const elements = mapOrSame(ast.elements, preserveUnionMembers);
        const rest = mapOrSame(ast.rest, preserveUnionMembers);

        return elements === ast.elements && rest === ast.rest
          ? ast
          : new SchemaAST.Arrays(
              ast.isMutable,
              elements,
              rest,
              ast.annotations,
              ast.checks,
              undefined,
              ast.context,
              ast.encodingChecks
            );
      }

      if (SchemaAST.isSuspend(ast)) {
        return new SchemaAST.Suspend(
          () => preserveUnionMembers(ast.thunk()),
          ast.annotations,
          ast.checks,
          ast.encoding,
          ast.context
        );
      }

      if (!SchemaAST.isUnion(ast)) {
        return ast;
      }

      if (ast.types.length < 2) {
        const types = mapOrSame(ast.types, preserveUnionMembers);

        return types === ast.types
          ? ast
          : new SchemaAST.Union(
              types,
              ast.options,
              ast.annotations,
              ast.checks,
              undefined,
              ast.context,
              ast.encodingChecks
            );
      }

      const members = ast.types.map((member) =>
        Schema.make<Schema.Top>(member)
      );

      const tagged = members.map(
        (member, index) =>
          tagCodec(
            index,
            Schema.make<Schema.Top>(preserveUnionMembers(member.ast))
          ).ast
      );

      const protectedAst = preferExactMembers(
        new SchemaAST.Union(
          tagged,
          ast.options,
          ast.annotations,
          ast.checks,
          undefined,
          undefined,
          ast.encodingChecks
        ),
        members
      ).ast;

      if (ast.context === undefined || protectedAst.encoding === undefined) {
        return protectedAst;
      }

      const [link] = protectedAst.encoding;

      return copyCodecAst(protectedAst, {
        context: ast.context,
        encoding: [
          new SchemaAST.Link(
            copyCodecAst(link.to, { context: ast.context }),
            link.transformation
          ),
        ],
      });
    }
  );

  return Schema.make<Schema.Top>(preserveUnionMembers(codec.ast));
};

export const adaptStreamedElement = (codec: Schema.Top): Schema.Top => {
  if (!acceptsUndefined(codec.ast)) {
    return protectUnion(codec);
  }

  const withoutUndefined = stripTopLevelUndefined(codec.ast);

  if (withoutUndefined === undefined) {
    return UndefinedElementCodec;
  }

  const nonUndefinedCodec = protectUnion(
    Schema.make<Schema.Top>(withoutUndefined)
  );

  return Schema.Union([
    UndefinedElementCodec,
    tagCodec("value", nonUndefinedCodec),
  ]);
};

export const adaptQueryData = (codec: Schema.Top): Schema.Top => {
  if (!acceptsUndefined(codec.ast)) {
    return protectUnion(codec);
  }

  const withoutUndefined = stripTopLevelUndefined(codec.ast);

  if (withoutUndefined === undefined) {
    return Schema.Null;
  }

  const nonUndefined = protectUnion(Schema.make<Schema.Top>(withoutUndefined));

  return acceptsNull(codec.ast)
    ? nonUndefined
    : Schema.Union([
        tagCodec("null", Schema.Null),
        tagCodec("value", nonUndefined),
      ]);
};

export const adaptWrappedBody = (codec: Schema.Top): Schema.Top =>
  acceptsUndefined(codec.ast) && acceptsNull(codec.ast)
    ? adaptStreamedElement(codec)
    : protectUnion(codec);

export const adaptMembers = (members: readonly Schema.Top[]): Schema.Top =>
  preferExactMembers(
    Schema.Union(
      members.map((member, index) => tagCodec(index, adaptQueryData(member)))
    ).ast,
    members
  );

const isImplicitVoidJsonLink = (link: SchemaAST.Link): boolean => {
  const implicit = Schema.toCodecJson(Schema.Void).ast.encoding?.[0];

  return (
    implicit !== undefined &&
    link.to.annotations === implicit.to.annotations &&
    link.transformation === implicit.transformation
  );
};

const isTerminalVoidAst = (ast: SchemaAST.AST): boolean => {
  if (!SchemaAST.isVoid(ast)) {
    return false;
  }

  if (ast.encoding === undefined) {
    return true;
  }

  return ast.encoding.length === 1 && isImplicitVoidJsonLink(ast.encoding[0]);
};

const isBodylessTransportEncoding = (ast: SchemaAST.AST): boolean => {
  let current = ast;

  while (current.encoding !== undefined) {
    const next = EffectArray.lastNonEmpty(current.encoding).to;

    if (isTerminalVoidAst(next)) {
      return true;
    }

    current = next;
  }

  return false;
};

export const stripBodylessTransport = (ast: SchemaAST.AST): SchemaAST.AST => {
  if (isBodylessTransportEncoding(ast)) {
    return SchemaAST.toType(ast);
  }

  if (ast.encoding !== undefined) {
    const encoding = mapOrSame(ast.encoding, (link) => {
      const target = stripBodylessTransport(link.to);

      return target === link.to
        ? link
        : new SchemaAST.Link(target, link.transformation);
    });

    return encoding === ast.encoding ? ast : copyCodecAst(ast, { encoding });
  }

  if (SchemaAST.isUnion(ast)) {
    const members = mapOrSame(ast.types, stripBodylessTransport);

    return members === ast.types
      ? ast
      : new SchemaAST.Union(
          members,
          ast.options,
          ast.annotations,
          ast.checks,
          ast.encoding,
          ast.context,
          ast.encodingChecks
        );
  }

  if (SchemaAST.isSuspend(ast)) {
    return new SchemaAST.Suspend(
      () => stripBodylessTransport(ast.thunk()),
      ast.annotations,
      ast.checks,
      ast.encoding,
      ast.context
    );
  }

  return ast;
};
