import { describe, expect, it } from "vitest";

import { DocsConfigFileAstNodeTypes } from "../../../docsAst/DocsConfigFileAstVisitor.js";
import { RuleContext } from "../../../Rule.js";
import { DeprecatedAiChatModelRule } from "../deprecated-ai-chat-model.js";

async function violationsFor(config: object) {
    const visitor = await DeprecatedAiChatModelRule.create({} as RuleContext);
    return (await visitor.file?.({ config } as unknown as DocsConfigFileAstNodeTypes["file"])) ?? [];
}

describe("deprecated-ai-chat-model", () => {
    it("warns when ai-chat.model is set", async () => {
        const violations = await violationsFor({ aiChat: { model: "command-a" } });
        expect(violations).toHaveLength(1);
        expect(violations[0]?.severity).toBe("warning");
        expect(violations[0]?.message).toContain('"command-a"');
    });

    it("warns when ai-search.model is set", async () => {
        const violations = await violationsFor({ aiSearch: { model: "claude-4" } });
        expect(violations).toHaveLength(1);
        expect(violations[0]?.message).toMatch(/^ai-search\.model/);
    });

    it("passes when no model is set", async () => {
        expect(await violationsFor({ aiChat: { location: ["docs"] } })).toEqual([]);
        expect(await violationsFor({})).toEqual([]);
    });
});
