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
/* oxlint-enable anti-slop/no-unknown-returns */

// oxlint-disable-next-line anti-slop/no-unknown-parameters, anti-slop/no-unknown-returns
export const dieDefect = (error: unknown) => {
  const reason = getExecutionCause(error)?.reasons[0];
  return reason?._tag === "Die" ? reason.defect : undefined;
};

export const gate = () => {
  let open!: () => void;
  // oxlint-disable-next-line promise/avoid-new
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
};
