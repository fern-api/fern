import { docsYml } from "@fern-api/configuration";
import { AbsoluteFilePath } from "@fern-api/fs-utils";
import { createMockTaskContext } from "@fern-api/task-context";
import { describe, expect, it } from "vitest";

import { parseDocsConfiguration } from "../parseDocsConfiguration.js";

async function parseRawDocsYml(rawDocsYml: unknown): Promise<docsYml.ParsedDocsConfiguration> {
    const rawDocsConfiguration = docsYml.RawSchemas.Serializer.DocsConfiguration.parseOrThrow(rawDocsYml);
    return await parseDocsConfiguration({
        rawDocsConfiguration,
        absolutePathToFernFolder: "/fern" as AbsoluteFilePath,
        absoluteFilepathToDocsConfig: "/fern/docs.yml" as AbsoluteFilePath,
        context: createMockTaskContext()
    });
}

describe("parseDocsConfiguration — page-actions.options.ask-docs", () => {
    it("defaults to false", async () => {
        const parsed = await parseRawDocsYml({ instances: [], navigation: [], "page-actions": { options: {} } });
        expect(parsed.pageActions?.options.askDocs).toBe(false);
    });

    it("maps ask-docs: true to askDocs", async () => {
        const parsed = await parseRawDocsYml({
            instances: [],
            navigation: [],
            "page-actions": { options: { "ask-docs": true } }
        });
        expect(parsed.pageActions?.options.askDocs).toBe(true);
    });
});
