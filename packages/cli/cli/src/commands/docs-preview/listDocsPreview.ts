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

/** One page of FDR's `listAllDocsUrls`. Older FDR servers don't send `hasMore`. */
export interface DocsUrlsPage {
    urls: readonly DocsUrlItem[];
    hasMore?: boolean;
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
 * Yields preview deployments newest first, as each FDR page arrives, and
 * returns whether more previews exist past the ones yielded. FDR picks the
 * page size unless `limit` is set.
 *
 * - With `page`: yields that single page.
 * - Without `page`: pages through FDR, yielding every preview, or only the
 *   `limit` most recent when `limit` is set. Stops when FDR says there is
 *   nothing more, or when a page adds no new previews (an empty page from an
 *   older FDR without `hasMore`). A preview published mid-listing shifts later
 *   pages, so URLs are de-duplicated.
 */
export async function* streamPreviewDeployments({
    fetchPage,
    limit,
    page
}: {
    fetchPage: FetchDocsUrlsPage;
    limit?: number;
    page?: number;
}): AsyncGenerator<PreviewDeployment, boolean> {
    if (page != null) {
        const response = await fetchPage({ page, limit });
        yield* toPreviewDeployments(response.urls);
        return response.hasMore ?? (limit != null && response.urls.length >= limit);
    }

    const seen = new Set<string>();
    for (let currentPage = 1; ; currentPage++) {
        const response = await fetchPage({ page: currentPage, limit });
        let added = 0;
        for (const deployment of toPreviewDeployments(response.urls)) {
            if (seen.has(deployment.url)) {
                continue;
            }
            if (limit != null && seen.size >= limit) {
                return true;
            }
            seen.add(deployment.url);
            added++;
            yield deployment;
        }
        if (response.hasMore === false || added === 0) {
            return false;
        }
        if (limit != null && seen.size >= limit) {
            return response.hasMore ?? false;
        }
    }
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
        let hasMore = false;
        try {
            for (;;) {
                const next = await previews.next();
                if (next.done) {
                    hasMore = next.value;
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

        if (count === 0) {
            context.logger.info("No preview deployments found.");
            return;
        }

        context.logger.info(chalk.bold(`Found ${count} preview deployment(s).`));

        if (hasMore) {
            context.logger.info(
                page != null
                    ? `More preview deployments are available. Run with --page ${page + 1}${limit != null ? ` --limit ${limit}` : ""} to see the next page.`
                    : "More preview deployments are available. Run without --limit to list all of them."
            );
        }
    });
}
