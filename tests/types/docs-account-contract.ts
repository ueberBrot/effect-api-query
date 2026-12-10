// fallow-ignore-file unused-export
import { Schema } from "effect";
import {
  HttpApi,
  HttpApiEndpoint,
  HttpApiGroup,
  HttpApiMiddleware,
  HttpApiSecurity,
} from "effect/http-api";

export class SignedOut extends Schema.TaggedError<SignedOut>()(
  "SignedOut",
  {}
) {}

export class Auth extends HttpApiMiddleware.Service<
  Auth,
  { clientError: SignedOut }
>()("Auth", {
  requiredForClient: true,
  security: { bearer: HttpApiSecurity.bearer },
}) {}

export const AccountApi = HttpApi.make("account").add(
  HttpApiGroup.make("me")
    .add(
      HttpApiEndpoint.get("get", "/me", {
        success: Schema.Struct({ name: Schema.String }),
      })
    )
    .middleware(Auth)
);
