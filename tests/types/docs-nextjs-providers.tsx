"use client";

import type { DehydratedState } from "@tanstack/react-query";
import { QueryClientProvider, environmentManager } from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";
import { HydrateQueries } from "@ueberbrot/effect-api-query/react";
import type { ReactNode } from "react";

import { makeQueryClient, registry } from "./docs-nextjs-api.ts";

let browserQueryClient: QueryClient | undefined;

const getQueryClient = () => {
  if (environmentManager.isServer()) {
    return makeQueryClient();
  }
  browserQueryClient ??= makeQueryClient();
  return browserQueryClient;
};

export function Providers({ children }: { readonly children: ReactNode }) {
  return (
    <QueryClientProvider client={getQueryClient()}>
      {children}
    </QueryClientProvider>
  );
}

export function Hydrate({
  state,
  children,
}: {
  readonly state: DehydratedState;
  readonly children: ReactNode;
}) {
  return (
    <HydrateQueries registry={registry} state={state}>
      {children}
    </HydrateQueries>
  );
}
