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

describe("parseDocsConfiguration — settings.feedback", () => {
    it("is undefined when feedback is omitted", async () => {
        const parsed = await parseRawDocsYml({ instances: [], navigation: [], settings: {} });
        expect(parsed.settings?.feedback).toBeUndefined();
    });

    it("defaults require-email to false when feedback is an empty object", async () => {
        const parsed = await parseRawDocsYml({ instances: [], navigation: [], settings: { feedback: {} } });
        expect(parsed.settings?.feedback).toEqual({ requireEmail: false });
    });

    it("maps the kebab-case require-email key", async () => {
        const parsed = await parseRawDocsYml({
            instances: [],
            navigation: [],
            settings: { feedback: { "require-email": true } }
        });
        expect(parsed.settings?.feedback).toEqual({ requireEmail: true });
    });

    it("rejects a non-boolean require-email", () => {
        expect(() =>
            docsYml.RawSchemas.Serializer.DocsConfiguration.parseOrThrow({
                instances: [],
                navigation: [],
                settings: { feedback: { "require-email": "yes" } }
            })
        ).toThrow();
    });

    it("is preserved by the docs.yml zod schema", () => {
        const result = docsYml.DocsYmlSchemas.DocsSettingsConfig.parse({ feedback: { "require-email": true } });
        expect(result.feedback?.["require-email"]).toBe(true);
    });
});
