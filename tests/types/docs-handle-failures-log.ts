import { isEffectRpcQueryError } from "@ueberbrot/effect-api-query";
import { Cause } from "effect";

const logRpcError = (error: unknown) => {
  if (isEffectRpcQueryError(error)) {
    console.error(error.rpcTag, error.operation);
    console.error(Cause.pretty(error.cause));
  }
};

void logRpcError;
