import * as EffectArray from "effect/Array";
import type * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import type * as HttpApi from "effect/http-api/HttpApi";
import * as Predicate from "effect/Predicate";

import { isObjectPrototypeMethod } from "../core/client-source";
import type { ClientSource } from "../core/client-source";
import { isCallback } from "../core/configure";
import { freezeMetadata } from "../core/metadata-query";
import type {
  MutationOperation,
  StreamingOperation,
  TreeErrors,
  UnaryOperation,
} from "../core/operation";
import { EffectHttpApiQueryConfigError } from "./config-error";
import type { EffectHttpApiQueryConfigErrorCode } from "./config-error";
import { httpContractEndpoints } from "./contract";
import { EffectHttpApiQueryEmptyStreamError } from "./empty-stream-error";
import { EffectHttpApiQueryError } from "./errors";
import type { HttpApiEndpointIdentity, HttpApiOperation } from "./errors";
import { createHttpRequest } from "./request";
import type { HttpRequestDescription } from "./request";
import { createHttpStreamSource, endpointStream } from "./streamed-query";
import type { HttpSseDecoderOptions } from "./types";

export type HttpOperation = (
  | UnaryOperation
  | MutationOperation
  | StreamingOperation
) & {
  readonly identity: HttpApiEndpointIdentity;
};

type ResponseMode = "decoded-only" | "decoded-and-response";

export interface CompiledHttpOperations {
  readonly operations: readonly HttpOperation[];
  readonly errors: TreeErrors<HttpOperation>;
  readonly keyEncoders: ReadonlyMap<string, unknown>;
  // oxlint-disable-next-line anti-slop/no-unknown-parameters
  readonly checkClient: (client: unknown) => void;
}

interface HttpEndpointDescription {
  readonly identity: HttpApiEndpointIdentity;
  readonly topLevel: boolean;
  readonly path: readonly string[];
  readonly request: HttpRequestDescription;
}

const httpContracts = new WeakMap<
  HttpApi.Top,
  readonly HttpEndpointDescription[]
>();

const describeHttpEndpoints = (
  api: HttpApi.Top
): readonly HttpEndpointDescription[] => {
  const cached = httpContracts.get(api);

  if (cached !== undefined) {
    return cached;
  }

  const descriptions: HttpEndpointDescription[] = [];

  for (const { group, endpoint, path } of httpContractEndpoints(api)) {
    const identity = {
      apiId: api.identifier,
      groupId: group.identifier,
      endpoint: endpoint.identifier,
      method: endpoint.method,
    };

    const request = createHttpRequest(endpoint, identity, [
      api.annotations,
      group.annotations,
      endpoint.annotations,
    ]);

    if (request === undefined) {
      continue;
    }

    descriptions.push({ identity, topLevel: group.topLevel, path, request });
  }

  if (
    descriptions.every(
      ({ request }) =>
        request.kind === "Mutation" ||
        request.input._tag === "Inputless" ||
        request.input.cacheable
    )
  ) {
    httpContracts.set(api, descriptions);
  }

  return descriptions;
};

const httpOperationErrors = (identity: HttpApiEndpointIdentity) => ({
  config: (code: EffectHttpApiQueryConfigErrorCode, message: string) =>
    new EffectHttpApiQueryConfigError(code, message, identity),
  execution: (operation: HttpApiOperation, cause: Cause.Cause<unknown>) =>
    new EffectHttpApiQueryError(identity, operation, cause),
  emptyStream: () => new EffectHttpApiQueryEmptyStreamError(identity),
});

const endpointTarget = (
  // oxlint-disable-next-line anti-slop/no-unknown-parameters
  client: unknown,
  topLevel: boolean,
  groupId: string
  // oxlint-disable-next-line anti-slop/no-unknown-returns
): unknown => {
  if (topLevel) {
    return client;
  }

  return Predicate.hasProperty(client, groupId) ? client[groupId] : undefined;
};

const endpointMethod = (
  // oxlint-disable-next-line anti-slop/no-unknown-parameters
  client: unknown,
  { identity, topLevel }: HttpEndpointDescription
) => {
  const target = endpointTarget(client, topLevel, identity.groupId);

  const method = Predicate.hasProperty(target, identity.endpoint)
    ? target[identity.endpoint]
    : undefined;

  if (
    !isCallback(method) ||
    isObjectPrototypeMethod(method, identity.endpoint)
  ) {
    throw new EffectHttpApiQueryConfigError(
      "InvalidHttpClient",
      `HTTP client is missing a function for endpoint ${identity.endpoint}`,
      identity
    );
  }

  return { target, method };
};

const endpointCall = (
  // oxlint-disable-next-line anti-slop/no-unknown-parameters
  client: unknown,
  description: HttpEndpointDescription
) => {
  const { identity, request } = description;
  let resolved: ReturnType<typeof endpointMethod> | undefined;

  return (
    // oxlint-disable-next-line anti-slop/no-unknown-parameters
    requestInput: unknown,
    responseMode: ResponseMode,
    sseOptions?: HttpSseDecoderOptions
  ) => {
    resolved ??= endpointMethod(client, description);

    const decodedRequest = {
      responseMode,
      ...(sseOptions === undefined ? undefined : { sseOptions }),
      ...(Predicate.isObject(requestInput)
        ? Object.fromEntries(
            request.parts.flatMap((part) =>
              part in requestInput ? [[part, requestInput[part]]] : []
            )
          )
        : undefined),
    };

    // oxlint-disable-next-line anti-slop/no-reflect-apply
    const result = Reflect.apply(resolved.method, resolved.target, [
      decodedRequest,
    ]);

    if (!Effect.isEffect(result)) {
      throw new TypeError(
        `HTTP client endpoint ${identity.endpoint} must return an Effect`
      );
    }

    // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context
    return result;
  };
};

// oxlint-disable-next-line anti-slop/no-unknown-parameters
const snapshotMetadata = (endpoint: string, result: unknown) => {
  const [data, response] = EffectArray.isArray(result) ? result : [];

  if (
    !Predicate.hasProperty(response, "status") ||
    !Predicate.hasProperty(response, "headers")
  ) {
    throw new TypeError(
      `HTTP client endpoint ${endpoint} must return its decoded value and response`
    );
  }

  return freezeMetadata({
    data: data === undefined ? null : data,
    status: response.status,
    headers: response.headers,
  });
};

const describeHttpOperation = (
  description: HttpEndpointDescription,
  source: ClientSource<unknown>
): HttpOperation => {
  const { identity, path, request } = description;
  const errors = httpOperationErrors(identity);

  const common = {
    identity,
    id: JSON.stringify([identity.groupId, identity.endpoint]),
    path,
    errors,
    takeOptions: () => null,
  };

  if (request.kind === "Streaming") {
    return {
      ...common,
      kind: request.kind,
      input: request.input,
      stream: createHttpStreamSource(
        errors.config,
        source.bindStream((client) => {
          const call = endpointCall(client, description);

          return (
            // oxlint-disable-next-line anti-slop/no-unknown-parameters
            requestInput: unknown,
            sseOptions: HttpSseDecoderOptions | undefined
          ) =>
            endpointStream(
              request.stream,
              // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context
              call(requestInput, "decoded-only", sseOptions)
            );
        }),
        request.stream
      ),
    };
  }

  const invoke = source.bindEffect((client) =>
    endpointCall(client, description)
  );

  const buffered = {
    ...common,
    // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context, anti-slop/no-unknown-parameters
    invoke: (requestInput: unknown) => invoke(requestInput, "decoded-only"),
  };

  if (request.kind === "Mutation") {
    return { ...buffered, kind: request.kind };
  }

  return {
    ...buffered,
    kind: request.kind,
    input: request.input,
    metadata: {
      // oxlint-disable-next-line anti-slop/no-unknown-parameters
      invoke: (requestInput: unknown) =>
        Effect.map(
          // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context
          invoke(requestInput, "decoded-and-response"),
          (result) => snapshotMetadata(identity.endpoint, result)
        ),
      errors,
    },
  };
};

const httpTreeErrors = (api: HttpApi.Top): TreeErrors<HttpOperation> => ({
  invalidPrefix: (message, cause) =>
    new EffectHttpApiQueryConfigError("InvalidKeyPrefix", message, {
      apiId: api.identifier,
      cause,
    }),
  invalidPath: ({ id, identity }) =>
    new EffectHttpApiQueryConfigError(
      "InvalidEndpointPath",
      `HTTP endpoint ${id} cannot be projected into a utility path`,
      identity
    ),
  pathCollision: ({ id, identity }, path, relation) =>
    new EffectHttpApiQueryConfigError(
      "EndpointPathCollision",
      `HTTP endpoint ${id} ${relation} utility path ${JSON.stringify(path)}`,
      { ...identity, path }
    ),
  unknownEncoder: (id, operation) =>
    new EffectHttpApiQueryConfigError(
      "UnknownKeyEncoder",
      `No query-enabled HTTP endpoint exists for key encoder ${id}`,
      operation?.identity ?? { apiId: api.identifier }
    ),
  missingEncoder: ({ id, identity }) =>
    new EffectHttpApiQueryConfigError(
      "MissingKeyEncoder",
      `HTTP endpoint ${id} requires a safe custom key encoder`,
      identity
    ),
});

const flattenKeyEncoders = (
  operations: readonly HttpOperation[],
  // oxlint-disable-next-line anti-slop/no-unknown-parameters
  suppliedEncoders: unknown,
  errors: TreeErrors<HttpOperation>
): ReadonlyMap<string, unknown> => {
  const keyEncoders = new Map<string, unknown>();

  if (!Predicate.isObject(suppliedEncoders)) {
    return keyEncoders;
  }

  const encoderGroups = new Set(
    operations.flatMap((operation) =>
      operation.kind !== "Mutation" && operation.input._tag === "Input"
        ? [operation.identity.groupId]
        : []
    )
  );

  for (const [groupId, endpoints] of Object.entries(suppliedEncoders)) {
    if (endpoints === undefined) {
      continue;
    }

    if (!encoderGroups.has(groupId)) {
      throw errors.unknownEncoder(JSON.stringify([groupId]));
    }

    if (!Predicate.isObject(endpoints)) {
      throw new TypeError("HTTP key encoders must be grouped by endpoint");
    }

    for (const [endpoint, encoder] of Object.entries(endpoints)) {
      keyEncoders.set(JSON.stringify([groupId, endpoint]), encoder);
    }
  }

  return keyEncoders;
};

export const compileHttpOperations = (
  api: HttpApi.Top,
  source: ClientSource<unknown>,
  // oxlint-disable-next-line anti-slop/no-unknown-parameters
  suppliedEncoders: unknown
): CompiledHttpOperations => {
  const descriptions = describeHttpEndpoints(api);

  const operations = descriptions.map((description) =>
    describeHttpOperation(description, source)
  );

  const errors = httpTreeErrors(api);

  return {
    operations,
    errors,
    keyEncoders: flattenKeyEncoders(operations, suppliedEncoders, errors),
    checkClient: (client) => {
      if (!Predicate.isObject(client)) {
        throw new EffectHttpApiQueryConfigError(
          "InvalidHttpClient",
          "Pass a `layer`, or a ready HttpApiClient as `client`",
          { apiId: api.identifier }
        );
      }

      for (const description of descriptions) {
        endpointMethod(client, description);
      }
    },
  };
};
