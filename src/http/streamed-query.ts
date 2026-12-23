import * as Effect from "effect/Effect";
import * as HttpApiSchema from "effect/http-api/HttpApiSchema";
import * as Predicate from "effect/Predicate";
import * as Stream from "effect/Stream";

import type { StreamingOperation } from "../core/operation";
import { isPositiveSafeInteger } from "../core/streamed-query";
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
  const { maxEventSize = 10 * 1024 * 1024, dispatchEmptyNamedEvents = false } =
    Predicate.isObject(sseOptions) ? sseOptions : {};

  if (!isPositiveSafeInteger(maxEventSize)) {
    throw config(
      "InvalidMaxEventSize",
      "sseOptions.maxEventSize must be a positive safe integer"
    );
  }

  if (!Predicate.isBoolean(dispatchEmptyNamedEvents)) {
    throw config(
      "InvalidSseOptions",
      "sseOptions.dispatchEmptyNamedEvents must be a boolean"
    );
  }

  return Object.freeze({ maxEventSize, dispatchEmptyNamedEvents });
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
    if (stream === "StreamNdjson") {
      return { identity: {}, open: (input) => open(input, undefined) };
    }

    const sseOptions = decoderOptions(config, decoder);
    const { maxEventSize, dispatchEmptyNamedEvents } = sseOptions;

    return {
      identity: {
        maxEventSize,
        ...(dispatchEmptyNamedEvents
          ? { dispatchEmptyNamedEvents }
          : undefined),
      },
      open: (input) => open(input, sseOptions),
    };
  };
