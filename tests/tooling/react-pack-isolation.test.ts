import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { acquireQueryOwner } from "@ueberbrot/effect-api-query/advanced";
import {
  createQueryUtilsContext,
  useQueryOwner,
} from "@ueberbrot/effect-api-query/react";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

const distDir = fileURLToPath(new URL("../../dist", import.meta.url));

const firstLine = (content: string) => content.split(/\r?\n/u, 1)[0] ?? "";

describe("packed React subpath isolation", () => {
  it("renders the owner in Node without browser globals", async () => {
    const { Provider, useQueryUtils } = createQueryUtilsContext<{
      readonly label: string;
    }>();

    const owner = await acquireQueryOwner(
      async (setup) => await Promise.resolve(setup.borrow({ label: "ssr" }))
    );

    const Child = () => {
      const { label } = useQueryUtils();
      const active = useQueryOwner().isActive();

      return createElement("span", null, `${label}:${active}`);
    };

    try {
      expect(globalThis).not.toHaveProperty("window");
      expect(globalThis).not.toHaveProperty("document");
      expect(
        renderToString(
          createElement(Provider, { owner, children: createElement(Child) })
        )
      ).toBe("<span>ssr:true</span>");
    } finally {
      await owner.dispose();
    }
  });

  it("marks only the React entry as client code and keeps React out of core output", () => {
    const reactEntry = readFileSync(path.join(distDir, "react.mjs"), "utf-8");
    expect(firstLine(reactEntry)).toMatch(/^['"]use client['"];?$/u);

    const coreOutputs = readdirSync(distDir).filter(
      (entry) =>
        (entry.endsWith(".mjs") || entry.endsWith(".d.mts")) &&
        entry !== "react.mjs" &&
        entry !== "react.d.mts"
    );

    expect(coreOutputs).toContain("index.mjs");
    expect(coreOutputs).toContain("index.d.mts");

    const forbidden = [
      /['"]react['"]/u,
      /['"]react\/jsx-runtime['"]/u,
      /['"]@tanstack\/react-query['"]/u,
      /\bReact\./u,
    ];

    const forbiddenInJs = [...forbidden, /['"]use client['"]/u];

    for (const file of coreOutputs) {
      const content = readFileSync(path.join(distDir, file), "utf-8");
      const patterns = file.endsWith(".mjs") ? forbiddenInJs : forbidden;

      for (const pattern of patterns) {
        expect(content).not.toMatch(pattern);
      }
    }
  });
});
