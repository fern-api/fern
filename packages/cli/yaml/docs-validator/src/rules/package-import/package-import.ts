import { parseMarkdownToTree } from "@fern-api/docs-markdown-utils";

import { visit } from "unist-util-visit";

import { Rule, RuleViolation } from "../../Rule.js";

// Specifier prefixes that resolve locally rather than to an npm package: relative paths and the common
// tsconfig/bundler path-aliases (`@/...`, `~/...`, `#...`). A scoped npm package (`@scope/pkg`) is not local.
const LOCAL_PREFIXES = [".", "/", "@/", "~/", "#"];

/**
 * Warns when a page imports from a bare (npm) module specifier. Importing npm packages in MDX is a beta
 * feature that does not resolve in published docs, so a bare import renders nothing. Local imports
 * (relative or path-aliased) are fine. When npm imports GA, this should consult the declared allow-list
 * instead of flagging every bare import. Warning severity.
 */
export const PackageImportRule: Rule = {
    name: "package-import",
    create: () => {
        return {
            markdownPage: ({ content }) => {
                let tree: ReturnType<typeof parseMarkdownToTree>;
                try {
                    tree = parseMarkdownToTree(content);
                } catch {
                    return [];
                }
                const violations: RuleViolation[] = [];
                const reported = new Set<string>();
                for (const specifier of collectImportSpecifiers(tree)) {
                    if (LOCAL_PREFIXES.some((prefix) => specifier.startsWith(prefix)) || reported.has(specifier)) {
                        continue;
                    }
                    reported.add(specifier);
                    violations.push({
                        severity: "warning",
                        message:
                            `This page imports from the npm package "${specifier}". Importing npm packages in MDX is ` +
                            `a beta feature and will not resolve in published docs. Use a relative import or a built-in ` +
                            `Fern component.`
                    });
                }
                return violations;
            }
        };
    }
};

/** Collects every module specifier imported by the page's ESM blocks, including side-effect and multi-line imports. */
function collectImportSpecifiers(tree: ReturnType<typeof parseMarkdownToTree>): string[] {
    const specifiers: string[] = [];
    visit(tree, (node) => {
        if (
            typeof node === "object" &&
            node != null &&
            "type" in node &&
            node.type === "mdxjsEsm" &&
            "value" in node &&
            typeof node.value === "string"
        ) {
            // `import X from "x"`, `import { a } from "x"` (incl. multi-line), and re-exports.
            for (const match of node.value.matchAll(/\bfrom\s*["']([^"']+)["']/g)) {
                if (match[1] != null) {
                    specifiers.push(match[1]);
                }
            }
            // Side-effect imports: `import "x"`.
            for (const match of node.value.matchAll(/(?:^|\n)\s*import\s*["']([^"']+)["']/g)) {
                if (match[1] != null) {
                    specifiers.push(match[1]);
                }
            }
        }
    });
    return specifiers;
}
