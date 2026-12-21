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

describe("package-import", () => {
    it("warns on a bare (npm) import that is not declared/enabled", async () => {
        const violations = await run('import Button from "some-ui-lib";\n\n<Button />\n');
        expect(violations).toHaveLength(1);
        expect(violations[0]?.severity).toBe("warning");
    });

    it("warns on a multi-line bare import", async () => {
        expect(await run('import {\n  A,\n  B\n} from "some-ui-lib";\n')).toHaveLength(1);
    });

    it("warns on a side-effect import", async () => {
        expect(await run('import "some-ui-lib";\n')).toHaveLength(1);
    });

    it("warns on a scoped npm package", async () => {
        expect(await run('import X from "@scope/pkg";\n\n<X />\n')).toHaveLength(1);
    });

    it("does not warn on a relative import", async () => {
        expect(await run('import Custom from "./Custom.tsx";\n\n<Custom />\n')).toEqual([]);
    });

    it("does not warn on a path-alias import (@/, ~/, #)", async () => {
        expect(await run('import Banner from "@/components/Banner";\n\n<Banner />\n')).toEqual([]);
    });

    it("does not warn when there are no imports", async () => {
        expect(await run("# Page\n\nPlain prose.")).toEqual([]);
    });
});
