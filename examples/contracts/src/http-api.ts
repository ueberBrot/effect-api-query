import { Schema } from "effect";
import {
  HttpApi,
  HttpApiEndpoint,
  HttpApiGroup,
  HttpApiMiddleware,
  HttpApiSchema,
} from "effect/http-api";

import {
  DiagnosticDuration,
  DiagnosticFailure,
  DiagnosticOperationStatus,
  DiagnosticStatus,
  DirectoryCapacityExceeded,
  DirectoryFirstPage,
  DirectoryWriteQuotaExceeded,
  ExampleAuthorizationError,
  InvalidOperationInput,
  InvalidUserInput,
  OperationCapacityExceeded,
  OperationId,
  OperationNotFound,
  User,
  UserIdentity,
  UserLocale,
  UserPage,
  UserPageInput,
  UserWriteInput,
} from "./contracts.ts";

const unauthorized = ExampleAuthorizationError.pipe(
  HttpApiSchema.status("Unauthorized")
);

export class ExampleHttpAuthorization extends HttpApiMiddleware.Service<ExampleHttpAuthorization>()(
  "@effect-api-query/contracts/ExampleHttpAuthorization",
  { error: unauthorized }
) {}

const missingUser = Schema.Literal("user-not-found").pipe(
  HttpApiSchema.status("NotFound")
);
const invalidUser = InvalidUserInput.pipe(HttpApiSchema.status("BadRequest"));

const users = HttpApiGroup.make("users").add(
  HttpApiEndpoint.get("list", "/users", { success: DirectoryFirstPage }),
  HttpApiEndpoint.get("get", "/users/:id", {
    params: { id: Schema.Int },
    query: { locale: Schema.optionalKey(UserLocale) },
    success: User,
    error: [missingUser, invalidUser],
  }),
  HttpApiEndpoint.post("create", "/users", {
    payload: UserWriteInput,
    success: User,
    error: [
      invalidUser,
      DirectoryCapacityExceeded.pipe(HttpApiSchema.status("Conflict")),
      DirectoryWriteQuotaExceeded.pipe(HttpApiSchema.status("TooManyRequests")),
    ],
  }),
  HttpApiEndpoint.delete("delete", "/users/:id", {
    params: { id: Schema.Int },
    query: { revision: UserIdentity.revision },
    success: HttpApiSchema.NoContent,
    error: missingUser,
  }).middleware(ExampleHttpAuthorization),
  HttpApiEndpoint.get("page", "/users/page", {
    query: UserPageInput,
    success: UserPage,
  })
);

const invalidOperation = InvalidOperationInput.pipe(
  HttpApiSchema.status("BadRequest")
);

const diagnostics = HttpApiGroup.make("diagnostics").add(
  HttpApiEndpoint.get("fail", "/diagnostics/fail", {
    success: Schema.Never,
    error: DiagnosticFailure.pipe(HttpApiSchema.status("UnprocessableEntity")),
  }),
  HttpApiEndpoint.post("slow", "/diagnostics/slow", {
    query: {
      durationMs: DiagnosticDuration,
      operationId: OperationId,
    },
    success: Schema.String,
    error: [
      unauthorized,
      invalidOperation,
      OperationCapacityExceeded.pipe(
        HttpApiSchema.status("ServiceUnavailable")
      ),
    ],
  }),
  HttpApiEndpoint.get(
    "operationStatus",
    "/diagnostics/operations/:operationId",
    {
      params: { operationId: OperationId },
      success: DiagnosticOperationStatus,
      error: [
        unauthorized,
        invalidOperation,
        OperationNotFound.pipe(HttpApiSchema.status("NotFound")),
      ],
    }
  ),
  HttpApiEndpoint.get("status", "/diagnostics/status", {
    success: DiagnosticStatus,
    error: unauthorized,
  })
);

export const exampleHttpApi = HttpApi.make("ExampleApi")
  .add(users, diagnostics)
  .prefix("/api");
