import { AbsoluteFilePath } from "@fern-api/fs-utils";

import { describe, expect, it } from "vitest";

import type { RuleContext } from "../../../Rule.js";
import { VoidTagsRule } from "../void-tags.js";

async function run(content: string) {
    const visitor = await VoidTagsRule.create({} as RuleContext);
    const markdownPage = visitor.markdownPage;
    if (markdownPage == null) {
        throw new Error("Expected the rule to define a `markdownPage` visitor");
    }
    return markdownPage({ title: "Page", content, absoluteFilepath: AbsoluteFilePath.of("/docs/page.mdx") });
}

describe("void-tags", () => {
    it("flags a bare <br>", async () => {
        const violations = await run("Line one.<br>Line two.");
        expect(violations).toHaveLength(1);
        expect(violations[0]?.severity).toBe("warning");
        expect(violations[0]?.message).toContain("<br />");
    });

    it("flags a void element with attributes (<img ...>)", async () => {
        expect(await run('<img src="/logo.png" alt="Logo">')).toHaveLength(1);
    });

    it("flags multiple void tags on one line", async () => {
        expect(await run("<br><hr>")).toHaveLength(2);
    });

    it("does not flag self-closed void elements", async () => {
        expect(await run("<br />\n<br/>\n<img src='x.png' />")).toEqual([]);
    });

    it("does not flag non-void elements or closing tags", async () => {
        expect(await run("<div>content</div>\n<span>x</span>")).toEqual([]);
    });

    it("does not flag capitalized JSX components that share a void element name", async () => {
        // <Link>/<Image> are components, not the HTML <link>/<img> void elements.
        expect(await run('<Link href="/a">Home</Link>\n<Image src="/x.png" />')).toEqual([]);
    });

    it("does not flag void tags inside a code block", async () => {
        expect(await run("```html\n<br>\n```\n")).toEqual([]);
    });

    it("does not flag a void tag inside an outer fence that contains a shorter inner fence", async () => {
        // The inner ``` must not close the outer ````; the <br> stays inside code.
        expect(await run("````md\n```\n<br>\n```\n````\n")).toEqual([]);
    });
});
