import { docsYml } from "@fern-api/configuration";
import { AbsoluteFilePath, join, RelativeFilePath } from "@fern-api/fs-utils";
import { createMockTaskContext } from "@fern-api/task-context";
import { mkdtemp, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join as pathJoin } from "path";
import { afterEach, describe, expect, it } from "vitest";

import { parseDocsConfiguration } from "../parseDocsConfiguration.js";

const tempFolders: string[] = [];

afterEach(async () => {
    await Promise.all(tempFolders.splice(0).map((folder) => rm(folder, { recursive: true, force: true })));
});

async function parseProducts(
    products: docsYml.RawSchemas.DocsConfiguration["products"]
): Promise<{ fernFolder: AbsoluteFilePath; products: docsYml.ProductInfo[] }> {
    const fernFolder = AbsoluteFilePath.of(await mkdtemp(pathJoin(tmpdir(), "fern-og-bg-")));
    tempFolders.push(fernFolder);
    const productFile = "navigation:\n  - page: Intro\n    path: ./intro.mdx\n";
    await writeFile(join(fernFolder, RelativeFilePath.of("mcp.yml")), productFile);
    await writeFile(join(fernFolder, RelativeFilePath.of("sdks.yml")), productFile);
    await writeFile(join(fernFolder, RelativeFilePath.of("intro.mdx")), "# Intro\n");
    const parsed = await parseDocsConfiguration({
        rawDocsConfiguration: { instances: [], title: "Test", products },
        absolutePathToFernFolder: fernFolder,
        absoluteFilepathToDocsConfig: join(fernFolder, RelativeFilePath.of("docs.yml")),
        context: createMockTaskContext()
    });
    if (parsed.navigation.type !== "productgroup") {
        throw new Error(`Expected productgroup navigation, got ${parsed.navigation.type}`);
    }
    return { fernFolder, products: parsed.navigation.products };
}

describe("product og-background-image", () => {
    it("resolves the image relative to the fern folder and leaves other products unset", async () => {
        const { fernFolder, products } = await parseProducts([
            { displayName: "MCP", path: "./mcp.yml", ogBackgroundImage: "./images/og/mcp.png" },
            { displayName: "SDKs", path: "./sdks.yml" }
        ]);

        const [mcp, sdks] = products;
        expect(mcp?.type).toBe("internal");
        expect(mcp?.type === "internal" ? mcp.ogBackgroundImage : undefined).toBe(
            join(fernFolder, RelativeFilePath.of("images/og/mcp.png"))
        );
        expect(sdks?.type === "internal" ? sdks.ogBackgroundImage : "set").toBeUndefined();
    });

    it("parses `og-background-image` from raw docs.yml", () => {
        const raw = docsYml.RawSchemas.Serializer.InternalProduct.parseOrThrow({
            "display-name": "MCP",
            path: "./mcp.yml",
            "og-background-image": "./images/og/mcp.png"
        });
        expect(raw.ogBackgroundImage).toBe("./images/og/mcp.png");
    });
});
