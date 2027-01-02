import { once } from "node:events";
import { setImmediate } from "node:timers/promises";

import * as Effect from "effect/Effect";
import * as Latch from "effect/Latch";

import { getExecutionCause } from "#effect-api-query";

/* oxlint-disable anti-slop/no-unknown-returns */
export const captureFailure = async (
  promise: PromiseLike<unknown>
): Promise<unknown> => {
  try {
    return await promise;
  } catch (error) {
    return error;
  }
};

export const captureThrown = <E>(
  ErrorClass: abstract new (...args: never) => E,
  run: () => unknown
): E => {
  try {
    run();
  } catch (error) {
    if (error instanceof ErrorClass) {
      return error;
    }

    throw error;
  }

  throw new Error(`Expected ${ErrorClass.name}`);
};

export const captureUnhandledRejection = async (
  run: () => Promise<unknown>
): Promise<unknown> => {
  const listeners = process.listeners("unhandledRejection");
  process.removeAllListeners("unhandledRejection");

  try {
    const reported = once(process, "unhandledRejection");
    await run();
    const reasons: unknown[] = await reported;

    return reasons[0];
  } finally {
    for (const listener of listeners) {
      process.on("unhandledRejection", listener);
    }
  }
};
/* oxlint-enable anti-slop/no-unknown-returns */

// oxlint-disable-next-line anti-slop/no-unknown-parameters
export const dieDefect = (error: unknown) => {
  const reason = getExecutionCause(error)?.reasons[0];

  return reason?._tag === "Die" ? reason.defect : undefined;
};

export const invalidTimeouts = [
  { name: "negative", value: -1 },
  { name: "negative-infinity", value: Number.NEGATIVE_INFINITY },
  { name: "nan", value: Number.NaN },
  { name: "overflow", value: 2_147_483_648 },
  { name: "string", value: "10" },
];

export const recordUnhandledRejections = () => {
  let count = 0;

  const receive = () => {
    count += 1;
  };

  process.on("unhandledRejection", receive);

  return {
    count: () => count,
    stop: () => {
      process.off("unhandledRejection", receive);
    },
  };
};

export const nextTurn = Effect.promise(async () => {
  await setImmediate();
});

export const gate = () => {
  const latch = Latch.makeUnsafe();
  let pending: Promise<void> | undefined;
  let notify: (() => void) | undefined;

  return {
    await: latch.await,
    get promise() {
      // oxlint-disable-next-line promise/avoid-new
      pending ??= new Promise<void>((resolve) => {
        if (latch.isOpen()) {
          resolve();
        } else {
          notify = resolve;
        }
      });

      return pending;
    },
    open: () => {
      notify?.();
      latch.openUnsafe();
    },
  };
};

export const pauseInterceptor = () => {
  const intercepted = gate();
  const resumed = gate();

  const pause = async () => {
    intercepted.open();
    await resumed.promise;
  };

  const pauseThenNext = async <A>({
    next,
  }: {
    readonly next: () => Promise<A>;
  }) => {
    await pause();

    return await next();
  };

  return { intercepted, resumed, pause, pauseThenNext };
};
