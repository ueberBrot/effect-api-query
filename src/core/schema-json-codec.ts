import * as EffectArray from "effect/Array";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as SchemaAST from "effect/SchemaAST";

import { HydrationCodecError } from "./hydration";
import type { QueryView } from "./inference";

export const unencodableSchema = (path: string, view: QueryView) =>
  new HydrationCodecError("UnencodableSchema", {
    path,
    view,
    message: `Schema for "${path}" (${view}) is not JSON-encodable; provide a custom codec override or disable it with false`,
  });

const representationId = (ast: SchemaAST.AST): string => {
  const representation = ast.annotations?.["representation"];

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

const isOpaqueDeclaration = (ast: SchemaAST.AST): boolean =>
  SchemaAST.isDeclaration(ast) &&
  (isUnencodedCryptoKey(ast) ||
    (!Predicate.isFunction(ast.annotations?.["toCodecJson"]) &&
      !Predicate.isFunction(ast.annotations?.["toCodec"])));

const someNestedAst = (
  ast: SchemaAST.AST,
  visit: (child: SchemaAST.AST) => boolean
): boolean => {
  if (SchemaAST.isDeclaration(ast)) {
    return ast.typeParameters.some(visit);
  }

  if (SchemaAST.isArrays(ast)) {
    return ast.elements.some(visit) || ast.rest.some(visit);
  }

  if (SchemaAST.isObjects(ast)) {
    return (
      ast.propertySignatures.some((property) => visit(property.type)) ||
      ast.indexSignatures.some(
        (signature) => visit(signature.parameter) || visit(signature.type)
      )
    );
  }

  if (SchemaAST.isUnion(ast)) {
    return ast.types.some(visit);
  }

  if (SchemaAST.isSuspend(ast)) {
    try {
      return visit(ast.thunk());
    } catch {
      return true;
    }
  }

  return false;
};

const reliesOnImplicitJsonFallback = (
  ast: SchemaAST.AST,
  seen: Set<SchemaAST.AST>
): boolean => {
  if (seen.has(ast)) {
    return false;
  }

  seen.add(ast);

  if (ast.encoding !== undefined) {
    return reliesOnImplicitJsonFallback(
      EffectArray.lastNonEmpty(ast.encoding).to,
      seen
    );
  }

  if (
    SchemaAST.isUnknown(ast) ||
    SchemaAST.isObjectKeyword(ast) ||
    isOpaqueDeclaration(ast)
  ) {
    return true;
  }

  return someNestedAst(ast, (child) =>
    reliesOnImplicitJsonFallback(child, seen)
  );
};

const unencodableTags = new Set<SchemaAST.AST["_tag"]>([
  "Any",
  "BigInt",
  "Symbol",
  "UniqueSymbol",
]);

const isUnencodableAst = (
  ast: SchemaAST.AST,
  seen: Set<SchemaAST.AST>
): boolean => {
  if (seen.has(ast)) {
    return false;
  }

  seen.add(ast);

  if (isUnencodedCryptoKey(ast)) {
    return true;
  }

  if (ast.encoding !== undefined) {
    return isUnencodableAst(EffectArray.lastNonEmpty(ast.encoding).to, seen);
  }

  if (unencodableTags.has(ast._tag) || isOpaqueDeclaration(ast)) {
    return true;
  }

  if (SchemaAST.isLiteral(ast)) {
    return (
      !Predicate.isString(ast.literal) &&
      !Predicate.isNumber(ast.literal) &&
      !Predicate.isBoolean(ast.literal)
    );
  }

  if (SchemaAST.isDeclaration(ast)) {
    return false;
  }

  if (
    SchemaAST.isObjects(ast) &&
    ast.propertySignatures.some(({ name }) => !Predicate.isString(name))
  ) {
    return true;
  }

  return someNestedAst(ast, (child) => isUnencodableAst(child, seen));
};

const containsRedactedAst = (
  ast: SchemaAST.AST,
  seen: Set<SchemaAST.AST>
): boolean => {
  if (seen.has(ast)) {
    return false;
  }

  seen.add(ast);

  if (isRedacted(ast)) {
    return true;
  }

  if (
    ast.encoding !== undefined &&
    ast.encoding.some((link) => containsRedactedAst(link.to, seen))
  ) {
    return true;
  }

  return someNestedAst(ast, (child) => containsRedactedAst(child, seen));
};

export const assertJsonEncodable = (
  schema: Schema.Top,
  path: string,
  view: QueryView
): void => {
  if (
    containsRedactedAst(schema.ast, new Set()) ||
    isUnencodableAst(schema.ast, new Set())
  ) {
    throw unencodableSchema(path, view);
  }
};

const toJsonCodecSafe = (
  schema: Schema.Top,
  path: string,
  view: QueryView
): Schema.Top => {
  try {
    return Schema.toCodecJson(schema);
  } catch (error) {
    throw new HydrationCodecError("UnencodableSchema", {
      path,
      view,
      message: `Schema for "${path}" (${view}) cannot be converted to a JSON codec`,
      cause: error,
    });
  }
};

export const deriveJsonCodec = (
  schema: Schema.Top,
  path: string,
  view: QueryView
): Schema.Top => {
  if (
    containsRedactedAst(schema.ast, new Set()) ||
    reliesOnImplicitJsonFallback(schema.ast, new Set())
  ) {
    throw unencodableSchema(path, view);
  }

  const derived = toJsonCodecSafe(schema, path, view);
  assertJsonEncodable(derived, path, view);

  return derived;
};

export const rejectRedacted = (
  schema: Schema.Top,
  path: string,
  view: QueryView
): void => {
  if (containsRedactedAst(schema.ast, new Set())) {
    throw unencodableSchema(path, view);
  }
};
