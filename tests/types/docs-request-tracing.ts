import { createHttpApiQueryUtils } from "@ueberbrot/effect-api-query";
import { Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import { OtlpSerialization, OtlpTracer } from "effect/observability";

import { AppApi } from "./docs-http-quick-start-contract.ts";

export const telemetry = OtlpTracer.layer({
  url: "http://localhost:4318/v1/traces",
  resource: { serviceName: "users-browser" },
}).pipe(Layer.provide([OtlpSerialization.layerJson, FetchHttpClient.layer]));

export const http = createHttpApiQueryUtils(AppApi, {
  baseUrl: "http://localhost:3000",
  layer: Layer.merge(FetchHttpClient.layer, telemetry),
});
