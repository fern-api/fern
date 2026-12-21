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
                        // `strict: "ignore"` so KaTeX does not print "LaTeX-incompatible input" warnings
                        // straight to the console (its default is `"warn"`); only a ParseError matters here.
                        katex.renderToString(math.value, {
                            throwOnError: true,
                            displayMode: math.displayMode,
                            strict: "ignore"
                        });
                    } catch (error) {
                        if (error instanceof katex.ParseError) {
                            const where = math.line != null ? ` (line ${math.line})` : "";
                            violations.push({
                                severity: "warning",
                                message:
                                    `Math expression${where} cannot be rendered by KaTeX: ${error.message}. ` +
                                    `Expression: ${truncate(math.value)}`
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
    line: number | undefined;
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
        return { value: node.value, displayMode: node.type === "math", line: startLine(node) };
    }
    return undefined;
}

function startLine(node: object): number | undefined {
    if ("position" in node && typeof node.position === "object" && node.position != null && "start" in node.position) {
        const start = node.position.start;
        if (typeof start === "object" && start != null && "line" in start && typeof start.line === "number") {
            return start.line;
        }
    }
    return undefined;
}

function truncate(value: string): string {
    const collapsed = value.replace(/\s+/g, " ").trim();
    return collapsed.length > 60 ? `${collapsed.slice(0, 60)}…` : collapsed;
}
