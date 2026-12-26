import { DEFAULT_OPENAPI_BUNDLE_OPTIONS } from "@fern-api/api-workspace-commons";
import { isHttpUrl, isPlainObject } from "@fern-api/core-utils";
import { BaseResolver, bundle, Config, Source } from "@redocly/openapi-core";
import type { Oas3Decorator } from "@redocly/openapi-core/lib/visitors";
import { resolveRelativeServerUrls } from "./resolveRelativeServerUrls.js";
import { type RemoteTextResource, safeFetchRemoteText } from "./safeRemoteUrl.js";

type RemoteLoader = (url: string) => Promise<RemoteTextResource>;

class SafeRemoteOpenAPIResolver extends BaseResolver {
    /** The URL each loaded document was served from, after redirects. */
    public readonly finalUrls = new Map<string, string>();

    constructor(private readonly loadRemote: RemoteLoader) {
        super();
    }

    public override async loadExternalRef(absoluteRef: string): Promise<Source> {
        if (!isHttpUrl(absoluteRef)) {
            return super.loadExternalRef(absoluteRef);
        }
        const resource = await this.loadRemote(absoluteRef);
        this.finalUrls.set(absoluteRef, resource.url ?? absoluteRef);
        return new Source(absoluteRef, resource.body, resource.mimeType);
    }
}

// Redocly inlines external path items but retains their server objects. Record the source while
// the visitor still has it, without adding metadata to the bundled document or changing shared config.
function trackServerSources(sources: WeakMap<Record<string, unknown>, string>): Config {
    const trackSource: Oas3Decorator = () => ({
        Server(server, { location }) {
            if (isPlainObject(server)) {
                sources.set(server, location.source.absoluteRef);
            }
        }
    });
    const { rawConfig } = DEFAULT_OPENAPI_BUNDLE_OPTIONS.config;
    const { styleguide } = rawConfig;
    return new Config({
        ...rawConfig,
        styleguide: {
            ...styleguide,
            plugins: [
                ...(styleguide.plugins ?? []),
                { id: "fern-server-sources", decorators: { oas3: { trackSource } } }
            ],
            decorators: { ...styleguide.decorators, trackSource: "on" }
        }
    });
}

/**
 * Bundles a remote OpenAPI document and all relative references into one in-memory document. Relative
 * `servers` URLs are resolved against the URL the document was served from (after redirects), because the
 * bundle no longer knows where it came from. Pass `resolveRelativeServers: false` when overrides or overlays
 * are applied later, since they may select or replace `servers` by the URL as written.
 */
export async function bundleRemoteOpenAPI(
    url: string,
    loadRemote: RemoteLoader = safeFetchRemoteText,
    { resolveRelativeServers = true }: { resolveRelativeServers?: boolean } = {}
): Promise<unknown> {
    const resolver = new SafeRemoteOpenAPIResolver(loadRemote);
    const sources = new WeakMap<Record<string, unknown>, string>();
    const result = await bundle({
        ...DEFAULT_OPENAPI_BUNDLE_OPTIONS,
        config: resolveRelativeServers ? trackServerSources(sources) : DEFAULT_OPENAPI_BUNDLE_OPTIONS.config,
        ref: url,
        externalRefResolver: resolver
    });
    const errors = result.problems.filter((problem) => problem.severity === "error");
    if (errors.length > 0) {
        throw new Error(errors.map((problem) => problem.message).join("; "));
    }
    if (!resolveRelativeServers) {
        return result.bundle.parsed;
    }
    return resolveRelativeServerUrls(result.bundle.parsed, (server) => {
        const source = sources.get(server) ?? url;
        return resolver.finalUrls.get(source) ?? source;
    });
}
