/** Captures one open stream's cached value after local cleanup. @api public */
export { fetchStreamSnapshot } from "./core/stream-snapshot";

export type { StreamSnapshotOptions } from "./core/stream-snapshot";

/** Builds the key prefix that selects one query view of a leaf. @api public */
export { viewPrefix } from "./core/key-layout";

/** Builds a typed filter from application input. @api public */
export { createQueryFilter } from "./core/query-filter";

export type {
  QueryFilterEncoder,
  QueryFilterOptions,
} from "./core/query-filter";

/** Registers hand-written hydration codecs. @api public */
export {
  createHydrationRegistry,
  hydrationCallbacks,
  infiniteQueryCodec,
  queryViewCodec,
} from "./core/hydration";

export type { HydrationCodec, HydrationRegistryEntry } from "./core/hydration";

/** Resumes application-owned streams after a cursor. @api public */
export { recoverStream } from "./core/stream-recovery";

export type {
  RecoverStreamOptions,
  StreamConnectionState,
  StreamCursorPolicy,
} from "./core/stream-recovery";

/** Reuses one leaf's normalized input and key. @api public */
export { prepareInput } from "./core/prepared-input";

export type { PreparedInput } from "./core/prepared-input";

/** Consumes and publishes domain events. @api public */
export { consumeEvents } from "./core/consume-events";

export type { ConsumeEventsOptions } from "./core/consume-events";

export { runQueryEvents } from "./core/query-events";

/** Runs native cache operations as Effects. @api public */
export { queryEffects, QueryClientService } from "./core/query-effects";

export { QueryClientOperationError } from "./core/query-client-operation-error";

/** Shares unchanged decoded values between fetches. @api public */
export { schemaStructuralSharing } from "./core/schema-structural-sharing";

export type { SchemaStructuralSharingOptions } from "./core/schema-structural-sharing";

/** Owns a QueryClient, its resources, and their retirement. @api public */
export { acquireQueryOwner } from "./core/query-owner";

export type {
  QueryOwner,
  QueryOwnerSetup,
  WrapRunnerOptions,
} from "./core/query-owner";

/** Transfers a typed operation selection from a loader. @api public */
export {
  createQueryDescriptor,
  QueryDescriptorError,
} from "./core/query-descriptor";

export type { QueryDescriptor } from "./core/query-descriptor";

/** Maps Effect Reactivity keys to scoped invalidation. @api public */
export { bindReactivityInvalidation } from "./core/reactivity-invalidation";

export type {
  ReactivityInvalidationBinding,
  ReactivityInvalidationOptions,
} from "./core/reactivity-invalidation";
