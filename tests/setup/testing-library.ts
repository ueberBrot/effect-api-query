import { beforeAll } from "vite-plus/test";

beforeAll(async () => {
  if ("document" in globalThis) {
    const { configure } = await import("@testing-library/react");

    configure({ asyncUtilTimeout: 10_000 });
  }
});
