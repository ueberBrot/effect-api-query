import { fileURLToPath } from "node:url";

import type { Trace } from "vitest-spock";
import { runSpockTrace } from "vitest-spock/node";

const rootDir = fileURLToPath(new URL("../../", import.meta.url));

export const checkTrace = async (spec: string, model: string, trace: Trace) => {
  const { outcome } = await runSpockTrace(
    { spec: `spec/${spec}.spock`, model, ndjson: trace.toNdjson() },
    { rootDir }
  );

  return outcome;
};
