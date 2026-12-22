import { FernNavigation } from "@fern-api/fdr-sdk";

/**
 * How many pages the resolved navigation renders: markdown pages, endpoints, webhooks, WebSocket channels,
 * GraphQL operations and types, the type pages an `api` section with `types: true` adds, and changelog
 * entries. Zero means the site would serve only its 404 page.
 */
export function countNavigationPages(root: FernNavigation.V1.RootNode | undefined): number {
    if (root == null) {
        return 0;
    }
    let count = 0;
    FernNavigation.V1.traverseDF(root, (node) => {
        if (FernNavigation.V1.isPage(node)) {
            count += 1;
        }
    });
    return count;
}

/**
 * Why a docs site with nothing in it is not published: a site whose navigation renders no page
 * would serve only its 404 page.
 */
export function emptyDocsSiteMessage({ apiWorkspaceCount }: { apiWorkspaceCount: number }): string {
    const lead = "There is nothing to publish: the docs site has no pages";
    if (apiWorkspaceCount === 0) {
        return `${lead} and no API. Add pages to docs.yml's navigation, or an \`api\` section that points at an API definition.`;
    }
    const apis =
        apiWorkspaceCount === 1
            ? "its API definition has no endpoints, webhooks, channels or types"
            : "none of its API definitions has any endpoints, webhooks, channels or types";
    return `${lead}, and ${apis} Fern can document. Check that the spec lists operations under \`paths\` (or channels), that \`x-fern-ignore\`/audiences do not hide all of them, and that the spec parses without errors.`;
}
