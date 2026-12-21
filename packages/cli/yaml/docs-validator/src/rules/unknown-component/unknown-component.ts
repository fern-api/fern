import { parseMarkdownToTree } from "@fern-api/docs-markdown-utils";

import { visit } from "unist-util-visit";

import { Rule, RuleViolation } from "../../Rule.js";
import { KNOWN_FERN_COMPONENTS } from "./known-components.js";

/**
 * Warns when a page uses a capitalized JSX component that is not a known Fern component and is not
 * imported on the page, catching typos (`<Noote>`) or components expected from another docs tool. Best
 * effort: the known-component list is a hand-maintained mirror of the renderer's `MDX_COMPONENTS` (see
 * `known-components.ts`), so it can drift; the rule only warns, never errors. Lowercase tags are HTML and
 * are left to `valid-markdown`/`void-tags`.
 */
export const UnknownComponentRule: Rule = {
    name: "unknown-component",
    create: () => {
        return {
            markdownPage: ({ content }) => {
                let tree: ReturnType<typeof parseMarkdownToTree>;
                try {
                    tree = parseMarkdownToTree(content);
                } catch {
                    return [];
                }
                const inScopeNames = collectInScopeNames(tree);
                const reported = new Set<string>();
                const violations: RuleViolation[] = [];
                visit(tree, (node) => {
                    const name = jsxComponentName(node);
                    if (name == null) {
                        return;
                    }
                    // `Accordion.Item` -> check the root name `Accordion`.
                    const root = name.split(".")[0] ?? name;
                    if (!/^[A-Z]/.test(root)) {
                        return; // lowercase tag = HTML element, not a component
                    }
                    if (KNOWN_FERN_COMPONENTS.has(root) || inScopeNames.has(root) || reported.has(root)) {
                        return;
                    }
                    reported.add(root);
                    violations.push({
                        severity: "warning",
                        message:
                            `<${root}> is not a known Fern component and is not imported on this page. If it is a ` +
                            `typo, fix it; otherwise it will not render.`
                    });
                });
                return violations;
            }
        };
    }
};

function jsxComponentName(node: unknown): string | undefined {
    if (
        typeof node === "object" &&
        node != null &&
        "type" in node &&
        (node.type === "mdxJsxFlowElement" || node.type === "mdxJsxTextElement") &&
        "name" in node &&
        typeof node.name === "string"
    ) {
        return node.name;
    }
    return undefined;
}

/**
 * Collects identifiers a page's ESM blocks bring into scope: names bound by `import` statements and
 * components defined inline via `export const|let|var|function|class X`. Both make a capitalized tag a
 * legitimate component rather than an unknown one.
 */
function collectInScopeNames(tree: ReturnType<typeof parseMarkdownToTree>): Set<string> {
    const names = new Set<string>();
    visit(tree, (node) => {
        if (
            typeof node === "object" &&
            node != null &&
            "type" in node &&
            node.type === "mdxjsEsm" &&
            "value" in node &&
            typeof node.value === "string"
        ) {
            for (const match of node.value.matchAll(/import\s+([^;]+?)\s+from\s+["'][^"']+["']/g)) {
                for (const identifier of (match[1] ?? "").matchAll(/[A-Za-z_$][\w$]*/g)) {
                    const token = identifier[0];
                    if (token !== "import" && token !== "from" && token !== "as") {
                        names.add(token);
                    }
                }
            }
            for (const match of node.value.matchAll(
                /export\s+(?:const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/g
            )) {
                if (match[1] != null) {
                    names.add(match[1]);
                }
            }
        }
    });
    return names;
}
