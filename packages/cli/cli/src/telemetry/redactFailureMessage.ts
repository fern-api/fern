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
    const redacted = lines
        .join(" | ")
        .replace(JWT, "[token]")
        .replace(FERN_TOKEN, "[token]")
        .replace(BEARER, "Bearer [token]")
        .replace(NAMED_SECRET, "$1=[token]")
        .replace(LONG_SECRET, "[redacted]")
        .replace(URL_CREDENTIALS, "$1[credentials]@")
        .replace(EMAIL, "[email]")
        .replace(QUERY_STRING, "$1?[query]")
        .replace(FILE_URL, "file://[path]")
        .replace(POSIX_PATH, "[path]")
        .replace(WINDOWS_PATH, "[path]");
    return redacted.length > FAILURE_MESSAGE_LIMIT ? `${redacted.slice(0, FAILURE_MESSAGE_LIMIT - 1)}…` : redacted;
}
