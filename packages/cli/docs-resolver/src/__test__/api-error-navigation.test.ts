import { SourceResolverImpl } from "@fern-api/cli-source-resolver";
import { parseDocsConfiguration } from "@fern-api/configuration-loader";
import { FdrAPI, FernNavigation } from "@fern-api/fdr-sdk";
import { AbsoluteFilePath, resolve } from "@fern-api/fs-utils";
import { generateIntermediateRepresentation } from "@fern-api/ir-generator";
import { createMockTaskContext } from "@fern-api/task-context";
import { loadAPIWorkspace, loadDocsWorkspace } from "@fern-api/workspace-loader";
import { vi } from "vitest";

import { ApiReferenceNodeConverter, type ErrorPageRedirect } from "../ApiReferenceNodeConverter.js";
import { DocsDefinitionResolver } from "../DocsDefinitionResolver.js";
import { NodeIdGenerator } from "../NodeIdGenerator.js";
import { convertIrToApiDefinition } from "../utils/convertIrToApiDefinition.js";

const context = createMockTaskContext();

const apiDefinitionId = "550e8400-e29b-41d4-a716-446655440000";

const FIXTURE = "fixtures/api-error-navigation/fern";

async function convertFixture({
    errorPages = true,
    occupiedSlugs = [],
    configureEndpoints
}: {
    errorPages?: boolean;
    occupiedSlugs?: string[];
    configureEndpoints?: (node: FernNavigation.V1.ApiReferenceNode) => void;
} = {}): Promise<{
    node: FernNavigation.V1.ApiReferenceNode;
    apiDefinition: FdrAPI.api.v1.read.ApiDefinition;
    redirects: ErrorPageRedirect[];
    warnings: string[];
}> {
    const fernDirectory = resolve(AbsoluteFilePath.of(__dirname), FIXTURE);

    const docsWorkspace = await loadDocsWorkspace({ fernDirectory, context });
    if (docsWorkspace == null) {
        throw new Error("Docs workspace is null");
    }

    const parsedDocsConfig = await parseDocsConfiguration({
        rawDocsConfiguration: docsWorkspace.config,
        context,
        absolutePathToFernFolder: docsWorkspace.absoluteFilePath,
        absoluteFilepathToDocsConfig: docsWorkspace.absoluteFilepathToDocsConfig
    });

    if (parsedDocsConfig.navigation.type !== "untabbed") {
        throw new Error("Expected untabbed navigation");
    }
    const apiSection = parsedDocsConfig.navigation.items[0];
    if (apiSection?.type !== "apiSection") {
        throw new Error("Expected apiSection");
    }

    const result = await loadAPIWorkspace({
        absolutePathToWorkspace: fernDirectory,
        context,
        cliVersion: "0.0.0",
        workspaceName: undefined
    });
    if (!result.didSucceed) {
        throw new Error("API workspace failed to load");
    }
    const apiWorkspace = await result.workspace.toFernWorkspace({ context });

    const ir = generateIntermediateRepresentation({
        workspace: apiWorkspace,
        audiences: { type: "all" },
        generationLanguage: undefined,
        keywords: undefined,
        smartCasing: false,
        exampleGeneration: { disabled: false },
        readme: undefined,
        version: undefined,
        packageName: undefined,
        context,
        sourceResolver: new SourceResolverImpl(context, apiWorkspace)
    });

    const apiDefinition = convertIrToApiDefinition({ ir, apiDefinitionId, context });

    const converter = new ApiReferenceNodeConverter(
        { ...apiSection, errorPages },
        apiDefinition,
        FernNavigation.V1.SlugGenerator.init("/base/path"),
        docsWorkspace,
        context,
        new Map(),
        new Map(),
        new Map(),
        NodeIdGenerator.init(),
        new Map(),
        apiWorkspace,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined
    );
    const node = converter.get();
    configureEndpoints?.(node);
    const root = {
        type: "root",
        slug: "base/path",
        child: {
            type: "unversioned",
            child: {
                type: "sidebarRoot",
                children: [node, ...occupiedSlugs.map((slug) => ({ type: "page", slug, title: "Authored page" }))]
            }
        }
    };
    const resolver = Object.create(DocsDefinitionResolver.prototype) as DocsDefinitionResolver;
    const warn = vi.fn<(message: string) => void>();
    Reflect.set(resolver, "taskContext", { logger: { warn } });
    Reflect.set(resolver, "pendingApiRegistrations", [{ apiReferenceNode: node, converter }]);
    Reflect.set(resolver, "errorPageRedirects", []);
    Reflect.get(resolver, "addApiErrorPages").call(resolver, root);
    const redirects = Reflect.get(resolver, "withErrorPageRedirects").call(resolver, [], root) as ErrorPageRedirect[];
    return { node, apiDefinition, redirects, warnings: warn.mock.calls.map(([message]) => message) };
}

function forEachEndpoint(
    node: FernNavigation.V1.ApiReferenceNode,
    configure: (endpoint: FernNavigation.V1.EndpointNode) => void
): void {
    FernNavigation.V1.traverseDF(node, (child) => {
        if (child.type === "endpoint") {
            configure(child);
        }
    });
}

type ApiErrorChild = Extract<FernNavigation.V1.ApiPackageChild, { type: "apiError" }>;

function errorsSection(node: FernNavigation.V1.ApiReferenceNode): FernNavigation.V1.ApiPackageNode | undefined {
    return node.children.find(
        (child): child is FernNavigation.V1.ApiPackageNode => child.type === "apiPackage" && child.title === "Errors"
    );
}

function apiErrorChildren(section: FernNavigation.V1.ApiPackageNode | undefined): ApiErrorChild[] {
    return (section?.children ?? []).filter((child): child is ApiErrorChild => child.type === "apiError");
}

describe("API error navigation (`error-pages: true`)", () => {
    it("emits one hidden page per distinct declared error under <api>/errors/<error-name>", async () => {
        const { node } = await convertFixture();
        const section = errorsSection(node);
        expect(section?.hidden).toBe(true);
        const children = apiErrorChildren(section);
        expect(
            children.map((child) => [child.errorName, child.statusCode, child.slug, child.hidden])
        ).toMatchSnapshot();
        for (const child of children) {
            expect(child.apiDefinitionId).toBe(apiDefinitionId);
        }
    });

    it("leaves wildcard status codes out", async () => {
        const { node } = await convertFixture();
        const children = apiErrorChildren(errorsSection(node));
        expect(children.every((child) => child.statusCode !== 400)).toBe(true);
        expect(new Set(children.map((child) => child.slug)).size).toBe(children.length);
    });

    it("emits nothing when the flag is off", async () => {
        const { node } = await convertFixture({ errorPages: false });
        expect(errorsSection(node)).toBeUndefined();
    });

    it("adds no redirects when the flag is on", async () => {
        const { redirects } = await convertFixture();
        expect(redirects).toEqual([]);
    });

    it("skips a conflicting authored Errors section anywhere in the root", async () => {
        const slug = "base/path/api-reference/errors";
        const { node, warnings } = await convertFixture({ occupiedSlugs: [slug] });
        expect(errorsSection(node)).toBeUndefined();
        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toContain(slug);
    });

    it.each([true, false])("preserves an authored sibling error URL with error-pages: %s", async (errorPages) => {
        const slug = "base/path/api-reference/errors/not-found-error";
        const { node, redirects, warnings } = await convertFixture({ errorPages, occupiedSlugs: [slug] });
        const generated = errorPages
            ? apiErrorChildren(errorsSection(node)).map((child) => `/${child.slug}`)
            : redirects.map(({ source }) => source);
        expect(generated).toEqual([
            "/base/path/api-reference/errors/gone-error",
            "/base/path/api-reference/errors/too-many-requests-error"
        ]);
        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toContain(slug);
    });

    it("does not publish errors from omitted, hidden or more restricted endpoint pages", async () => {
        const { node } = await convertFixture({
            configureEndpoints: (reference) => {
                forEachEndpoint(reference, (endpoint) => {
                    if (endpoint.endpointId.endsWith("getPlant")) {
                        endpoint.viewers = [FernNavigation.RoleId("staff")];
                    } else if (endpoint.endpointId.endsWith("deletePlant")) {
                        endpoint.hidden = true;
                    }
                });
            }
        });
        expect(errorsSection(node)).toBeUndefined();

        const { node: withoutEndpoints } = await convertFixture({
            configureEndpoints: (reference) => {
                reference.children = [];
            }
        });
        expect(errorsSection(withoutEndpoints)).toBeUndefined();
    });

    it.each([
        "viewers",
        "featureFlags"
    ] as const)("redirects to an ungated endpoint or the API home when the first endpoint has %s", async (gate) => {
        const { node, redirects } = await convertFixture({
            errorPages: false,
            configureEndpoints: (reference) => {
                forEachEndpoint(reference, (endpoint) => {
                    if (endpoint.endpointId.endsWith("getPlant")) {
                        if (gate === "viewers") {
                            endpoint.viewers = [FernNavigation.RoleId("staff")];
                        } else {
                            endpoint.featureFlags = [{ flag: "beta", match: true, fallbackValue: false }];
                        }
                    }
                });
            }
        });
        let deleteSlug: string | undefined;
        forEachEndpoint(node, (endpoint) => {
            if (endpoint.endpointId.endsWith("deletePlant")) {
                deleteSlug = endpoint.slug;
            }
        });
        expect(redirects).toEqual([
            { source: `/${node.slug}/errors/not-found-error`, destination: `/${deleteSlug}`, permanent: false },
            { source: `/${node.slug}/errors/gone-error`, destination: `/${deleteSlug}`, permanent: false },
            { source: `/${node.slug}/errors/too-many-requests-error`, destination: `/${node.slug}`, permanent: false }
        ]);
    });

    it("redirects each error page URL to the first endpoint returning it when the flag is off", async () => {
        const { node, redirects } = await convertFixture({ errorPages: false });
        const endpointSlugs = new Map<string, string>();
        FernNavigation.V1.traverseDF(node, (child) => {
            if (child.type === "endpoint") {
                endpointSlugs.set(child.endpointId, child.slug);
            }
        });
        const slugFor = (suffix: string) => [...endpointSlugs].find(([id]) => id.endsWith(suffix))?.[1];
        expect(redirects).toEqual([
            {
                source: "/base/path/api-reference/errors/not-found-error",
                destination: `/${slugFor("getPlant")}`,
                permanent: false
            },
            {
                source: "/base/path/api-reference/errors/gone-error",
                destination: `/${slugFor("deletePlant")}`,
                permanent: false
            },
            {
                source: "/base/path/api-reference/errors/too-many-requests-error",
                destination: `/${slugFor("getPlant")}`,
                permanent: false
            }
        ]);
        expect(redirects.every(({ destination }) => destination !== "/undefined")).toBe(true);
    });
});
