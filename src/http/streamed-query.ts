import { Effect, Predicate, Stream } from "effect";
import { HttpApiSchema } from "effect/http-api";

import type { StreamingOperation } from "../core/operation";
import type { EffectHttpApiQueryConfigErrorCode } from "./errors";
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

export const createHttpStreamSource =
  (
    config: HttpConfigError,
    stream: "StreamSse" | "StreamNdjson",
    invoke: (
      // oxlint-disable-next-line anti-slop/no-unknown-parameters
      input: unknown,
      sseOptions: HttpSseDecoderOptions | undefined
    ) => Effect.Effect<unknown, unknown, unknown>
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
      open: (input) =>
        Stream.unwrap(
          // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context
          Effect.suspend(() => invoke(input, sseOptions)).pipe(
            Effect.map((response) => {
              if (
                Predicate.hasProperty(response, "body") &&
                Predicate.hasProperty(response, "headers") &&
                Stream.isStream(response.body)
              ) {
                return response.body.pipe(
                  Stream.map((body) =>
                    HttpApiSchema.withHeaders({
                      body,
                      headers: response.headers,
                    })
                  )
                );
              }
              if (!Stream.isStream(response)) {
                throw new TypeError(
                  `HTTP ${stream === "StreamSse" ? "SSE" : "NDJSON"} clients must return a Stream`
                );
              }
              return response;
            })
          )
        ),
    };
  };
