import { OperationNotFound } from "@effect-api-query/contracts";
import { getDeclaredError } from "@ueberbrot/effect-api-query";

// oxlint-disable-next-line anti-slop/no-unknown-parameters
export const isOperationNotFound = (error: unknown): boolean =>
  getDeclaredError(error) === OperationNotFound.literal;
