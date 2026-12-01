import { describe, expect, it } from "vitest";

import { FAILURE_MESSAGE_LIMIT, redactFailureMessage } from "../redactFailureMessage.js";

describe("redactFailureMessage", () => {
    it("keeps the first three non-empty lines, joined", () => {
        expect(redactFailureMessage("Generator failed\n\n  exit code 1\nthird\nfourth")).toBe(
            "Generator failed | exit code 1 | third"
        );
    });

    it("returns undefined for an empty message", () => {
        expect(redactFailureMessage("")).toBeUndefined();
        expect(redactFailureMessage(" \n ")).toBeUndefined();
    });

    it("takes out paths, emails, tokens and query strings", () => {
        expect(
            redactFailureMessage(
                "Cannot read /Users/naman/work/fern/generators.yml for naman@example.com with fern_abc123 at https://api.buildwithfern.com/x?token=1 (C:\\Users\\n\\fern)"
            )
        ).toBe("Cannot read [path] for [email] with [token] at https://api.buildwithfern.com/x?[query] ([path])");
    });

    it("takes out quoted and prefixed secret names, URL credentials, and paths under any root or with spaces", () => {
        expect(
            redactFailureMessage(
                'generators.yml:12 "api-key": pk_live_abc123 and npm_token=npm_xyz\n' +
                    "request to https://robot:hunter2@registry/graphql failed\n" +
                    "no such file /mnt/data/My Project/fern/openapi.yml or C:\\Users\\me\\My Docs\\fern\\openapi.yml"
            )
        ).toBe(
            "generators.yml:12 api-key=[token] and token=[token] | " +
                "request to https://[credentials]@registry/graphql failed | " +
                "no such file [path] or [path]"
        );
    });

    it("takes out the path of a file:// URL", () => {
        expect(redactFailureMessage("Failed to load OpenAPI from file:///Users/me/api/openapi.yml")).toBe(
            "Failed to load OpenAPI from file://[path]"
        );
    });

    it("keeps name@version generator and package specs", () => {
        expect(redactFailureMessage("Generator fernapi/fern-go-sdk@1.71.0 failed; @fern-api/foo@1.2.3 too")).toBe(
            "Generator fernapi/fern-go-sdk@1.71.0 failed; @fern-api/foo@1.2.3 too"
        );
    });

    it("takes out bearer headers and JWTs", () => {
        expect(redactFailureMessage("Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abc")).toBe(
            "Authorization: Bearer [token]"
        );
    });

    it("strips ANSI colour codes", () => {
        expect(redactFailureMessage("\u001b[31mfailed\u001b[0m")).toBe("failed");
    });

    it("bounds the length", () => {
        const redacted = redactFailureMessage("x".repeat(30) + " " + "y ".repeat(600));
        expect(redacted?.length).toBe(FAILURE_MESSAGE_LIMIT);
        expect(redacted?.endsWith("…")).toBe(true);
    });
});
