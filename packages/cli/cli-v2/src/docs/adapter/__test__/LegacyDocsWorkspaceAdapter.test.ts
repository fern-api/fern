import { schemas } from "@fern-api/config";
import { AbsoluteFilePath, join, RelativeFilePath } from "@fern-api/fs-utils";
import { CliError } from "@fern-api/task-context";
import { randomUUID } from "crypto";
import { mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LegacyDocsWorkspaceAdapter } from "../LegacyDocsWorkspaceAdapter.js";

const INSTANCE = { url: "https://acme.docs.buildwithfern.com" };

describe("LegacyDocsWorkspaceAdapter", () => {
    let testDir: AbsoluteFilePath;
    let docsFilePath: AbsoluteFilePath;

    beforeEach(async () => {
        testDir = AbsoluteFilePath.of(`${tmpdir()}/fern-legacy-docs-adapter-test-${randomUUID()}`);
        docsFilePath = join(testDir, RelativeFilePath.of("docs.yml"));
        await mkdir(testDir, { recursive: true });
    });

    afterEach(async () => {
        await rm(testDir, { recursive: true, force: true });
    });

    async function adapt(docs: unknown) {
        return await new LegacyDocsWorkspaceAdapter().adapt({
            docsConfig: { raw: schemas.DocsSchema.parse(docs), absoluteFilePath: docsFilePath },
            absoluteFilePath: docsFilePath
        });
    }

    it("converts a product's hyphenated keys to camelCase", async () => {
        const { config } = await adapt({
            instances: [INSTANCE],
            products: [{ "display-name": "MCP", path: "./mcp.yml" }]
        });
        expect(config.products).toEqual([{ displayName: "MCP", path: "./mcp.yml" }]);
    });

    it("converts hyphenated keys throughout the configuration", async () => {
        const { config } = await adapt({
            instances: [{ ...INSTANCE, "custom-domain": "docs.acme.com" }],
            colors: { "accent-primary": "#ff0000" },
            layout: { "page-width": "1200px" },
            "navbar-links": [{ type: "filled", text: "Sign up", url: "https://acme.com" }],
            tabs: { "api-reference": { "display-name": "API Reference", "skip-slug": true } }
        });
        expect(config.instances).toEqual([{ ...INSTANCE, customDomain: "docs.acme.com" }]);
        expect(config.colors).toEqual({ accentPrimary: "#ff0000" });
        expect(config.layout).toEqual({ pageWidth: "1200px" });
        expect(config.navbarLinks).toEqual([{ type: "filled", text: "Sign up", url: "https://acme.com" }]);
        // User-defined identifiers such as tab IDs are kept as written.
        expect(config.tabs).toEqual({ "api-reference": { displayName: "API Reference", skipSlug: true } });
    });

    it("resolves profiles and redirects from files relative to docs.yml", async () => {
        await writeFile(join(testDir, RelativeFilePath.of("vars.yml")), "vars:\n  region-name: eu\n");
        await writeFile(
            join(testDir, RelativeFilePath.of("redirects.yml")),
            "redirects:\n  - source: /old\n    destination: /new\n"
        );
        const { config } = await adapt({
            instances: [INSTANCE],
            profiles: { "eu-west": { vars: "./vars.yml" } },
            redirects: "./redirects.yml"
        });
        expect(config.profiles).toEqual({ "eu-west": { vars: { "region-name": "eu" } } });
        expect(config.redirects).toEqual([{ source: "/old", destination: "/new" }]);
    });

    it("keeps inline profiles and redirects", async () => {
        const { config } = await adapt({
            instances: [INSTANCE],
            profiles: { eu: { vars: { "region-name": "eu" } } },
            redirects: [{ source: "/old", destination: "/new", permanent: true }]
        });
        expect(config.profiles).toEqual({ eu: { vars: { "region-name": "eu" } } });
        expect(config.redirects).toEqual([{ source: "/old", destination: "/new", permanent: true }]);
    });

    it("throws a CliError when a referenced redirects file is missing", async () => {
        await expect(adapt({ instances: [INSTANCE], redirects: "./missing.yml" })).rejects.toThrow(CliError);
    });
});
