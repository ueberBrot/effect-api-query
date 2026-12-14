import { Effect, Option, Schema } from "effect";
import { HttpApiMiddleware, HttpApiSchema } from "effect/http-api";

import { ErrorTranslation } from "./http-error-translation";

const errorSchema = Schema.String.pipe(
  Schema.middlewareDecoding<Schema.String, ErrorTranslation>(
    Effect.fn("ErrorTranslation.decode")(function* translateError(decode) {
      const translation = yield* ErrorTranslation;

      return (yield* decode).pipe(
        Option.map((value) => `${translation.prefix}${value}`)
      );
    })
  ),
  HttpApiSchema.status("Forbidden")
);

export class Authorization extends HttpApiMiddleware.Service<Authorization>()(
  "HttpExecution/Authorization",
  { error: errorSchema }
) {}
