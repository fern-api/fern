import { Rule, RuleViolation } from "../../Rule.js";
import { getProseLines } from "../shared/scanProse.js";

/**
 * Warns when a page uses documentation syntax from another framework that Fern does not render, so
 * authors migrating from Docusaurus / GitBook / Hugo / MkDocs see why it shows up as literal text.
 * Reported as a warning; it does not fail `fern check`.
 */
export const ForeignSyntaxRule: Rule = {
    name: "foreign-syntax",
    create: () => {
        return {
            markdownPage: ({ content }) => {
                const violations: RuleViolation[] = [];
                const seen = new Set<string>();
                for (const line of getProseLines(content)) {
                    for (const { test, label, suggestion } of FOREIGN_SYNTAXES) {
                        if (test.test(line) && !seen.has(label)) {
                            seen.add(label);
                            violations.push({
                                severity: "warning",
                                message: `This page uses ${label}, which Fern does not render. ${suggestion}`
                            });
                        }
                    }
                }
                return violations;
            }
        };
    }
};

interface ForeignSyntax {
    label: string;
    test: RegExp;
    suggestion: string;
}

const FOREIGN_SYNTAXES: ForeignSyntax[] = [
    {
        label: "`:::` admonition syntax (Docusaurus/MkDocs)",
        test: /^\s*:::/,
        suggestion: "Use a Fern callout component such as <Note>, <Warning>, or <Tip> instead."
    },
    {
        // `(?<!\{)`/`(?!\})` so a Hugo `{{% ... %}}` shortcode is not also reported as a Liquid tag.
        label: "Liquid tags (`{% ... %}`)",
        test: /(?<!\{)\{%[^%]*%\}(?!\})/,
        suggestion: "Remove the Liquid tag; use Fern components or frontmatter instead."
    },
    {
        label: "Hugo shortcodes (`{{< ... >}}` or `{{% ... %}}`)",
        test: /\{\{[<%][^}]*[>%]\}\}/,
        suggestion: "Replace the shortcode with a Fern component."
    },
    {
        label: "wiki-style links (`[[...]]`)",
        test: /\[\[[^\]]+\]\]/,
        suggestion: "Use a standard Markdown link, for example [text](/path)."
    }
];
