import { readdirSync, readFileSync } from "node:fs";

import ts from "typescript-5.9";
import { describe, expect, it } from "vite-plus/test";

import { decodeUtf8 } from "../fixtures/decode-utf8.ts";

const syntaxNodes = (
  source: string,
  kind: ts.ScriptKind
): readonly string[] => {
  const result: string[] = [];

  const visit = (node: ts.Node): void => {
    if (node.kind === ts.SyntaxKind.EndOfFileToken) {
      return;
    }

    if (
      !ts.isParenthesizedExpression(node) &&
      !ts.isParenthesizedTypeNode(node)
    ) {
      let text = "";

      if (
        ts.isIdentifier(node) ||
        ts.isPrivateIdentifier(node) ||
        ts.isLiteralExpression(node) ||
        ts.isTemplateHead(node) ||
        ts.isTemplateMiddle(node) ||
        ts.isTemplateTail(node) ||
        ts.isJsxText(node)
      ) {
        ({ text } = node);
      } else if (
        ts.isPrefixUnaryExpression(node) ||
        ts.isPostfixUnaryExpression(node)
      ) {
        text = String(node.operator);
      } else if (ts.isVariableDeclarationList(node)) {
        text = String(node.getFirstToken()?.kind);
      } else if (ts.isImportClause(node)) {
        text = String(node.phaseModifier);
      } else if (
        ts.isImportSpecifier(node) ||
        ts.isExportDeclaration(node) ||
        ts.isExportSpecifier(node)
      ) {
        text = String(node.isTypeOnly);
      }

      result.push(`${node.kind}:${text}`);
    }

    ts.forEachChild(node, visit);
  };

  const parsed = ts.createSourceFile(
    "excerpt.tsx",
    source,
    ts.ScriptTarget.Latest,
    true,
    kind
  );

  ts.forEachChild(parsed, visit);

  return result;
};

const docsRoot = new URL("../../apps/docs/src/content/docs/", import.meta.url);

const typeScriptExcerpts = (markdown: string) => [
  ...markdown.matchAll(/^```(?<language>ts|tsx)\n(?<source>[\s\S]*?)^```/gmu),
];

const verifiedPages = [
  ["guides/query-effects", ["examples/shared/query-effects"]],
  ["guides/scoped-event-cache", ["examples/shared/query-events"]],
  ["README.md", ["tests/types/docs-readme-http.tsx"]],
  [
    "getting-started/quick-start",
    [
      "tests/types/docs-rpc-quick-start-contract",
      "tests/types/docs-rpc-quick-start-api",
      "tests/types/docs-rpc-quick-start-app.tsx",
      "tests/types/docs-rpc-token",
      "tests/types/docs-rpc-quick-start",
    ],
  ],
  [
    "getting-started/http-quick-start",
    [
      "tests/types/docs-http-quick-start-contract",
      "tests/types/docs-http-quick-start-api",
      "tests/types/docs-http-quick-start-app.tsx",
      "tests/types/docs-http-token",
      "tests/types/docs-http-auth",
      "tests/types/docs-http-quick-start",
    ],
  ],
  [
    "guides/react-query",
    [
      "tests/types/docs-readme-http-contract",
      "tests/types/docs-react-client",
      "tests/types/docs-react-setup.tsx",
      "tests/types/docs-react-entry.tsx",
      "tests/types/docs-react-owner",
    ],
  ],
  [
    "guides/nextjs",
    [
      "tests/types/docs-nextjs-api",
      "tests/types/docs-nextjs-providers.tsx",
      "tests/types/docs-nextjs-user-card.tsx",
      "tests/types/docs-nextjs-page.tsx",
      "tests/types/docs-nextjs-layout.tsx",
    ],
  ],
  ["guides/suspense-and-recovery", ["tests/types/docs-suspense.tsx"]],
  [
    "guides/trace-streams",
    [
      "tests/types/docs-request-tracing",
      "tests/types/docs-stream-tracing-contract",
      "tests/types/docs-stream-tracing",
    ],
  ],
  [
    "guides/query-defaults",
    ["tests/types/docs-policies", "examples/shared/application-policy"],
  ],
  [
    "guides/share-decoded-values",
    [
      "tests/types/docs-default-sharing",
      "tests/types/docs-structural-sharing",
      "tests/types/docs-structural-sharing-use",
    ],
  ],
  ["reference/compatibility-and-limits", ["tests/types/declaration-contract"]],
  ["reference/type-inference", ["tests/types/docs-policies"]],
  ["guides/queries", ["tests/types/docs-functionality"]],
  [
    "guides/mutations",
    ["tests/types/docs-functionality", "tests/types/docs-react-hooks.tsx"],
  ],
  [
    "guides/pagination",
    ["tests/types/docs-functionality", "tests/types/docs-react-hooks.tsx"],
  ],
  [
    "guides/streaming",
    [
      "tests/types/docs-functionality",
      "tests/types/docs-http-ndjson",
      "tests/types/docs-rpc-stream",
    ],
  ],
  ["guides/http-metadata", ["tests/types/docs-functionality"]],
  ["guides/http-queries-and-mutations", ["tests/types/docs-functionality"]],
  [
    "concepts/client-lifecycle",
    ["tests/types/docs-client-lifecycle", "tests/types/docs-request-handler"],
  ],
  ["guides/switch-cache-owners", ["tests/types/docs-switch-cache-owners"]],
  ["guides/optimistic-writes", ["tests/types/docs-optimistic-writes"]],
  ["guides/retry-queries", ["tests/types/docs-retry"]],
  [
    "guides/test-queries",
    [
      "tests/types/docs-test-queries.test.tsx",
      "tests/types/docs-test-queries-clients.test",
    ],
  ],
  [
    "guides/handle-failures",
    [
      "tests/types/docs-handle-failures",
      "tests/types/docs-handle-failures-log",
    ],
  ],
  [
    "guides/refresh-from-events",
    ["tests/types/docs-refresh-from-events", "tests/types/docs-user-events"],
  ],
  [
    "guides/websocket-clients",
    [
      "tests/types/docs-websocket-client",
      "tests/fixtures/docs-websocket-use",
      "tests/fixtures/socket-client",
    ],
  ],
  ["guides/stream-snapshots", ["tests/types/docs-stream-snapshot"]],
  ["guides/conditional-queries", ["tests/types/docs-conditional-queries"]],
  [
    "guides/vue-query",
    ["tests/framework-consumers/api", "tests/framework-consumers/vue-docs"],
  ],
  ["guides/svelte-query", ["tests/framework-consumers/api"]],
  [
    "guides/solid-query",
    ["tests/framework-consumers/api", "tests/framework-consumers/solid-docs"],
  ],
  [
    "guides/angular-query",
    ["tests/framework-consumers/api", "tests/framework-consumers/angular-docs"],
  ],
  [
    "guides/hydrate-query-views",
    [
      "tests/types/docs-hydration-views",
      "tests/types/docs-nextjs-providers.tsx",
      "tests/types/hydration-contract",
    ],
  ],
  [
    "guides/hydrate-unary-data",
    [
      "tests/types/docs-hydration-dto",
      "tests/types/docs-hydration-rich",
      "tests/types/docs-hydration-async",
    ],
  ],
] as const;

const unverifiedPages = new Set([
  "concepts/semantic-keys",
  "examples/cancellable-commands",
  "guides/cache-filters",
  "guides/cancellation",
  "guides/choose-stream-history",
  "guides/custom-key-encoders",
  "guides/reconnect-streams",
  "guides/tanstack-start",
  "reference/factory",
  "reference/http-builders",
  "reference/performance",
]);

describe("documentation excerpts", () => {
  it("maps every page with a TypeScript excerpt to compiler fixtures or lists it as unverified", () => {
    const pagesWithExcerpts = readdirSync(docsRoot, { recursive: true })
      .map(String)
      .filter((file) => file.endsWith(".md"))
      .filter(
        (file) =>
          typeScriptExcerpts(decodeUtf8(readFileSync(new URL(file, docsRoot))))
            .length > 0
      )
      .map((file) => file.slice(0, -".md".length).replaceAll("\\", "/"));

    const verified = new Set<string>(verifiedPages.map(([page]) => page));
    expect({
      unmapped: pagesWithExcerpts.filter(
        (page) => !verified.has(page) && !unverifiedPages.has(page)
      ),
      staleUnverified: [...unverifiedPages].filter(
        (page) => verified.has(page) || !pagesWithExcerpts.includes(page)
      ),
    }).toStrictEqual({ unmapped: [], staleUnverified: [] });
  });

  it.each(verifiedPages)(
    "%s matches its compiler fixtures",
    (page, fixtures) => {
      const markdown = decodeUtf8(
        readFileSync(
          page === "README.md"
            ? new URL("../../README.md", import.meta.url)
            : new URL(`${page}.md`, docsRoot)
        )
      );

      const samples = typeScriptExcerpts(markdown);
      expect(
        samples.length,
        `${page} must contain a TypeScript excerpt`
      ).toBeGreaterThan(0);

      const sources = fixtures.map((fixture) => {
        const fixturePath = /\.tsx?$/u.test(fixture)
          ? fixture
          : `${fixture}.ts`;

        const source = decodeUtf8(
          readFileSync(new URL(`../../${fixturePath}`, import.meta.url))
        );

        return syntaxNodes(
          source
            .replaceAll("#effect-api-query", "@ueberbrot/effect-api-query")
            .replaceAll("./docs-readme-http-contract.ts", "./http-contract.ts")
            .replaceAll(
              "./docs-rpc-quick-start-contract.ts",
              "./rpc-contract.ts"
            )
            .replaceAll(
              "./docs-http-quick-start-contract.ts",
              "./http-contract.ts"
            )
            .replaceAll("./docs-rpc-quick-start-api.ts", "./api.ts")
            .replaceAll("./docs-http-quick-start-api.ts", "./api.ts")
            .replaceAll("./docs-react-client.ts", "./api.ts")
            .replaceAll("./docs-nextjs-api.ts", "./api.ts")
            .replaceAll("./docs-nextjs-providers.tsx", "./providers.tsx")
            .replaceAll("./docs-nextjs-user-card.tsx", "./user-card.tsx")
            .replaceAll(
              "./docs-stream-tracing-contract.ts",
              "./feed-contract.ts"
            )
            .replaceAll("./docs-request-tracing.ts", "./api.ts")
            .replaceAll("./docs-react-setup.tsx", "./users-app.tsx")
            .replaceAll("./docs-account-contract.ts", "./account-contract.ts")
            .replaceAll("../fixtures/user-events.ts", "./user-events.ts")
            .replaceAll("../fixtures/next-navigation.ts", "next/navigation"),
          fixturePath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
        );
      });

      for (const [index, sample] of samples.entries()) {
        const lines = syntaxNodes(
          sample.groups?.["source"] ?? "",
          sample.groups?.["language"] === "tsx"
            ? ts.ScriptKind.TSX
            : ts.ScriptKind.TS
        );

        expect(
          lines.length,
          `${page} excerpt ${index + 1} is empty`
        ).toBeGreaterThan(0);
        expect(
          sources.some((source) =>
            source.some((_, start) =>
              source
                .slice(start, start + lines.length)
                .every((token, offset) => token === lines[offset])
            )
          ),
          `${page} excerpt ${index + 1} differs from its allowed fixtures`
        ).toBe(true);
      }
    }
  );
});
