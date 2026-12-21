import { Rule } from "../../Rule.js";
import { parseFence } from "../shared/scanProse.js";

/**
 * Warns when a page's first heading is an H1 that repeats the frontmatter `title`. The title already
 * renders as the page's heading, so a leading `# Title` duplicates it. Reported as a warning (it does
 * not fail `fern check`), matching the non-fatal severity of the other markdown-content rules.
 */
export const DuplicateH1Rule: Rule = {
    name: "duplicate-h1",
    create: () => {
        return {
            markdownPage: ({ content }) => {
                const firstHeading = getFirstHeading(content);
                if (firstHeading == null || firstHeading.depth !== 1) {
                    return [];
                }
                // Compare only against the FRONTMATTER title. When a page has no frontmatter title,
                // Fern's `remark-extract-title` extracts the lone first H1 *as* the title and removes
                // it, so it is not a visible duplicate; only a frontmatter-titled page renders both.
                const frontmatterTitle = normalize(getFrontmatterTitle(content));
                if (frontmatterTitle.length === 0 || normalize(firstHeading.text) !== frontmatterTitle) {
                    return [];
                }
                return [
                    {
                        severity: "warning",
                        message:
                            `The first heading is an H1 ("# ${firstHeading.text}") that repeats the page title. ` +
                            `The title already renders as the page heading, so remove the H1 to avoid a duplicate.`
                    }
                ];
            }
        };
    }
};

/** Reads the `title` value from a leading YAML frontmatter block, if present. */
function getFrontmatterTitle(content: string): string | undefined {
    const frontmatter = /^\s*---\r?\n([\s\S]*?)\r?\n---/.exec(content);
    if (frontmatter == null) {
        return undefined;
    }
    const titleLine = /^title:\s*(.+?)\s*$/m.exec(frontmatter[1] ?? "");
    if (titleLine?.[1] == null) {
        return undefined;
    }
    return unquote(titleLine[1]);
}

function unquote(value: string): string {
    const match = /^(["'])(.*)\1$/.exec(value.trim());
    return match?.[2] ?? value.trim();
}

function normalize(value: string | undefined): string {
    return (value ?? "").trim().toLowerCase();
}

interface Heading {
    depth: number;
    text: string;
}

/**
 * Returns the first ATX heading in the markdown body (skipping a leading frontmatter block and fenced
 * code blocks), or undefined if there is none. A trailing `{#custom-anchor}` is stripped from the text.
 */
function getFirstHeading(content: string): Heading | undefined {
    const body = stripFrontmatter(content);
    let fence: ReturnType<typeof parseFence>;
    for (const line of body.split("\n")) {
        const openFence = parseFence(line);
        if (openFence != null) {
            if (fence == null) {
                fence = openFence;
            } else if (openFence.char === fence.char && openFence.length >= fence.length) {
                fence = undefined;
            }
            continue;
        }
        if (fence != null) {
            continue;
        }
        const heading = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
        const hashes = heading?.[1];
        const text = heading?.[2];
        if (hashes != null && text != null) {
            return { depth: hashes.length, text: stripAnchor(text).trim() };
        }
    }
    return undefined;
}

function stripFrontmatter(content: string): string {
    const match = /^\s*---\r?\n[\s\S]*?\r?\n---\r?\n?/.exec(content);
    return match != null ? content.slice(match[0].length) : content;
}

function stripAnchor(heading: string): string {
    return heading.replace(/\s*\{#[^}]*\}\s*$/, "");
}
