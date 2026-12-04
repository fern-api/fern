/**
 * Checks whether a regex match at the given index falls inside a YAML comment.
 * Strips quoted strings from the text preceding the match on the same line,
 * then returns true if a bare '#' remains — indicating a comment.
 */
export function isInYamlComment(contents: string, matchIndex: number): boolean {
    const lineStart = contents.lastIndexOf("\n", matchIndex - 1) + 1;
    const textBeforeMatch = contents.substring(lineStart, matchIndex);
    const withoutQuotes = textBeforeMatch.replace(/"[^"]*"|'[^']*'/g, "");
    return withoutQuotes.includes("#");
}

/**
 * JSON has no comments, so JSON specs can skip `isInYamlComment`. Minified JSON specs are a single
 * line, which makes the per-match line scan in `isInYamlComment` quadratic in the file size.
 * A `.json` file whose contents are not a JSON object or array is treated as YAML.
 */
export function canContainYamlComments(absoluteFilepath: string, contents: string): boolean {
    return !absoluteFilepath.toLowerCase().endsWith(".json") || !/^\s*[{[]/.test(contents);
}
