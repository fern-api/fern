import { describe, expect, it } from "vitest";

import { validateSecurityTxt } from "../valid-security-txt.js";

const NOW = new Date("2026-01-01T00:00:00Z");

function validate(content: string) {
    return validateSecurityTxt(content, NOW).map(({ severity, message }) => ({ severity, message }));
}

describe("valid-security-txt", () => {
    it("passes a file with a contact and a future expiry", () => {
        expect(
            validate(
                "# Our policy\nContact: mailto:security@example.com\nContact: https://example.com/report\nExpires: 2026-12-31T00:00:00Z\nPreferred-Languages: en\n"
            )
        ).toEqual([]);
    });

    it("passes a PGP-signed file and ignores the signature block", () => {
        expect(
            validate(
                [
                    "-----BEGIN PGP SIGNED MESSAGE-----",
                    "Hash: SHA256",
                    "",
                    "Contact: mailto:security@example.com",
                    "Expires: 2026-12-31T00:00:00.000Z",
                    "-----BEGIN PGP SIGNATURE-----",
                    "Version: 1",
                    "",
                    "abc=",
                    "-----END PGP SIGNATURE-----"
                ].join("\r\n")
            )
        ).toEqual([]);
    });

    it("errors when Contact or Expires is missing", () => {
        const violations = validate("Preferred-Languages: en\n");
        expect(violations.map((v) => v.severity)).toEqual(["error", "error"]);
        expect(violations[0]?.message).toContain("Contact");
        expect(violations[1]?.message).toContain("Expires");
    });

    it("errors on a Contact that is not a URI", () => {
        const violations = validate("Contact: security@example.com\nExpires: 2026-12-31T00:00:00Z\n");
        expect(violations).toHaveLength(1);
        expect(violations[0]?.message).toContain("must be a URI");
    });

    it("accepts other URI schemes and rejects http and hostless https contacts", () => {
        expect(validate("Contact: sip:security@example.com\nExpires: 2026-12-31T00:00:00Z\n")).toEqual([]);
        expect(validate("Contact: http://example.com/report\nExpires: 2026-12-31T00:00:00Z\n")).toHaveLength(1);
        expect(validate("Contact: https:///\nExpires: 2026-12-31T00:00:00Z\n")).toHaveLength(1);
    });

    it("does not count a field with a space before the colon", () => {
        const violations = validate("Contact : mailto:security@example.com\nExpires : 2026-12-31T00:00:00Z\n");
        expect(violations.map((v) => v.severity)).toEqual(["error", "error"]);
    });

    it("errors on an Expires day that does not exist", () => {
        const violations = validate("Contact: mailto:security@example.com\nExpires: 2026-02-30T00:00:00Z\n");
        expect(violations).toHaveLength(1);
        expect(violations[0]?.message).toContain("date and time");
    });

    it("errors on a malformed, repeated or past Expires", () => {
        expect(validate("Contact: tel:+1-201-555-0123\nExpires: next year\n")[0]?.message).toContain("date and time");
        expect(validate("Contact: tel:+1-201-555-0123\nExpires: 2026-12-31\n")[0]?.message).toContain("date and time");
        expect(
            validate("Contact: tel:+1-201-555-0123\nExpires: 2026-12-31T00:00:00Z\nExpires: 2027-12-31T00:00:00Z\n")[0]
                ?.message
        ).toContain("exactly one");
        const expired = validate("Contact: tel:+1-201-555-0123\nExpires: 2025-12-31T00:00:00Z\n");
        expect(expired).toHaveLength(1);
        expect(expired[0]?.severity).toBe("error");
        expect(expired[0]?.message).toContain("expired");
    });

    it("warns when Expires is under 30 days away", () => {
        const violations = validate("Contact: mailto:security@example.com\nExpires: 2026-01-15T00:00:00Z\n");
        expect(violations).toHaveLength(1);
        expect(violations[0]?.severity).toBe("warning");
    });
});
