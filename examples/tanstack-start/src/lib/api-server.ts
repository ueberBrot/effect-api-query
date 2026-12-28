import "@tanstack/react-start/server-only";
import { createMiddleware, getRouterInstance } from "@tanstack/react-start";

import { getExampleHost } from "./server-host.ts";

export const handleApiRequest = async (request: Request): Promise<Response> => {
  const host = await getExampleHost();

  return await host.handleRequest(request);
};

export const disposeWithoutRender = createMiddleware().server(
  async ({ next }) => {
    const router = await getRouterInstance();

    try {
      return await next();
    } finally {
      if (router.serverSsr === undefined) {
        await router.options.context.dispose();
      }
    }
  }
);
