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

export type FetchDocsUrlsPage = (request: { page: number; limit: number }) => Promise<DocsUrlsPage>;

/** FDR caps every `listAllDocsUrls` page at this many rows. */
export const MAX_PAGE_SIZE = 1000;
export const DEFAULT_PAGE_SIZE = 100;
const MAX_PAGES = 1000;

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

function pageHasMore(response: DocsUrlsPage, pageSize: number): boolean {
    return response.hasMore ?? response.urls.length >= pageSize;
}

/**
 * Lists preview deployments, newest first.
 *
 * - With `page`: returns that single page of `limit` (default 100) previews.
 * - Without `page`: pages through FDR and returns every preview, or only the
 *   `limit` most recent when `limit` is set.
 *
 * `hasMore` says whether previews exist past the ones returned. A preview
 * published mid-listing shifts later pages, so URLs are de-duplicated.
 */
export async function fetchPreviewDeployments({
    fetchPage,
    limit,
    page
}: {
    fetchPage: FetchDocsUrlsPage;
    limit?: number;
    page?: number;
}): Promise<{ deployments: PreviewDeployment[]; hasMore: boolean }> {
    if (page != null) {
        const pageSize = limit ?? DEFAULT_PAGE_SIZE;
        const response = await fetchPage({ page, limit: pageSize });
        return { deployments: toPreviewDeployments(response.urls), hasMore: pageHasMore(response, pageSize) };
    }

    const target = limit ?? Number.POSITIVE_INFINITY;
    const pageSize = Math.min(target, MAX_PAGE_SIZE);
    const deployments: PreviewDeployment[] = [];
    const seen = new Set<string>();
    for (let currentPage = 1; currentPage <= MAX_PAGES; currentPage++) {
        const response = await fetchPage({ page: currentPage, limit: pageSize });
        for (const deployment of toPreviewDeployments(response.urls)) {
            if (!seen.has(deployment.url)) {
                seen.add(deployment.url);
                deployments.push(deployment);
            }
        }
        const more = response.urls.length > 0 && pageHasMore(response, pageSize);
        if (deployments.length >= target) {
            return { deployments: deployments.slice(0, target), hasMore: more || deployments.length > target };
        }
        if (!more) {
            return { deployments, hasMore: false };
        }
    }
    return { deployments, hasMore: true };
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

        let result;
        try {
            result = await fetchPreviewDeployments({
                fetchPage: ({ page, limit }) => fdr.docs.v2.read.listAllDocsUrls({ page, limit, preview: true }),
                limit,
                page
            });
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

        const { deployments, hasMore } = result;

        if (deployments.length === 0) {
            context.logger.info("No preview deployments found.");
            return;
        }

        context.logger.info(chalk.bold(`\nFound ${deployments.length} preview deployment(s):\n`));

        for (const deployment of deployments) {
            const updatedDate = new Date(deployment.updatedAt).toLocaleString();
            context.logger.info(`  ${chalk.cyan(deployment.url)}`);
            context.logger.info(`    Organization: ${deployment.organizationId}`);
            context.logger.info(`    Updated: ${updatedDate}\n`);
        }

        if (hasMore) {
            context.logger.info(
                page != null
                    ? `More preview deployments are available. Run with --page ${page + 1} to see the next page.`
                    : "More preview deployments are available. Run without --limit to list all of them."
            );
        }
    });
}
