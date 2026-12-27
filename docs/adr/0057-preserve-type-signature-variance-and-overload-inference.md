# Preserve type signature variance and overload inference

Status: Accepted. Extended by [ADR 0078](0078-report-setup-mistakes-against-the-form-used.md) for the factory overloads.

Three non-obvious TypeScript signatures in `src/core/` encode variance and inference trade-offs that simpler shapes break:

- **`GeneratedQueryFunction` (`src/core/types.ts`)**: Intersects `QueryFunction<Data> & QueryFunction<Data, Key>` so broad native direct calls type-check while framework hooks still infer the narrowed key signature.
- **`adapterOptions` metadata (`src/core/types.ts`)**: Typed contravariantly as `(options: AdapterOptions) => void` so configured builders that accept wider adapter options remain assignable to the original unconfigured builder.
- **`recoverStream` overloads (`src/core/stream-recovery.ts`)**: Keeps separate overloads instead of a unified signature so union-typed `RecoverStreamOptions` annotations do not degrade direct callback type inference.
