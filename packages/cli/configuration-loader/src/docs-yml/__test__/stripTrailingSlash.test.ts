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

function stripTrailingSlashOf(parsed: docsYml.ParsedDocsConfiguration): unknown {
    // Not on the published FDR SDK type yet; see parseDocsConfiguration's cast.
    return (parsed.settings as { stripTrailingSlash?: unknown } | undefined)?.stripTrailingSlash;
}

describe("parseDocsConfiguration — settings.strip-trailing-slash", () => {
    it("defaults to false when settings are present but the key is omitted", async () => {
        const parsed = await parseRawDocsYml({ instances: [], navigation: [], settings: { "disable-search": false } });
        expect(stripTrailingSlashOf(parsed)).toBe(false);
    });

    it("passes strip-trailing-slash through as stripTrailingSlash", async () => {
        const parsed = await parseRawDocsYml({
            instances: [],
            navigation: [],
            settings: { "strip-trailing-slash": true }
        });
        expect(stripTrailingSlashOf(parsed)).toBe(true);
    });

    it("rejects a non-boolean value", () => {
        expect(() =>
            docsYml.RawSchemas.Serializer.DocsConfiguration.parseOrThrow({
                instances: [],
                navigation: [],
                settings: { "strip-trailing-slash": "yes" }
            })
        ).toThrow();
    });

    it("is preserved by the docs.yml zod schema", () => {
        const result = docsYml.DocsYmlSchemas.DocsSettingsConfig.parse({ "strip-trailing-slash": true });
        expect(result["strip-trailing-slash"]).toBe(true);
    });
});
