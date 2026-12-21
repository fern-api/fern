import { AbsoluteFilePath } from "@fern-api/fs-utils";

import { describe, expect, it } from "vitest";

import type { RuleContext } from "../../../Rule.js";
import { ForeignSyntaxRule } from "../foreign-syntax.js";

async function run(content: string) {
    const visitor = await ForeignSyntaxRule.create({} as RuleContext);
    const markdownPage = visitor.markdownPage;
    if (markdownPage == null) {
        throw new Error("Expected the rule to define a `markdownPage` visitor");
    }
    return markdownPage({ title: "Page", content, absoluteFilepath: AbsoluteFilePath.of("/docs/page.mdx") });
}

describe("foreign-syntax", () => {
    it("flags a `:::` admonition", async () => {
        const violations = await run(":::note\nHello\n:::\n");
        expect(violations).toHaveLength(1);
        expect(violations[0]?.severity).toBe("warning");
    });

    it("flags Liquid tags", async () => {
        expect(await run("Value is {% if x %}y{% endif %}.")).toHaveLength(1);
    });

    it("flags Hugo shortcodes", async () => {
        expect(await run("{{< figure src=x >}}")).toHaveLength(1);
        expect(await run("{{% notice %}}")).toHaveLength(1);
    });

    it("flags wiki-style links", async () => {
        expect(await run("See [[Some Page]] for details.")).toHaveLength(1);
    });

    it("reports each kind at most once per page", async () => {
        const violations = await run(":::note\na\n:::\n\n:::warning\nb\n:::\n");
        expect(violations).toHaveLength(1);
    });

    it("does not flag the same syntax inside a code block", async () => {
        const violations = await run("```md\n:::note\nexample\n:::\n```\n");
        expect(violations).toEqual([]);
    });

    it("does not flag ordinary markdown", async () => {
        const violations = await run("# Title\n\nSome **bold** text and a [link](/path).");
        expect(violations).toEqual([]);
    });
});
