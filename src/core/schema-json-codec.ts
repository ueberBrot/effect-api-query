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

const hasRepresentation = (ast: SchemaAST.AST, id: string): boolean => {
  const representation = ast.annotations?.["representation"];

  return (
    Predicate.hasProperty(representation, "id") && representation.id === id
  );
};

const isOpaqueDeclaration = (ast: SchemaAST.AST): boolean =>
  SchemaAST.isDeclaration(ast) &&
  !Predicate.isFunction(ast.annotations?.["toCodecJson"]) &&
  !Predicate.isFunction(ast.annotations?.["toCodec"]);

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

const isUnencodableAst = (
  ast: SchemaAST.AST,
  seen: Set<SchemaAST.AST>
): boolean => {
  if (seen.has(ast)) {
    return false;
  }

  seen.add(ast);

  if (hasRepresentation(ast, "effect/schema/Redacted")) {
    return true;
  }

  if (ast.encoding !== undefined) {
    const [firstLink] = ast.encoding;

    if (
      (isOpaqueDeclaration(ast) || SchemaAST.isUnknown(ast)) &&
      (SchemaAST.isUnknown(firstLink.to) || firstLink.to._tag === "Any")
    ) {
      return true;
    }

    return ast.encoding.some((link) => isUnencodableAst(link.to, seen));
  }

  return isUnencodableBodyAst(ast, seen);
};

const unencodableTags = new Set<SchemaAST.AST["_tag"]>([
  "Any",
  "BigInt",
  "Symbol",
  "UniqueSymbol",
]);

const isUnencodableBodyAst = (
  ast: SchemaAST.AST,
  seen: Set<SchemaAST.AST>
): boolean => {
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

  if (SchemaAST.isArrays(ast)) {
    return (
      ast.elements.some((element) => isUnencodableAst(element, seen)) ||
      ast.rest.some((rest) => isUnencodableAst(rest, seen))
    );
  }

  if (SchemaAST.isObjects(ast)) {
    return (
      ast.propertySignatures.some(
        (property) =>
          !Predicate.isString(property.name) ||
          isUnencodableAst(property.type, seen)
      ) ||
      ast.indexSignatures.some(
        (signature) =>
          isUnencodableAst(signature.parameter, seen) ||
          isUnencodableAst(signature.type, seen)
      )
    );
  }

  if (SchemaAST.isUnion(ast)) {
    return ast.types.some((member) => isUnencodableAst(member, seen));
  }

  if (SchemaAST.isSuspend(ast)) {
    return isUnencodableAst(ast.thunk(), seen);
  }

  return false;
};

const containsRedactedAst = (
  ast: SchemaAST.AST,
  seen: Set<SchemaAST.AST>
): boolean => {
  if (seen.has(ast)) {
    return false;
  }

  seen.add(ast);

  if (hasRepresentation(ast, "effect/schema/Redacted")) {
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
