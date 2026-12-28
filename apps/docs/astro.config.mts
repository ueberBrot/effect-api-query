import starlight from "@astrojs/starlight";
import { defineConfig } from "astro/config";
import starlightLinksValidator from "starlight-links-validator";
import starlightLlmsTxt from "starlight-llms-txt";
import starlightThemeBlack from "starlight-theme-black";

import packageManifest from "../../package.json" with { type: "json" };

const repositoryUrl = "https://github.com/ueberBrot/effect-api-query";
const docsBase = "/effect-api-query";
const packageUrl = `https://www.npmjs.com/package/${packageManifest.name}/v/${packageManifest.version}`;

export default defineConfig({
  base: docsBase,
  redirects: {
    "/concepts/http-utility-tree": `${docsBase}/reference/http-factory/`,
    "/concepts/queries-and-mutations": `${docsBase}/getting-started/feature-support/`,
    "/concepts/rpc-utility-tree": `${docsBase}/reference/factory/`,
    "/guides/loader-descriptors": `${docsBase}/guides/tanstack-start/`,
  },
  integrations: [
    starlight({
      description:
        "Use Effect RPC and HttpApi with typed TanStack Query options and cache keys.",
      editLink: {
        baseUrl: `${repositoryUrl}/edit/main/apps/docs/`,
      },
      lastUpdated: true,
      logo: {
        src: "./src/assets/icon.svg",
      },
      plugins: [
        starlightLlmsTxt(),
        starlightThemeBlack({
          navLinks: [
            {
              label: `v${packageManifest.version}`,
              link: packageUrl,
              attrs: {
                "aria-label": `effect-api-query v${packageManifest.version} on npm`,
              },
            },
          ],
        }),
        starlightLinksValidator({
          errorOnRelativeLinks: true,
        }),
      ],
      sidebar: [
        {
          label: "Get started",
          items: [
            "getting-started/installation",
            {
              label: "HTTP quick start",
              slug: "getting-started/http-quick-start",
            },
            {
              label: "RPC quick start",
              slug: "getting-started/quick-start",
            },
            {
              label: "Supported Operations",
              slug: "getting-started/feature-support",
            },
          ],
        },
        {
          label: "HTTP API",
          items: [
            {
              label: "Requests and Uploads",
              slug: "guides/http-queries-and-mutations",
            },
            {
              label: "Response Metadata",
              slug: "guides/http-metadata",
            },
            {
              label: "Factory",
              slug: "reference/http-factory",
            },
            {
              label: "Builders",
              slug: "reference/http-builders",
            },
          ],
        },
        {
          label: "RPC",
          items: [
            {
              label: "Factory",
              slug: "reference/factory",
            },
            {
              label: "Builders",
              slug: "reference/generated-builders",
            },
          ],
        },
        {
          label: "Library",
          items: [
            "concepts/data-normalization",
            {
              label: "Options and Cache Views",
              items: [
                "guides/queries",
                "guides/mutations",
                "guides/pagination",
                "guides/conditional-queries",
                "guides/streaming",
                {
                  label: "Stream History",
                  slug: "guides/choose-stream-history",
                },
                "guides/reconnect-streams",
              ],
              collapsed: true,
            },
            {
              label: "Cache and Policies",
              items: [
                "concepts/semantic-keys",
                "guides/cache-filters",
                "guides/query-defaults",
                "guides/share-decoded-values",
                "guides/custom-key-encoders",
                {
                  label: "Optimistic Updates",
                  slug: "guides/optimistic-writes",
                },
                {
                  label: "QueryClient in Effect",
                  slug: "guides/query-effects",
                },
                {
                  label: "Scoped Event Cache",
                  slug: "guides/scoped-event-cache",
                },
                {
                  label: "Refresh from Events",
                  slug: "guides/refresh-from-events",
                },
                "guides/switch-cache-owners",
              ],
              collapsed: true,
            },
            {
              label: "Execution and Lifetime",
              items: [
                "concepts/client-lifecycle",
                "guides/handle-failures",
                "guides/retry-queries",
                "guides/cancellation",
                "guides/test-queries",
              ],
              collapsed: true,
            },
          ],
        },
        {
          label: "Integrations",
          items: [
            {
              label: "Overview",
              slug: "integrations",
            },
            {
              label: "React",
              items: [
                {
                  label: "Client Setup and Hooks",
                  slug: "guides/react-query",
                },
                "guides/suspense-and-recovery",
              ],
            },
            {
              label: "Reactive Frameworks",
              items: [
                "guides/vue-query",
                "guides/solid-query",
                "guides/svelte-query",
                "guides/angular-query",
              ],
              collapsed: true,
            },
            {
              label: "Router and Server Rendering",
              items: [
                {
                  label: "Router and Start",
                  slug: "guides/tanstack-start",
                },
                "guides/nextjs",
                {
                  label: "Hydrate Query Data",
                  slug: "guides/hydrate-unary-data",
                },
                "guides/hydrate-query-views",
                "guides/stream-snapshots",
              ],
              collapsed: true,
            },
            {
              label: "Clients and Hosts",
              items: [
                {
                  label: "WebSocket Clients",
                  slug: "guides/websocket-clients",
                },
                {
                  label: "Stream Tracing",
                  slug: "guides/trace-streams",
                },
              ],
              collapsed: true,
            },
          ],
        },
        {
          label: "Examples",
          items: [
            {
              label: "Run the Applications",
              slug: "examples",
            },
            "examples/http-workflows",
            "examples/cancellable-commands",
          ],
          collapsed: true,
        },
        {
          label: "API Reference",
          items: [
            "reference/type-inference",
            "reference/errors",
            "reference/public-exports",
            "reference/compatibility-and-limits",
            "reference/performance",
          ],
          collapsed: true,
        },
      ],
      social: [{ icon: "github", label: "GitHub", href: repositoryUrl }],
      title: "effect-api-query",
    }),
  ],
  site: "https://ueberbrot.github.io",
});
