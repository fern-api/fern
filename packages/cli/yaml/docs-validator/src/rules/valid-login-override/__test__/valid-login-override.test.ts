import { describe, expect, it } from "vitest";

import { DocsConfigFileAstNodeTypes } from "../../../docsAst/DocsConfigFileAstVisitor.js";
import { RuleContext } from "../../../Rule.js";
import { ValidLoginOverrideRule } from "../valid-login-override.js";

async function violationsFor(config: object) {
    const visitor = await ValidLoginOverrideRule.create({} as RuleContext);
    return (await visitor.file?.({ config } as unknown as DocsConfigFileAstNodeTypes["file"])) ?? [];
}

describe("valid-login-override", () => {
    it("accepts a valid absolute https:// URL", async () => {
        expect(await violationsFor({ experimental: { loginOverride: "https://auth.example.com/login" } })).toEqual([]);
        expect(
            await violationsFor({ experimental: { loginOverride: "https://auth.example.com/login?client=docs" } })
        ).toEqual([]);
    });

    it("passes when unset", async () => {
        expect(await violationsFor({})).toEqual([]);
        expect(await violationsFor({ experimental: {} })).toEqual([]);
    });

    it.each([
        ["http URL", "http://auth.example.com/login"],
        ["relative path", "/login"],
        ["protocol-relative URL", "//auth.example.com/login"],
        ["javascript scheme", "javascript:alert(1)"],
        ["empty string", ""],
        ["whitespace-padded URL", " https://auth.example.com/login "],
        ["interior tab/newline", "ht\ttps://auth.example.com/\nlogin"],
        ["embedded credentials", "https://user:pass@auth.example.com/login"],
        ["embedded username", "https://user@auth.example.com/login"],
        ["malformed URL", "not a url"]
    ])("rejects %s", async (_label, loginOverride) => {
        const violations = await violationsFor({ experimental: { loginOverride } });
        expect(violations).toHaveLength(1);
        expect(violations[0]?.severity).toBe("fatal");
        expect(violations[0]?.message).toContain("experimental.login-override");
        expect(violations[0]?.message).not.toContain("pass");
    });
});
