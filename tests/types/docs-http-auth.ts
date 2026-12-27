import { QueryClient, QueryObserver } from "@tanstack/query-core";
import {
  createHttpApiQueryUtils,
  getDeclaredError,
} from "@ueberbrot/effect-api-query";
import { Effect, Layer, Redacted, Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import {
  HttpApi,
  HttpApiEndpoint,
  HttpApiGroup,
  HttpApiMiddleware,
  HttpApiSecurity,
} from "effect/http-api";

class SignedOut extends Schema.TaggedError<SignedOut>()("SignedOut", {}) {}

class Auth extends HttpApiMiddleware.Service<
  Auth,
  { clientError: SignedOut }
>()("Auth", {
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
  Effect.suspend(() => {
    const token = sessionStorage.getItem("token");
    return token === null
      ? Effect.fail(new SignedOut())
      : Effect.succeed(Redacted.make(token));
  })
);

const http = createHttpApiQueryUtils(AccountApi, {
  baseUrl: "http://localhost:3000",
  layer: Layer.merge(FetchHttpClient.layer, AuthClient),
});

const me = new QueryObserver(
  new QueryClient(),
  http.me.get.queryOptions()
).getCurrentResult();

if (getDeclaredError(me.error)?._tag === "SignedOut") {
  showSignIn();
}

declare function showSignIn(): void;

declare const token: string;
declare const queryClient: QueryClient;

sessionStorage.setItem("token", token);
void queryClient.resetQueries();
