import { describe, expect, it, vi } from "vitest";

import { type DocsUrlsPage, type FetchDocsUrlsPage, streamPreviewDeployments } from "../listDocsPreview.js";

function previews(count: number, offset = 0) {
    return Array.from({ length: count }, (_, i) => ({
        domain: `acme-preview-${offset + i}.docs.buildwithfern.com`,
        organizationId: "acme",
        updatedAt: "2026-07-17T00:00:00.000Z"
    }));
}

/** Serves `all` (newest first) the way FDR does: `limit` defaults to and is capped at 1000, offset `limit * (page - 1)`. */
function fakeFdr(all: ReturnType<typeof previews>, { sendHasMore }: { sendHasMore: boolean }) {
    return vi.fn(async ({ page, limit }: { page: number; limit?: number }): Promise<DocsUrlsPage> => {
        const size = Math.min(limit ?? 1000, 1000);
        const start = size * (page - 1);
        const urls = all.slice(start, start + size);
        return sendHasMore ? { urls, hasMore: start + size < all.length } : { urls };
    });
}

async function collect(options: { fetchPage: FetchDocsUrlsPage; limit?: number; page?: number }) {
    const stream = streamPreviewDeployments(options);
    const urls: string[] = [];
    for (;;) {
        const next = await stream.next();
        if (next.done) {
            return { urls, hasMore: next.value };
        }
        urls.push(next.value.url);
    }
}

describe("streamPreviewDeployments", () => {
    describe.each([
        { sendHasMore: true, server: "FDR that sends hasMore" },
        { sendHasMore: false, server: "older FDR without hasMore" }
    ])("against $server", ({ sendHasMore }) => {
        it("lists every preview, letting FDR pick the page size, when no flags are set", async () => {
            const all = previews(2500);
            const fetchPage = fakeFdr(all, { sendHasMore });

            const result = await collect({ fetchPage });

            expect(result.urls).toEqual(all.map((p) => p.domain));
            expect(result.hasMore).toBe(false);
            expect(fetchPage.mock.calls[0]?.[0]).toEqual({ page: 1, limit: undefined });
        });

        it("lists every preview when the last page is exactly full", async () => {
            const fetchPage = fakeFdr(previews(2000), { sendHasMore });

            const result = await collect({ fetchPage });

            expect(result.urls).toHaveLength(2000);
            expect(result.hasMore).toBe(false);
        });

        it("--limit returns only the N most recent, paging past FDR's page cap when needed", async () => {
            const all = previews(3000);
            const fetchPage = fakeFdr(all, { sendHasMore });

            const result = await collect({ fetchPage, limit: 1500 });

            expect(result.urls).toEqual(all.slice(0, 1500).map((p) => p.domain));
            expect(result.hasMore).toBe(true);
            expect(fetchPage).toHaveBeenCalledTimes(2);
        });

        it("--limit below the page cap makes a single request of that size", async () => {
            const fetchPage = fakeFdr(previews(300), { sendHasMore });

            const result = await collect({ fetchPage, limit: 25 });

            expect(result.urls).toHaveLength(25);
            expect(fetchPage.mock.calls.map(([request]) => request)).toEqual([{ page: 1, limit: 25 }]);
        });

        it("--limit larger than the number of previews returns them all", async () => {
            const fetchPage = fakeFdr(previews(30), { sendHasMore });

            const result = await collect({ fetchPage, limit: 50 });

            expect(result.urls).toHaveLength(30);
            expect(result.hasMore).toBe(false);
        });

        it("--page with --limit returns that page and reports whether more exist", async () => {
            const all = previews(25);
            const fetchPage = fakeFdr(all, { sendHasMore });

            const second = await collect({ fetchPage, page: 2, limit: 10 });
            const third = await collect({ fetchPage, page: 3, limit: 10 });

            expect(second.urls).toEqual(all.slice(10, 20).map((p) => p.domain));
            expect(second.hasMore).toBe(true);
            expect(third.urls).toHaveLength(5);
            expect(third.hasMore).toBe(false);
            expect(fetchPage.mock.calls.map(([request]) => request)).toEqual([
                { page: 2, limit: 10 },
                { page: 3, limit: 10 }
            ]);
        });
    });

    it("--page without --limit lets FDR pick the page size", async () => {
        const all = previews(1500);
        const fetchPage = fakeFdr(all, { sendHasMore: true });

        const result = await collect({ fetchPage, page: 1 });

        expect(result.urls).toHaveLength(1000);
        expect(result.hasMore).toBe(true);
        expect(fetchPage.mock.calls.map(([request]) => request)).toEqual([{ page: 1, limit: undefined }]);
    });

    it("yields each page before fetching the next", async () => {
        const fetchPage = fakeFdr(previews(1500), { sendHasMore: true });
        const stream = streamPreviewDeployments({ fetchPage });

        await stream.next();

        expect(fetchPage).toHaveBeenCalledTimes(1);
    });

    it("drops a preview repeated across pages (a publish mid-listing shifts later pages)", async () => {
        const first = previews(1000);
        const second = [...first.slice(-1), ...previews(5, 1000)];
        const fetchPage = vi.fn(async ({ page }: { page: number }) =>
            page === 1 ? { urls: first, hasMore: true } : { urls: second, hasMore: false }
        );

        const result = await collect({ fetchPage });

        expect(result.urls).toHaveLength(1005);
        expect(new Set(result.urls).size).toBe(1005);
    });

    it("stops when a page adds no new previews, even if FDR claims more", async () => {
        const page = previews(10);
        const fetchPage = vi.fn(async () => ({ urls: page, hasMore: true }));

        const result = await collect({ fetchPage });

        expect(result).toEqual({ urls: page.map((p) => p.domain), hasMore: false });
        expect(fetchPage).toHaveBeenCalledTimes(2);
    });

    it("returns no previews when there are none", async () => {
        const fetchPage = fakeFdr([], { sendHasMore: false });

        const result = await collect({ fetchPage });

        expect(result).toEqual({ urls: [], hasMore: false });
        expect(fetchPage).toHaveBeenCalledTimes(1);
    });
});
