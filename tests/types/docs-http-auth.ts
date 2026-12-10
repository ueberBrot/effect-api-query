import { createHttpApiQueryUtils } from "@ueberbrot/effect-api-query";
import { Effect, Layer, Redacted, Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import {
  HttpApi,
  HttpApiEndpoint,
  HttpApiGroup,
  HttpApiMiddleware,
  HttpApiSecurity,
} from "effect/http-api";

class Auth extends HttpApiMiddleware.Service<Auth>()("Auth", {
  requiredForClient: true,
  security: { bearer: HttpApiSecurity.bearer },
}) {}

const AccountApi = HttpApi.make("account").add(
  HttpApiGroup.make("me")
    .add(
      HttpApiEndpoint.get("get", "/me", {
        success: Schema.Struct({ name: Schema.String }),
      })
    )
    .middleware(Auth)
);

const AuthClient = HttpApiMiddleware.layerClientSecurity(
  Auth,
  "bearer",
  Effect.sync(() => Redacted.make(sessionStorage.getItem("token") ?? ""))
);

const http = createHttpApiQueryUtils(AccountApi, {
  baseUrl: "http://localhost:3000",
  layer: Layer.merge(FetchHttpClient.layer, AuthClient),
});
