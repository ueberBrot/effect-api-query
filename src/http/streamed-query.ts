import * as Effect from "effect/Effect";
import * as HttpApiSchema from "effect/http-api/HttpApiSchema";
import * as Predicate from "effect/Predicate";
import * as Stream from "effect/Stream";

import type { StreamingOperation } from "../core/operation";
import type { EffectHttpApiQueryConfigErrorCode } from "./config-error";
import type { HttpSseDecoderOptions } from "./types";

export type HttpConfigError = (
  code: EffectHttpApiQueryConfigErrorCode,
  message: string
) => Error;

const decoderOptions = (
  config: HttpConfigError,
  // oxlint-disable-next-line anti-slop/no-unknown-parameters
  sseOptions: unknown
): HttpSseDecoderOptions => {
  const decoder = Predicate.isObject(sseOptions) ? sseOptions : undefined;
  const maxEventSize = decoder?.["maxEventSize"];
  const dispatchEmptyNamedEvents = decoder?.["dispatchEmptyNamedEvents"];
  const limit = maxEventSize === undefined ? 10 * 1024 * 1024 : maxEventSize;

  if (
    !Predicate.isNumber(limit) ||
    !Number.isSafeInteger(limit) ||
    limit <= 0
  ) {
    throw config(
      "InvalidMaxEventSize",
      "sseOptions.maxEventSize must be a positive safe integer"
    );
  }

  if (
    dispatchEmptyNamedEvents !== undefined &&
    !Predicate.isBoolean(dispatchEmptyNamedEvents)
  ) {
    throw config(
      "InvalidSseOptions",
      "sseOptions.dispatchEmptyNamedEvents must be a boolean"
    );
  }

  return Object.freeze({
    maxEventSize: limit,
    dispatchEmptyNamedEvents: dispatchEmptyNamedEvents ?? false,
  });
};

export const endpointStream = (
  stream: "StreamSse" | "StreamNdjson",
  response: Effect.Effect<unknown, unknown, unknown>
) =>
  Stream.unwrap(
    // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context
    response.pipe(
      Effect.map((value) => {
        if (
          Predicate.hasProperty(value, "body") &&
          Predicate.hasProperty(value, "headers") &&
          Stream.isStream(value.body)
        ) {
          return value.body.pipe(
            Stream.map((body) =>
              HttpApiSchema.withHeaders({
                body,
                headers: value.headers,
              })
            )
          );
        }

        if (!Stream.isStream(value)) {
          throw new TypeError(
            `HTTP ${stream === "StreamSse" ? "SSE" : "NDJSON"} clients must return a Stream`
          );
        }

        return value;
      })
    )
  );

export const createHttpStreamSource =
  (
    config: HttpConfigError,
    open: (
      // oxlint-disable-next-line anti-slop/no-unknown-parameters
      input: unknown,
      sseOptions: HttpSseDecoderOptions | undefined
    ) => Stream.Stream<unknown, unknown, unknown>,
    stream: "StreamSse" | "StreamNdjson"
  ): StreamingOperation["stream"] =>
  (decoder) => {
    const sseOptions =
      stream === "StreamSse" ? decoderOptions(config, decoder) : undefined;

    return {
      identity: {
        ...(sseOptions === undefined
          ? undefined
          : { maxEventSize: sseOptions.maxEventSize }),
        ...(sseOptions?.dispatchEmptyNamedEvents === true
          ? { dispatchEmptyNamedEvents: true }
          : undefined),
      },
      open: (input) => open(input, sseOptions),
    };
  };
