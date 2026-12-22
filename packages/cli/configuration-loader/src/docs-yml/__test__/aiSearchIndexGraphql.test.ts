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

describe("parseDocsConfiguration — ai-search.index-graphql", () => {
    it("is undefined (GraphQL not indexed) when omitted", async () => {
        const parsed = await parseRawDocsYml({ instances: [], navigation: [], "ai-search": {} });
        expect(parsed.aiChatConfig?.indexGraphql).toBeUndefined();
    });

    it("maps the kebab-case index-graphql key to the camelCase indexGraphql field", async () => {
        const enabled = await parseRawDocsYml({
            instances: [],
            navigation: [],
            "ai-search": { "index-graphql": true }
        });
        expect(enabled.aiChatConfig?.indexGraphql).toBe(true);

        const disabled = await parseRawDocsYml({
            instances: [],
            navigation: [],
            "ai-search": { "index-graphql": false }
        });
        expect(disabled.aiChatConfig?.indexGraphql).toBe(false);
    });
});
