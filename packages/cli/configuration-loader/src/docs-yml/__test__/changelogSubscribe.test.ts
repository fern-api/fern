import { docsYml } from "@fern-api/configuration";
import { AbsoluteFilePath, join, RelativeFilePath } from "@fern-api/fs-utils";
import { createMockTaskContext } from "@fern-api/task-context";
import fs from "fs";
import os from "os";
import path from "path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { parseDocsConfiguration } from "../parseDocsConfiguration.js";

let fernDir: AbsoluteFilePath;

beforeAll(() => {
    fernDir = AbsoluteFilePath.of(fs.mkdtempSync(path.join(os.tmpdir(), "changelog-subscribe-")));
    fs.mkdirSync(path.join(fernDir, "changelog"));
    fs.writeFileSync(path.join(fernDir, "changelog", "2026-06-01.mdx"), "First entry\n");
});

afterAll(() => {
    fs.rmSync(fernDir, { recursive: true, force: true });
});

async function parseRawDocsYml(rawDocsYml: unknown): Promise<docsYml.ParsedDocsConfiguration> {
    const rawDocsConfiguration = docsYml.RawSchemas.Serializer.DocsConfiguration.parseOrThrow(rawDocsYml);
    return await parseDocsConfiguration({
        rawDocsConfiguration,
        absolutePathToFernFolder: fernDir,
        absoluteFilepathToDocsConfig: join(fernDir, RelativeFilePath.of("docs.yml")),
        context: createMockTaskContext()
    });
}

describe("changelog subscribe", () => {
    it("parses subscribe on a changelog navigation item", async () => {
        const parsed = await parseRawDocsYml({
            instances: [],
            navigation: [
                {
                    changelog: "changelog",
                    subscribe: { label: "Subscribe", href: "/docs/subscribe-to-release-notes" }
                }
            ]
        });
        if (parsed.navigation.type !== "untabbed") {
            throw new Error("Expected untabbed navigation");
        }
        expect(parsed.navigation.items[0]).toMatchObject({
            type: "changelog",
            subscribe: { label: "Subscribe", href: "/docs/subscribe-to-release-notes" }
        });
    });

    it("parses subscribe on a changelog tab and trims a blank label", async () => {
        const parsed = await parseRawDocsYml({
            instances: [],
            tabs: {
                changelog: {
                    "display-name": "Changelog",
                    changelog: "changelog",
                    subscribe: { label: "  ", href: "https://community.example.com/changelog" }
                }
            },
            navigation: [{ tab: "changelog" }]
        });
        if (parsed.navigation.type !== "tabbed") {
            throw new Error("Expected tabbed navigation");
        }
        expect(parsed.navigation.items[0]?.child).toEqual({
            type: "changelog",
            changelog: [join(fernDir, RelativeFilePath.of("changelog/2026-06-01.mdx"))],
            subscribe: { label: undefined, href: "https://community.example.com/changelog" }
        });
    });

    it("leaves subscribe undefined when not configured or href is blank", async () => {
        const parsed = await parseRawDocsYml({
            instances: [],
            navigation: [{ changelog: "changelog" }, { changelog: "changelog", subscribe: { href: " " } }]
        });
        if (parsed.navigation.type !== "untabbed") {
            throw new Error("Expected untabbed navigation");
        }
        expect(parsed.navigation.items.map((item) => (item.type === "changelog" ? item.subscribe : null))).toEqual([
            undefined,
            undefined
        ]);
    });

    it("rejects subscribe without an href", () => {
        expect(() =>
            docsYml.RawSchemas.Serializer.DocsConfiguration.parseOrThrow({
                instances: [],
                navigation: [{ changelog: "changelog", subscribe: { label: "Subscribe" } }]
            })
        ).toThrow();
    });
});
