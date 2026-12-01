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

// `token: abc  # note` → `token: [redacted]`, to the end of the line; a `${NPM_TOKEN}` reference, an anchor or
// alias (`&`, `*`) or a flow collection (`{`, `[`) is not a secret and stays; a block scalar is handled below.
const CONFIG_SECRET_VALUE =
    /(["']?[\w-]*(?:token|api[-_ ]?key|secret|password)["']?[ \t]*[:=][ \t]*)(?![$|>&*{[\s])[^\n]+/gi;
// `token: |` (or `>`) followed by indented lines: the lines are the secret
const CONFIG_SECRET_BLOCK =
    /(["']?[\w-]*(?:token|api[-_ ]?key|secret|password)["']?[ \t]*:[ \t]*[|>][^\n]*\n)((?:[ \t]+[^\n]*(?:\n|$))+)/gi;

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
    const redacted = redactSecrets(
        lines
            .join("\n")
            .replace(CONFIG_SECRET_BLOCK, (_match, key: string, block: string) => {
                const indent = /^[ \t]*/.exec(block)?.[0] ?? "  ";
                return `${key}${indent}[redacted]${block.endsWith("\n") ? "\n" : ""}`;
            })
            .replace(CONFIG_SECRET_VALUE, "$1[redacted]")
    );
    if (redacted.length <= limit) {
        return { text: redacted, truncated: false };
    }
    const cut = redacted.slice(0, limit);
    const lastBreak = cut.lastIndexOf("\n");
    return { text: `${lastBreak > 0 ? cut.slice(0, lastBreak) : cut}${TRUNCATED_MARK}`, truncated: true };
}
