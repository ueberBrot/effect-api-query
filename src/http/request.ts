import * as Context from "effect/Context";
import * as Equal from "effect/Equal";
import * as HttpApi from "effect/http-api/HttpApi";
import type * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as Headers from "effect/http/Headers";
import * as HttpMethod from "effect/http/HttpMethod";
import * as Predicate from "effect/Predicate";
import * as EffectRegExp from "effect/RegExp";
import * as Schema from "effect/Schema";
import * as SchemaAST from "effect/SchemaAST";
import * as EffectString from "effect/String";

import {
  canonicalize,
  canonicalizeOmittingUndefined,
} from "../core/canonical-key";
import type { OperationInput } from "../core/operation";
import { createSchemaKeyEncoding } from "../core/schema-key";
import type { SchemaKeyAnalysis, SchemaKeyEncoding } from "../core/schema-key";
import type { JsonValue } from "../core/types";
import { EffectHttpApiQueryConfigError } from "./config-error";
import { classifyHttpEndpoint } from "./endpoint";
import type { HttpApiEndpointIdentity } from "./errors";
import { EffectHttpApiQueryKeyError } from "./key-error";

export type HttpRequestDescription = (
  | { readonly kind: "Unary"; readonly input: OperationInput }
  | {
      readonly kind: "Streaming";
      readonly stream: "StreamSse" | "StreamNdjson";
      readonly input: OperationInput;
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

interface EndpointRedactedNames {
  readonly query: readonly (string | RegExp)[];
  readonly headers: readonly (string | RegExp)[];
  readonly path: boolean;
}

interface RequestNormalizationOptions {
  readonly redactedNames: EndpointRedactedNames;
  readonly urlEncodedPayload: boolean;
  readonly redactPayloadAsQuery: boolean;
}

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

const collectRedactedNames = (
  annotationContexts: readonly Context.Context<never>[],
  endpoint: HttpApiEndpoint.Top
): EndpointRedactedNames => {
  const query: (string | RegExp)[] = [];
  const headers: (string | RegExp)[] = [];
  const paramNames = pathParamNames(endpoint);
  let path = false;

  for (const annotations of annotationContexts) {
    const options = Context.getOrUndefined(annotations, HttpApi.RedactedNames);

    if (options === undefined) {
      continue;
    }

    for (const name of options.query ?? []) {
      query.push(name);

      if (Predicate.isString(name)) {
        query.push(new RegExp(`^${EffectRegExp.escape(name)}\\[`, "iu"));
      }
    }

    if (options.headers !== undefined) {
      headers.push(...options.headers);
    }

    path ||= options.params?.some((name) => paramNames.includes(name)) ?? false;
  }

  return { query, headers, path };
};

const mergeRedactionAnalysis = (
  ...analyses: readonly SchemaKeyAnalysis[]
): SchemaKeyAnalysis => {
  if (analyses.includes("RequiresEncoder")) {
    return "RequiresEncoder";
  }

  return analyses.includes("Retry") ? "Retry" : "Safe";
};

const matchesHeaderRedaction = (
  name: string,
  patterns: readonly (string | RegExp)[]
): boolean =>
  patterns.length > 0 &&
  (Headers.isRedactedName(name, patterns) ||
    Headers.isRedactedName(name.toLowerCase(), patterns));

const matchesQueryRedaction = (
  wireName: string,
  patterns: readonly (string | RegExp)[]
): boolean => {
  if (patterns.length === 0) {
    return false;
  }

  const wellFormed = EffectString.toWellFormed(wireName);

  return (
    Headers.isRedactedName(wireName, patterns) ||
    (wellFormed !== wireName && Headers.isRedactedName(wellFormed, patterns))
  );
};

const isOpenRedactedAst = (
  ast: SchemaAST.AST,
  nested: boolean,
  prefixLength: number
): boolean =>
  SchemaAST.isAny(ast) ||
  SchemaAST.isUnknown(ast) ||
  SchemaAST.isObjectKeyword(ast) ||
  SchemaAST.isDeclaration(ast) ||
  (nested && prefixLength === 0 && SchemaAST.isArrays(ast));

const isEmptyWireAst = (ast: SchemaAST.AST): boolean =>
  SchemaAST.isUndefined(ast) || SchemaAST.isVoid(ast) || SchemaAST.isNever(ast);

const inspectRedactedAst = (
  ast: SchemaAST.AST,
  patterns: readonly (string | RegExp)[],
  nested: boolean,
  prefix: readonly string[],
  seen: Set<SchemaAST.AST>
): SchemaKeyAnalysis => {
  if (isOpenRedactedAst(ast, nested, prefix.length)) {
    return "RequiresEncoder";
  }

  if (SchemaAST.isUnion(ast)) {
    let result: SchemaKeyAnalysis = "Safe";

    for (const member of ast.types) {
      result = mergeRedactionAnalysis(
        result,
        inspectRedactedAst(member, patterns, nested, prefix, seen)
      );

      if (result === "RequiresEncoder") {
        return result;
      }
    }

    return result;
  }

  if (SchemaAST.isSuspend(ast)) {
    if (seen.has(ast)) {
      return "Safe";
    }

    seen.add(ast);

    try {
      return inspectRedactedAst(ast.thunk(), patterns, nested, prefix, seen);
    } catch {
      return "Retry";
    } finally {
      seen.delete(ast);
    }
  }

  if (!SchemaAST.isObjects(ast)) {
    if (!nested || prefix.length === 0 || isEmptyWireAst(ast)) {
      return "Safe";
    }

    return matchesQueryRedaction(formatWireName(prefix), patterns)
      ? "RequiresEncoder"
      : "Safe";
  }

  if (ast.indexSignatures.length > 0) {
    return "RequiresEncoder";
  }

  let result: SchemaKeyAnalysis = "Safe";

  for (const property of ast.propertySignatures) {
    if (Predicate.isSymbol(property.name)) {
      continue;
    }

    const name = String(property.name);

    if (!nested) {
      if (matchesHeaderRedaction(name, patterns)) {
        return "RequiresEncoder";
      }

      continue;
    }

    result = mergeRedactionAnalysis(
      result,
      inspectRedactedAst(property.type, patterns, true, [...prefix, name], seen)
    );

    if (result === "RequiresEncoder") {
      return result;
    }
  }

  return result;
};

const inspectSchemaRedaction = (
  schema: Schema.Top | undefined,
  patterns: readonly (string | RegExp)[],
  nested: boolean
): SchemaKeyAnalysis => {
  if (schema === undefined || patterns.length === 0) {
    return "Safe";
  }

  return inspectRedactedAst(
    SchemaAST.toEncoded(schema.ast),
    patterns,
    nested,
    [],
    new Set()
  );
};

type EncodedRequest = Partial<Record<RequestPart, Schema.Top["Encoded"]>>;

const requestKeyEncoding = (
  fields: RequestFields,
  annotations: Context.Context<never>,
  redactedNames: EndpointRedactedNames,
  redactPayloadAsQuery: boolean
) => {
  const fallback = Context.getOrUndefined(annotations, HttpApi.ParseOptions);

  const overrides = {
    params: Context.getOrUndefined(annotations, HttpApi.ParamsParseOptions),
    query: Context.getOrUndefined(annotations, HttpApi.QueryParseOptions),
    headers: Context.getOrUndefined(annotations, HttpApi.HeadersParseOptions),
    payload: Context.getOrUndefined(annotations, HttpApi.PayloadParseOptions),
  };

  const redactedAnalysis = mergeRedactionAnalysis(
    redactedNames.path ? "RequiresEncoder" : "Safe",
    inspectSchemaRedaction(fields.headers, redactedNames.headers, false),
    inspectSchemaRedaction(fields.query, redactedNames.query, true),
    redactPayloadAsQuery
      ? inspectSchemaRedaction(fields.payload, redactedNames.query, true)
      : "Safe"
  );

  const encoders = requestParts.flatMap((part) => {
    const schema = fields[part];

    return schema === undefined
      ? []
      : [
          [
            part,
            getPartKeyEncoding(part, schema, overrides[part] ?? fallback),
          ] as const,
        ];
  });

  const requiresEncoder =
    encoders.some(([, encoding]) => encoding.requiresEncoder) ||
    redactedAnalysis !== "Safe";

  const cacheable =
    encoders.every(([, encoding]) => encoding.cacheable) &&
    redactedAnalysis !== "Retry";

  return {
    requiresEncoder,
    cacheable,
    // oxlint-disable-next-line anti-slop/no-unknown-parameters
    encode: (input: unknown): EncodedRequest => {
      if (!Predicate.isObject(input)) {
        throw new TypeError("HTTP request input must be an object");
      }

      const encoded: EncodedRequest = {};

      for (const [part, encoding] of encoders) {
        const partInput = part in input ? { [part]: input[part] } : {};
        const partEncoded = encoding.encode(partInput);

        if (
          Predicate.isObject(partEncoded) &&
          Object.hasOwn(partEncoded, part)
        ) {
          encoded[part] = partEncoded[part];
        }
      }

      return encoded;
    },
  };
};

const isPlainObject = <Value>(
  value: Value
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type
): value is Value & Record<string, unknown> =>
  Predicate.isObject(value) &&
  (Object.getPrototypeOf(value) === Object.prototype ||
    Object.getPrototypeOf(value) === null);

const rejectRedactedQueryName = (
  wireName: string,
  redactedPatterns: readonly (string | RegExp)[]
) => {
  if (matchesQueryRedaction(wireName, redactedPatterns)) {
    throw new TypeError(
      "Redacted HTTP query parameters require a custom key encoder"
    );
  }
};

const collectWireParams = (
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type
  record: Record<string, unknown>,
  prefix: readonly string[],
  sourcesByName: Map<string, string[][]>,
  redactedPatterns: readonly (string | RegExp)[],
  seen: WeakSet<object>
) => {
  if (seen.has(record)) {
    throw new TypeError("Key values must not contain cycles");
  }

  seen.add(record);

  for (const [key, item] of Object.entries(record)) {
    const path = [...prefix, key];

    if (isPlainObject(item)) {
      collectWireParams(item, path, sourcesByName, redactedPatterns, seen);
      continue;
    }

    const items: readonly unknown[] = Array.isArray(item) ? item : [item];
    const present = items.filter((value) => value !== undefined);

    if (present.length === 0) {
      continue;
    }

    const wireName = formatWireName(path);
    rejectRedactedQueryName(wireName, redactedPatterns);

    const serializedName = EffectString.toWellFormed(wireName);
    const sources = sourcesByName.get(serializedName) ?? [];
    sources.push(present.map(String));
    sourcesByName.set(serializedName, sources);
  }

  seen.delete(record);
};

const normalizeUrlEncodedPart = (
  // oxlint-disable-next-line anti-slop/no-unknown-parameters
  value: unknown,
  redactedPatterns: readonly (string | RegExp)[],
  seen: WeakSet<object>
  // oxlint-disable-next-line anti-slop/no-unknown-returns
): unknown => {
  if (Array.isArray(value)) {
    for (const entry of value) {
      if (Array.isArray(entry) && Predicate.isString(entry[0])) {
        rejectRedactedQueryName(entry[0], redactedPatterns);
      }
    }

    return value;
  }

  if (!isPlainObject(value)) {
    return value;
  }

  const sourcesByName = new Map<string, string[][]>();
  collectWireParams(value, [], sourcesByName, redactedPatterns, seen);

  const collisions = [...sourcesByName].filter(
    ([, sources]) => sources.length > 1
  );

  return collisions.length === 0
    ? value
    : [
        value,
        Object.fromEntries(
          collisions.map(([wireName, sources]) => [wireName, sources.flat()])
        ),
      ];
};

const normalizeHeaders = (
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type
  rawHeaders: Record<string, unknown>,
  redactedPatterns: readonly (string | RegExp)[],
  seen: WeakSet<object>
): JsonValue => {
  if (seen.has(rawHeaders)) {
    throw new TypeError("Key values must not contain cycles");
  }

  seen.add(rawHeaders);

  const plain = isPlainObject(rawHeaders);
  const lowered = new Map<string, JsonValue>();

  for (const name of Object.keys(rawHeaders)) {
    const headerValue = rawHeaders[name];

    if (plain && headerValue === undefined) {
      continue;
    }

    if (matchesHeaderRedaction(name, redactedPatterns)) {
      throw new TypeError("Redacted HTTP headers require a custom key encoder");
    }

    const lower = name.toLowerCase();

    if (lower === "__proto__" || lower === "constructor") {
      throw new TypeError(
        "Key objects must not contain __proto__ or constructor properties"
      );
    }

    const canonicalValue = plain
      ? canonicalizeOmittingUndefined(headerValue, seen)
      : canonicalize(headerValue, seen);

    const existing = lowered.get(lower);

    if (existing !== undefined && !Equal.equals(existing, canonicalValue)) {
      throw new TypeError(
        "Encoded header names must not have conflicting values"
      );
    }

    lowered.set(lower, canonicalValue);
  }

  seen.delete(rawHeaders);

  const headers = [...lowered];
  headers.sort(([left], [right]) => (left < right ? -1 : 1));

  return Object.freeze(Object.fromEntries(headers));
};

const canonicalRequestParts = [
  "headers",
  "params",
  "payload",
  "query",
] as const satisfies readonly RequestPart[];

const normalizeRequestKey = (
  encoded: EncodedRequest,
  {
    redactedNames,
    urlEncodedPayload,
    redactPayloadAsQuery,
  }: RequestNormalizationOptions
): JsonValue => {
  const seen = new WeakSet();
  const canonical: Record<string, JsonValue> = {};

  for (const part of canonicalRequestParts) {
    const value = encoded[part];

    if (value === undefined) {
      continue;
    }

    if (part === "headers" && Predicate.isObject(value)) {
      canonical[part] = normalizeHeaders(value, redactedNames.headers, seen);
    } else if (part === "query") {
      canonical[part] = canonicalizeOmittingUndefined(
        normalizeUrlEncodedPart(value, redactedNames.query, seen),
        seen
      );
    } else if (part === "payload" && urlEncodedPayload) {
      canonical[part] = canonicalizeOmittingUndefined(
        normalizeUrlEncodedPart(
          value,
          redactPayloadAsQuery ? redactedNames.query : [],
          seen
        ),
        seen
      );
    } else {
      canonical[part] = canonicalizeOmittingUndefined(value, seen);
    }
  }

  return Object.freeze(canonical);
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
    return { ...description, input: { _tag: "Inputless" } };
  }

  const redactedNames = collectRedactedNames(annotationLayers, endpoint);

  const redactPayloadAsQuery =
    fields.payload !== undefined && !HttpMethod.hasBody(endpoint.method);

  const urlEncodedPayload =
    fields.payload !== undefined &&
    (redactPayloadAsQuery || payloadEncoding === "FormUrlEncoded");

  const keyEncoding = requestKeyEncoding(
    fields,
    Context.mergeAll(...annotationLayers),
    redactedNames,
    redactPayloadAsQuery
  );

  const normalization: RequestNormalizationOptions = {
    redactedNames,
    urlEncodedPayload,
    redactPayloadAsQuery,
  };

  const encodingFailed = (
    code: "KeyEncoderFailed" | "RequestEncodingFailed",
    cause: unknown
  ) =>
    new EffectHttpApiQueryKeyError(
      code,
      identity,
      `Could not encode the HTTP key for ${identity.groupId}/${identity.endpoint}`,
      cause
    );

  const invalidKey = (cause: unknown) =>
    new EffectHttpApiQueryKeyError(
      "InvalidKeyValue",
      identity,
      `The HTTP key for ${identity.groupId}/${identity.endpoint} is not JSON-safe`,
      cause
    );

  return {
    ...description,
    input: {
      _tag: "Input",
      requiresEncoder: payloads.length > 1 || keyEncoding.requiresEncoder,
      cacheable: keyEncoding.cacheable,
      pageInput: (input) => input,
      invalidKey,
      prepare: (input, encoder) => {
        if (encoder) {
          try {
            return { input, keyValue: encoder(input) };
          } catch (error) {
            throw encodingFailed("KeyEncoderFailed", error);
          }
        }

        let encoded: EncodedRequest;

        try {
          encoded = keyEncoding.encode(input);
        } catch (error) {
          throw encodingFailed("RequestEncodingFailed", error);
        }

        try {
          return {
            input,
            keyValue: normalizeRequestKey(encoded, normalization),
            canonical: true as const,
          };
        } catch (error) {
          throw invalidKey(error);
        }
      },
    },
  };
};
