/** How much of a failure message the failure report keeps. */
export const FAILURE_MESSAGE_LIMIT = 500;
const FAILURE_MESSAGE_LINES = 3;

// biome-ignore lint/suspicious/noControlCharactersInRegex: ANSI escapes start with ESC
const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;
const BEARER = /\bbearer\s+\S+/gi;
// `token: x`, `"api-key": x`, `npm_token=x`, `PYPI_PASSWORD = x`
const NAMED_SECRET = /["']?[\w-]*(token|api[-_ ]?key|secret|password)["']?\s*[:=]\s*\S+/gi;
const FERN_TOKEN = /\bfern_[A-Za-z0-9_-]+/g;
const JWT = /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g;
const LONG_SECRET = /\b[A-Za-z0-9_-]{40,}\b/g;
// https://user:pass@host → https://[credentials]@host
const URL_CREDENTIALS = /(https?:\/\/)[^\s/@]+@/gi;
// an alphabetic TLD keeps `name@1.2.3` generator and package specs out of it
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)*\.[A-Za-z]{2,}\b/g;
const QUERY_STRING = /(https?:\/\/[^\s?#]+)\?[^\s#]*/g;
const FILE_URL = /file:\/\/[^\s'"`,)]*/gi;
// any absolute path of two or more segments, continuing over single spaces when the next word has a slash
const POSIX_PATH = /(?<=^|[\s'"`(=:])\/[\w.-]+(?:\/[^\s'"`:,)]*)+(?: [^\s'"`:,)/]*\/[^\s'"`:,)]*)*/g;
const WINDOWS_PATH = /\b[A-Za-z]:\\[^\s'"`:,)]*(?: [^\s'"`:,)\\]*\\[^\s'"`:,)]*)*/g;

/** Tokens, credentials, emails, URL query strings and file paths taken out of any text. */
function redactSecrets(text: string): string {
    return text
        .replace(JWT, "[token]")
        .replace(FERN_TOKEN, "[token]")
        .replace(BEARER, "Bearer [token]")
        .replace(LONG_SECRET, "[redacted]")
        .replace(URL_CREDENTIALS, "$1[credentials]@")
        .replace(EMAIL, "[email]")
        .replace(QUERY_STRING, "$1?[query]")
        .replace(FILE_URL, "file://[path]")
        .replace(POSIX_PATH, "[path]")
        .replace(WINDOWS_PATH, "[path]");
}

/**
 * The first lines of a failure message with what could identify a user or unlock an account taken out:
 * file paths, email addresses, tokens and credentials, URL query strings. Undefined when there is nothing.
 */
export function redactFailureMessage(message: string): string | undefined {
    const lines = message
        .replace(ANSI, "")
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0)
        .slice(0, FAILURE_MESSAGE_LINES);
    if (lines.length === 0) {
        return undefined;
    }
    const redacted = redactSecrets(lines.join(" | ").replace(NAMED_SECRET, "$1=[token]"));
    return redacted.length > FAILURE_MESSAGE_LIMIT ? `${redacted.slice(0, FAILURE_MESSAGE_LIMIT - 1)}…` : redacted;
}

/** How much of a config file a `--guest` run's telemetry carries. */
export const CONFIG_TEXT_LIMIT = 8000;
const TRUNCATED_MARK = "\n# … cut here: the file is longer than the report keeps";

// A key that holds a secret: `token`, `npm-token`, `apiKey`, `secretKey`, `password`, quoted or not.
const CONFIG_SECRET_KEY =
    /^([ \t]*-?[ \t]*["']?[\w-]*(?:token|api[-_ ]?key|secret|password)[\w-]*["']?[ \t]*[:=][ \t]*)(.*)$/i;
// A value that is not the secret itself: a `${NPM_TOKEN}` reference, an anchor or alias (`&`, `*`), a flow
// collection (`{`, `[`). A block scalar (`|`, `>`) or an empty value puts the secret on the indented lines below.
const NOT_A_SECRET = /^[$&*{[]/;
const BLOCK_SCALAR = /^[|>]/;
// The same key inside a flow mapping: `output: { token: abc, location: npm }` → `{ token: [redacted], location: npm }`
const INLINE_SECRET_VALUE =
    /([{,][ \t]*["']?[\w-]*(?:token|api[-_ ]?key|secret|password)[\w-]*["']?[ \t]*:[ \t]*)("(?:[^"\\\n]|\\.)*"|'[^'\n]*'|\$\{[^}]*\}|[^,}{[\s"'][^,}\n]*|["'][^\n]*)/gi;
// Only these inline values are references, not secrets: `${ENV}`, or an unquoted `*alias` / `&anchor`.
const INLINE_REFERENCE = /^(?:\$\{[^}]*\}|[*&][\w-]+)$/;

type InlineRedaction = { line: string; openQuote?: string };

function redactInlineSecrets(line: string): InlineRedaction {
    let openQuote: string | undefined;
    const redacted = line.replace(INLINE_SECRET_VALUE, (whole, key: string, value: string) => {
        const quote = /^["']/.exec(value)?.[0];
        const closed = quote != null && value.length > 1 && value.endsWith(quote);
        if (quote != null && !closed) {
            // a quoted value that runs past the end of the line: the following lines belong to it
            openQuote = quote;
            return `${key}[redacted]`;
        }
        const bare = quote != null ? value.slice(1, -1) : value.trim();
        const reference = quote != null ? /^\$\{[^}]*\}$/.test(bare) : INLINE_REFERENCE.test(bare);
        const trailing = /\s*$/.exec(value)?.[0] ?? "";
        return bare.length === 0 || reference ? whole : `${key}[redacted]${trailing}`;
    });
    return { line: redacted, openQuote };
}
const MAPPING_OR_LIST_ENTRY = /^[ \t]*(?:-[ \t]|-$|["'\w-]+["']?[ \t]*:(?:[ \t]|$))/;

function indentOf(line: string): number {
    return /^[ \t]*/.exec(line)?.[0].length ?? 0;
}

/**
 * Secret values taken out of config lines: `token: abc  # note` → `token: [redacted]` to the end of the line; the
 * indented lines under `token: |`, `token: >-` or a bare `token:` → one `[redacted]` line, up to the next line at
 * the key's indent or less, so sibling settings stay.
 */
function redactConfigSecretLines(lines: string[]): string[] {
    const out: string[] = [];
    let openQuote: string | undefined;
    const pushInline = (line: string) => {
        if (openQuote != null) {
            const end = line.indexOf(openQuote);
            if (end < 0) {
                return;
            }
            openQuote = undefined;
            out.push(line.slice(end + 1));
            return;
        }
        const inline = redactInlineSecrets(line);
        openQuote = inline.openQuote;
        out.push(inline.line);
    };
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i] ?? "";
        const match = CONFIG_SECRET_KEY.exec(line);
        if (match == null) {
            pushInline(line);
            continue;
        }
        const [, key = "", value = ""] = match;
        if (value.length > 0 && NOT_A_SECRET.test(value)) {
            pushInline(line);
            continue;
        }
        const keyIndent = indentOf(line);
        const lastInBlock = (): number => {
            let end = i;
            while (end + 1 < lines.length) {
                const next = lines[end + 1] ?? "";
                if (next.length > 0 && indentOf(next) <= keyIndent) {
                    break;
                }
                end++;
            }
            while (end > i && (lines[end] ?? "").length === 0) {
                end--;
            }
            return end;
        };
        if (value.length === 0 && MAPPING_OR_LIST_ENTRY.test(lines[i + 1] ?? "")) {
            // `api-key:` opening a mapping (`header: X-Key`), not a secret spread over lines
            out.push(line);
            continue;
        }
        if (value.length === 0 || BLOCK_SCALAR.test(value)) {
            const end = lastInBlock();
            if (end === i) {
                out.push(line);
                continue;
            }
            out.push(line);
            out.push(`${" ".repeat(indentOf(lines[i + 1] ?? ""))}[redacted]`);
            i = end;
            continue;
        }
        out.push(`${key}[redacted]`);
        i = lastInBlock();
    }
    return out;
}

/**
 * A config file (generators.yml, docs.yml) as a run's telemetry may carry it: lines kept, secret values, paths,
 * emails and credentials taken out, cut at {@link CONFIG_TEXT_LIMIT}. Undefined when there is nothing.
 */
export function redactConfigText(
    text: string,
    limit: number = CONFIG_TEXT_LIMIT
): { text: string; truncated: boolean } | undefined {
    const lines = text
        .replace(ANSI, "")
        .split(/\r?\n/)
        .map((line) => line.trimEnd());
    while (lines.length > 0 && lines[lines.length - 1] === "") {
        lines.pop();
    }
    if (lines.every((line) => line.length === 0)) {
        return undefined;
    }
    const redacted = redactSecrets(redactConfigSecretLines(lines).join("\n"));
    if (redacted.length <= limit) {
        return { text: redacted, truncated: false };
    }
    const cut = redacted.slice(0, limit);
    const lastBreak = cut.lastIndexOf("\n");
    return { text: `${lastBreak > 0 ? cut.slice(0, lastBreak) : cut}${TRUNCATED_MARK}`, truncated: true };
}
