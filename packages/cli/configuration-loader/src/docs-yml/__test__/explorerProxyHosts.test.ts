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

describe("parseDocsConfiguration — settings.explorer-proxy-hosts", () => {
    it("is undefined when the key is omitted", async () => {
        const parsed = await parseRawDocsYml({
            instances: [],
            navigation: [],
            settings: { "disable-explorer-proxy": false }
        });
        expect(parsed.settings?.explorerProxyHosts).toBeUndefined();
    });

    it("passes explorer-proxy-hosts through as explorerProxyHosts", async () => {
        const parsed = await parseRawDocsYml({
            instances: [],
            navigation: [],
            settings: { "explorer-proxy-hosts": ["api.example.com", "*.example.com"] }
        });
        expect(parsed.settings?.explorerProxyHosts).toEqual(["api.example.com", "*.example.com"]);
    });

    it("rejects a non-list value", () => {
        expect(() =>
            docsYml.RawSchemas.Serializer.DocsConfiguration.parseOrThrow({
                instances: [],
                navigation: [],
                settings: { "explorer-proxy-hosts": "api.example.com" }
            })
        ).toThrow();
    });

    it("is preserved by the docs.yml zod schema", () => {
        const result = docsYml.DocsYmlSchemas.DocsSettingsConfig.parse({ "explorer-proxy-hosts": ["api.example.com"] });
        expect(result["explorer-proxy-hosts"]).toEqual(["api.example.com"]);
    });
});
