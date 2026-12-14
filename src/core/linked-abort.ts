import type { RunPromiseExit } from "./types";

const linkSignals = (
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

export const linkRunner =
  <R>(runner: RunPromiseExit<R>, stop: AbortSignal): RunPromiseExit<R> =>
  async (effect, options) => {
    const controller = new AbortController();
    const unlink = linkSignals(controller, [stop, options?.signal]);

    try {
      return await runner(effect, { signal: controller.signal });
    } finally {
      unlink();
    }
  };
