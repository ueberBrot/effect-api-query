import { expect, it, vi } from "vitest";

import UserPage from "./docs-nextjs-page.tsx";

it.each(["abc", "1.5", "9007199254740993"])(
  "answers /users/%s with a 404",
  async (id) => {
    vi.stubGlobal("fetch", vi.fn());

    await expect(UserPage({ params: Promise.resolve({ id }) })).rejects.toThrow(
      "NEXT_HTTP_ERROR_FALLBACK;404"
    );
    expect(fetch).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  }
);
