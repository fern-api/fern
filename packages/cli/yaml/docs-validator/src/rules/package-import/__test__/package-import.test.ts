import { AbsoluteFilePath } from "@fern-api/fs-utils";

import { describe, expect, it } from "vitest";

import type { RuleContext } from "../../../Rule.js";
import { PackageImportRule } from "../package-import.js";

// Warns on a bare (npm) import, which is a beta feature that does not resolve in published docs;
// relative imports are fine.

async function run(content: string) {
    const visitor = await PackageImportRule.create({} as RuleContext);
    const markdownPage = visitor.markdownPage;
    if (markdownPage == null) {
        throw new Error("Expected the rule to define a `markdownPage` visitor");
    }
    return markdownPage({ title: "Page", content, absoluteFilepath: AbsoluteFilePath.of("/docs/page.mdx") });
}

describe("package-import (desired outcome, provisional)", () => {
    it("warns on a bare (npm) import that is not declared/enabled", async () => {
        const violations = await run('import Button from "some-ui-lib";\n\n<Button />\n');
        expect(violations).toHaveLength(1);
        expect(violations[0]?.severity).toBe("warning");
    });

    it("does not warn on a relative import", async () => {
        expect(await run('import Custom from "./Custom.tsx";\n\n<Custom />\n')).toEqual([]);
    });

    it("does not warn when there are no imports", async () => {
        expect(await run("# Page\n\nPlain prose.")).toEqual([]);
    });
});
