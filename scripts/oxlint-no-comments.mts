import path from "node:path";

export interface SourceLocation {
  readonly start: { readonly line: number; readonly column: number };
  readonly end: { readonly line: number; readonly column: number };
}

export interface SourceComment {
  readonly type: "Line" | "Block";
  readonly value: string;
  readonly loc: SourceLocation;
}

export interface RuleReport {
  readonly loc: SourceLocation;
  readonly message: string;
}

export interface RuleContext {
  readonly cwd: string;
  readonly filename: string;
  readonly sourceCode: {
    readonly getAllComments: () => readonly SourceComment[];
  };
  readonly report: (entry: RuleReport) => void;
}

const DIRECTIVE_PATTERNS = [
  /^\/\s*<reference\b/u,
  /^@ts-(?:expect-error|ignore|nocheck)\b/u,
  /^@effect-diagnostics(?:-next-line)?\b/u,
  /^oxlint-(?:disable|enable)(?:-next-line|-line)?\b/u,
  /^eslint-(?:disable|enable)(?:-next-line|-line)?\b/u,
  /^@__PURE__$/u,
  /^@vitest-environment\b/u,
  /^fallow-ignore(?:-file|-next-line)?\b/u,
  /^(?:oxfmt|prettier)-ignore\b/u,
];

const isDirectiveComment = (comment: SourceComment): boolean => {
  const trimmed = comment.value.trim();

  return DIRECTIVE_PATTERNS.some((pattern) => pattern.test(trimmed));
};

const isJsDocComment = (comment: SourceComment): boolean =>
  comment.type === "Block" && comment.value.startsWith("*");

const normalizeRelativePath = (cwd: string, filename: string): string =>
  path.relative(cwd, filename).split(path.sep).join("/");

const noCommentsRule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Ban non-directive code comments, keeping public API JSDoc/TSDoc.",
    },
    schema: [],
  },
  create(context: RuleContext) {
    const relativePath = normalizeRelativePath(context.cwd, context.filename);
    const allowJsDoc = relativePath.startsWith("src/");

    return {
      Program() {
        for (const comment of context.sourceCode.getAllComments()) {
          if (
            !(allowJsDoc && isJsDocComment(comment)) &&
            !isDirectiveComment(comment)
          ) {
            context.report({
              loc: comment.loc,
              message:
                "Code comments are banned. Delete tautologies/stale comments, file an issue for excuses, move decisions to docs/adr/, or keep public API JSDoc in src/. Run /delete-comment.",
            });
          }
        }
      },
    };
  },
};

export default {
  meta: {
    name: "repo",
  },
  rules: {
    "no-comments": noCommentsRule,
  },
};
