import { docsYml } from "@fern-api/configuration";
import { AbsoluteFilePath } from "@fern-api/fs-utils";
import { createMockTaskContext } from "@fern-api/task-context";
import { describe, expect, it } from "vitest";

import { parseDocsConfiguration } from "../parseDocsConfiguration.js";

const FAKE_FERN_DIR = "/fern" as AbsoluteFilePath;
const FAKE_CONFIG_PATH = "/fern/docs.yml" as AbsoluteFilePath;

async function parseRawDocsYml(rawDocsYml: unknown): Promise<docsYml.ParsedDocsConfiguration> {
    const rawDocsConfiguration = docsYml.RawSchemas.Serializer.DocsConfiguration.parseOrThrow(rawDocsYml);
    return await parseDocsConfiguration({
        rawDocsConfiguration,
        absolutePathToFernFolder: FAKE_FERN_DIR,
        absoluteFilepathToDocsConfig: FAKE_CONFIG_PATH,
        context: createMockTaskContext()
    });
}

describe("parseDocsConfiguration — settings.wrap-json-examples", () => {
    it("defaults to false when settings are present but the key is omitted", async () => {
        const parsed = await parseRawDocsYml({
            instances: [],
            navigation: [],
            settings: { "disable-analytics": false }
        });
        expect(parsed.settings?.wrapJsonExamples).toBe(false);
    });

    it("passes wrap-json-examples through as wrapJsonExamples", async () => {
        const parsed = await parseRawDocsYml({
            instances: [],
            navigation: [],
            settings: { "wrap-json-examples": true }
        });
        expect(parsed.settings?.wrapJsonExamples).toBe(true);
    });

    it("rejects a non-boolean value", () => {
        expect(() =>
            docsYml.RawSchemas.Serializer.DocsConfiguration.parseOrThrow({
                instances: [],
                navigation: [],
                settings: { "wrap-json-examples": "yes" }
            })
        ).toThrow();
    });

    it("is preserved by the docs.yml zod schema", () => {
        const result = docsYml.DocsYmlSchemas.DocsSettingsConfig.parse({ "wrap-json-examples": true });
        expect(result["wrap-json-examples"]).toBe(true);
    });
});
