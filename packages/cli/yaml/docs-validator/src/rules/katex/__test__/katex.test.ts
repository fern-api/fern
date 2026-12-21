import { AbsoluteFilePath } from "@fern-api/fs-utils";

import { describe, expect, it, vi } from "vitest";

import type { RuleContext } from "../../../Rule.js";
import { KatexRule } from "../katex.js";

// Warns on inline/block math KaTeX cannot render; ignores currency ($5) and math inside code.

async function run(content: string) {
    const visitor = await KatexRule.create({} as RuleContext);
    const markdownPage = visitor.markdownPage;
    if (markdownPage == null) {
        throw new Error("Expected the rule to define a `markdownPage` visitor");
    }
    return markdownPage({ title: "Page", content, absoluteFilepath: AbsoluteFilePath.of("/docs/page.mdx") });
}

describe("katex (desired outcome)", () => {
    it("warns on broken block math", async () => {
        const violations = await run("Here is math:\n\n$$\n\\frac{1}{\n$$\n");
        expect(violations).toHaveLength(1);
        expect(violations[0]?.severity).toBe("warning");
    });

    it("warns on broken inline math", async () => {
        expect(await run("Inline $\\frac{1}{$ here.")).toHaveLength(1);
    });

    it("does not warn on valid math", async () => {
        expect(await run("$$x^2 + y^2 = z^2$$\n\nand inline $a_i$ too.")).toEqual([]);
    });

    it("does not warn on currency amounts", async () => {
        expect(await run("It costs $5, or $5 to $10 on sale.")).toEqual([]);
    });

    it("does not warn on math inside a code block", async () => {
        expect(await run("```\n$$ \\frac{1}{ $$\n```\n")).toEqual([]);
    });

    it("includes the offending expression and line in the message", async () => {
        const violations = await run("Line one.\n\n$$\n\\frac{1}{\n$$\n");
        expect(violations).toHaveLength(1);
        expect(violations[0]?.message).toContain("\\frac{1}{");
        expect(violations[0]?.message).toMatch(/line \d+/);
    });

    it("does not print KaTeX strict warnings to the console (renderable but LaTeX-incompatible input)", async () => {
        // A unicode letter in math mode triggers KaTeX's default strict:"warn" console output but still
        // renders; `strict:"ignore"` must suppress it, and it is not a violation.
        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        try {
            expect(await run("Inline $café$ renders fine.")).toEqual([]);
            expect(warn).not.toHaveBeenCalled();
        } finally {
            warn.mockRestore();
        }
    });
});
