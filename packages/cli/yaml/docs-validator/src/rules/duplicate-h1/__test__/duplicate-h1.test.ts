import { AbsoluteFilePath } from "@fern-api/fs-utils";

import { describe, expect, it } from "vitest";

import type { RuleContext } from "../../../Rule.js";
import { DuplicateH1Rule } from "../duplicate-h1.js";

async function run(title: string, content: string) {
    const visitor = await DuplicateH1Rule.create({} as RuleContext);
    const markdownPage = visitor.markdownPage;
    if (markdownPage == null) {
        throw new Error("Expected the rule to define a `markdownPage` visitor");
    }
    return markdownPage({ title, content, absoluteFilepath: AbsoluteFilePath.of("/docs/page.mdx") });
}

describe("duplicate-h1", () => {
    it("warns when the first H1 repeats the frontmatter title", async () => {
        const violations = await run(
            "Getting started",
            "---\ntitle: Getting started\n---\n\n# Getting started\n\nBody."
        );
        expect(violations).toHaveLength(1);
        expect(violations[0]?.severity).toBe("warning");
    });

    it("does NOT warn when there is no frontmatter title, even if the H1 matches the nav title", async () => {
        // Fern extracts the lone first H1 as the title and removes it, so there is no visible duplicate.
        const violations = await run("Overview", "# Overview\n\nBody.");
        expect(violations).toEqual([]);
    });

    it("warns when the H1 matches the frontmatter title even if the nav title differs", async () => {
        const violations = await run("Nav Title", "---\ntitle: Real Title\n---\n\n# Real Title\n\nBody.");
        expect(violations).toHaveLength(1);
    });

    it("matches case-insensitively and ignores surrounding whitespace", async () => {
        const violations = await run("Nav", "---\ntitle: Quickstart\n---\n\n#   quickstart   \n\nBody.");
        expect(violations).toHaveLength(1);
    });

    it("ignores a trailing custom anchor when comparing", async () => {
        const violations = await run("Nav", "---\ntitle: Install\n---\n\n# Install {#install-anchor}\n\nBody.");
        expect(violations).toHaveLength(1);
    });

    it("does not warn when the first H1 differs from the title", async () => {
        const violations = await run("Getting started", "# Welcome\n\nBody.");
        expect(violations).toEqual([]);
    });

    it("does not warn when the first heading is an H2 (not an H1)", async () => {
        const violations = await run("Getting started", "## Getting started\n\nBody.");
        expect(violations).toEqual([]);
    });

    it("does not warn when the only matching H1 is inside a fenced code block", async () => {
        const violations = await run("Getting started", "Intro.\n\n```md\n# Getting started\n```\n");
        expect(violations).toEqual([]);
    });

    it("does not warn when there is no heading", async () => {
        const violations = await run("Getting started", "Just a paragraph of prose.");
        expect(violations).toEqual([]);
    });

    it("does not warn when the title is empty", async () => {
        const violations = await run("", "# \n\nBody.");
        expect(violations).toEqual([]);
    });
});
