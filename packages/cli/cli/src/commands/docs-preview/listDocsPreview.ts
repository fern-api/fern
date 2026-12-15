import { FernToken } from "@fern-api/auth";
import { createFdrService } from "@fern-api/core";
import { askToLogin } from "@fern-api/login";
import { CliError } from "@fern-api/task-context";
import chalk from "chalk";
import { CliContext } from "../../cli-context/CliContext.js";

interface PreviewDeployment {
    url: string;
    organizationId: string;
    updatedAt: string;
}

/** A single docs-url entry as returned by FDR's `listAllDocsUrls`. */
type DocsUrlItem = Awaited<
    ReturnType<ReturnType<typeof createFdrService>["docs"]["v2"]["read"]["listAllDocsUrls"]>
>["urls"][number];

/** One page of FDR's `listAllDocsUrls`. */
export interface DocsUrlsPage {
    urls: readonly DocsUrlItem[];
    totalCount?: number;
    pageSize?: number;
}

export interface StreamPreviewSummary {
    hasMore: boolean;
    totalCount?: number;
    remaining?: number;
    rangeStart?: number;
    rangeEnd?: number;
    pageSize?: number;
}

export type FetchDocsUrlsPage = (request: { page: number; limit?: number }) => Promise<DocsUrlsPage>;

/**
 * Maps FDR docs-url items to preview deployments. Preview deployments are
 * filtered entirely server-side (preview: true -> the isPreview column in FDR),
 * so there is intentionally NO client-side URL filtering: the domain suffix is
 * shared with production sites and so can't distinguish previews, and any
 * URL-shape filter here would risk silently hiding valid previews the server
 * returned (as a prior hex-only pattern did to named --id previews).
 */
export function toPreviewDeployments(urls: readonly DocsUrlItem[]): PreviewDeployment[] {
    return urls.map((item) => ({
        url: item.basePath != null ? `${item.domain}${item.basePath}` : item.domain,
        organizationId: item.organizationId,
        updatedAt: item.updatedAt
    }));
}

/**
 * Yields preview deployments newest first, as each FDR page arrives. FDR picks
 * the page size unless `limit` is set. Returns a summary with whether more
 * previews may exist past the ones yielded, plus `totalCount` and `remaining`
 * when FDR reports `totalCount`.
 *
 * - With `page`: yields that single page.
 * - Without `page`: pages through FDR until a page adds no new previews (an
 *   empty page ends the listing), yielding every preview, or only the `limit`
 *   most recent when `limit` is set. A preview published mid-listing shifts later pages, so
 *   URLs are de-duplicated.
 */
export async function* streamPreviewDeployments({
    fetchPage,
    limit,
    page
}: {
    fetchPage: FetchDocsUrlsPage;
    limit?: number;
    page?: number;
}): AsyncGenerator<PreviewDeployment, StreamPreviewSummary> {
    if (page != null) {
        const { urls, totalCount, pageSize } = await fetchPage({ page, limit });
        yield* toPreviewDeployments(urls);

        const pageSizeField = pageSize != null ? { pageSize } : {};

        if (urls.length === 0) {
            return {
                hasMore: false,
                totalCount,
                remaining: totalCount != null ? 0 : undefined,
                ...pageSizeField
            };
        }

        const effectivePageSize = pageSize ?? (limit != null && urls.length === limit ? limit : undefined);
        const rangeStart = page === 1 ? 1 : effectivePageSize != null ? (page - 1) * effectivePageSize + 1 : undefined;
        const rangeEnd = rangeStart != null ? rangeStart + urls.length - 1 : undefined;

        if (totalCount == null) {
            return {
                hasMore: true,
                totalCount: undefined,
                remaining: undefined,
                rangeStart,
                rangeEnd,
                ...pageSizeField
            };
        }

        if (rangeEnd != null) {
            const remaining = Math.max(totalCount - rangeEnd, 0);
            return { hasMore: remaining > 0, totalCount, remaining, rangeStart, rangeEnd, ...pageSizeField };
        }

        if (page * urls.length >= totalCount) {
            return { hasMore: false, totalCount, remaining: 0, rangeStart, rangeEnd, ...pageSizeField };
        }

        return { hasMore: true, totalCount, remaining: undefined, rangeStart, rangeEnd, ...pageSizeField };
    }

    const seen = new Set<string>();
    let totalCount: number | undefined;
    const finishUnpaged = (hasMore: boolean, remaining: number | undefined): StreamPreviewSummary => ({
        hasMore,
        totalCount,
        remaining,
        ...(seen.size > 0 ? { rangeStart: 1, rangeEnd: seen.size } : {})
    });
    for (let currentPage = 1; ; currentPage++) {
        const response = await fetchPage({ page: currentPage, limit });
        if (response.totalCount != null) {
            totalCount = response.totalCount;
        }
        let added = 0;
        for (const deployment of toPreviewDeployments(response.urls)) {
            if (seen.has(deployment.url)) {
                continue;
            }
            if (limit != null && seen.size >= limit) {
                const remaining = totalCount != null ? Math.max(totalCount - seen.size, 0) : undefined;
                return finishUnpaged(remaining != null ? remaining > 0 : true, remaining);
            }
            seen.add(deployment.url);
            added++;
            yield deployment;
        }
        if (limit != null && seen.size >= limit) {
            const remaining = totalCount != null ? Math.max(totalCount - seen.size, 0) : undefined;
            return finishUnpaged(remaining != null ? remaining > 0 : true, remaining);
        }
        if (added === 0) {
            return finishUnpaged(false, totalCount != null ? 0 : undefined);
        }
    }
}

export const DEFAULT_PREVIEW_LIST_LIMIT = 100;

export function parsePreviewListLimit(
    raw: string | undefined
): { ok: true; value: number | undefined } | { ok: false; error: string } {
    if (raw == null) {
        return { ok: true, value: DEFAULT_PREVIEW_LIST_LIMIT };
    }
    const trimmed = raw.trim();
    if (trimmed.toLowerCase() === "none") {
        return { ok: true, value: undefined };
    }
    if (!/^\d+$/.test(trimmed)) {
        return { ok: false, error: '--limit must be a positive integer or "none".' };
    }
    const parsed = Number(trimmed);
    if (!Number.isSafeInteger(parsed) || parsed < 1) {
        return { ok: false, error: '--limit must be a positive integer or "none".' };
    }
    return { ok: true, value: parsed };
}

export function formatPreviewListSummary({
    count,
    limit,
    page,
    summary
}: {
    count: number;
    limit?: number;
    page?: number;
    summary: StreamPreviewSummary;
}): string {
    if (count === 0) {
        return page != null && summary.totalCount != null && summary.totalCount > 0
            ? `No preview deployments found on page ${page} (${summary.totalCount} total).`
            : "No preview deployments found.";
    }

    if (limit == null && page == null) {
        return `Showing all ${count} preview deployment(s).`;
    }

    const range =
        summary.rangeStart != null && summary.rangeEnd != null
            ? summary.rangeStart === summary.rangeEnd
                ? `${summary.rangeStart}`
                : `${summary.rangeStart}-${summary.rangeEnd}`
            : undefined;

    if (summary.totalCount != null && (page != null || count < summary.totalCount)) {
        return `Showing ${range ?? count} of ${summary.totalCount} preview deployment(s).`;
    }
    if (page != null && range != null) {
        return `Showing ${range} preview deployment(s).`;
    }
    return `Found ${count} preview deployment(s).`;
}

export async function listDocsPreview({
    cliContext,
    limit,
    page
}: {
    cliContext: CliContext;
    limit?: number;
    page?: number;
}): Promise<void> {
    const token: FernToken | null = await cliContext.runTask(async (context) => {
        return askToLogin(context);
    });

    if (token == null) {
        cliContext.failAndThrow("Failed to authenticate. Please run 'fern login' first.", undefined, {
            code: CliError.Code.AuthError
        });
        return;
    }

    await cliContext.runTask(async (context) => {
        context.logger.info("Fetching preview deployments...");

        const fdr = createFdrService({ token: token.value });

        const previews = streamPreviewDeployments({
            fetchPage: (request) => fdr.docs.v2.read.listAllDocsUrls({ ...request, preview: true }),
            limit,
            page
        });

        let count = 0;
        let summary: StreamPreviewSummary = { hasMore: false };
        try {
            for (;;) {
                const next = await previews.next();
                if (next.done) {
                    summary = next.value;
                    break;
                }
                const deployment = next.value;
                if (count === 0) {
                    context.logger.info(chalk.bold("\nPreview deployments:\n"));
                }
                count++;
                context.logger.info(`  ${chalk.cyan(deployment.url)}`);
                context.logger.info(`    Organization: ${deployment.organizationId}`);
                context.logger.info(`    Updated: ${new Date(deployment.updatedAt).toLocaleString()}\n`);
            }
        } catch (error) {
            const errorObj = error as Record<string, unknown>;
            const errorType = errorObj?.error as string | undefined;
            switch (errorType) {
                case "UnauthorizedError":
                    return context.failAndThrow(
                        "Unauthorized to list preview deployments. Please run 'fern login' to refresh your credentials, or set the FERN_TOKEN environment variable.",
                        undefined,
                        { code: CliError.Code.NetworkError }
                    );
                default: {
                    context.logger.debug(`Error fetching preview deployments: ${JSON.stringify(error)}`);
                    return context.failAndThrow(
                        "Failed to fetch preview deployments. Please ensure you are logged in with 'fern login' or have FERN_TOKEN set, then try again.",
                        error,
                        { code: CliError.Code.NetworkError }
                    );
                }
            }
        }

        const cappedPageSize =
            page != null && limit != null && summary.pageSize != null && limit > summary.pageSize
                ? summary.pageSize
                : undefined;
        if (cappedPageSize != null) {
            context.logger.warn(`--limit with --page is capped at ${cappedPageSize}.`);
        }

        const summaryLine = formatPreviewListSummary({ count, limit, page, summary });
        if (count === 0) {
            context.logger.info(summaryLine);
            return;
        }
        context.logger.info(chalk.bold(summaryLine));

        if (summary.hasMore) {
            const nextLimit = cappedPageSize ?? limit;
            context.logger.info(
                page != null
                    ? `To see the next page, run with --page ${page + 1}${nextLimit != null && nextLimit !== DEFAULT_PREVIEW_LIST_LIMIT ? ` --limit ${nextLimit}` : ""}.`
                    : "Run with --limit none to list all preview deployments."
            );
        }
    });
}
