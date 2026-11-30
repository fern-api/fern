import { docsYml } from "@fern-api/configuration";
import { AbsoluteFilePath } from "@fern-api/fs-utils";
import { createMockTaskContext } from "@fern-api/task-context";
import { describe, expect, it } from "vitest";

import { parseDocsConfiguration } from "../parseDocsConfiguration.js";

const FAKE_FERN_DIR = "/fern" as AbsoluteFilePath;
const FAKE_CONFIG_PATH = "/fern/docs.yml" as AbsoluteFilePath;

// The published FDR SDK's DocsLayoutConfig does not carry this field yet
// (parseDocsConfiguration casts it through), so read it structurally here.
type LayoutWithSteps = { steps?: { showTrailingLine: boolean } } | undefined;

async function parseLayout(rawDocsYml: unknown): Promise<LayoutWithSteps> {
    const rawDocsConfiguration = docsYml.RawSchemas.Serializer.DocsConfiguration.parseOrThrow(rawDocsYml);
    const parsed = await parseDocsConfiguration({
        rawDocsConfiguration,
        absolutePathToFernFolder: FAKE_FERN_DIR,
        absoluteFilepathToDocsConfig: FAKE_CONFIG_PATH,
        context: createMockTaskContext()
    });
    return parsed.layout as LayoutWithSteps;
}

describe("parseDocsConfiguration — layout.steps", () => {
    it("is undefined when steps is omitted", async () => {
        const layout = await parseLayout({ instances: [], navigation: [], layout: {} });
        expect(layout?.steps).toBeUndefined();
    });

    it("defaults show-trailing-line to false when steps is an empty object", async () => {
        const layout = await parseLayout({ instances: [], navigation: [], layout: { steps: {} } });
        expect(layout?.steps).toEqual({ showTrailingLine: false });
    });

    it("maps the kebab-case show-trailing-line key", async () => {
        const layout = await parseLayout({
            instances: [],
            navigation: [],
            layout: { steps: { "show-trailing-line": true } }
        });
        expect(layout?.steps).toEqual({ showTrailingLine: true });
    });
});
