import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

import type { RunPromiseExit } from "#effect-api-query";

export class ErrorTranslation extends Context.Service<
  ErrorTranslation,
  { readonly prefix: string }
>()("HttpExecution/ErrorTranslation") {}

export const runWithErrorTranslation: RunPromiseExit<ErrorTranslation> = async (
  effect,
  options
) =>
  await Effect.runPromiseExit(
    effect.pipe(
      Effect.provideService(ErrorTranslation, { prefix: "translated: " })
    ),
    options
  );
