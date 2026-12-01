import { describe, expect, it } from "vitest";

import {
    CONFIG_TEXT_LIMIT,
    FAILURE_MESSAGE_LIMIT,
    redactConfigText,
    redactFailureMessage
} from "../redactFailureMessage.js";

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

describe("redactConfigText", () => {
    it("keeps the lines and takes out secret values, but not references, block scalars or the key names", () => {
        const generatorsYml = [
            "groups:",
            "  go:",
            "    generators:",
            "      - name: fernapi/fern-go-sdk",
            "        version: 1.71.0",
            "        output:",
            "          location: npm",
            "          token: npm_abc123def",
            "          password: ${PYPI_PASSWORD}",
            "        github:",
            "          repository: acme/sdk",
            "api:",
            "  auth: api-key",
            "  api-key:",
            "    header: X-Key",
            ""
        ].join("\n");
        expect(redactConfigText(generatorsYml)).toEqual({
            text: [
                "groups:",
                "  go:",
                "    generators:",
                "      - name: fernapi/fern-go-sdk",
                "        version: 1.71.0",
                "        output:",
                "          location: npm",
                "          token: [redacted]",
                "          password: ${PYPI_PASSWORD}",
                "        github:",
                "          repository: acme/sdk",
                "api:",
                "  auth: api-key",
                "  api-key:",
                "    header: X-Key"
            ].join("\n"),
            truncated: false
        });
    });

    it("takes out a whole secret value, spaces and quotes included, and the lines of a block-scalar secret", () => {
        expect(
            redactConfigText(
                'password: correct horse battery  # staple\npassword: "my pass phrase"\ntoken: |\n  npm_line_one\n  npm_line_two\nnext: kept\nsecret: >-\n    folded\n'
            )?.text
        ).toBe(
            "password: [redacted]\npassword: [redacted]\ntoken: |\n  [redacted]\nnext: kept\nsecret: >-\n    [redacted]"
        );
    });

    it("keeps the settings beside a block-scalar secret, and takes out a secretKey or a bare key's indented lines", () => {
        expect(
            redactConfigText(
                "output:\n  token: |\n    npm_line\n  location: npm\n  secretKey: abc\n  password:\n    first\n    second\n  package-name: acme\n"
            )?.text
        ).toBe(
            "output:\n  token: |\n    [redacted]\n  location: npm\n  secretKey: [redacted]\n  password:\n    [redacted]\n  package-name: acme"
        );
    });

    it("takes out a secret inside a flow mapping, keeping quoted references", () => {
        expect(
            redactConfigText(
                'output: { location: npm, token: "npm abc", url: x }\nauth: {api-key: ${KEY}, password: p w}\nnpm: { token: "${NPM_TOKEN}" }'
            )?.text
        ).toBe(
            'output: { location: npm, token: [redacted], url: x }\nauth: {api-key: ${KEY}, password: [redacted]}\nnpm: { token: "${NPM_TOKEN}" }'
        );
    });

    it("does not mistake quoted or nested inline values for references", () => {
        expect(
            redactConfigText(
                'a: { password: "$abc", token: "x\\"y", secret: { password: pw, name: n }, key: [1] }\nb: { token: *ref, api-key: &a v }'
            )?.text
        ).toBe(
            "a: { password: [redacted], token: [redacted], secret: { password: [redacted], name: n }, key: [1] }\nb: { token: *ref, api-key: [redacted] }"
        );
    });

    it("takes out an inline secret with brackets in it, and a quoted one that runs over lines", () => {
        expect(
            redactConfigText(
                'a: { password: ab[cd]e, token: !!str x[1] }\nb: { secret: "first\n  second\n  last" , n: 1 }'
            )?.text
        ).toBe('a: { password: [redacted], token: [redacted] }\nb: { secret: [redacted]\n  second\n  last" , n: 1 }');
    });

    it("takes out paths, emails and tokens", () => {
        expect(redactConfigText("path: /Users/naman/openapi.yml\nowner: naman@example.com\n# fern_abc123")?.text).toBe(
            "path: [path]\nowner: [email]\n# [token]"
        );
    });

    it("returns undefined for an empty file", () => {
        expect(redactConfigText("")).toBeUndefined();
        expect(redactConfigText(" \n\n")).toBeUndefined();
    });

    it("cuts a long file at a line break and says so", () => {
        const line = "- name: fernapi/fern-typescript-sdk";
        const long = Array.from({ length: 400 }, () => line).join("\n");
        const result = redactConfigText(long);
        expect(result?.truncated).toBe(true);
        expect(result?.text.length).toBeLessThanOrEqual(CONFIG_TEXT_LIMIT + 80);
        expect(result?.text.endsWith("# … cut here: the file is longer than the report keeps")).toBe(true);
        expect(
            result?.text
                .split("\n")
                .slice(0, -1)
                .every((kept) => kept === line)
        ).toBe(true);
        expect(redactConfigText(long, 100_000)).toEqual({ text: long, truncated: false });
    });
});
