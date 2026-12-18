import { Rule } from "../../Rule.js";

/**
 * Warns when a page's first heading is an H1 that repeats the frontmatter `title`. The title already
 * renders as the page's heading, so a leading `# Title` duplicates it. Reported as a warning (it does
 * not fail `fern check`), matching the non-fatal severity of the other markdown-content rules.
 */
export const DuplicateH1Rule: Rule = {
    name: "duplicate-h1",
    create: () => {
        return {
            markdownPage: ({ title, content }) => {
                const normalizedTitle = normalize(title);
                if (normalizedTitle.length === 0) {
                    return [];
                }
                const firstHeading = getFirstHeading(content);
                if (firstHeading == null || firstHeading.depth !== 1) {
                    return [];
                }
                if (normalize(firstHeading.text) !== normalizedTitle) {
                    return [];
                }
                return [
                    {
                        severity: "warning",
                        message:
                            `The first heading is an H1 ("# ${firstHeading.text}") that repeats the frontmatter ` +
                            `title "${title}". The title already renders as the page heading, so remove the H1 to ` +
                            `avoid a duplicate.`
                    }
                ];
            }
        };
    }
};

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
    let fence: string | undefined;
    for (const line of body.split("\n")) {
        const fenceMatch = /^\s*(```+|~~~+)/.exec(line);
        if (fenceMatch != null) {
            const marker = fenceMatch[1]?.startsWith("~") === true ? "~" : "`";
            if (fence == null) {
                fence = marker;
            } else if (marker === fence) {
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
