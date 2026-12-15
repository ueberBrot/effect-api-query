import * as Effect from "effect/Effect";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as RpcMiddleware from "effect/rpc/RpcMiddleware";
import * as Schema from "effect/Schema";

import { CommandStatus, CommandSteps, OperationId } from "./command-status.ts";
import { DiagnosticFailure } from "./diagnostic-failure.ts";
import { ExampleAuthorizationError } from "./example-authorization-error.ts";
import { SeedUser } from "./seed-user.ts";
import { DirectoryFirstPage, UserPage, UserPageInput } from "./user-page.ts";
import { User, UserIdentity, UserLocale } from "./user.ts";

export const DirectoryCapacityExceeded = Schema.Literal(
  "directory-capacity-exceeded"
);

export const DirectoryWriteQuotaExceeded = Schema.Literal(
  "directory-write-quota-exceeded"
);

export const InvalidUserInput = Schema.Literal("invalid-user-input");

export class ExampleAuthorization extends RpcMiddleware.Service<ExampleAuthorization>()(
  "@effect-api-query/contracts/ExampleAuthorization",
  { error: ExampleAuthorizationError }
) {}

export const operationSessionPath = "/api/demo-operations";

export const OperationNotFound = Schema.Literal("operation-not-found");

export const InvalidOperationInput = Schema.Literal("invalid-operation-input");

export const OperationCapacityExceeded = Schema.Literal(
  "operation-capacity-exceeded"
);

const operationInputErrors = [ExampleAuthorizationError, InvalidOperationInput];

const operationLookupError = Schema.Union([
  ...operationInputErrors,
  OperationNotFound,
]);

const operationAdmissionError = Schema.Union([
  ...operationInputErrors,
  OperationCapacityExceeded,
]);

export const maxDiagnosticDurationMs = 60_000;

export const DiagnosticDuration = Schema.Int.check(
  Schema.isBetween({ minimum: 0, maximum: maxDiagnosticDurationMs })
);

const operationIdPayload = { operationId: OperationId };

const CommandsStart = Rpc.make("commands.start", {
  payload: {
    ...operationIdPayload,
    steps: CommandSteps.pipe(Schema.withConstructorDefault(Effect.succeed(40))),
  },
  success: CommandStatus,
  error: operationAdmissionError,
});

const CommandsReserve = Rpc.make("commands.reserve", {
  payload: operationIdPayload,
  success: Schema.Void,
  error: operationAdmissionError,
});

const CommandsStatus = Rpc.make("commands.status", {
  payload: operationIdPayload,
  success: Schema.NullOr(CommandStatus),
  error: operationLookupError,
});

const CommandsCancel = Rpc.make("commands.cancel", {
  payload: operationIdPayload,
  success: CommandStatus,
  error: operationLookupError,
});

export type CommandPayload = Rpc.Payload<typeof CommandsStart>;

const UsersGet = Rpc.make("users.get", {
  payload: {
    id: Schema.Int,
    locale: UserLocale.pipe(
      Schema.optionalKey,
      Schema.withConstructorDefault(Effect.succeed("en"))
    ),
  },
  success: User,
  error: Schema.Union([Schema.Literal("user-not-found"), InvalidUserInput]),
});

const UsersList = Rpc.make("users.list", {
  success: DirectoryFirstPage,
});

const UsersPage = Rpc.make("users.page", {
  payload: UserPageInput,
  success: UserPage,
});

const UsersCreate = Rpc.make("users.create", {
  payload: SeedUser,
  success: User,
  error: Schema.Union([
    InvalidUserInput,
    DirectoryCapacityExceeded,
    DirectoryWriteQuotaExceeded,
  ]),
});

const UsersDelete = Rpc.make("users.delete", {
  payload: UserIdentity,
  success: Schema.Void,
  error: Schema.Literal("user-not-found"),
}).middleware(ExampleAuthorization);

const DiagnosticsSlow = Rpc.make("diagnostics.slow", {
  payload: {
    durationMs: DiagnosticDuration.pipe(
      Schema.optionalKey,
      Schema.withConstructorDefault(Effect.succeed(maxDiagnosticDurationMs))
    ),
    operationId: Schema.optionalKey(OperationId),
  },
  success: Schema.String,
  error: operationAdmissionError,
});

export type SlowDiagnosticInput = Rpc.PayloadConstructor<
  typeof DiagnosticsSlow
>;

const DiagnosticsCancel = Rpc.make("diagnostics.cancel", {
  payload: operationIdPayload,
  success: Schema.Void,
  error: operationLookupError,
});

const DiagnosticsPing = Rpc.make("diagnostics.ping", { success: Schema.Void });

// oxlint-disable-next-line eslint/no-redeclare
export const DiagnosticStatus = Schema.Struct({
  interrupted: Schema.Int,
  started: Schema.Int,
});

export type DiagnosticStatus = typeof DiagnosticStatus.Type;

// oxlint-disable-next-line eslint/no-redeclare
export const DiagnosticOperationStatus = Schema.Struct({
  ...DiagnosticStatus.fields,
  completed: Schema.Int,
});

export type DiagnosticOperationStatus = typeof DiagnosticOperationStatus.Type;

const DiagnosticsStatusRpc = Rpc.make("diagnostics.status", {
  success: DiagnosticStatus,
  error: ExampleAuthorizationError,
});

const DiagnosticsOperationStatus = Rpc.make("diagnostics.operationStatus", {
  payload: operationIdPayload,
  success: DiagnosticOperationStatus,
  error: operationLookupError,
});

const DiagnosticsFail = Rpc.make("diagnostics.fail", {
  success: Schema.Never,
  error: DiagnosticFailure,
});

const DiagnosticsStream = Rpc.make("diagnostics.stream", {
  success: Schema.String,
  stream: true,
});

export const exampleRpcGroup = RpcGroup.make(
  CommandsStart,
  CommandsReserve,
  CommandsStatus,
  CommandsCancel,
  UsersGet,
  UsersList,
  UsersPage,
  UsersCreate,
  UsersDelete,
  DiagnosticsSlow,
  DiagnosticsCancel,
  DiagnosticsStatusRpc,
  DiagnosticsOperationStatus,
  DiagnosticsPing,
  DiagnosticsFail,
  DiagnosticsStream
);
