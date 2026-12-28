import * as Context from "effect/Context";
import * as Equal from "effect/Equal";
import * as Function from "effect/Function";
import * as HttpApi from "effect/http-api/HttpApi";
import type * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as Headers from "effect/http/Headers";
import * as HttpMethod from "effect/http/HttpMethod";
import * as Predicate from "effect/Predicate";
import * as EffectRegExp from "effect/RegExp";
import * as Schema from "effect/Schema";
import * as SchemaAST from "effect/SchemaAST";
import * as EffectString from "effect/String";

import { canonicalizeOmittingUndefined } from "../core/canonical-key";
import type { InputCodec } from "../core/operation";
import { createSchemaKeyEncoding } from "../core/schema-key";
import type { SchemaKeyEncoding } from "../core/schema-key";
import { EffectHttpApiQueryConfigError } from "./config-error";
import { classifyHttpEndpoint } from "./endpoint";
import type { HttpApiEndpointIdentity } from "./errors";
import { EffectHttpApiQueryKeyError } from "./key-error";

export type HttpRequestDescription = (
  | { readonly kind: "Unary"; readonly input: InputCodec | undefined }
  | {
      readonly kind: "Streaming";
      readonly stream: "StreamSse" | "StreamNdjson";
      readonly input: InputCodec | undefined;
    }
  | { readonly kind: "Mutation" }
) & { readonly parts: readonly string[] };

const requestParts = ["params", "query", "headers", "payload"] as const;

type RequestPart = (typeof requestParts)[number];

type RequestFields = Partial<Record<RequestPart, Schema.Top>>;

const partEncodings: Record<
  RequestPart,
  WeakMap<Schema.Top, SchemaKeyEncoding>
> = {
  params: new WeakMap(),
  query: new WeakMap(),
  headers: new WeakMap(),
  payload: new WeakMap(),
};

const getPartKeyEncoding = (
  part: RequestPart,
  schema: Schema.Top,
  options: SchemaAST.ParseOptions | undefined
): SchemaKeyEncoding => {
  const cache = partEncodings[part];
  const cached = options === undefined ? cache.get(schema) : undefined;

  if (cached !== undefined) {
    return cached;
  }

  const encoding = createSchemaKeyEncoding(
    Schema.Struct({ [part]: schema }),
    options
  );

  if (options === undefined && encoding.cacheable) {
    cache.set(schema, encoding);
  }

  return encoding;
};

type SecretName = string | RegExp;

const formatWireName = ([first = "", ...rest]: readonly string[]): string =>
  first + rest.map((segment) => `[${segment}]`).join("");

/** The names that Effect's router reads from a path: `::` is a literal colon and `*` is a wildcard. */
const pathParam = /::|\*|:(?<name>[^(\-./]+?)(?=[(\-./]|\?(?:\/|$)|$)/gu;

const pathParamNames = ({
  path,
  params,
}: HttpApiEndpoint.Top): readonly string[] => {
  if (params === undefined) {
    return [];
  }

  const ast = SchemaAST.toEncoded(params.ast);

  return SchemaAST.isObjects(ast) && ast.indexSignatures.length === 0
    ? ast.propertySignatures.map(({ name }) => String(name))
    : [...path.matchAll(pathParam)].map(
        ({ 0: match, groups }) => groups?.["name"] ?? match
      );
};

const collectSecretNames = (
  annotationContexts: readonly Context.Context<never>[],
  endpoint: HttpApiEndpoint.Top,
  payloadInUrl: boolean
): Record<RequestPart, readonly SecretName[]> => {
  const declared = annotationContexts.flatMap(
    (annotations) =>
      Context.getOrUndefined(annotations, HttpApi.RedactedNames) ?? []
  );

  const query = declared
    .flatMap((names) => names.query ?? [])
    .flatMap((name) =>
      Predicate.isString(name)
        ? [name, new RegExp(`^${EffectRegExp.escape(name)}\\[`, "iu")]
        : [name]
    );

  const paramNames = pathParamNames(endpoint);

  return {
    params: declared
      .flatMap((names) => names.params ?? [])
      .filter((name) => paramNames.includes(name)),
    query,
    headers: declared.flatMap((names) => names.headers ?? []),
    payload: payloadInUrl ? query : [],
  };
};

const isOpenAst = (ast: SchemaAST.AST): boolean =>
  SchemaAST.isAny(ast) ||
  SchemaAST.isUnknown(ast) ||
  SchemaAST.isObjectKeyword(ast) ||
  SchemaAST.isDeclaration(ast);

const isEmptyWireAst = (ast: SchemaAST.AST): boolean =>
  SchemaAST.isUndefined(ast) || SchemaAST.isVoid(ast) || SchemaAST.isNever(ast);

/** Encoding strips undeclared members, except from an empty struct. Any other closed Schema proves every wire name. */
const mayCarrySecret = (
  part: RequestPart,
  schema: Schema.Top,
  names: readonly SecretName[]
): boolean => {
  if (part === "params") {
    return names.length > 0;
  }

  const isSecret = (path: readonly string[]) => {
    const wireName = formatWireName(path);

    return (
      Headers.isRedactedName(wireName, names) ||
      Headers.isRedactedName(EffectString.toWellFormed(wireName), names) ||
      (part === "headers" &&
        Headers.isRedactedName(wireName.toLowerCase(), names))
    );
  };

  const inspect = (
    ast: SchemaAST.AST,
    path: readonly string[],
    suspended: readonly SchemaAST.AST[] = []
  ): boolean => {
    if (part === "headers" && path.length > 0) {
      return isSecret(path);
    }

    if (SchemaAST.isUnion(ast)) {
      return ast.types.some((member) => inspect(member, path, suspended));
    }

    if (SchemaAST.isSuspend(ast)) {
      return (
        suspended.includes(ast) ||
        inspect(ast.thunk(), path, [...suspended, ast])
      );
    }

    if (SchemaAST.isObjects(ast)) {
      return (
        ast.indexSignatures.length > 0 ||
        ast.propertySignatures.length === 0 ||
        ast.propertySignatures.some(
          ({ name, type }) =>
            !Predicate.isSymbol(name) &&
            inspect(type, [...path, String(name)], suspended)
        )
      );
    }

    return (
      isOpenAst(ast) ||
      (path.length === 0
        ? SchemaAST.isArrays(ast)
        : !isEmptyWireAst(ast) && isSecret(path))
    );
  };

  return names.length > 0 && inspect(SchemaAST.toEncoded(schema.ast), []);
};

const isPlainObject = <Value>(
  value: Value
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type
): value is Value & Record<string, unknown> =>
  Predicate.isObject(value) &&
  (Object.getPrototypeOf(value) === Object.prototype ||
    Object.getPrototypeOf(value) === null);

const collectWireParams = (
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type
  record: Record<string, unknown>,
  path: readonly string[],
  ancestors: readonly object[],
  valuesByName: Map<string, string[][]>
) => {
  for (const [key, item] of Object.entries(record)) {
    const itemPath = [...path, key];

    if (isPlainObject(item)) {
      if (!ancestors.includes(item)) {
        collectWireParams(item, itemPath, [...ancestors, item], valuesByName);
      }

      continue;
    }

    const items: readonly unknown[] = Array.isArray(item) ? item : [item];
    const present = items.filter((value) => value !== undefined);

    if (present.length > 0) {
      const name = EffectString.toWellFormed(formatWireName(itemPath));
      const values = valuesByName.get(name) ?? [];
      values.push(present.map(String));
      valuesByName.set(name, values);
    }
  }
};

// oxlint-disable-next-line anti-slop/no-unknown-parameters, anti-slop/no-unknown-returns
const keepRepeatedParamOrder = (value: unknown): unknown => {
  if (!isPlainObject(value)) {
    return value;
  }

  const valuesByName = new Map<string, string[][]>();
  collectWireParams(value, [], [value], valuesByName);

  const repeated = [...valuesByName].filter(([, values]) => values.length > 1);

  return repeated.length === 0
    ? value
    : [
        value,
        Object.fromEntries(
          repeated.map(([name, values]) => [name, values.flat()])
        ),
      ];
};

// oxlint-disable-next-line anti-slop/no-unknown-parameters, anti-slop/no-unknown-returns
const lowerHeaderNames = (value: unknown): unknown => {
  if (!Predicate.isObject(value)) {
    return value;
  }

  const lowered = new Map<string, unknown>();

  for (const [name, header] of Object.entries(value)) {
    if (header === undefined) {
      continue;
    }

    const lower = name.toLowerCase();
    const existing = lowered.get(lower);

    if (
      existing !== undefined &&
      !Equal.equals(existing, header) &&
      !Equal.equals(
        canonicalizeOmittingUndefined(existing),
        canonicalizeOmittingUndefined(header)
      )
    ) {
      throw new TypeError(
        "Encoded header names must not have conflicting values"
      );
    }

    lowered.set(lower, header);
  }

  return Object.fromEntries(lowered);
};

const createPartEncoders = (
  fields: RequestFields,
  annotations: Context.Context<never>,
  payloadIsUrlEncoded: boolean
) => {
  const fallback = Context.getOrUndefined(annotations, HttpApi.ParseOptions);

  const overrides = {
    params: Context.getOrUndefined(annotations, HttpApi.ParamsParseOptions),
    query: Context.getOrUndefined(annotations, HttpApi.QueryParseOptions),
    headers: Context.getOrUndefined(annotations, HttpApi.HeadersParseOptions),
    payload: Context.getOrUndefined(annotations, HttpApi.PayloadParseOptions),
  };

  const normalizers = {
    params: Function.identity,
    query: keepRepeatedParamOrder,
    headers: lowerHeaderNames,
    payload: payloadIsUrlEncoded ? keepRepeatedParamOrder : Function.identity,
  };

  return requestParts.flatMap((part) => {
    const schema = fields[part];

    return schema === undefined
      ? []
      : [
          {
            part,
            schema,
            normalize: normalizers[part],
            encoding: getPartKeyEncoding(
              part,
              schema,
              overrides[part] ?? fallback
            ),
          },
        ];
  });
};

export const createHttpRequest = (
  endpoint: HttpApiEndpoint.Top,
  identity: HttpApiEndpointIdentity,
  annotationLayers: readonly Context.Context<never>[]
): HttpRequestDescription | undefined => {
  const classified = classifyHttpEndpoint(endpoint);

  if (classified === undefined) {
    return undefined;
  }

  if (classified.kind === "ContradictoryMultipart") {
    throw new EffectHttpApiQueryConfigError(
      "UnsupportedEndpointMetadata",
      `HTTP endpoint ${identity.groupId}/${identity.endpoint} has contradictory multipart metadata`,
      identity
    );
  }

  const fields: RequestFields = {};

  if (endpoint.params !== undefined) {
    fields["params"] = endpoint.params;
  }

  if (endpoint.query !== undefined) {
    fields["query"] = endpoint.query;
  }

  if (endpoint.headers !== undefined) {
    fields["headers"] = endpoint.headers;
  }

  if (classified.kind === "Mutation") {
    return {
      kind: classified.kind,
      parts: [...Object.keys(fields), "payload"],
    };
  }

  const { payloads, payloadEncoding } = classified;

  if (payloads.length > 0) {
    fields["payload"] =
      payloads.length === 1 && payloads[0] !== undefined
        ? payloads[0]
        : Schema.Union(payloads);
  }

  const parts = Object.keys(fields);

  const description =
    classified.kind === "Streaming"
      ? { kind: classified.kind, stream: classified.stream._tag, parts }
      : { kind: classified.kind, parts };

  if (parts.length === 0) {
    return { ...description, input: undefined };
  }

  const payloadInUrl = !HttpMethod.hasBody(endpoint.method);

  const secretNames = collectSecretNames(
    annotationLayers,
    endpoint,
    payloadInUrl
  );

  const encoders = createPartEncoders(
    fields,
    Context.mergeAll(...annotationLayers),
    payloadInUrl || payloadEncoding === "FormUrlEncoded"
  );

  return {
    ...description,
    input: {
      requiresEncoder:
        payloads.length > 1 ||
        encoders.some(
          ({ part, schema, encoding }) =>
            encoding.requiresEncoder ||
            mayCarrySecret(part, schema, secretNames[part])
        ),
      cacheable: encoders.every(({ encoding }) => encoding.cacheable),
      construct: Function.identity,
      encode: (input) => {
        if (!Predicate.isObject(input)) {
          throw new TypeError("HTTP request input must be an object");
        }

        return Object.fromEntries(
          encoders.flatMap(({ part, encoding, normalize }) => {
            const encoded = encoding.encode(
              part in input ? { [part]: input[part] } : {}
            );

            return Predicate.hasProperty(encoded, part)
              ? [[part, normalize(encoded[part])]]
              : [];
          })
        );
      },
      failure: (step, cause) =>
        step === "InvalidKeyValue"
          ? new EffectHttpApiQueryKeyError(
              step,
              identity,
              `The HTTP key for ${identity.groupId}/${identity.endpoint} is not JSON-safe`,
              cause
            )
          : new EffectHttpApiQueryKeyError(
              step === "EncodingFailed" ? "RequestEncodingFailed" : step,
              identity,
              `Could not encode the HTTP key for ${identity.groupId}/${identity.endpoint}`,
              cause
            ),
    },
  };
};
