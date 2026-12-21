import { parseMarkdownToTree } from "@fern-api/docs-markdown-utils";

import katex from "katex";
import { visit } from "unist-util-visit";

import { Rule, RuleViolation } from "../../Rule.js";

/**
 * Warns when inline (`$...$`) or block (`$$...$$`) math cannot be rendered by KaTeX. `fern check`
 * otherwise accepts broken math silently (the renderer uses `throwOnError: false`), so a typo ships as a
 * red error box. Math nodes come from `parseMarkdownToTree` (micromark-extension-math), which does not
 * treat currency like `$5` as math, and code blocks are separate nodes, so neither is flagged. Warning.
 */
export const KatexRule: Rule = {
    name: "katex",
    create: () => {
        return {
            markdownPage: ({ content }) => {
                let tree: ReturnType<typeof parseMarkdownToTree>;
                try {
                    tree = parseMarkdownToTree(content);
                } catch {
                    // A page that fails to parse is reported by `valid-markdown`; nothing to check here.
                    return [];
                }
                const violations: RuleViolation[] = [];
                visit(tree, (node) => {
                    const math = asMathNode(node);
                    if (math == null) {
                        return;
                    }
                    try {
                        katex.renderToString(math.value, { throwOnError: true, displayMode: math.displayMode });
                    } catch (error) {
                        if (error instanceof katex.ParseError) {
                            violations.push({
                                severity: "warning",
                                message: `Math expression cannot be rendered by KaTeX: ${error.message}`
                            });
                        } else {
                            throw error;
                        }
                    }
                });
                return violations;
            }
        };
    }
};

interface MathNode {
    value: string;
    displayMode: boolean;
}

function asMathNode(node: unknown): MathNode | undefined {
    if (
        typeof node === "object" &&
        node != null &&
        "type" in node &&
        (node.type === "math" || node.type === "inlineMath") &&
        "value" in node &&
        typeof node.value === "string"
    ) {
        return { value: node.value, displayMode: node.type === "math" };
    }
    return undefined;
}
