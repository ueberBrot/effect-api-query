import { Context, Effect } from "effect";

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
