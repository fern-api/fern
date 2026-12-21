import { AbsoluteFilePath } from "@fern-api/fs-utils";

import { describe, expect, it } from "vitest";

import type { RuleContext } from "../../../Rule.js";
import { UndefinedVariableRule } from "../undefined-variable.js";

// Warns that `{{ ... }}` interpolation is not substituted by Fern (renders literally); ignores code.

async function run(content: string) {
    const visitor = await UndefinedVariableRule.create({} as RuleContext);
    const markdownPage = visitor.markdownPage;
    if (markdownPage == null) {
        throw new Error("Expected the rule to define a `markdownPage` visitor");
    }
    return markdownPage({ title: "Page", content, absoluteFilepath: AbsoluteFilePath.of("/docs/page.mdx") });
}

describe("undefined-variable", () => {
    it("warns on `{{ variable }}` interpolation that Fern will not substitute", async () => {
        const violations = await run("Hello {{ projectName }}, welcome.");
        expect(violations).toHaveLength(1);
        expect(violations[0]?.severity).toBe("warning");
    });

    it("does not warn when there is no interpolation", async () => {
        expect(await run("Hello world, welcome.")).toEqual([]);
    });

    it("does not warn on a normal single-brace JSX expression", async () => {
        expect(await run("Count is {count} today.")).toEqual([]);
    });

    it("does not warn inside a code block", async () => {
        expect(await run("```\n{{ projectName }}\n```\n")).toEqual([]);
    });

    it("does not warn on a code sample inside a blockquote", async () => {
        expect(await run("> ```\n> {{ projectName }}\n> ```\n")).toEqual([]);
    });
});
