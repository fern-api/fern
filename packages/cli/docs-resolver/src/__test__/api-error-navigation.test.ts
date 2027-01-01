import { SourceResolverImpl } from "@fern-api/cli-source-resolver";
import { parseDocsConfiguration } from "@fern-api/configuration-loader";
import { FdrAPI, FernNavigation } from "@fern-api/fdr-sdk";
import { AbsoluteFilePath, resolve } from "@fern-api/fs-utils";
import { generateIntermediateRepresentation } from "@fern-api/ir-generator";
import { createMockTaskContext } from "@fern-api/task-context";
import { loadAPIWorkspace, loadDocsWorkspace } from "@fern-api/workspace-loader";
import { vi } from "vitest";

import { ApiReferenceNodeConverter } from "../ApiReferenceNodeConverter.js";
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
    Reflect.set(resolver, "pendingApiRegistrations", [
        { apiReferenceNode: node, errorPageConverter: errorPages ? converter : undefined }
    ]);
    Reflect.get(resolver, "addApiErrorPages").call(resolver, root);
    return { node, apiDefinition, warnings: warn.mock.calls.map(([message]) => message) };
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

    it("skips a conflicting authored Errors section anywhere in the root", async () => {
        const slug = "base/path/api-reference/errors";
        const { node, warnings } = await convertFixture({ occupiedSlugs: [slug] });
        expect(errorsSection(node)).toBeUndefined();
        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toContain(slug);
    });

    it("preserves an authored sibling error URL", async () => {
        const slug = "base/path/api-reference/errors/not-found-error";
        const { node, warnings } = await convertFixture({ occupiedSlugs: [slug] });
        const generated = apiErrorChildren(errorsSection(node)).map((child) => `/${child.slug}`);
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

    it.each([undefined, false, true])("only publishes authored redirects with error-pages: %s", async (errorPages) => {
        const fernDirectory = resolve(AbsoluteFilePath.of(__dirname), FIXTURE);
        const docsWorkspace = await loadDocsWorkspace({ fernDirectory, context });
        const api = await loadAPIWorkspace({
            absolutePathToWorkspace: fernDirectory,
            context,
            cliVersion: "0.0.0",
            workspaceName: undefined
        });
        if (docsWorkspace == null || !api.didSucceed) {
            throw new Error("Expected docs and API workspaces");
        }
        const authored = [{ source: "/old", destination: "/new", permanent: true }];
        const resolver = new DocsDefinitionResolver({
            domain: "docs.example.com",
            docsWorkspace: {
                ...docsWorkspace,
                config: {
                    ...docsWorkspace.config,
                    navigation: [{ api: "API Reference", ...(errorPages == null ? {} : { errorPages }) }],
                    redirects: authored
                }
            },
            ossWorkspaces: [],
            apiWorkspaces: [api.workspace],
            taskContext: context,
            uploadFiles: async () => [],
            registerApi: async () => apiDefinitionId
        });

        const { config } = await resolver.resolve();
        expect(config.redirects).toEqual(authored);
        const root = config.root;
        if (root == null || root.version !== "v1") {
            throw new Error("Expected V1 navigation root");
        }
        let errorPageFound = false;
        FernNavigation.V1.traverseDF(root, (node) => {
            if (node.type === "apiError") {
                errorPageFound = true;
            }
        });
        expect(errorPageFound).toBe(errorPages === true);
    });
});
