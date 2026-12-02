import { IntermediateRepresentation } from "@fern-api/ir-sdk";

/** How many operations an API contributes to a docs site: its endpoints, webhooks and WebSocket channels. */
export function countApiOperations(
    ir: Pick<IntermediateRepresentation, "services" | "webhookGroups" | "websocketChannels">
): number {
    let count = 0;
    for (const service of Object.values(ir.services)) {
        count += service.endpoints.length;
    }
    for (const group of Object.values(ir.webhookGroups)) {
        count += group.length;
    }
    count += Object.keys(ir.websocketChannels ?? {}).length;
    return count;
}

/**
 * Why a docs site with nothing in it is not published: a site with no pages and no API operations
 * would serve only its 404 page.
 */
export function emptyDocsSiteMessage({ apiWorkspaceCount }: { apiWorkspaceCount: number }): string {
    const lead = "There is nothing to publish: the docs site has no pages";
    if (apiWorkspaceCount === 0) {
        return `${lead} and no API. Add pages to docs.yml's navigation, or an \`api\` section that points at an API definition.`;
    }
    const apis =
        apiWorkspaceCount === 1
            ? "its API definition has no endpoints, webhooks or channels"
            : "none of its API definitions has any endpoints, webhooks or channels";
    return `${lead}, and ${apis} Fern can document. Check that the spec lists operations under \`paths\` (or channels), that \`x-fern-ignore\`/audiences do not hide all of them, and that the spec parses without errors.`;
}
