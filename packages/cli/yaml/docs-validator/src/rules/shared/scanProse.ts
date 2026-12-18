/**
 * Returns the "prose" lines of a markdown document for line-based scanning rules: the body with its
 * leading frontmatter block removed, fenced code blocks skipped, and inline code spans stripped. This
 * keeps rules like `foreign-syntax` and `void-tags` from flagging example syntax inside code.
 */
export function getProseLines(content: string): string[] {
    const withoutFrontmatter = content.replace(/^\s*---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");
    const lines: string[] = [];
    let fence: string | undefined;
    for (const rawLine of withoutFrontmatter.split("\n")) {
        const fenceMatch = /^\s*(```+|~~~+)/.exec(rawLine);
        if (fenceMatch != null) {
            const marker = fenceMatch[1]?.startsWith("~") === true ? "~" : "`";
            fence = fence == null ? marker : marker === fence ? undefined : fence;
            continue;
        }
        if (fence != null) {
            continue;
        }
        lines.push(rawLine.replace(/`[^`]*`/g, ""));
    }
    return lines;
}
