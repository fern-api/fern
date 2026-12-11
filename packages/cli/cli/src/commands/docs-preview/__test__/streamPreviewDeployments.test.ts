import { describe, expect, it, vi } from "vitest";

import {
    DEFAULT_PREVIEW_LIST_LIMIT,
    type DocsUrlsPage,
    type FetchDocsUrlsPage,
    formatPreviewListSummary,
    parsePreviewListLimit,
    streamPreviewDeployments
} from "../listDocsPreview.js";

function previews(count: number, offset = 0) {
    return Array.from({ length: count }, (_, i) => ({
        domain: `acme-preview-${offset + i}.docs.buildwithfern.com`,
        organizationId: "acme",
        updatedAt: "2026-07-17T00:00:00.000Z"
    }));
}

/** Serves `all` (newest first) the way FDR does: `limit` defaults to and is capped at 1000, offset `limit * (page - 1)`. */
function fakeFdr(all: ReturnType<typeof previews>, { includeTotalCount = true, includePageSize = true } = {}) {
    return vi.fn(async ({ page, limit }: { page: number; limit?: number }): Promise<DocsUrlsPage> => {
        const size = Math.min(limit ?? 1000, 1000);
        const start = size * (page - 1);
        return {
            urls: all.slice(start, start + size),
            ...(includeTotalCount ? { totalCount: all.length } : {}),
            ...(includeTotalCount && includePageSize ? { pageSize: size } : {})
        };
    });
}

async function collect(options: { fetchPage: FetchDocsUrlsPage; limit?: number; page?: number }) {
    const stream = streamPreviewDeployments(options);
    const urls: string[] = [];
    for (;;) {
        const next = await stream.next();
        if (next.done) {
            return { urls, ...next.value };
        }
        urls.push(next.value.url);
    }
}

describe("streamPreviewDeployments", () => {
    it("lists every preview, letting FDR pick the page size, until a page comes back empty", async () => {
        const all = previews(2500);
        const fetchPage = fakeFdr(all);

        const result = await collect({ fetchPage });

        expect(result).toEqual({
            urls: all.map((p) => p.domain),
            hasMore: false,
            totalCount: 2500,
            remaining: 0,
            rangeStart: 1,
            rangeEnd: 2500
        });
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
        expect(result.hasMore).toBe(false);
        expect(result.remaining).toBe(0);
    });

    it("--limit returns only the N most recent, paging past FDR's page cap when needed, and reports remaining", async () => {
        const all = previews(3000);
        const fetchPage = fakeFdr(all);

        const result = await collect({ fetchPage, limit: 1500 });

        expect(result.urls).toEqual(all.slice(0, 1500).map((p) => p.domain));
        expect(result.hasMore).toBe(true);
        expect(result.totalCount).toBe(3000);
        expect(result.remaining).toBe(1500);
        expect(fetchPage).toHaveBeenCalledTimes(2);
    });

    it("--limit below the page cap makes a single request and reports remaining", async () => {
        const fetchPage = fakeFdr(previews(300));

        const result = await collect({ fetchPage, limit: 25 });

        expect(result.urls).toHaveLength(25);
        expect(result.hasMore).toBe(true);
        expect(result.totalCount).toBe(300);
        expect(result.remaining).toBe(275);
        expect(fetchPage.mock.calls.map(([request]) => request)).toEqual([{ page: 1, limit: 25 }]);
    });

    it("--limit equal to totalCount reports 0 remaining and hasMore false", async () => {
        const fetchPage = fakeFdr(previews(30));

        const result = await collect({ fetchPage, limit: 30 });

        expect(result.urls).toHaveLength(30);
        expect(result.hasMore).toBe(false);
        expect(result.totalCount).toBe(30);
        expect(result.remaining).toBe(0);
    });

    it("--limit larger than the number of previews returns them all", async () => {
        const fetchPage = fakeFdr(previews(30));

        const result = await collect({ fetchPage, limit: 50 });

        expect(result).toEqual({
            urls: expect.any(Array),
            hasMore: false,
            totalCount: 30,
            remaining: 0,
            rangeStart: 1,
            rangeEnd: 30
        });
        expect(result.urls).toHaveLength(30);
    });

    it("--page with --limit computes remaining and clears hasMore on the last page", async () => {
        const all = previews(25);
        const fetchPage = fakeFdr(all);

        const second = await collect({ fetchPage, page: 2, limit: 10 });
        const third = await collect({ fetchPage, page: 3, limit: 10 });
        const fourth = await collect({ fetchPage, page: 4, limit: 10 });

        expect(second.urls).toEqual(all.slice(10, 20).map((p) => p.domain));
        expect(second.hasMore).toBe(true);
        expect(second.totalCount).toBe(25);
        expect(second.remaining).toBe(5);
        expect(second.rangeStart).toBe(11);
        expect(second.rangeEnd).toBe(20);

        expect(third.urls).toHaveLength(5);
        expect(third.hasMore).toBe(false);
        expect(third.totalCount).toBe(25);
        expect(third.remaining).toBe(0);
        expect(third.rangeStart).toBe(21);
        expect(third.rangeEnd).toBe(25);

        expect(fourth).toEqual({ urls: [], hasMore: false, totalCount: 25, remaining: 0, pageSize: 10 });
        expect(fetchPage.mock.calls.map(([request]) => request)).toEqual([
            { page: 2, limit: 10 },
            { page: 3, limit: 10 },
            { page: 4, limit: 10 }
        ]);
    });

    it("--page with --limit clears hasMore on an exact full last page", async () => {
        const fetchPage = fakeFdr(previews(20));

        const second = await collect({ fetchPage, page: 2, limit: 10 });

        expect(second.urls).toHaveLength(10);
        expect(second.hasMore).toBe(false);
        expect(second.totalCount).toBe(20);
        expect(second.remaining).toBe(0);
    });

    it("--page 1 without --limit lets FDR pick the page size and still computes remaining", async () => {
        const fetchPage = fakeFdr(previews(1500));

        const result = await collect({ fetchPage, page: 1 });

        expect(result.urls).toHaveLength(1000);
        expect(result.hasMore).toBe(true);
        expect(result.totalCount).toBe(1500);
        expect(result.remaining).toBe(500);
        expect(fetchPage.mock.calls.map(([request]) => request)).toEqual([{ page: 1, limit: undefined }]);
    });

    it("--page 2 with a capped --limit does not hide the next page", async () => {
        const all = previews(2500);

        const withPageSize = await collect({ fetchPage: fakeFdr(all), page: 2, limit: 2000 });
        expect(withPageSize.urls).toHaveLength(1000);
        expect(withPageSize.hasMore).toBe(true);
        expect(withPageSize.totalCount).toBe(2500);
        expect(withPageSize.remaining).toBe(500);
        expect(withPageSize.pageSize).toBe(1000);
        expect(withPageSize.rangeStart).toBe(1001);
        expect(withPageSize.rangeEnd).toBe(2000);

        const withoutPageSize = await collect({
            fetchPage: fakeFdr(all, { includePageSize: false }),
            page: 2,
            limit: 2000
        });
        expect(withoutPageSize.urls).toHaveLength(1000);
        expect(withoutPageSize.hasMore).toBe(true);
        expect(withoutPageSize.totalCount).toBe(2500);
        expect(withoutPageSize.remaining).toBeUndefined();
    });

    it("falls back gracefully when FDR does not return totalCount", async () => {
        const fetchPage = fakeFdr(previews(30), { includeTotalCount: false });

        const limited = await collect({ fetchPage, limit: 10 });
        const paged = await collect({ fetchPage, page: 2, limit: 10 });

        expect(limited.urls).toHaveLength(10);
        expect(limited.hasMore).toBe(true);
        expect(limited.totalCount).toBeUndefined();
        expect(limited.remaining).toBeUndefined();

        expect(paged.urls).toHaveLength(10);
        expect(paged.hasMore).toBe(true);
        expect(paged.totalCount).toBeUndefined();
        expect(paged.remaining).toBeUndefined();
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

        expect(result).toEqual({
            urls: page.map((p) => p.domain),
            hasMore: false,
            totalCount: undefined,
            remaining: undefined,
            rangeStart: 1,
            rangeEnd: 10
        });
        expect(fetchPage).toHaveBeenCalledTimes(2);
    });

    it("returns no previews when there are none", async () => {
        const fetchPage = fakeFdr([]);

        const result = await collect({ fetchPage });

        expect(result).toEqual({ urls: [], hasMore: false, totalCount: 0, remaining: 0 });
        expect(fetchPage).toHaveBeenCalledTimes(1);
    });
});

describe("parsePreviewListLimit", () => {
    it("defaults to 100 when omitted", () => {
        expect(parsePreviewListLimit(undefined)).toEqual({ ok: true, value: DEFAULT_PREVIEW_LIST_LIMIT });
    });

    it('accepts "none" (case-insensitive) for unlimited', () => {
        expect(parsePreviewListLimit("none")).toEqual({ ok: true, value: undefined });
        expect(parsePreviewListLimit("NONE")).toEqual({ ok: true, value: undefined });
        expect(parsePreviewListLimit(" None ")).toEqual({ ok: true, value: undefined });
    });

    it("accepts positive integers", () => {
        expect(parsePreviewListLimit("1")).toEqual({ ok: true, value: 1 });
        expect(parsePreviewListLimit("2500")).toEqual({ ok: true, value: 2500 });
    });

    it("rejects zero, negative, fractional, empty, and non-numeric values", () => {
        for (const bad of ["0", "-1", "2.5", "abc", "", "10abc"]) {
            expect(parsePreviewListLimit(bad)).toEqual({
                ok: false,
                error: '--limit must be a positive integer or "none".'
            });
        }
    });
});

describe("formatPreviewListSummary", () => {
    it("shows the 1-based range and total for --page", () => {
        expect(
            formatPreviewListSummary({
                count: 100,
                page: 3,
                summary: { hasMore: true, totalCount: 2345, remaining: 2045, rangeStart: 201, rangeEnd: 300 }
            })
        ).toBe("Showing 201-300 of 2345 preview deployment(s).");
    });

    it("handles a single-item range", () => {
        expect(
            formatPreviewListSummary({
                count: 1,
                page: 2,
                summary: { hasMore: false, totalCount: 101, remaining: 0, rangeStart: 101, rangeEnd: 101 }
            })
        ).toBe("Showing 101 of 101 preview deployment(s).");
    });

    it("shows 1-based range for limited unpaged output and Showing all N for --limit none", () => {
        expect(
            formatPreviewListSummary({
                count: 100,
                limit: 100,
                summary: { hasMore: true, totalCount: 2345, remaining: 2245, rangeStart: 1, rangeEnd: 100 }
            })
        ).toBe("Showing 1-100 of 2345 preview deployment(s).");

        expect(
            formatPreviewListSummary({
                count: 2345,
                limit: undefined,
                summary: { hasMore: false, totalCount: 2345, remaining: 0, rangeStart: 1, rangeEnd: 2345 }
            })
        ).toBe("Showing all 2345 preview deployment(s).");
    });

    it("shows range even when totalCount is absent", () => {
        expect(
            formatPreviewListSummary({
                count: 100,
                page: 3,
                summary: { hasMore: true, rangeStart: 201, rangeEnd: 300 }
            })
        ).toBe("Showing 201-300 preview deployment(s).");
    });
});
