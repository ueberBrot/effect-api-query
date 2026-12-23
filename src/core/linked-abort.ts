import type { RunPromiseExit } from "./types";

export const linkRunner =
  <R>(runner: RunPromiseExit<R>, stop: AbortSignal): RunPromiseExit<R> =>
  async (effect, options) => {
    const controller = new AbortController();

    const signals =
      options?.signal === undefined ? [stop] : [stop, options.signal];

    const abort = () => {
      controller.abort();
    };

    for (const signal of signals) {
      if (signal.aborted) {
        abort();
      }

      signal.addEventListener("abort", abort, { once: true });
    }

    try {
      return await runner(effect, { signal: controller.signal });
    } finally {
      for (const signal of signals) {
        signal.removeEventListener("abort", abort);
      }
    }
  };
