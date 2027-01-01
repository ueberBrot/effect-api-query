import { CancelledError } from "@tanstack/query-core";
import * as Effect from "effect/Effect";

import {
  QueryClientOperationError,
  QueryClientService,
} from "#effect-api-query/advanced";

import { makeQueryClient } from "./query-cache";

export const withQueryClient = Effect.provideServiceEffect(
  QueryClientService,
  makeQueryClient()
);

export const operationOutcome = <A, R>(
  operation: Effect.Effect<A, QueryClientOperationError, R>,
  failure: Error
) =>
  Effect.match(operation, {
    onSuccess: (value) => value,
    onFailure: (error) => {
      if (!(error instanceof QueryClientOperationError)) {
        return "unexpected";
      }

      if (error.cause === failure) {
        return "rejected";
      }

      return error.cause instanceof CancelledError ? "cancelled" : "unexpected";
    },
  });
