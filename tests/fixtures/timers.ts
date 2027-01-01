import { setImmediate } from "node:timers/promises";

import { vi } from "vite-plus/test";

export const withFakeTimers = async <A>(run: () => Promise<A> | A) => {
  await setImmediate();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

  try {
    return await run();
  } finally {
    vi.useRealTimers();
  }
};
