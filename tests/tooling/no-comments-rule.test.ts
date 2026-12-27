import path from "node:path";

import { describe, expect, it } from "vite-plus/test";

import noCommentsPlugin from "../../scripts/oxlint-no-comments.mts";
import type {
  RuleReport,
  SourceComment,
} from "../../scripts/oxlint-no-comments.mts";

const makeComment = (
  type: "Line" | "Block",
  value: string,
  line = 1
): SourceComment => ({
  type,
  value,
  loc: {
    start: { line, column: 0 },
    end: { line, column: value.length + 2 },
  },
});

const runRule = (
  relativeFile: string,
  comments: readonly SourceComment[]
): readonly RuleReport[] => {
  const reports: RuleReport[] = [];
  const cwd = "/repo";

  const visitor = noCommentsPlugin.rules["no-comments"].create({
    cwd,
    filename: path.join(cwd, ...relativeFile.split("/")),
    sourceCode: {
      getAllComments: () => comments,
    },
    report: (entry) => {
      reports.push(entry);
    },
  });

  visitor.Program();

  return reports;
};

describe("repo/no-comments", () => {
  it("reports prose comments", () => {
    const reports = runRule("src/core/example.ts", [
      makeComment("Line", " explains something obvious"),
    ]);

    expect(reports).toHaveLength(1);
    expect(reports[0]?.message).toContain("Code comments are banned");
  });

  it("keeps public API JSDoc in src/ and rejects JSDoc outside src/", () => {
    const inSrc = runRule("src/core/example.ts", [
      makeComment("Block", "* Public API docs "),
    ]);

    expect(inSrc).toStrictEqual([]);

    const outsideSrc = runRule("examples/demo.ts", [
      makeComment("Block", "* Internal example JSDoc "),
    ]);

    expect(outsideSrc).toHaveLength(1);
  });

  it("allows compiler, linter, and tooling directives", () => {
    const effectDiag = ["@effect", "diagnostics-next-line rule:off"].join("-");

    const reports = runRule("tests/example.test.ts", [
      makeComment("Line", '/ <reference types="vite/client" />'),
      makeComment("Line", " @ts-expect-error intentional"),
      makeComment("Line", ` ${effectDiag}`),
      makeComment("Line", " oxlint-disable-next-line eslint/no-await-in-loop"),
      makeComment("Block", " oxlint-enable typescript/no-unsafe-assignment "),
      makeComment("Block", " @__PURE__ "),
      makeComment("Line", " @vitest-environment jsdom"),
      makeComment("Line", " fallow-ignore-file unused-export"),
    ]);

    expect(reports).toStrictEqual([]);
  });
});
