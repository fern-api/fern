import { AbsoluteFilePath } from "@fern-api/fs-utils";
import { describe, expect, it } from "vitest";

import { checkIfPathnameExists, hasPageSlug } from "../check-if-pathname-exists.js";
import { isDynamicSpecialDocPage } from "../dynamic-special-doc-page.js";
import { withBasePathPrepended } from "../with-base-path-prepended.js";

describe("specialDocPages slug registration", () => {
    const specialDocPages = [
        "/llms-full.txt",
        "/llms.txt",
        "/openapi.json",
        "/openapi.yaml",
        "/openapi.yml",
        "/asyncapi.json",
        "/asyncapi.yaml",
        "/asyncapi.yml"
    ];

    function stripLeadingSlash(s: string): string {
        return s.startsWith("/") ? s.slice(1) : s;
    }

    it("all special pages produce valid slugs without basePath", () => {
        const visitableSlugs = new Set<string>();
        for (const page of specialDocPages) {
            visitableSlugs.add(stripLeadingSlash(page));
        }
        for (const page of specialDocPages) {
            expect(visitableSlugs.has(stripLeadingSlash(page))).toBe(true);
        }
    });

    it("all special pages produce valid slugs with basePath", () => {
        const basePath = "/docs";
        const visitableSlugs = new Set<string>();
        for (const page of specialDocPages) {
            const pageWithBasePath = `${stripLeadingSlash(basePath)}${page}`;
            visitableSlugs.add(pageWithBasePath);
        }
        for (const page of specialDocPages) {
            const prefixed = withBasePathPrepended(page, basePath);
            expect(prefixed).not.toBeNull();
            if (prefixed != null) {
                expect(visitableSlugs.has(prefixed)).toBe(true);
            }
        }
    });
});

describe("withBasePathPrepended", () => {
    it("returns null when no basePath is configured", () => {
        expect(withBasePathPrepended("/about", undefined)).toBeNull();
    });

    it("returns null when basePath is empty or just `/`", () => {
        expect(withBasePathPrepended("/about", "/")).toBeNull();
        expect(withBasePathPrepended("/about", "")).toBeNull();
    });

    it("prepends a single-segment basePath to a site-relative path", () => {
        expect(withBasePathPrepended("/about", "/docs")).toBe("docs/about");
    });

    it("prepends a multi-segment basePath to a site-relative path", () => {
        // Repro for the Gym regression: `/latest/about` on a site with basePath
        // `/nemo/gym` should resolve to `nemo/gym/latest/about` in pageSlugs.
        expect(withBasePathPrepended("/latest/about", "/nemo/gym")).toBe("nemo/gym/latest/about");
    });

    it("returns null when the path already starts with the basePath", () => {
        expect(withBasePathPrepended("/nemo/gym/about", "/nemo/gym")).toBeNull();
        expect(withBasePathPrepended("/nemo/gym", "/nemo/gym")).toBeNull();
    });

    it("does not double-prepend when the path is exactly the basePath", () => {
        expect(withBasePathPrepended("/docs", "/docs")).toBeNull();
    });

    it("handles basePath without leading or trailing slashes", () => {
        expect(withBasePathPrepended("/about", "docs")).toBe("docs/about");
        expect(withBasePathPrepended("/about", "/docs/")).toBe("docs/about");
        expect(withBasePathPrepended("/about", "docs/")).toBe("docs/about");
    });

    it("still prepends when the path starts with a segment that only shares a prefix with basePath", () => {
        // `docs-v2/about` must not match `docs/...` — the basePath segment must be
        // followed by `/` to be considered already-prefixed.
        expect(withBasePathPrepended("/docs-v2/about", "/docs")).toBe("docs/docs-v2/about");
    });
});

describe("isDynamicSpecialDocPage", () => {
    it("matches /openapi/<id>.json", () => {
        expect(isDynamicSpecialDocPage("/openapi/51d85717-e70a-4282-b075-66851cd0af2b.json")).toBe(true);
    });

    it("matches /openapi/<id>.yaml and .yml", () => {
        expect(isDynamicSpecialDocPage("/openapi/my-spec.yaml")).toBe(true);
        expect(isDynamicSpecialDocPage("/openapi/my-spec.yml")).toBe(true);
    });

    it("matches /asyncapi/<id>.json", () => {
        expect(isDynamicSpecialDocPage("/asyncapi/abc123.json")).toBe(true);
    });

    it("matches /asyncapi/<id>.yaml and .yml", () => {
        expect(isDynamicSpecialDocPage("/asyncapi/abc123.yaml")).toBe(true);
        expect(isDynamicSpecialDocPage("/asyncapi/abc123.yml")).toBe(true);
    });

    it("does not match bare /openapi.json (handled by static whitelist)", () => {
        expect(isDynamicSpecialDocPage("/openapi.json")).toBe(false);
    });

    it("does not match unrelated paths", () => {
        expect(isDynamicSpecialDocPage("/docs/about")).toBe(false);
        expect(isDynamicSpecialDocPage("/api/v1/users.json")).toBe(false);
    });

    it("matches with basePath prefix", () => {
        expect(isDynamicSpecialDocPage("/docs/openapi/spec-id.json", "/docs")).toBe(true);
        expect(isDynamicSpecialDocPage("/docs/asyncapi/spec-id.yaml", "/docs")).toBe(true);
    });

    it("does not match basePath-prefixed path when inner path is invalid", () => {
        expect(isDynamicSpecialDocPage("/docs/other/file.json", "/docs")).toBe(false);
    });
});

describe("hasPageSlug", () => {
    const pageSlugs = new Set([
        "docs/quickstart",
        "docs/plants/care",
        "docs/api-reference",
        "docs/llms.txt",
        "docs/openapi.json"
    ]);

    it("matches exact page slugs", () => {
        expect(hasPageSlug(pageSlugs, "docs/quickstart")).toBe(true);
    });

    it("matches .md and .mdx twins of valid page slugs", () => {
        expect(hasPageSlug(pageSlugs, "docs/quickstart.md")).toBe(true);
        expect(hasPageSlug(pageSlugs, "docs/quickstart.mdx")).toBe(true);
        expect(hasPageSlug(pageSlugs, "docs/plants/care.md")).toBe(true);
    });

    it("matches section-scoped llms.txt for valid slugs", () => {
        expect(hasPageSlug(pageSlugs, "docs/api-reference/llms.txt")).toBe(true);
    });

    it("rejects .md, .mdx, and scoped llms.txt when the base slug does not exist", () => {
        expect(hasPageSlug(pageSlugs, "docs/missing.md")).toBe(false);
        expect(hasPageSlug(pageSlugs, "docs/missing.mdx")).toBe(false);
        expect(hasPageSlug(pageSlugs, "docs/missing/llms.txt")).toBe(false);
    });

    it("does not treat special doc pages as valid bases for .md or /llms.txt", () => {
        expect(hasPageSlug(pageSlugs, "docs/llms.txt.md")).toBe(false);
        expect(hasPageSlug(pageSlugs, "docs/openapi.json.md")).toBe(false);
        expect(hasPageSlug(pageSlugs, "docs/openapi.json/llms.txt")).toBe(false);
    });
});

describe("checkIfPathnameExists with .md twins and scoped llms.txt", () => {
    const workspaceAbsoluteFilePath = AbsoluteFilePath.of("/tmp/fern-plants-validator-test");
    const sourceFile = AbsoluteFilePath.of("/tmp/fern-plants-validator-test/pages/intro.mdx");
    const pageSlugs = new Set([
        "docs/intro",
        "docs/quickstart",
        "docs/api-reference",
        "docs/v2/guide",
        "docs/llms.txt"
    ]);
    const absoluteFilePathsToSlugs = new Map<AbsoluteFilePath, string[]>([
        [sourceFile, ["docs/intro", "docs/v2/intro"]]
    ]);
    const baseUrl = { domain: "docs.example.com", basePath: "/docs" };

    it("accepts basePath-prefixed .md and .mdx page twin URLs", async () => {
        await expect(
            checkIfPathnameExists({
                pathname: "/docs/quickstart.md",
                markdown: true,
                absoluteFilepath: sourceFile,
                workspaceAbsoluteFilePath,
                pageSlugs,
                absoluteFilePathsToSlugs,
                baseUrl
            })
        ).resolves.toBe(true);

        await expect(
            checkIfPathnameExists({
                pathname: "/docs/quickstart.mdx",
                markdown: true,
                absoluteFilepath: sourceFile,
                workspaceAbsoluteFilePath,
                pageSlugs,
                absoluteFilePathsToSlugs,
                baseUrl
            })
        ).resolves.toBe(true);
    });

    it("accepts site-relative .md page twin URLs without basePath", async () => {
        await expect(
            checkIfPathnameExists({
                pathname: "/quickstart.md",
                markdown: true,
                absoluteFilepath: sourceFile,
                workspaceAbsoluteFilePath,
                pageSlugs,
                absoluteFilePathsToSlugs,
                baseUrl
            })
        ).resolves.toBe(true);
    });

    it("accepts version-context .md page twin URLs", async () => {
        await expect(
            checkIfPathnameExists({
                pathname: "/guide.md",
                markdown: true,
                absoluteFilepath: sourceFile,
                workspaceAbsoluteFilePath,
                pageSlugs,
                absoluteFilePathsToSlugs,
                baseUrl,
                versionSlugs: ["docs/v2"]
            })
        ).resolves.toBe(true);
    });

    it("accepts section-scoped llms.txt URLs", async () => {
        await expect(
            checkIfPathnameExists({
                pathname: "/docs/api-reference/llms.txt",
                markdown: true,
                absoluteFilepath: sourceFile,
                workspaceAbsoluteFilePath,
                pageSlugs,
                absoluteFilePathsToSlugs,
                baseUrl
            })
        ).resolves.toBe(true);
    });

    it("still flags .md links to nonexistent pages as broken", async () => {
        await expect(
            checkIfPathnameExists({
                pathname: "/docs/does-not-exist.md",
                markdown: true,
                absoluteFilepath: sourceFile,
                workspaceAbsoluteFilePath,
                pageSlugs,
                absoluteFilePathsToSlugs,
                baseUrl
            })
        ).resolves.toEqual(["/docs/intro", "/docs/v2/intro"]);
    });
});
