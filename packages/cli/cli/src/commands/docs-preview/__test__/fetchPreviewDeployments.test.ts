import { describe, expect, it, vi } from "vitest";

import { type DocsUrlsPage, fetchPreviewDeployments } from "../listDocsPreview.js";

function previews(count: number, offset = 0) {
    return Array.from({ length: count }, (_, i) => ({
        domain: `acme-preview-${offset + i}.docs.buildwithfern.com`,
        organizationId: "acme",
        updatedAt: "2026-07-17T00:00:00.000Z"
    }));
}

/** Serves `all` (newest first) the way FDR does: `limit` capped at 1000, offset `limit * (page - 1)`. */
function fakeFdr(all: ReturnType<typeof previews>, { sendHasMore }: { sendHasMore: boolean }) {
    return vi.fn(async ({ page, limit }: { page: number; limit: number }): Promise<DocsUrlsPage> => {
        const size = Math.min(limit, 1000);
        const start = size * (page - 1);
        const urls = all.slice(start, start + size);
        return sendHasMore ? { urls, hasMore: start + size < all.length } : { urls };
    });
}

describe("fetchPreviewDeployments", () => {
    describe.each([
        { sendHasMore: true, server: "FDR that sends hasMore" },
        { sendHasMore: false, server: "older FDR without hasMore" }
    ])("against $server", ({ sendHasMore }) => {
        it("lists every preview when neither --limit nor --page is set", async () => {
            const fetchPage = fakeFdr(previews(2500), { sendHasMore });

            const result = await fetchPreviewDeployments({ fetchPage });

            expect(result.deployments).toHaveLength(2500);
            expect(result.hasMore).toBe(false);
            expect(fetchPage.mock.calls.map(([request]) => request)).toEqual([
                { page: 1, limit: 1000 },
                { page: 2, limit: 1000 },
                { page: 3, limit: 1000 }
            ]);
        });

        it("lists every preview when the last page is exactly full", async () => {
            const fetchPage = fakeFdr(previews(2000), { sendHasMore });

            const result = await fetchPreviewDeployments({ fetchPage });

            expect(result.deployments).toHaveLength(2000);
            expect(result.hasMore).toBe(false);
        });

        it("--limit returns only the N most recent, paging past 1000 when needed", async () => {
            const all = previews(3000);
            const fetchPage = fakeFdr(all, { sendHasMore });

            const result = await fetchPreviewDeployments({ fetchPage, limit: 1500 });

            expect(result.deployments.map((d) => d.url)).toEqual(all.slice(0, 1500).map((p) => p.domain));
            expect(result.hasMore).toBe(true);
            expect(fetchPage).toHaveBeenCalledTimes(2);
        });

        it("--limit below 1000 makes a single request of that size", async () => {
            const fetchPage = fakeFdr(previews(300), { sendHasMore });

            const result = await fetchPreviewDeployments({ fetchPage, limit: 25 });

            expect(result.deployments).toHaveLength(25);
            expect(result.hasMore).toBe(true);
            expect(fetchPage.mock.calls.map(([request]) => request)).toEqual([{ page: 1, limit: 25 }]);
        });

        it("--limit larger than the number of previews returns them all", async () => {
            const fetchPage = fakeFdr(previews(30), { sendHasMore });

            const result = await fetchPreviewDeployments({ fetchPage, limit: 50 });

            expect(result.deployments).toHaveLength(30);
            expect(result.hasMore).toBe(false);
        });

        it("--page returns one page (default size 100) and reports whether more exist", async () => {
            const all = previews(250);
            const fetchPage = fakeFdr(all, { sendHasMore });

            const second = await fetchPreviewDeployments({ fetchPage, page: 2 });
            const third = await fetchPreviewDeployments({ fetchPage, page: 3 });

            expect(second.deployments.map((d) => d.url)).toEqual(all.slice(100, 200).map((p) => p.domain));
            expect(second.hasMore).toBe(true);
            expect(third.deployments).toHaveLength(50);
            expect(third.hasMore).toBe(false);
        });

        it("--page with --limit uses --limit as the page size", async () => {
            const all = previews(30);
            const fetchPage = fakeFdr(all, { sendHasMore });

            const result = await fetchPreviewDeployments({ fetchPage, page: 2, limit: 10 });

            expect(result.deployments.map((d) => d.url)).toEqual(all.slice(10, 20).map((p) => p.domain));
            expect(fetchPage.mock.calls.map(([request]) => request)).toEqual([{ page: 2, limit: 10 }]);
        });
    });

    it("drops a preview repeated across pages (a publish mid-listing shifts later pages)", async () => {
        const first = previews(1000);
        const second = [...first.slice(-1), ...previews(5, 1000)];
        const fetchPage = vi.fn(async ({ page }: { page: number }) =>
            page === 1 ? { urls: first, hasMore: true } : { urls: second, hasMore: false }
        );

        const result = await fetchPreviewDeployments({ fetchPage });

        expect(result.deployments).toHaveLength(1005);
        expect(new Set(result.deployments.map((d) => d.url)).size).toBe(1005);
    });

    it("returns no previews when there are none", async () => {
        const fetchPage = fakeFdr([], { sendHasMore: false });

        const result = await fetchPreviewDeployments({ fetchPage });

        expect(result).toEqual({ deployments: [], hasMore: false });
        expect(fetchPage).toHaveBeenCalledTimes(1);
    });
});
