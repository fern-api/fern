import { AbsoluteFilePath } from "@fern-api/fs-utils";

import { describe, expect, it } from "vitest";

import type { RuleContext } from "../../../Rule.js";
import { UnknownComponentRule } from "../unknown-component.js";

// Warns on a capitalized JSX component that is not a known Fern component and is not imported on the
// page (likely a typo or unsupported component); built-ins and imported components are fine.

async function run(content: string) {
    const visitor = await UnknownComponentRule.create({} as RuleContext);
    const markdownPage = visitor.markdownPage;
    if (markdownPage == null) {
        throw new Error("Expected the rule to define a `markdownPage` visitor");
    }
    return markdownPage({ title: "Page", content, absoluteFilepath: AbsoluteFilePath.of("/docs/page.mdx") });
}

describe("unknown-component (desired outcome)", () => {
    it("warns on a capitalized component that is not built-in, imported, or defined", async () => {
        const violations = await run('# Page\n\n<NonExistentComponent prop="x" />\n');
        expect(violations).toHaveLength(1);
        expect(violations[0]?.severity).toBe("warning");
    });

    it("does not warn on a known Fern built-in component", async () => {
        expect(await run("<Note>Heads up.</Note>\n")).toEqual([]);
    });

    it("does not warn on a component synced from MDX_COMPONENTS (Download)", async () => {
        expect(await run("<Download>file.pdf</Download>\n")).toEqual([]);
    });

    it("does not warn when the component is imported on the page", async () => {
        expect(await run('import Custom from "./Custom.tsx";\n\n<Custom />\n')).toEqual([]);
    });

    it("does not warn when the component is defined inline via export", async () => {
        expect(await run("export const Custom = () => <div />;\n\n<Custom />\n")).toEqual([]);
    });

    it("does not warn on plain markdown", async () => {
        expect(await run("# Page\n\nJust **prose** and a [link](/a).")).toEqual([]);
    });
});
