import { Array as EffectArray, Effect, Predicate } from "effect";
import type { Cause } from "effect";
import type { HttpApi } from "effect/http-api";

import { isCallback } from "../core/configure";
import {
  freezeMetadata,
  prepareMetadataExecution,
} from "../core/metadata-query";
import type {
  MutationOperation,
  StreamingOperation,
  RuntimeKeyEncoder,
  TreeErrors,
  UnaryOperation,
} from "../core/operation";
import type { ClientSource } from "../core/owned-client";
import {
  EffectHttpApiQueryConfigError,
  EffectHttpApiQueryError,
} from "./errors";
import type { HttpApiEndpointIdentity } from "./errors";
import { createHttpRequest } from "./request";
import type { HttpRequestDescription } from "./request";
import { createHttpStreamPreparation } from "./streamed-query";
import type { HttpSseDecoderOptions } from "./types";

type HttpOperation = (
  | UnaryOperation
  | MutationOperation
  | StreamingOperation
) & {
  readonly identity: HttpApiEndpointIdentity;
};

type ResponseMode = "decoded-only" | "decoded-and-response";

export interface CompiledHttpOperations {
  readonly operations: readonly (
    | UnaryOperation
    | MutationOperation
    | StreamingOperation
  )[];
  readonly errors: TreeErrors;
  readonly keyEncoders: ReadonlyMap<string, RuntimeKeyEncoder>;
}

interface HttpEndpointDescription {
  readonly identity: HttpApiEndpointIdentity;
  readonly topLevel: boolean;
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
  for (const group of Object.values(api.groups)) {
    for (const endpoint of Object.values(group.endpoints)) {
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
      descriptions.push({ identity, topLevel: group.topLevel, request });
    }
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

const extractHttpEndpoints = (
  api: HttpApi.Top,
  source: ClientSource
): readonly HttpOperation[] => {
  const operations: HttpOperation[] = [];
  for (const { identity, topLevel, request } of describeHttpEndpoints(api)) {
    const readyTarget =
      source._tag === "Ready"
        ? endpointTarget(source.client, topLevel, identity.groupId)
        : undefined;
    const invokeOn = (
      // oxlint-disable-next-line anti-slop/no-unknown-parameters
      target: unknown,
      // oxlint-disable-next-line anti-slop/no-unknown-parameters
      requestInput: unknown,
      responseMode: ResponseMode,
      sseOptions?: HttpSseDecoderOptions
    ) => {
      const method = Predicate.hasProperty(target, identity.endpoint)
        ? target[identity.endpoint]
        : undefined;
      if (!isCallback(method)) {
        throw new TypeError(
          `Missing HTTP client endpoint ${identity.endpoint}`
        );
      }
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
      const result = Reflect.apply(method, target, [decodedRequest]);
      if (!Effect.isEffect(result)) {
        throw new TypeError(
          `HTTP client endpoint ${identity.endpoint} must return an Effect`
        );
      }
      // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context
      return result;
    };
    const invoke = (
      // oxlint-disable-next-line anti-slop/no-unknown-parameters
      requestInput: unknown,
      responseMode: ResponseMode,
      sseOptions?: HttpSseDecoderOptions
    ) =>
      source._tag === "Ready"
        ? // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context
          invokeOn(readyTarget, requestInput, responseMode, sseOptions)
        : // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context
          source.acquire.pipe(
            Effect.flatMap(({ client, context }) =>
              // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context
              invokeOn(
                endpointTarget(client, topLevel, identity.groupId),
                requestInput,
                responseMode,
                sseOptions
              ).pipe(Effect.provideContext(context))
            )
          );
    const common = {
      identity,
      id: JSON.stringify([identity.groupId, identity.endpoint]),
      path: topLevel
        ? [identity.endpoint]
        : [identity.groupId, identity.endpoint],
      unsupportedQueryHash: (option: "queryKeyHashFn" | "queryHash") =>
        new EffectHttpApiQueryConfigError(
          "UnsupportedQueryHash",
          `${option} must be configured through QueryClient defaults`,
          identity
        ),
      takeOptions: () => null,
    };
    if (request.kind === "Streaming") {
      operations.push({
        ...common,
        ...request,
        kind: "Streaming",
        prepareStream: createHttpStreamPreparation(
          identity,
          request.stream,
          (requestInput, sseOptions) =>
            // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context
            invoke(requestInput, "decoded-only", sseOptions)
        ),
      });
    } else {
      operations.push({
        ...common,
        ...request,
        // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context
        invoke: (requestInput) => invoke(requestInput, "decoded-only"),
        ...(request.kind === "Unary"
          ? {
              prepareMetadata: (
                options,
                runPromiseExit,
                requestOptions,
                skipped
              ) =>
                prepareMetadataExecution(
                  {
                    // oxlint-disable-next-line anti-slop/no-unknown-parameters
                    invoke: (requestInput: unknown) =>
                      Effect.map(
                        // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context
                        invoke(requestInput, "decoded-and-response"),
                        (result) => {
                          const [data, response] = EffectArray.isArray(result)
                            ? result
                            : [];
                          if (
                            !Predicate.hasProperty(response, "status") ||
                            !Predicate.hasProperty(response, "headers")
                          ) {
                            throw new TypeError(
                              `HTTP client endpoint ${identity.endpoint} must return its decoded value and response`
                            );
                          }
                          return freezeMetadata({
                            data: data === undefined ? null : data,
                            status: response.status,
                            headers: response.headers,
                          });
                        }
                      ),
                    executionError: (
                      operation: "metadata",
                      cause: Cause.Cause<unknown>
                    ) =>
                      new EffectHttpApiQueryError(identity, operation, cause),
                  },
                  options,
                  runPromiseExit,
                  requestOptions,
                  skipped
                ),
            }
          : undefined),
        executionError: (operation, cause) =>
          new EffectHttpApiQueryError(identity, operation, cause),
      });
    }
  }
  return operations;
};

const httpTreeErrors = (
  api: HttpApi.Top,
  operations: readonly HttpOperation[]
): TreeErrors => {
  let identities: Map<string, HttpApiEndpointIdentity> | undefined;
  const identity = (id: string) => {
    if (identities === undefined) {
      identities = new Map();
      for (const operation of operations) {
        identities.set(operation.id, operation.identity);
      }
    }
    return identities.get(id) ?? { apiId: api.identifier };
  };
  return {
    invalidPrefix: (reason, cause) =>
      new EffectHttpApiQueryConfigError(
        "InvalidKeyPrefix",
        reason === "Shape"
          ? "keyPrefix must be a non-empty readonly tuple of JSON-safe values"
          : "keyPrefix must contain only JSON-safe values",
        { apiId: api.identifier, cause }
      ),
    invalidPath: (id) =>
      new EffectHttpApiQueryConfigError(
        "InvalidEndpointPath",
        `HTTP endpoint ${id} cannot be projected into a utility path`,
        identity(id)
      ),
    pathCollision: (id, path, relation) =>
      new EffectHttpApiQueryConfigError(
        "EndpointPathCollision",
        `HTTP endpoint ${id} ${relation} utility path ${JSON.stringify(path)}`,
        { ...identity(id), path }
      ),
    unknownEncoder: (id) =>
      new EffectHttpApiQueryConfigError(
        "UnknownKeyEncoder",
        `No query-enabled HTTP endpoint exists for key encoder ${id}`,
        identity(id)
      ),
    missingEncoder: (id) =>
      new EffectHttpApiQueryConfigError(
        "MissingKeyEncoder",
        `HTTP endpoint ${id} requires a safe custom key encoder`,
        identity(id)
      ),
  };
};

export const compileHttpOperations = (
  api: HttpApi.Top,
  source: ClientSource,
  // oxlint-disable-next-line anti-slop/no-unknown-parameters
  suppliedEncoders: unknown
): CompiledHttpOperations => {
  const operations = extractHttpEndpoints(api, source);
  const errors = httpTreeErrors(api, operations);
  const keyEncoders = new Map<string, RuntimeKeyEncoder>();
  if (Predicate.isObject(suppliedEncoders)) {
    const entries = Object.entries(suppliedEncoders);
    if (entries.length > 0) {
      const encoderGroups = new Set<string>();
      for (const operation of operations) {
        if (operation.kind !== "Mutation" && operation.input._tag === "Input") {
          encoderGroups.add(operation.identity.groupId);
        }
      }

      for (const [groupId, endpoints] of entries) {
        if (!encoderGroups.has(groupId)) {
          throw errors.unknownEncoder(JSON.stringify([groupId]));
        }
        if (!Predicate.isObject(endpoints)) {
          throw new TypeError("HTTP key encoders must be grouped by endpoint");
        }

        for (const [endpoint, encoder] of Object.entries(endpoints)) {
          keyEncoders.set(
            JSON.stringify([groupId, endpoint]),
            // oxlint-disable-next-line anti-slop/require-safety-comment-for-type-assertion, typescript/no-unsafe-type-assertion, typescript/consistent-type-assertions -- public overloads type the encoders; validateKeyEncoders reports unknown and non-function entries
            encoder as RuntimeKeyEncoder
          );
        }
      }
    }
  }
  return { operations, errors, keyEncoders };
};
