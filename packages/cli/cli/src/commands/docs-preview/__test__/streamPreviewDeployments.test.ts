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
function fakeFdr(all: ReturnType<typeof previews>) {
    return vi.fn(async ({ page, limit }: { page: number; limit?: number }): Promise<DocsUrlsPage> => {
        const size = Math.min(limit ?? 1000, 1000);
        const start = size * (page - 1);
        return { urls: all.slice(start, start + size) };
    });
}

async function collect(options: { fetchPage: FetchDocsUrlsPage; limit?: number; page?: number }) {
    const stream = streamPreviewDeployments(options);
    const urls: string[] = [];
    for (;;) {
        const next = await stream.next();
        if (next.done) {
            return { urls, more: next.value };
        }
        urls.push(next.value.url);
    }
}

describe("streamPreviewDeployments", () => {
    it("lists every preview, letting FDR pick the page size, until a page comes back empty", async () => {
        const all = previews(2500);
        const fetchPage = fakeFdr(all);

        const result = await collect({ fetchPage });

        expect(result).toEqual({ urls: all.map((p) => p.domain), more: false });
        expect(fetchPage.mock.calls.map(([request]) => request)).toEqual([
            { page: 1, limit: undefined },
            { page: 2, limit: undefined },
            { page: 3, limit: undefined },
            { page: 4, limit: undefined }
        ]);
    });

    it("lists every preview when the last page is exactly full", async () => {
        const fetchPage = fakeFdr(previews(2000));

        const result = await collect({ fetchPage });

        expect(result.urls).toHaveLength(2000);
        expect(result.more).toBe(false);
    });

    it("--limit returns only the N most recent, paging past FDR's page cap when needed", async () => {
        const all = previews(3000);
        const fetchPage = fakeFdr(all);

        const result = await collect({ fetchPage, limit: 1500 });

        expect(result.urls).toEqual(all.slice(0, 1500).map((p) => p.domain));
        expect(result.more).toBe(true);
        expect(fetchPage).toHaveBeenCalledTimes(2);
    });

    it("--limit below the page cap makes a single request of that size", async () => {
        const fetchPage = fakeFdr(previews(300));

        const result = await collect({ fetchPage, limit: 25 });

        expect(result.urls).toHaveLength(25);
        expect(fetchPage.mock.calls.map(([request]) => request)).toEqual([{ page: 1, limit: 25 }]);
    });

    it("--limit larger than the number of previews returns them all", async () => {
        const fetchPage = fakeFdr(previews(30));

        const result = await collect({ fetchPage, limit: 50 });

        expect(result).toEqual({ urls: expect.any(Array), more: false });
        expect(result.urls).toHaveLength(30);
    });

    it("--page with --limit returns that page, and an empty page has no next page", async () => {
        const all = previews(25);
        const fetchPage = fakeFdr(all);

        const second = await collect({ fetchPage, page: 2, limit: 10 });
        const third = await collect({ fetchPage, page: 3, limit: 10 });
        const fourth = await collect({ fetchPage, page: 4, limit: 10 });

        expect(second.urls).toEqual(all.slice(10, 20).map((p) => p.domain));
        expect(second.more).toBe(true);
        expect(third.urls).toHaveLength(5);
        expect(fourth).toEqual({ urls: [], more: false });
        expect(fetchPage.mock.calls.map(([request]) => request)).toEqual([
            { page: 2, limit: 10 },
            { page: 3, limit: 10 },
            { page: 4, limit: 10 }
        ]);
    });

    it("--page without --limit lets FDR pick the page size", async () => {
        const fetchPage = fakeFdr(previews(1500));

        const result = await collect({ fetchPage, page: 1 });

        expect(result.urls).toHaveLength(1000);
        expect(fetchPage.mock.calls.map(([request]) => request)).toEqual([{ page: 1, limit: undefined }]);
    });

    it("yields each page before fetching the next", async () => {
        const fetchPage = fakeFdr(previews(1500));
        const stream = streamPreviewDeployments({ fetchPage });

        await stream.next();

        expect(fetchPage).toHaveBeenCalledTimes(1);
    });

    it("drops a preview repeated across pages (a publish mid-listing shifts later pages)", async () => {
        const first = previews(1000);
        const second = [...first.slice(-1), ...previews(5, 1000)];
        const fetchPage = vi.fn(async ({ page }: { page: number }) => ({
            urls: page === 1 ? first : page === 2 ? second : []
        }));

        const result = await collect({ fetchPage });

        expect(result.urls).toHaveLength(1005);
        expect(new Set(result.urls).size).toBe(1005);
    });

    it("stops when a page adds no new previews", async () => {
        const page = previews(10);
        const fetchPage = vi.fn(async () => ({ urls: page }));

        const result = await collect({ fetchPage });

        expect(result).toEqual({ urls: page.map((p) => p.domain), more: false });
        expect(fetchPage).toHaveBeenCalledTimes(2);
    });

    it("returns no previews when there are none", async () => {
        const fetchPage = fakeFdr([]);

        const result = await collect({ fetchPage });

        expect(result).toEqual({ urls: [], more: false });
        expect(fetchPage).toHaveBeenCalledTimes(1);
    });
});
