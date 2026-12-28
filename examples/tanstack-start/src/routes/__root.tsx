import { DemoWriteAccess } from "@effect-api-query/shared/demo-write-access.tsx";
import {
  createRootRouteWithContext,
  HeadContent,
  Outlet,
  Scripts,
  useHydrated,
} from "@tanstack/react-router";
import type { ReactNode } from "react";

import { NavigationLink } from "../components/navigation-link.tsx";
import { disposeWithoutRender } from "../lib/api-server.ts";
import type { TanStackStartApplication } from "../lib/application.ts";

import stylesheet from "../styles.css?url";

const pageLinks = [
  { to: "/", label: "Users" },
  { to: "/http", label: "HTTP users" },
  { to: "/http-failure", label: "HTTP SSR failure" },
  { to: "/details", label: "Featured user" },
  { to: "/diagnostics", label: "Diagnostics" },
  { to: "/failure", label: "SSR failure" },
] as const;

const Root = () => (
  <Document>
    <div className="text-text-secondary grid min-h-screen grid-rows-[auto_1fr_auto]">
      <header className="border-border bg-background/95 border-b backdrop-blur">
        <div className="mx-auto flex w-full max-w-7xl flex-col gap-4 px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <NavigationLink to="/" variant="brand">
            <span
              aria-hidden="true"
              className="bg-brand-600 size-2 rounded-full"
            />
            effect-api-query
          </NavigationLink>
          <nav aria-label="Primary">
            <ul className="flex flex-wrap gap-1 p-0">
              <li className="list-none">
                <NavigationLink to="/workflows" search={{ example: "events" }}>
                  HTTP workflows
                </NavigationLink>
              </li>
              {pageLinks.map(({ to, label }) => (
                <li className="list-none" key={to}>
                  <NavigationLink
                    activeProps={{
                      className:
                        "border-brand-800 bg-brand-950/60 text-brand-200",
                    }}
                    to={to}
                  >
                    {label}
                  </NavigationLink>
                </li>
              ))}
            </ul>
          </nav>
          <DemoWriteAccess />
        </div>
      </header>
      <Outlet />
      <footer className="border-border-subtle text-text-subtle mx-auto w-full max-w-7xl border-t px-4 py-6 text-sm sm:px-6">
        Generated Effect RPC and HTTP options with the TanStack Query lifecycle.
      </footer>
    </div>
  </Document>
);

const Document = ({ children }: { readonly children: ReactNode }) => {
  const hydrated = useHydrated();

  return (
    <html lang="en">
      <head>
        <HeadContent />
      </head>
      <body
        className="m-0 min-h-screen min-w-80 antialiased"
        data-hydrated={hydrated ? "" : undefined}
      >
        {children}
        <Scripts />
      </body>
    </html>
  );
};

export const Route = createRootRouteWithContext<
  TanStackStartApplication & { readonly isServer: boolean }
>()({
  component: Root,
  server: { middleware: [disposeWithoutRender] },
  head: () => ({
    links: [{ href: stylesheet, rel: "stylesheet" }],
    meta: [
      { charSet: "utf-8" },
      { content: "width=device-width, initial-scale=1", name: "viewport" },
      { title: "Effect API Query with TanStack Start" },
    ],
  }),
});
