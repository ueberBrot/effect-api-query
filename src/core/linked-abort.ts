export const linkSignals = (
  controller: AbortController,
  signals: readonly (AbortSignal | undefined)[]
) => {
  const abort = () => {
    controller.abort();
  };
  for (const signal of signals) {
    if (signal?.aborted === true) {
      abort();
    }
    signal?.addEventListener("abort", abort, { once: true });
  }
  return () => {
    for (const signal of signals) {
      signal?.removeEventListener("abort", abort);
    }
  };
};
