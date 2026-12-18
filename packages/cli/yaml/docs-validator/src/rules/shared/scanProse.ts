/**
 * Returns the "prose" lines of a markdown document for line-based scanning rules: the body with its
 * leading frontmatter block removed, fenced code blocks skipped, and inline code spans stripped. This
 * keeps rules like `foreign-syntax` and `void-tags` from flagging example syntax inside code.
 */
export function getProseLines(content: string): string[] {
    const withoutFrontmatter = content.replace(/^\s*---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");
    const lines: string[] = [];
    let fence: OpenFence | undefined;
    for (const rawLine of withoutFrontmatter.split("\n")) {
        const openFence = parseFence(rawLine);
        if (openFence != null) {
            // A closing fence must use the same character and be at least as long as the opener
            // (CommonMark); otherwise a shorter inner fence would wrongly close an outer one.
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
        lines.push(rawLine.replace(/`[^`]*`/g, ""));
    }
    return lines;
}

interface OpenFence {
    char: "`" | "~";
    length: number;
}

/** Parses a fenced-code-block delimiter line (``` or ~~~, 3+ chars), returning its char and length. */
export function parseFence(line: string): OpenFence | undefined {
    const match = /^\s*(`{3,}|~{3,})/.exec(line);
    if (match?.[1] == null) {
        return undefined;
    }
    return { char: match[1].startsWith("~") ? "~" : "`", length: match[1].length };
}
