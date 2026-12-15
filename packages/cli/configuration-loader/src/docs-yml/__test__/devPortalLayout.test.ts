import { docsYml } from "@fern-api/configuration";
import { AbsoluteFilePath } from "@fern-api/fs-utils";
import { createMockTaskContext } from "@fern-api/task-context";
import { describe, expect, it } from "vitest";

import { parseDocsConfiguration } from "../parseDocsConfiguration.js";

const FAKE_FERN_DIR = "/fern" as AbsoluteFilePath;
const FAKE_CONFIG_PATH = "/fern/docs.yml" as AbsoluteFilePath;

// The published FDR SDK's DocsLayoutConfig does not carry these fields yet
// (parseDocsConfiguration casts them through), so read them structurally here.
type LayoutWithDevPortal = { devPortalPlacement?: string; devPortalPath?: string } | undefined;

async function parseLayout(rawDocsYml: unknown): Promise<LayoutWithDevPortal> {
    const rawDocsConfiguration = docsYml.RawSchemas.Serializer.DocsConfiguration.parseOrThrow(rawDocsYml);
    const parsed = await parseDocsConfiguration({
        rawDocsConfiguration,
        absolutePathToFernFolder: FAKE_FERN_DIR,
        absoluteFilepathToDocsConfig: FAKE_CONFIG_PATH,
        context: createMockTaskContext()
    });
    return parsed.layout as LayoutWithDevPortal;
}

describe("parseDocsConfiguration — layout.dev-portal-placement and layout.dev-portal-path", () => {
    it("leaves both undefined when omitted, so fern-platform applies its defaults", async () => {
        const layout = await parseLayout({ instances: [], navigation: [], layout: {} });
        expect(layout?.devPortalPlacement).toBeUndefined();
        expect(layout?.devPortalPath).toBeUndefined();
    });

    it.each([
        ["header", "HEADER"],
        ["sidebar", "SIDEBAR"],
        ["tabs", "TABS"],
        ["hidden", "HIDDEN"]
    ])("maps dev-portal-placement %s to %s", async (placement, expected) => {
        const layout = await parseLayout({
            instances: [],
            navigation: [],
            layout: { "dev-portal-placement": placement }
        });
        expect(layout?.devPortalPlacement).toBe(expected);
    });

    it("passes dev-portal-path through", async () => {
        const layout = await parseLayout({
            instances: [],
            navigation: [],
            layout: { "dev-portal-path": "/console" }
        });
        expect(layout?.devPortalPath).toBe("/console");
    });

    it("rejects an unknown placement", () => {
        expect(() =>
            docsYml.RawSchemas.Serializer.DocsConfiguration.parseOrThrow({
                instances: [],
                navigation: [],
                layout: { "dev-portal-placement": "footer" }
            })
        ).toThrow();
    });
});
