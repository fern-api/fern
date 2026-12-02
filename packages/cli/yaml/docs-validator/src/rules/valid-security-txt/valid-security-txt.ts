import { doesPathExist, resolve } from "@fern-api/fs-utils";
import { readFile } from "fs/promises";

import { Rule, RuleViolation } from "../../Rule.js";

const NODE_PATH = ["agents", "security-txt"];
const EXPIRES_WARNING_WINDOW_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
// RFC 9116: any URI (mailto:, tel:, sip:, ...), but a web contact must be https with a host.
const URI = /^[a-z][a-z0-9+.-]*:\S+$/i;
const WEB_URI = /^https?:/i;
const HTTPS_URI_WITH_HOST = /^https:\/\/[^\s/?#]+/i;
// RFC 3339 date-time, as RFC 9116 requires for `Expires`.
const RFC_3339_DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/i;
const PGP_SIGNATURE_HEADER = "-----BEGIN PGP SIGNATURE-----";

/**
 * Checks the file behind `agents.security-txt` against the fields RFC 9116 requires, so a
 * published `/.well-known/security.txt` always names a contact and an expiry that has not passed.
 */
export const ValidSecurityTxtRule: Rule = {
    name: "valid-security-txt",
    create: ({ workspace }) => {
        return {
            file: async ({ config }) => {
                const rawPath = config.agents?.securityTxt;
                if (rawPath == null) {
                    return [];
                }
                const absoluteFilepath = resolve(workspace.absoluteFilePath, rawPath);
                // A missing file is reported by the filepaths-exist rule.
                if (!(await doesPathExist(absoluteFilepath))) {
                    return [];
                }
                return validateSecurityTxt((await readFile(absoluteFilepath)).toString(), new Date()).map(
                    (violation) => ({ ...violation, nodePath: NODE_PATH })
                );
            }
        };
    }
};

export function validateSecurityTxt(content: string, now: Date): RuleViolation[] {
    const violations: RuleViolation[] = [];
    const contacts: string[] = [];
    const expires: string[] = [];

    for (const rawLine of content.split(/\r?\n/)) {
        const line = rawLine.trim();
        // The fields of a signed file end where its signature starts.
        if (line === PGP_SIGNATURE_HEADER) {
            break;
        }
        const separator = line.indexOf(":");
        if (line === "" || line.startsWith("#") || line.startsWith("-----") || separator === -1) {
            continue;
        }
        // RFC 9116 puts the colon right after the name, so `Contact :` is not a Contact field.
        const name = line.slice(0, separator).toLowerCase();
        const value = line.slice(separator + 1).trim();
        if (name === "contact") {
            contacts.push(value);
        } else if (name === "expires") {
            expires.push(value);
        }
    }

    if (contacts.length === 0) {
        violations.push({
            severity: "error",
            message:
                "security.txt must have at least one Contact field, such as `Contact: mailto:security@example.com`."
        });
    }
    for (const contact of contacts) {
        if (!isContactUri(contact)) {
            violations.push({
                severity: "error",
                message: `security.txt Contact "${contact}" must be a URI such as mailto:security@example.com, https://example.com/report or tel:+1-201-555-0123.`
            });
        }
    }

    const [expiry] = expires;
    if (expiry == null) {
        violations.push({
            severity: "error",
            message: "security.txt must have an Expires field, such as `Expires: 2030-01-01T00:00:00Z`."
        });
    } else if (expires.length > 1) {
        violations.push({ severity: "error", message: "security.txt must have exactly one Expires field." });
    } else {
        const expiresAt = parseRfc3339(expiry);
        if (expiresAt == null) {
            violations.push({
                severity: "error",
                message: `security.txt Expires "${expiry}" must be a date and time such as 2030-01-01T00:00:00Z.`
            });
        } else if (expiresAt <= now.getTime()) {
            violations.push({
                severity: "error",
                message: `security.txt expired on ${expiry}. Set Expires to a future date.`
            });
        } else if (expiresAt - now.getTime() < EXPIRES_WARNING_WINDOW_DAYS * DAY_MS) {
            violations.push({
                severity: "warning",
                message: `security.txt expires on ${expiry}, in under ${EXPIRES_WARNING_WINDOW_DAYS} days. Set Expires to a later date.`
            });
        }
    }

    return violations;
}

function isContactUri(value: string): boolean {
    return WEB_URI.test(value) ? HTTPS_URI_WITH_HOST.test(value) : URI.test(value);
}

function parseRfc3339(value: string): number | undefined {
    const match = RFC_3339_DATE_TIME.exec(value);
    const timestamp = Date.parse(value);
    if (match == null || Number.isNaN(timestamp)) {
        return undefined;
    }
    // Date.parse rolls an impossible day (February 30) into the next month.
    const [, year, month, day] = match;
    const calendarDay = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
    return calendarDay.getUTCMonth() === Number(month) - 1 && calendarDay.getUTCDate() === Number(day)
        ? timestamp
        : undefined;
}
