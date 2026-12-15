import { FernNavigation } from "@fern-api/fdr-sdk";
import { describe, expect, it } from "vitest";

import { countNavigationPages, emptyDocsSiteMessage } from "../countNavigationPages.js";

function root(children: unknown[]): FernNavigation.V1.RootNode {
    return {
        type: "root",
        child: { type: "unversioned", child: { type: "sidebarRoot", children } }
    } as unknown as FernNavigation.V1.RootNode;
}

describe("countNavigationPages", () => {
    it("counts markdown pages, API leaves and type pages anywhere in the tree", () => {
        const tree = root([
            { type: "section", children: [{ type: "page" }, { type: "page" }] },
            {
                type: "apiReference",
                children: [
                    { type: "endpoint" },
                    { type: "apiPackage", children: [{ type: "apiType" }, { type: "webhook" }] }
                ]
            }
        ]);
        expect(countNavigationPages(tree)).toBe(5);
    });

    it("is zero for an API section with no operations, and for no navigation at all", () => {
        expect(countNavigationPages(root([{ type: "apiReference", children: [] }]))).toBe(0);
        expect(countNavigationPages(root([{ type: "section", children: [] }]))).toBe(0);
        expect(countNavigationPages(undefined)).toBe(0);
    });
});

describe("emptyDocsSiteMessage", () => {
    it("blames the spec when there is an API, and the navigation when there is none", () => {
        expect(emptyDocsSiteMessage({ apiWorkspaceCount: 1 })).toContain("its API definition has no endpoints");
        expect(emptyDocsSiteMessage({ apiWorkspaceCount: 2 })).toContain("none of its API definitions has any");
        expect(emptyDocsSiteMessage({ apiWorkspaceCount: 0 })).toContain("no pages and no API");
    });
});
