import { Rule, RuleViolation } from "../../Rule.js";
import { getProseLines } from "../shared/scanProse.js";

/**
 * Warns when an HTML void element (such as `<br>`, `<img>`, `<hr>`, `<input>`, `<source>`) is written
 * without a self-closing slash. MDX treats every tag as JSX, so an unclosed void element breaks the
 * page; self-closing it (`<br />`) fixes it. Reported as a warning with the exact fix.
 */
export const VoidTagsRule: Rule = {
    name: "void-tags",
    create: () => {
        return {
            markdownPage: ({ content }) => {
                const violations: RuleViolation[] = [];
                for (const line of getProseLines(content)) {
                    for (const match of line.matchAll(VOID_TAG_PATTERN)) {
                        // Match only lowercase HTML void elements. A capitalized tag like <Link> or
                        // <Image> is a JSX component (MDX treats it as one), not the HTML <link>/<img>
                        // void element, so it must not be flagged.
                        const tag = match[1];
                        if (tag == null || !VOID_ELEMENTS.has(tag)) {
                            continue;
                        }
                        violations.push({
                            severity: "warning",
                            message:
                                `The HTML void element <${tag}> is not self-closed. MDX parses it as JSX, so write ` +
                                `it as <${tag} /> (self-closing).`
                        });
                    }
                }
                return violations;
            }
        };
    }
};

// A tag that is not a closing tag (no leading `/`) and not already self-closed (no `/>`).
const VOID_TAG_PATTERN = /<([a-zA-Z][a-zA-Z0-9]*)(?:\s[^>]*?)?(?<!\/)>/g;

const VOID_ELEMENTS = new Set([
    "area",
    "base",
    "br",
    "col",
    "embed",
    "hr",
    "img",
    "input",
    "link",
    "meta",
    "param",
    "source",
    "track",
    "wbr"
]);
