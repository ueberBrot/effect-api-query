import * as Data from "effect/Data";

const QueryClientOperationErrorBase =
  /* @__PURE__ */
  Data.TaggedError("QueryClientOperationError")<{
    readonly cause: unknown;
    readonly message: string;
  }>;

/** A native QueryClient failure retaining the exact rejected value. */
export class QueryClientOperationError extends QueryClientOperationErrorBase {
  constructor(cause: unknown) {
    super({
      cause,
      message: "QueryClient operation failed",
    });
  }

  /** Serializes the wrapper without the original rejected value. */
  override toJSON() {
    return { _tag: this._tag, name: this.name };
  }
}
