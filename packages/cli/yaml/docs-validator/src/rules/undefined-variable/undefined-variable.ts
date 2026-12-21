import { parseMarkdownToTree } from "@fern-api/docs-markdown-utils";

import { visit } from "unist-util-visit";

import { Rule } from "../../Rule.js";

// A `{{ identifier }}` (or dotted) placeholder parses in MDX as an expression whose raw value is the
// inner `{ identifier }`. Matching that shape flags handlebars-style interpolation without touching a
// normal single-brace JSX expression like `{count}` (whose value would be `count`, not `{ count }`).
const HANDLEBARS_EXPRESSION = /^\{\s*[A-Za-z_$][\w$.]*\s*\}$/;

/**
 * Warns when a page uses `{{ ... }}` interpolation. Fern does not substitute docs variables, so the
 * placeholder renders literally. Detected via the MDX expression node (not raw text), so `{{ ... }}`
 * inside code blocks or code samples in a blockquote is not flagged. Warning severity.
 */
export const UndefinedVariableRule: Rule = {
    name: "undefined-variable",
    create: () => {
        return {
            markdownPage: ({ content }) => {
                let tree: ReturnType<typeof parseMarkdownToTree>;
                try {
                    tree = parseMarkdownToTree(content);
                } catch {
                    return [];
                }
                let found = false;
                visit(tree, (node) => {
                    if (!found && isHandlebarsExpression(node)) {
                        found = true;
                    }
                });
                if (!found) {
                    return [];
                }
                return [
                    {
                        severity: "warning",
                        message:
                            "This page uses `{{ ... }}` interpolation, which Fern does not substitute, so it " +
                            "renders literally. Remove it, or inline the value directly."
                    }
                ];
            }
        };
    }
};

function isHandlebarsExpression(node: unknown): boolean {
    return (
        typeof node === "object" &&
        node != null &&
        "type" in node &&
        (node.type === "mdxTextExpression" || node.type === "mdxFlowExpression") &&
        "value" in node &&
        typeof node.value === "string" &&
        HANDLEBARS_EXPRESSION.test(node.value.trim())
    );
}
