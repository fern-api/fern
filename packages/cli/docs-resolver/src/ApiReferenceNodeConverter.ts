import { docsYml } from "@fern-api/configuration-loader";
import { isNonNullish, titleCase, visitDiscriminatedUnion } from "@fern-api/core-utils";
import { APIV1Read, FdrAPI, FernNavigation } from "@fern-api/fdr-sdk";
import { AbsoluteFilePath } from "@fern-api/fs-utils";
import { CliError, TaskContext } from "@fern-api/task-context";
import { DocsWorkspace, FernWorkspace } from "@fern-api/workspace-loader";
import { camelCase, kebabCase } from "lodash-es";
import urlJoin from "url-join";
import { NO_PROFILE_VARS, type ProfileVarsScope } from "./ProfileVarsScope.js";

// TODO: Remove these when the new fdr-sdk is integrated
type ApiReferenceNodeWithCollapsibleConfig = FernNavigation.V1.ApiReferenceNode & {
    collapsed?: boolean | "open-by-default";
};
type ApiPackageNodeWithCollapsibleConfig = FernNavigation.V1.ApiPackageNode & {
    collapsed?: boolean | "open-by-default";
    profileVars?: Record<string, string>;
};

/**
 * Reads the `fieldPath` array from a GraphQL operation. The field is not yet
 * declared on `APIV1Read.GraphQlOperation` in the current pinned `@fern-api/fdr-sdk`.
 * Remove this helper once fern-platform#11183 ships and the SDK is bumped.
 */
function getFieldPath(operation: APIV1Read.GraphQlOperation): string[] | undefined {
    return (operation as { fieldPath?: string[] }).fieldPath;
}

/**
 * The stable identifier used to match an operation against a field-path group. Operations
 * always carry a `name` (the GraphQL field name); the `id` fallback only guards against a
 * malformed definition where `name` is absent.
 */
function getOperationName(operation: APIV1Read.GraphQlOperation): string {
    return operation.name ?? operation.id;
}

/**
 * The GraphQL member of {@link FernNavigation.V1.ApiPackageChild}. Derived from the union so
 * the shared node-builder ({@link ApiReferenceNodeConverter.buildGraphqlChildNode}) stays in
 * sync if the fdr-sdk node shape changes.
 */
type GraphqlChildNode = Extract<FernNavigation.V1.ApiPackageChild, { type: "graphql" }>;

import { ApiDefinitionHolder } from "./ApiDefinitionHolder.js";
import { ChangelogNodeConverter } from "./ChangelogNodeConverter.js";
import { NodeIdGenerator } from "./NodeIdGenerator.js";
import { convertDocsAvailability } from "./utils/convertDocsAvailability.js";
import { convertPlaygroundSettings } from "./utils/convertPlaygroundSettings.js";
import { enrichApiPackageChild } from "./utils/enrichApiPackageChild.js";
import { cannotFindSubpackageByLocatorError, packageReuseError } from "./utils/errorMessages.js";
import { isSubpackage } from "./utils/isSubpackage.js";
import { mergeAndFilterChildren } from "./utils/mergeAndFilterChildren.js";
import { mergeEndpointPairs } from "./utils/mergeEndpointPairs.js";
import { sortChildrenByAvailability } from "./utils/sortChildrenByAvailability.js";
import {
    stringifyEndpointPathParts,
    stringifyEndpointPathPartsWithMethod
} from "./utils/stringifyEndpointPathParts.js";
import { toPageNode } from "./utils/toPageNode.js";
import { toRelativeFilepath } from "./utils/toRelativeFilepath.js";

const NUM_NEAREST_SUBPACKAGES = 1;

/**
 * One sidebar section per GraphQL kind. A kind with no types in the schema produces no section,
 * so a schema without unions never renders an empty "Unions" group.
 *
 * `urlSlug` is part of the public docs URL (`.../types/objects/<type>`) and must stay stable.
 */
const GRAPHQL_TYPE_SECTIONS: { category: FernNavigation.GraphQlTypeCategory; title: string; urlSlug: string }[] = [
    { category: "object", title: "Objects", urlSlug: "objects" },
    { category: "input", title: "Inputs", urlSlug: "inputs" },
    { category: "enum", title: "Enums", urlSlug: "enums" },
    { category: "scalar", title: "Scalars", urlSlug: "scalars" },
    { category: "interface", title: "Interfaces", urlSlug: "interfaces" },
    { category: "union", title: "Unions", urlSlug: "unions" }
];

/**
 * The GraphQL type-page member of {@link FernNavigation.V1.ApiPackageChild}.
 */
type GraphqlTypeChildNode = Extract<FernNavigation.V1.ApiPackageChild, { type: "graphqlType" }>;

const GRAPHQL_TYPES_URL_SLUG = "types";

/**
 * The standalone-type-page member of {@link FernNavigation.V1.ApiPackageChild}, emitted for
 * schemas no operation references when the API section sets `types: true`.
 */
type ApiTypeChildNode = Extract<FernNavigation.V1.ApiPackageChild, { type: "apiType" }>;

/** The error-page member of {@link FernNavigation.V1.ApiPackageChild}, emitted when the API section sets `error-pages: true`. */
type ApiErrorChildNode = Extract<FernNavigation.V1.ApiPackageChild, { type: "apiError" }>;

interface DeclaredApiError {
    name: string;
    statusCode: number;
    availability: APIV1Read.Availability | undefined;
    /** Last URL segment of the error's page, unique within the API. */
    urlSlug: string;
    /** Endpoints that declare the error, in API definition order. */
    endpointIds: FernNavigation.V1.EndpointId[];
}

function restrictedViewers(viewers: readonly string[] | undefined): readonly string[] {
    return viewers?.includes("everyone") === true ? [] : (viewers ?? []);
}

/** A `docs.yml`-style redirect from a turned-off error page to where its error is documented. */
export interface ErrorPageRedirect {
    source: string;
    destination: string;
    permanent: boolean;
}

const API_ERRORS_URL_SLUG = "errors";
const API_ERRORS_TITLE = "Errors";

const API_TYPES_URL_SLUG = "types";
/** Used instead of `types` when a GraphQL schema in the same API already has a `types` section. */
const API_SCHEMAS_URL_SLUG = "schemas";
const API_TYPES_TITLE = "Types";
/** Used instead of `Types` when a GraphQL schema in the same API already has a `Types` section. */
const API_SCHEMAS_TITLE = "Schemas";

/**
 * Title of the single section holding every GraphQL kind. Types belong to the schema rather than
 * to any one package, so every GraphQL spec in the API section contributes to this one section.
 */
const GRAPHQL_TYPES_TITLE = "Types";

export class ApiReferenceNodeConverter {
    apiDefinitionId: FernNavigation.V1.ApiDefinitionId;
    #holder: ApiDefinitionHolder;
    #visitedEndpoints = new Set<FernNavigation.V1.EndpointId>();
    #visitedWebSockets = new Set<FernNavigation.V1.WebSocketId>();
    #visitedWebhooks = new Set<FernNavigation.V1.WebhookId>();
    #visitedGrpcs = new Set<FernNavigation.V1.GrpcId>();
    #visitedGraphqlOperations = new Set<APIV1Read.GraphQlOperationId>();
    #visitedSubpackages = new Set<string>();
    #nodeIdToSubpackageId = new Map<string, string[]>();
    #children: FernNavigation.V1.ApiPackageChild[] = [];
    #overviewPageId: FernNavigation.V1.PageId | undefined;
    #slug: FernNavigation.V1.SlugGenerator;
    #idgen: NodeIdGenerator;
    private disableEndpointPairs;
    private collectedFileIds = new Map<AbsoluteFilePath, string>();
    #tagDescriptionContent: Map<AbsoluteFilePath, string>;
    #graphqlNamespacesByOperationId: Map<FdrAPI.GraphQlOperationId, string>;
    #graphqlTypeCategories: Record<FdrAPI.TypeId, FernNavigation.GraphQlTypeCategory>;
    #inlineTypeIds: ReadonlySet<FdrAPI.TypeId>;
    constructor(
        private apiSection: docsYml.DocsNavigationItem.ApiSection,
        api: APIV1Read.ApiDefinition,
        parentSlug: FernNavigation.V1.SlugGenerator,
        private docsWorkspace: DocsWorkspace,
        private taskContext: TaskContext,
        private markdownFilesToFullSlugs: Map<AbsoluteFilePath, string>,
        private markdownFilesToNoIndex: Map<AbsoluteFilePath, boolean>,
        private markdownFilesToTags: Map<AbsoluteFilePath, string[]>,
        idgen: NodeIdGenerator,
        collectedFileIds: Map<AbsoluteFilePath, string>,
        private workspace?: FernWorkspace,
        private hideChildren?: boolean,
        private parentAvailability?: docsYml.RawSchemas.Availability,
        private openApiTags?: Record<string, { id: string; description: string | undefined }>,
        graphqlNamespacesByOperationId?: Map<FdrAPI.GraphQlOperationId, string>,
        graphqlTypeCategories?: Record<FdrAPI.TypeId, FernNavigation.GraphQlTypeCategory>,
        inlineTypeIds?: ReadonlySet<FdrAPI.TypeId>,
        private profileVars: ProfileVarsScope = NO_PROFILE_VARS
    ) {
        this.#tagDescriptionContent = new Map();
        this.#graphqlNamespacesByOperationId = graphqlNamespacesByOperationId ?? new Map();
        this.#graphqlTypeCategories = graphqlTypeCategories ?? {};
        this.#inlineTypeIds = inlineTypeIds ?? new Set();
        this.disableEndpointPairs = docsWorkspace.config.experimental?.disableStreamToggle ?? false;
        this.apiDefinitionId = FernNavigation.V1.ApiDefinitionId(api.id);
        this.#holder = ApiDefinitionHolder.create(api, taskContext);
        this.collectedFileIds = collectedFileIds;

        // we are assuming that the apiDefinitionId is unique.
        this.#idgen = idgen;

        this.#overviewPageId =
            this.apiSection.overviewAbsolutePath != null
                ? FernNavigation.V1.PageId(toRelativeFilepath(this.docsWorkspace, this.apiSection.overviewAbsolutePath))
                : undefined;

        // the overview page markdown could contain a full slug, which would be used as the base slug for the API section.
        const maybeFullSlug =
            this.apiSection.overviewAbsolutePath != null
                ? this.markdownFilesToFullSlugs.get(this.apiSection.overviewAbsolutePath)
                : undefined;

        this.#slug = parentSlug.apply({
            fullSlug: maybeFullSlug?.split("/"),
            skipUrlSlug: this.apiSection.skipUrlSlug,
            urlSlug: this.apiSection.slug ?? kebabCase(this.apiSection.title)
        });

        const apiSectionAvailability = this.apiSection.availability ?? this.parentAvailability;

        // Step 1. Convert the navigation items that are manually defined in the API section.
        if (this.apiSection.navigation != null) {
            this.#children = this.#convertApiReferenceLayoutItems(
                this.apiSection.navigation,
                this.#holder.api.rootPackage,
                this.#slug,
                apiSectionAvailability
            );
        }

        // Step 2. Fill in the any missing navigation items from the API definition
        this.#children = this.#mergeAndFilterChildren(
            this.#children.map((child) => this.#enrichApiPackageChild(child, apiSectionAvailability)),
            this.#convertApiDefinitionPackage(this.#holder.api.rootPackage, this.#slug, apiSectionAvailability)
        );
    }

    public get(): FernNavigation.V1.ApiReferenceNode {
        const pointsTo = FernNavigation.V1.followRedirects(this.#children);
        const changelogNodeConverter = new ChangelogNodeConverter(
            this.markdownFilesToFullSlugs,
            this.markdownFilesToNoIndex,
            this.markdownFilesToTags,
            this.workspace?.changelog?.files.map((file) => file.absoluteFilepath),
            this.docsWorkspace,
            this.#idgen,
            this.profileVars
        ).orUndefined();

        // When no explicit overview is set and tag-description-pages is NOT enabled,
        // inherit the first apiPackage child's overview page. When tag-description-pages
        // IS enabled, the child overview pages belong to the individual tag sections and
        // should not bubble up to make the top-level API reference title clickable.
        let overviewPageId = this.#overviewPageId;
        let overviewProfileVars = this.profileVars.forNode({
            texts: [this.apiSection.title],
            absolutePath: this.apiSection.overviewAbsolutePath
        });
        if (overviewPageId == null && !this.apiSection.tagDescriptionPages) {
            const apiPackageWithOverview = this.#children.find(
                (child): child is ApiPackageNodeWithCollapsibleConfig =>
                    child.type === "apiPackage" && child.overviewPageId != null
            );
            if (apiPackageWithOverview != null) {
                overviewPageId = apiPackageWithOverview.overviewPageId;
                const { profileVars } = apiPackageWithOverview;
                const merged = { ...overviewProfileVars.profileVars, ...profileVars };
                overviewProfileVars = Object.keys(merged).length > 0 ? { profileVars: merged } : {};
            }
        }

        return {
            id: this.#idgen.get(this.apiDefinitionId),
            type: "apiReference",
            title: this.apiSection.title,
            apiDefinitionId: this.apiDefinitionId,
            overviewPageId,
            collapsed: this.apiSection.collapsed,
            collapsible: undefined,
            collapsedByDefault: undefined,
            paginated: this.apiSection.paginated,
            slug: this.#slug.get(),
            icon: this.resolveIconFileId(this.apiSection.icon),
            hidden: this.hideChildren || this.apiSection.hidden,
            hideTitle: this.apiSection.flattened,
            showErrors: this.apiSection.showErrors,
            changelog: changelogNodeConverter?.toChangelogNode({
                parentSlug: this.#slug,
                viewers: undefined,
                hidden: this.hideChildren
            }),
            children: this.#children,
            availability: convertDocsAvailability(this.apiSection.availability ?? this.parentAvailability),
            pointsTo,
            noindex: undefined,
            playground: this.#convertPlaygroundSettings(this.apiSection.playground),
            postmanCollectionUrl: this.apiSection.postman,
            authed: undefined,
            viewers: this.apiSection.viewers,
            orphaned: this.apiSection.orphaned,
            featureFlags: this.apiSection.featureFlags,
            ...overviewProfileVars
            // Temporary coercion to satisfy type checker until new fdr-sdk is integrated
        } as ApiReferenceNodeWithCollapsibleConfig;
    }

    #tagDescriptionProfileVars(pageId: FernNavigation.V1.PageId | undefined): { profileVars?: Record<string, string> } {
        if (pageId == null) {
            return {};
        }
        const path = AbsoluteFilePath.of(`/${pageId}`);
        const content = this.#tagDescriptionContent.get(path);
        return content == null ? {} : this.profileVars.forNode({ texts: [content] });
    }

    public getTagDescriptionContent(): Map<AbsoluteFilePath, string> {
        return this.#tagDescriptionContent;
    }

    private createTagDescriptionPageId(
        subpackage: APIV1Read.ApiDefinitionPackage,
        packageLocator?: string
    ): FernNavigation.V1.PageId | undefined {
        if (!this.apiSection.tagDescriptionPages || !this.openApiTags) {
            return undefined;
        }

        // Get the subpackage name to match with tag
        const subpackageName = isSubpackage(subpackage) ? subpackage.name : undefined;
        if (!subpackageName) {
            return undefined;
        }

        // Try matching by subpackage name first, then by the full package locator (camelCased).
        // For nested tags like "Activities / WhatsApp Messages", the subpackage name is the leaf
        // ("whatsAppMessages") but the openApiTags key is the full camelCase ("activitiesWhatsAppMessages").
        const tagInfo =
            this.openApiTags[subpackageName] ??
            (packageLocator != null ? this.openApiTags[camelCase(packageLocator)] : undefined);
        if (!tagInfo || !tagInfo.description) {
            return undefined;
        }

        // Create a virtual file path for the tag description page
        // The key here is to create it as a RelativeFilePath that will match the rawMarkdownFiles key
        const relativeFilePath = `tag-${subpackageName}.md`;
        const virtualAbsolutePath = AbsoluteFilePath.of(`/${relativeFilePath}`);
        const pageId = FernNavigation.V1.PageId(relativeFilePath);

        // Store the tag description content (no manual escaping needed;
        // the downstream MDX pipeline handles sanitization)
        const markdownContent = `# ${titleCase(tagInfo.id.replace(/[_-]/g, " "))}\n\n${tagInfo.description}`;
        this.#tagDescriptionContent.set(virtualAbsolutePath, markdownContent);

        // Add to markdown files collections for processing
        this.markdownFilesToNoIndex.set(virtualAbsolutePath, false);
        this.markdownFilesToTags.set(virtualAbsolutePath, [subpackageName]);

        return pageId;
    }

    // Step 1

    #convertApiReferenceLayoutItems(
        navigation: docsYml.ParsedApiReferenceLayoutItem[],
        apiDefinitionPackage: APIV1Read.ApiDefinitionPackage | undefined,
        parentSlug: FernNavigation.V1.SlugGenerator,
        parentAvailability?: docsYml.RawSchemas.Availability
    ): FernNavigation.V1.ApiPackageChild[] {
        apiDefinitionPackage = this.#holder.resolveSubpackage(apiDefinitionPackage);
        const apiDefinitionPackageId =
            apiDefinitionPackage != null ? ApiDefinitionHolder.getSubpackageId(apiDefinitionPackage) : undefined;
        return navigation
            .map((item) =>
                visitDiscriminatedUnion(item)._visit<FernNavigation.V1.ApiPackageChild | undefined>({
                    link: (link) => ({
                        id: this.#idgen.get(link.url),
                        type: "link",
                        collapsed: undefined,
                        title: link.text,
                        icon: this.resolveIconFileId(link.icon),
                        url: FernNavigation.Url(link.url),
                        target: link.target
                    }),
                    page: (page) => this.#toPageNode(page, parentSlug, parentAvailability),
                    package: (pkg) => this.#convertPackage(pkg, parentSlug, parentAvailability),
                    section: (section) => this.#convertSection(section, parentSlug, parentAvailability),
                    item: ({ value: unknownIdentifier }): FernNavigation.V1.ApiPackageChild | undefined =>
                        this.#convertUnknownIdentifier(
                            unknownIdentifier,
                            apiDefinitionPackageId,
                            parentSlug,
                            parentAvailability
                        ),
                    endpoint: (endpoint) =>
                        this.#convertEndpoint(endpoint, apiDefinitionPackageId, parentSlug, parentAvailability),
                    operation: (operation) =>
                        this.#convertOperation(operation, apiDefinitionPackageId, parentSlug, parentAvailability)
                })
            )
            .filter(isNonNullish);
    }

    #toPageNode(
        page: docsYml.DocsNavigationItem.Page,
        parentSlug: FernNavigation.V1.SlugGenerator,
        parentAvailability?: docsYml.RawSchemas.Availability
    ): FernNavigation.V1.PageNode {
        const node = toPageNode({
            page: {
                ...page,
                availability: page.availability ?? parentAvailability
            },
            parentSlug,
            docsWorkspace: this.docsWorkspace,
            markdownFilesToFullSlugs: this.markdownFilesToFullSlugs,
            markdownFilesToNoIndex: this.markdownFilesToNoIndex,
            idgen: this.#idgen,
            hideChildren: this.hideChildren,
            resolveIconFileId: this.resolveIconFileId.bind(this)
        });
        return {
            ...node,
            ...this.profileVars.forNode({
                texts: [page.title],
                absolutePath: page.absolutePath,
                pageProfile: page.profile
            })
        };
    }

    #convertPackage(
        pkg: docsYml.ParsedApiReferenceLayoutItem.Package,
        parentSlug: FernNavigation.V1.SlugGenerator,
        parentAvailability?: docsYml.RawSchemas.Availability
    ): FernNavigation.V1.ApiPackageNode {
        const explicitOverviewPageId =
            pkg.overviewAbsolutePath != null
                ? FernNavigation.V1.PageId(toRelativeFilepath(this.docsWorkspace, pkg.overviewAbsolutePath))
                : undefined;

        const maybeFullSlug =
            pkg.overviewAbsolutePath != null ? this.markdownFilesToFullSlugs.get(pkg.overviewAbsolutePath) : undefined;

        const pkgAvailability = pkg.availability ?? parentAvailability;

        const subpackage = this.#holder.getSubpackageByIdOrLocator(pkg.package);

        if (subpackage != null) {
            const subpackageId = ApiDefinitionHolder.getSubpackageId(subpackage);
            // Fall back to tag description page when no explicit overview is provided
            const overviewPageId = explicitOverviewPageId ?? this.createTagDescriptionPageId(subpackage, pkg.package);
            const subpackageNodeId = this.#idgen.get(overviewPageId ?? `${this.apiDefinitionId}:${subpackageId}`);

            if (this.#visitedSubpackages.has(subpackageId)) {
                this.taskContext.logger.warn(packageReuseError(pkg.package));
            }

            this.#visitedSubpackages.add(subpackageId);
            this.#nodeIdToSubpackageId.set(subpackageNodeId, [subpackageId]);
            const urlSlug =
                pkg.slug ??
                (isSubpackage(subpackage)
                    ? subpackage.urlSlug
                    : (this.apiSection.slug ?? kebabCase(this.apiSection.title)));
            const slug = parentSlug.apply({
                fullSlug: maybeFullSlug?.split("/"),
                skipUrlSlug: pkg.skipUrlSlug,
                urlSlug
            });
            const convertedItems = this.#convertApiReferenceLayoutItems(
                pkg.contents,
                subpackage,
                slug,
                pkgAvailability
            );
            return {
                id: subpackageNodeId,
                type: "apiPackage",
                collapsed: undefined,
                children: convertedItems,
                title:
                    pkg.title ??
                    (isSubpackage(subpackage)
                        ? (subpackage.displayName ?? titleCase(subpackage.name))
                        : this.apiSection.title),
                slug: slug.get(),
                icon: this.resolveIconFileId(pkg.icon),
                hidden: this.hideChildren || pkg.hidden,
                overviewPageId,
                collapsible: undefined,
                collapsedByDefault: undefined,
                availability: convertDocsAvailability(pkgAvailability),
                apiDefinitionId: this.apiDefinitionId,
                pointsTo: undefined,
                noindex: undefined,
                playground: this.#convertPlaygroundSettings(pkg.playground),
                authed: undefined,
                viewers: pkg.viewers,
                orphaned: pkg.orphaned,
                featureFlags: pkg.featureFlags,
                ...(explicitOverviewPageId != null
                    ? this.profileVars.forNode({ texts: [pkg.title], absolutePath: pkg.overviewAbsolutePath })
                    : this.#tagDescriptionProfileVars(overviewPageId))
            } as ApiPackageNodeWithCollapsibleConfig;
        } else {
            this.taskContext.logger.warn(
                cannotFindSubpackageByLocatorError(pkg.package, this.#holder.subpackageLocators)
            );
            const urlSlug = pkg.slug ?? kebabCase(pkg.package);
            const slug = parentSlug.apply({
                fullSlug: maybeFullSlug?.split("/"),
                skipUrlSlug: pkg.skipUrlSlug,
                urlSlug
            });
            const convertedItems = this.#convertApiReferenceLayoutItems(pkg.contents, undefined, slug, pkgAvailability);
            return {
                id: this.#idgen.get(explicitOverviewPageId ?? `${this.apiDefinitionId}:${kebabCase(pkg.package)}`),
                type: "apiPackage",
                collapsed: undefined,
                children: convertedItems,
                title: pkg.title ?? pkg.package,
                slug: slug.get(),
                icon: this.resolveIconFileId(pkg.icon),
                hidden: this.hideChildren || pkg.hidden,
                overviewPageId: explicitOverviewPageId,
                collapsible: undefined,
                collapsedByDefault: undefined,
                availability: convertDocsAvailability(pkgAvailability),
                apiDefinitionId: this.apiDefinitionId,
                pointsTo: undefined,
                noindex: undefined,
                playground: this.#convertPlaygroundSettings(pkg.playground),
                authed: undefined,
                viewers: pkg.viewers,
                orphaned: pkg.orphaned,
                featureFlags: pkg.featureFlags,
                ...this.profileVars.forNode({ texts: [pkg.title], absolutePath: pkg.overviewAbsolutePath })
            } as ApiPackageNodeWithCollapsibleConfig;
        }
    }

    #convertSection(
        section: docsYml.ParsedApiReferenceLayoutItem.Section,
        parentSlug: FernNavigation.V1.SlugGenerator,
        parentAvailability?: docsYml.RawSchemas.Availability
    ): FernNavigation.V1.ApiPackageNode {
        const overviewPageId =
            section.overviewAbsolutePath != null
                ? FernNavigation.V1.PageId(toRelativeFilepath(this.docsWorkspace, section.overviewAbsolutePath))
                : undefined;

        const maybeFullSlug =
            section.overviewAbsolutePath != null
                ? this.markdownFilesToFullSlugs.get(section.overviewAbsolutePath)
                : undefined;

        const noindex =
            section.overviewAbsolutePath != null
                ? this.markdownFilesToNoIndex.get(section.overviewAbsolutePath)
                : undefined;

        const nodeId = this.#idgen.get(overviewPageId ?? maybeFullSlug ?? parentSlug.get());

        const subPackageTuples = section.referencedSubpackages
            .map((locator) => {
                const subpackage = this.#holder.getSubpackageByIdOrLocator(locator);
                const subpackageId = subpackage != null ? ApiDefinitionHolder.getSubpackageId(subpackage) : undefined;
                if (subpackageId === undefined) {
                    this.taskContext.logger.error(
                        cannotFindSubpackageByLocatorError(locator, this.#holder.subpackageLocators)
                    );
                    return undefined;
                }
                return { subpackageId, locator };
            })
            .filter((subPackageTuple) => subPackageTuple != undefined)
            .filter(isNonNullish);

        this.#nodeIdToSubpackageId.set(
            nodeId,
            subPackageTuples.map((subPackageTuple) => subPackageTuple.subpackageId)
        );
        subPackageTuples.forEach((subPackageTuple) => {
            if (this.#visitedSubpackages.has(subPackageTuple.subpackageId)) {
                this.taskContext.logger.error(packageReuseError(subPackageTuple.locator));
            }
            this.#visitedSubpackages.add(subPackageTuple.subpackageId);
        });

        const urlSlug = section.slug ?? kebabCase(section.title);
        const slug = parentSlug.apply({
            fullSlug: maybeFullSlug?.split("/"),
            skipUrlSlug: section.skipUrlSlug,
            urlSlug
        });
        const sectionAvailability = section.availability ?? parentAvailability;
        const convertedItems = this.#convertApiReferenceLayoutItems(
            section.contents,
            undefined,
            slug,
            sectionAvailability
        );
        return {
            id: nodeId,
            type: "apiPackage",
            children: convertedItems,
            title: section.title,
            slug: slug.get(),
            icon: this.resolveIconFileId(section.icon),
            hidden: this.hideChildren || section.hidden,
            overviewPageId,
            collapsed: section.collapsed,
            collapsible: section.collapsible,
            collapsedByDefault: section.collapsedByDefault,
            availability: convertDocsAvailability(sectionAvailability),
            apiDefinitionId: this.apiDefinitionId,
            pointsTo: undefined,
            noindex,
            playground: this.#convertPlaygroundSettings(section.playground),
            authed: undefined,
            viewers: section.viewers,
            orphaned: section.orphaned,
            featureFlags: section.featureFlags,
            ...this.profileVars.forNode({ texts: [section.title], absolutePath: section.overviewAbsolutePath })
        } as ApiPackageNodeWithCollapsibleConfig;
    }

    #convertUnknownIdentifier(
        unknownIdentifier: string,
        apiDefinitionPackageId: string | undefined,
        parentSlug: FernNavigation.V1.SlugGenerator,
        parentAvailability?: docsYml.RawSchemas.Availability
    ): FernNavigation.V1.ApiPackageChild | undefined {
        unknownIdentifier = unknownIdentifier.trim();
        // unknownIdentifier could either be a package, endpoint, websocket, or webhook.
        // We need to determine which one it is.
        const subpackage =
            this.#holder.getSubpackageByIdOrLocator(unknownIdentifier) ??
            this.#holder.getSubpackageByIdOrLocator(camelCase(unknownIdentifier));
        if (subpackage != null) {
            const subpackageId = ApiDefinitionHolder.getSubpackageId(subpackage);
            const subpackageNodeId = this.#idgen.get(`${this.apiDefinitionId}:${subpackageId}`);
            const overviewPageId = this.createTagDescriptionPageId(subpackage, unknownIdentifier);

            if (this.#visitedSubpackages.has(subpackageId)) {
                this.taskContext.logger.error(packageReuseError(unknownIdentifier));
            }

            this.#visitedSubpackages.add(subpackageId);
            this.#nodeIdToSubpackageId.set(subpackageNodeId, [subpackageId]);
            const urlSlug = isSubpackage(subpackage) ? subpackage.urlSlug : "";
            const slug = parentSlug.apply({ urlSlug });
            return {
                id: subpackageNodeId,
                type: "apiPackage",
                collapsed: undefined,
                children: [],
                title: isSubpackage(subpackage)
                    ? (subpackage.displayName ?? titleCase(subpackage.name))
                    : this.apiSection.title,
                slug: slug.get(),
                icon: undefined,
                hidden: this.hideChildren,
                ...this.#tagDescriptionProfileVars(overviewPageId),
                overviewPageId,
                collapsible: undefined,
                collapsedByDefault: undefined,
                availability: convertDocsAvailability(parentAvailability),
                apiDefinitionId: this.apiDefinitionId,
                pointsTo: undefined,
                noindex: undefined,
                playground: undefined,
                authed: undefined,
                viewers: undefined,
                orphaned: undefined,
                featureFlags: undefined
            } as ApiPackageNodeWithCollapsibleConfig;
        }

        // if the unknownIdentifier is not a subpackage, it could be an http endpoint, websocket, or webhook.
        return this.#convertEndpoint(
            {
                type: "endpoint",
                endpoint: unknownIdentifier,
                title: undefined,
                icon: undefined,
                slug: undefined,
                hidden: undefined,
                availability: undefined,
                playground: undefined,
                viewers: undefined,
                orphaned: undefined,
                featureFlags: undefined
            },
            apiDefinitionPackageId,
            parentSlug,
            parentAvailability
        );
    }

    #convertEndpoint(
        endpointItem: docsYml.ParsedApiReferenceLayoutItem.Endpoint,
        apiDefinitionPackageIdRaw: string | undefined,
        parentSlug: FernNavigation.V1.SlugGenerator,
        parentAvailability?: docsYml.RawSchemas.Availability
    ): FernNavigation.V1.ApiPackageChild | undefined {
        const endpoint =
            (apiDefinitionPackageIdRaw != null
                ? this.#holder.subpackages
                      .get(APIV1Read.SubpackageId(apiDefinitionPackageIdRaw))
                      ?.endpoints.get(APIV1Read.EndpointId(endpointItem.endpoint))
                : undefined) ?? this.#holder.endpointsByLocator.get(endpointItem.endpoint);
        if (endpoint != null) {
            const endpointId = this.#holder.getEndpointId(endpoint);
            if (endpointId == null) {
                this.taskContext.logger.debug(
                    `Expected Endpoint ID for ${endpoint.id} at path: ${stringifyEndpointPathPartsWithMethod(endpoint.method, endpoint.path.parts)}. Got undefined.`
                );
            } else {
                if (this.#visitedEndpoints.has(endpointId)) {
                    this.taskContext.logger.error(
                        `Duplicate endpoint found in the API Reference layout: ${endpointId}`
                    );
                }
                this.#visitedEndpoints.add(endpointId);
                const endpointSlug =
                    endpointItem.slug != null ? parentSlug.append(endpointItem.slug) : parentSlug.apply(endpoint);
                return {
                    id: this.#idgen.get(`${this.apiDefinitionId}:${endpointId}`),
                    type: "endpoint",
                    collapsed: undefined,
                    method: endpoint.method,
                    endpointId,
                    apiDefinitionId: this.apiDefinitionId,
                    availability:
                        convertDocsAvailability(endpointItem.availability) ??
                        FernNavigation.V1.convertAvailability(endpoint.availability) ??
                        convertDocsAvailability(parentAvailability),
                    isResponseStream: endpoint.response?.type.type === "stream",
                    title: endpointItem.title ?? endpoint.name ?? stringifyEndpointPathParts(endpoint.path.parts),
                    slug: endpointSlug.get(),
                    icon: this.resolveIconFileId(endpointItem.icon),
                    hidden: this.hideChildren || endpointItem.hidden,
                    playground: this.#convertPlaygroundSettings(
                        endpoint.includeInApiExplorer === false
                            ? { ...endpointItem.playground, hidden: true }
                            : endpointItem.playground
                    ),
                    authed: undefined,
                    viewers: endpointItem.viewers,
                    orphaned: endpointItem.orphaned,
                    featureFlags: endpointItem.featureFlags
                };
            }
        }

        const webSocket =
            (apiDefinitionPackageIdRaw != null
                ? this.#holder.subpackages
                      .get(APIV1Read.SubpackageId(apiDefinitionPackageIdRaw))
                      ?.webSockets.get(APIV1Read.WebSocketId(endpointItem.endpoint))
                : undefined) ?? this.#holder.webSocketsByLocator.get(endpointItem.endpoint);

        if (webSocket != null) {
            const webSocketId = this.#holder.getWebSocketId(webSocket);
            if (webSocketId == null) {
                this.taskContext.logger.error(`Expected WebSocket ID for ${webSocket.id}. Got undefined.`);
            } else {
                if (this.#visitedWebSockets.has(webSocketId)) {
                    this.taskContext.logger.error(
                        `Duplicate web socket found in the API Reference layout: ${webSocketId}`
                    );
                }
                this.#visitedWebSockets.add(webSocketId);
                return {
                    id: this.#idgen.get(`${this.apiDefinitionId}:${webSocketId}`),
                    type: "webSocket",
                    collapsed: undefined,
                    webSocketId,
                    title: endpointItem.title ?? webSocket.name ?? stringifyEndpointPathParts(webSocket.path.parts),
                    slug: (endpointItem.slug != null
                        ? parentSlug.append(endpointItem.slug)
                        : parentSlug.apply(webSocket)
                    ).get(),
                    icon: this.resolveIconFileId(endpointItem.icon),
                    hidden: this.hideChildren || endpointItem.hidden,
                    apiDefinitionId: this.apiDefinitionId,
                    availability:
                        convertDocsAvailability(endpointItem.availability) ??
                        FernNavigation.V1.convertAvailability(webSocket.availability) ??
                        convertDocsAvailability(parentAvailability),
                    playground: this.#convertPlaygroundSettings(endpointItem.playground),
                    authed: undefined,
                    viewers: endpointItem.viewers,
                    orphaned: endpointItem.orphaned,
                    featureFlags: endpointItem.featureFlags,
                    ...(webSocket.protocol != null ? { protocol: webSocket.protocol } : {})
                };
            }
        }

        const webhook =
            (apiDefinitionPackageIdRaw != null
                ? this.#holder.subpackages
                      .get(APIV1Read.SubpackageId(apiDefinitionPackageIdRaw))
                      ?.webhooks.get(APIV1Read.WebhookId(endpointItem.endpoint))
                : undefined) ?? this.#holder.webhooks.get(FernNavigation.V1.WebhookId(endpointItem.endpoint));

        if (webhook != null) {
            const webhookId = this.#holder.getWebhookId(webhook);
            if (webhookId == null) {
                this.taskContext.logger.error(`Expected Webhook ID for ${webhook.id}. Got undefined.`);
            } else {
                if (this.#visitedWebhooks.has(webhookId)) {
                    this.taskContext.logger.error(`Duplicate webhook found in the API Reference layout: ${webhookId}`);
                }
                this.#visitedWebhooks.add(webhookId);
                return {
                    id: this.#idgen.get(`${this.apiDefinitionId}:${webhookId}`),
                    type: "webhook",
                    collapsed: undefined,
                    webhookId,
                    method: webhook.method,
                    title: endpointItem.title ?? webhook.name ?? urlJoin("/", ...webhook.path),
                    slug: (endpointItem.slug != null
                        ? parentSlug.append(endpointItem.slug)
                        : parentSlug.apply(webhook)
                    ).get(),
                    icon: this.resolveIconFileId(endpointItem.icon),
                    hidden: this.hideChildren || endpointItem.hidden,
                    apiDefinitionId: this.apiDefinitionId,
                    availability:
                        convertDocsAvailability(endpointItem.availability) ??
                        FernNavigation.V1.convertAvailability(webhook.availability) ??
                        convertDocsAvailability(parentAvailability),
                    authed: undefined,
                    viewers: endpointItem.viewers,
                    orphaned: endpointItem.orphaned,
                    featureFlags: endpointItem.featureFlags
                };
            }
        }

        // Check if it's a GraphQL operation
        const graphqlOperation = this.#holder.api.rootPackage.graphqlOperations?.find(
            (op) => op.id === endpointItem.endpoint || op.name === endpointItem.endpoint
        );

        if (graphqlOperation != null) {
            const operationId = APIV1Read.GraphQlOperationId(graphqlOperation.id);
            if (this.#visitedGraphqlOperations.has(operationId)) {
                this.taskContext.logger.error(
                    `Duplicate GraphQL operation found in the API Reference layout: ${operationId}`
                );
                return;
            }
            this.#visitedGraphqlOperations.add(operationId);

            const operationSlug =
                endpointItem.slug != null
                    ? parentSlug.append(endpointItem.slug)
                    : parentSlug.append(graphqlOperation.name ?? graphqlOperation.id);

            return this.#buildGraphqlChildNode({
                id: this.#idgen.get(`${this.apiDefinitionId}:${operationId}`),
                operationType: graphqlOperation.operationType,
                graphqlOperationId: APIV1Read.GraphQlOperationId(graphqlOperation.id),
                title:
                    endpointItem.title ?? graphqlOperation.displayName ?? graphqlOperation.name ?? graphqlOperation.id,
                slug: operationSlug.get(),
                availability: endpointItem.availability ?? parentAvailability,
                icon: this.resolveIconFileId(endpointItem.icon),
                hidden: this.hideChildren || endpointItem.hidden,
                playground: this.#convertPlaygroundSettings(endpointItem.playground),
                viewers: endpointItem.viewers,
                orphaned: endpointItem.orphaned,
                featureFlags: endpointItem.featureFlags
            });
        }

        this.taskContext.logger.error("Unknown identifier in the API Reference layout: ", endpointItem.endpoint);

        return;
    }

    #convertOperation(
        operationItem: docsYml.ParsedApiReferenceLayoutItem.Operation,
        apiDefinitionPackageIdRaw: string | undefined,
        parentSlug: FernNavigation.V1.SlugGenerator,
        parentAvailability?: docsYml.RawSchemas.Availability
    ): FernNavigation.V1.ApiPackageChild | undefined {
        // Parse the operation string (e.g., "QUERY account" or "QUERY namespace.createUser")
        const operationParts = operationItem.operation.trim().split(/\s+/, 2);
        if (operationParts.length !== 2) {
            this.taskContext.logger.error(
                `Invalid operation format in the API Reference layout: ${operationItem.operation}. Expected format: "OPERATION_TYPE operationName" (e.g., "QUERY account")`
            );
            return;
        }

        const [operationType, operationName] = operationParts;

        if (!operationName) {
            this.taskContext.logger.error(
                `Invalid operation format in the API Reference layout: ${operationItem.operation}. Expected format: "OPERATION_TYPE operationName" (e.g., "QUERY account")`
            );
            return;
        }

        // First, find all matching operations by type and name/id
        const allOperations = this.#holder.api.rootPackage.graphqlOperations ?? [];
        const matchingOperations = allOperations.filter((op) => {
            if (op.operationType !== operationType) {
                return false;
            }

            // For namespaced operations (e.g., "admin.getSystemInfo")
            if (operationName.includes(".")) {
                // Try exact match on full ID first
                if (op.id === operationName) {
                    return true;
                }

                // Try exact match on full name
                if (op.name === operationName) {
                    return true;
                }

                // For legacy support, check if the namespace from the operation name matches
                const namespacedParts = operationName.split(".");
                const opName = namespacedParts[namespacedParts.length - 1];
                const namespace = namespacedParts.slice(0, -1).join(".");

                // Check if operation name matches and is in the expected namespace context
                if (op.name === opName || op.id === opName) {
                    // Check if the operation's ID contains the namespace
                    return (
                        op.id.startsWith(namespace + ".") ||
                        this.#graphqlNamespacesByOperationId.get(FdrAPI.GraphQlOperationId(op.id)) === namespace
                    );
                }
            } else {
                // For non-namespaced operations, exact match on name or id
                return op.name === operationName || op.id === operationName;
            }

            return false;
        });

        // Check for ambiguity - multiple operations with same name/type
        if (!operationName.includes(".")) {
            // Only check for ambiguity on non-namespaced operations
            const sameNameOperations = allOperations.filter(
                (op) => op.operationType === operationType && (op.name === operationName || op.id === operationName)
            );

            if (sameNameOperations.length > 1) {
                const suggestions = sameNameOperations
                    .map((op) => {
                        // Try to get the clean namespace from the GraphQL namespaces map
                        const namespace = this.#graphqlNamespacesByOperationId.get(FdrAPI.GraphQlOperationId(op.id));
                        if (namespace) {
                            return `"${operationType} ${namespace}.${operationName}"`;
                        }

                        // Fallback: try to extract namespace from operation ID
                        // If ID is like "accounts_query_node", extract "accounts"
                        const idParts = op.id.split("_");
                        if (idParts.length >= 3) {
                            const extractedNamespace = idParts[0];
                            return `"${operationType} ${extractedNamespace}.${operationName}"`;
                        }

                        // Last fallback: use the full ID
                        return `"${operationType} ${op.id}"`;
                    })
                    .join(", ");

                this.taskContext.logger.warn(
                    `Ambiguous operation reference: "${operationItem.operation}". ` +
                        `Found ${sameNameOperations.length} operations with name "${operationName}". ` +
                        `Using first match: "${suggestions.split(", ")[0]}". ` +
                        `Please use the full namespaced format for clarity. Available options: ${suggestions}`
                );
                // Continue with first match instead of returning
            }
        }

        const graphqlOperation = matchingOperations[0];

        if (graphqlOperation == null) {
            this.taskContext.logger.error(
                `GraphQL operation not found in the API Reference layout: ${operationItem.operation}`
            );
            return;
        }

        const operationId = APIV1Read.GraphQlOperationId(graphqlOperation.id);
        if (this.#visitedGraphqlOperations.has(operationId)) {
            this.taskContext.logger.error(
                `Duplicate GraphQL operation found in the API Reference layout: ${operationId}`
            );
            return;
        }
        this.#visitedGraphqlOperations.add(operationId);

        const operationSlug =
            operationItem.slug != null
                ? parentSlug.append(operationItem.slug)
                : parentSlug.append(graphqlOperation.name ?? graphqlOperation.id);

        return this.#buildGraphqlChildNode({
            id: this.#idgen.get(`${this.apiDefinitionId}:${operationId}`),
            operationType: graphqlOperation.operationType,
            graphqlOperationId: APIV1Read.GraphQlOperationId(graphqlOperation.id),
            title: operationItem.title ?? graphqlOperation.displayName ?? graphqlOperation.name ?? graphqlOperation.id,
            slug: operationSlug.get(),
            availability: operationItem.availability ?? parentAvailability,
            hidden: this.hideChildren || operationItem.hidden,
            viewers: operationItem.viewers,
            orphaned: operationItem.orphaned,
            featureFlags: operationItem.featureFlags
        });
    }

    // Step 2

    #mergeAndFilterChildren(
        left: FernNavigation.V1.ApiPackageChild[],
        right: FernNavigation.V1.ApiPackageChild[]
    ): FernNavigation.V1.ApiPackageChild[] {
        return mergeAndFilterChildren({
            left,
            right,
            findEndpointById: (endpointId) => this.#holder.endpoints.get(endpointId),
            stringifyEndpointPathParts: (endpoint: APIV1Read.EndpointDefinition) =>
                stringifyEndpointPathParts(endpoint.path.parts),
            disableEndpointPairs: this.disableEndpointPairs,
            apiDefinitionId: this.apiDefinitionId
        });
    }

    #enrichApiPackageChild(
        child: FernNavigation.V1.ApiPackageChild,
        parentAvailability?: docsYml.RawSchemas.Availability
    ): FernNavigation.V1.ApiPackageChild {
        return enrichApiPackageChild({
            child,
            nodeIdToSubpackageId: this.#nodeIdToSubpackageId,
            convertApiDefinitionPackageId: (subpackageId, slug, childAvailability) =>
                this.#convertApiDefinitionPackageId(subpackageId, slug, childAvailability),
            mergeAndFilterChildren: this.#mergeAndFilterChildren.bind(this)
        });
    }

    #convertApiDefinitionPackage(
        pkg: APIV1Read.ApiDefinitionPackage,
        parentSlug: FernNavigation.V1.SlugGenerator,
        parentAvailability?: docsYml.RawSchemas.Availability
    ): FernNavigation.V1.ApiPackageChild[] {
        // if an endpoint, websocket, webhook, or subpackage is not visited, add it to the additional children list
        let additionalChildren: FernNavigation.V1.ApiPackageChild[] = [];

        pkg.endpoints.forEach((endpoint) => {
            if (endpoint.protocol?.type === "grpc") {
                const grpcId = this.#holder.getGrpcId(endpoint);
                if (grpcId == null) {
                    this.taskContext.logger.error(
                        `Expected Grpc ID for ${endpoint.id} at path: ${stringifyEndpointPathPartsWithMethod(endpoint.method, endpoint.path.parts)}. Got undefined.`
                    );
                    return;
                }
                if (this.#visitedGrpcs.has(grpcId)) {
                    return;
                }

                const grpcSlug = parentSlug.apply(endpoint);
                additionalChildren.push({
                    id: FernNavigation.V1.NodeId(`${this.apiDefinitionId}:${grpcId}`),
                    type: "grpc",
                    collapsed: undefined,
                    grpcId,
                    title: endpoint.name ?? stringifyEndpointPathParts(endpoint.path.parts),
                    method: endpoint.protocol?.methodType ?? "UNARY",
                    apiDefinitionId: this.apiDefinitionId,
                    availability: convertDocsAvailability(parentAvailability),
                    slug: grpcSlug.get(),
                    icon: undefined,
                    hidden: undefined,
                    authed: undefined,
                    viewers: undefined,
                    orphaned: undefined,
                    featureFlags: undefined
                });
            } else {
                const endpointId = this.#holder.getEndpointId(endpoint);
                if (endpointId == null) {
                    this.taskContext.logger.debug(
                        `Expected Endpoint ID for ${endpoint.id} at path: ${stringifyEndpointPathPartsWithMethod(endpoint.method, endpoint.path.parts)}. Got undefined.`
                    );
                    return;
                }
                if (this.#visitedEndpoints.has(endpointId)) {
                    return;
                }

                const endpointSlug = parentSlug.apply(endpoint);
                additionalChildren.push({
                    id: FernNavigation.V1.NodeId(`${this.apiDefinitionId}:${endpointId}`),
                    type: "endpoint",
                    collapsed: undefined,
                    method: endpoint.method,
                    endpointId,
                    apiDefinitionId: this.apiDefinitionId,
                    availability:
                        FernNavigation.V1.convertAvailability(endpoint.availability) ??
                        convertDocsAvailability(parentAvailability),
                    isResponseStream: endpoint.response?.type.type === "stream",
                    title: endpoint.name ?? stringifyEndpointPathParts(endpoint.path.parts),
                    slug: endpointSlug.get(),
                    icon: undefined,
                    hidden: this.hideChildren,
                    playground: undefined,
                    authed: undefined,
                    viewers: undefined,
                    orphaned: undefined,
                    featureFlags: undefined
                });
            }
        });

        pkg.websockets.forEach((webSocket) => {
            const webSocketId = this.#holder.getWebSocketId(webSocket);
            if (webSocketId == null) {
                this.taskContext.logger.error(`Expected WebSocket ID for ${webSocket.id}. Got undefined.`);
                return;
            }
            if (this.#visitedWebSockets.has(webSocketId)) {
                return;
            }
            additionalChildren.push({
                id: FernNavigation.V1.NodeId(`${this.apiDefinitionId}:${webSocketId}`),
                type: "webSocket",
                collapsed: undefined,
                webSocketId,
                title: webSocket.name ?? stringifyEndpointPathParts(webSocket.path.parts),
                slug: parentSlug.apply(webSocket).get(),
                icon: undefined,
                hidden: this.hideChildren,
                apiDefinitionId: this.apiDefinitionId,
                availability:
                    FernNavigation.V1.convertAvailability(webSocket.availability) ??
                    convertDocsAvailability(parentAvailability),
                playground: undefined,
                authed: undefined,
                viewers: undefined,
                orphaned: undefined,
                featureFlags: undefined,
                ...(webSocket.protocol != null ? { protocol: webSocket.protocol } : {})
            });
        });

        pkg.webhooks.forEach((webhook) => {
            const webhookId = this.#holder.getWebhookId(webhook);
            if (webhookId == null) {
                this.taskContext.logger.error(`Expected Webhook ID for ${webhook.id}. Got undefined.`);
                return;
            }
            if (this.#visitedWebhooks.has(webhookId)) {
                return;
            }
            additionalChildren.push({
                id: FernNavigation.V1.NodeId(`${this.apiDefinitionId}:${webhookId}`),
                type: "webhook",
                collapsed: undefined,
                webhookId,
                method: webhook.method,
                title: webhook.name ?? titleCase(webhook.id),
                slug: parentSlug.apply(webhook).get(),
                icon: undefined,
                hidden: this.hideChildren,
                apiDefinitionId: this.apiDefinitionId,
                availability:
                    FernNavigation.V1.convertAvailability(webhook.availability) ??
                    convertDocsAvailability(parentAvailability),
                authed: undefined,
                viewers: undefined,
                orphaned: undefined,
                featureFlags: undefined
            });
        });

        pkg.subpackages.forEach((subpackageId) => {
            if (this.#visitedSubpackages.has(subpackageId)) {
                return;
            }

            const subpackage = this.#holder.getSubpackageByIdOrLocator(subpackageId);
            if (subpackage == null) {
                // I'm not clear on how this line is reachable.
                // If the pkg.subpackages are subpackageIds, and not locators, doesn't that imply they've already been
                // resolved to an existing subpackage?
                this.taskContext.logger.error(`Subpackage ${subpackageId} not found in ${this.apiDefinitionId}`);
                return;
            }

            const slug = isSubpackage(subpackage) ? parentSlug.apply(subpackage) : parentSlug;
            const subpackageChildren = this.#convertApiDefinitionPackageId(subpackageId, slug, parentAvailability);
            const tagDescriptionPageId = this.createTagDescriptionPageId(subpackage);

            // Check if any endpoints from this subpackage were visited (explicitly listed in the layout).
            // This determines if the subpackage is relevant to the current API section.
            const subpackageHolder = this.#holder.subpackages.get(APIV1Read.SubpackageId(subpackageId));
            const hasVisitedEndpoints = subpackageHolder
                ? Array.from(subpackageHolder.endpoints.values()).some((endpoint) => {
                      const endpointId = this.#holder.getEndpointId(endpoint);
                      return endpointId != null && this.#visitedEndpoints.has(endpointId);
                  })
                : false;

            // Add subpackage if:
            // 1. It has children (unvisited endpoints/subpackages), OR
            // 2. It has a tag description page AND some of its endpoints were visited (relevant to this API section)
            // This prevents adding tag description pages for subpackages that are not relevant to the current API section.
            if (subpackageChildren.length > 0 || (tagDescriptionPageId != null && hasVisitedEndpoints)) {
                additionalChildren.push({
                    id: FernNavigation.V1.NodeId(`${this.apiDefinitionId}:${subpackageId}`),
                    type: "apiPackage",
                    collapsed: undefined,
                    children: subpackageChildren,
                    title: isSubpackage(subpackage)
                        ? (subpackage.displayName ?? titleCase(subpackage.name))
                        : this.apiSection.title,
                    slug: slug.get(),
                    icon: undefined,
                    hidden: this.hideChildren,
                    overviewPageId: tagDescriptionPageId,
                    ...this.#tagDescriptionProfileVars(tagDescriptionPageId),
                    collapsible: undefined,
                    collapsedByDefault: undefined,
                    availability: convertDocsAvailability(parentAvailability),
                    apiDefinitionId: this.apiDefinitionId,
                    pointsTo: undefined,
                    noindex: undefined,
                    playground: undefined,
                    authed: undefined,
                    viewers: undefined,
                    orphaned: undefined,
                    featureFlags: undefined
                } as ApiPackageNodeWithCollapsibleConfig);
            }
        });

        // Add GraphQL operations if they exist in the rootPackage
        // Group them by operation type (Queries, Mutations, Subscriptions)
        if (pkg.graphqlOperations != null && pkg.graphqlOperations.length > 0) {
            const graphqlSections = this.#convertGraphQLOperationsToSections(
                pkg.graphqlOperations,
                parentSlug,
                parentAvailability
            );
            additionalChildren.push(...graphqlSections);
        }

        // GraphQL types belong to the schema, not to any one package, so they are emitted once at
        // the API root. Emitting from whichever package happened to be converted first would nest
        // them under an unrelated REST tag and give them that tag's slug.
        if (pkg === this.#holder.api.rootPackage) {
            const graphqlTypesSection = this.#convertGraphQLTypesToSection(parentSlug, parentAvailability);
            if (graphqlTypesSection != null) {
                additionalChildren.push(graphqlTypesSection);
            }
            if (this.apiSection.types) {
                const apiTypesSection = this.#convertUnreferencedTypesToSection(parentSlug, parentAvailability);
                if (apiTypesSection != null) {
                    additionalChildren.push(apiTypesSection);
                }
            }
        }

        additionalChildren = this.mergeEndpointPairs(additionalChildren);

        if (this.apiSection.alphabetized) {
            additionalChildren = additionalChildren.sort((a, b) => {
                const aTitle = a.type === "endpointPair" ? a.nonStream.title : a.title;
                const bTitle = b.type === "endpointPair" ? b.nonStream.title : b.title;
                return aTitle.localeCompare(bTitle);
            });
        }

        if (this.apiSection.sortByAvailability != null) {
            additionalChildren = sortChildrenByAvailability(additionalChildren, this.apiSection.sortByAvailability);
        }

        return additionalChildren;
    }

    #convertGraphQLOperationsToSections(
        graphqlOperations: APIV1Read.GraphQlOperation[],
        parentSlug: FernNavigation.V1.SlugGenerator,
        parentAvailability?: docsYml.RawSchemas.Availability
    ): FernNavigation.V1.ApiPackageChild[] {
        // Group operations by namespace, then by type
        const operationsByNamespace: Record<string, Record<string, APIV1Read.GraphQlOperation[]>> = {};
        const operationsWithoutNamespace: Record<string, APIV1Read.GraphQlOperation[]> = {};

        for (const operation of graphqlOperations) {
            const operationId = APIV1Read.GraphQlOperationId(operation.id);
            if (this.#visitedGraphqlOperations.has(operationId)) {
                continue;
            }
            this.#visitedGraphqlOperations.add(operationId);

            const namespace = this.#graphqlNamespacesByOperationId.get(FdrAPI.GraphQlOperationId(operation.id));
            const operationType = operation.operationType;

            if (namespace != null) {
                if (operationsByNamespace[namespace] == null) {
                    operationsByNamespace[namespace] = {};
                }
                if (operationsByNamespace[namespace][operationType] == null) {
                    operationsByNamespace[namespace][operationType] = [];
                }
                operationsByNamespace[namespace][operationType].push(operation);
            } else {
                if (operationsWithoutNamespace[operationType] == null) {
                    operationsWithoutNamespace[operationType] = [];
                }
                operationsWithoutNamespace[operationType].push(operation);
            }
        }

        const sections: FernNavigation.V1.ApiPackageChild[] = [];
        const operationTypeOrder: APIV1Read.GraphQlOperationType[] = ["QUERY", "MUTATION", "SUBSCRIPTION"];
        const operationTypeLabels: Record<APIV1Read.GraphQlOperationType, string> = {
            QUERY: "Queries",
            MUTATION: "Mutations",
            SUBSCRIPTION: "Subscriptions"
        };

        // Create sections for operations grouped by namespace
        for (const [namespace, operationsByType] of Object.entries(operationsByNamespace)) {
            const namespaceSlug = parentSlug.append(kebabCase(namespace));
            const namespaceChildren: FernNavigation.V1.ApiPackageChild[] = [];

            for (const operationType of operationTypeOrder) {
                const operations = operationsByType[operationType];
                if (operations == null || operations.length === 0) {
                    continue;
                }

                const sectionTitle = operationTypeLabels[operationType];
                const sectionSlug = namespaceSlug.append(kebabCase(sectionTitle));

                const children = this.#buildFieldPathGroupedChildren(
                    operations,
                    sectionSlug,
                    parentAvailability,
                    operationType
                );

                const sectionNode = {
                    id: this.#idgen.get(`${this.apiDefinitionId}:graphql:${namespace}:${operationType}`),
                    type: "apiPackage",
                    collapsed: undefined,
                    children,
                    title: sectionTitle,
                    slug: sectionSlug.get(),
                    icon: undefined,
                    hidden: this.hideChildren,
                    overviewPageId: undefined,
                    collapsible: undefined,
                    collapsedByDefault: undefined,
                    availability: convertDocsAvailability(parentAvailability),
                    apiDefinitionId: this.apiDefinitionId,
                    pointsTo: undefined,
                    noindex: undefined,
                    playground: undefined,
                    authed: undefined,
                    viewers: undefined,
                    orphaned: undefined,
                    featureFlags: undefined
                } as ApiPackageNodeWithCollapsibleConfig;

                namespaceChildren.push(sectionNode);
            }

            const namespaceNode = {
                id: this.#idgen.get(`${this.apiDefinitionId}:graphql:namespace:${namespace}`),
                type: "apiPackage",
                collapsed: undefined,
                children: namespaceChildren,
                title: titleCase(namespace),
                slug: namespaceSlug.get(),
                icon: undefined,
                hidden: this.hideChildren,
                overviewPageId: undefined,
                collapsible: undefined,
                collapsedByDefault: undefined,
                availability: convertDocsAvailability(parentAvailability),
                apiDefinitionId: this.apiDefinitionId,
                pointsTo: undefined,
                noindex: undefined,
                playground: undefined,
                authed: undefined,
                viewers: undefined,
                orphaned: undefined,
                featureFlags: undefined
            } as ApiPackageNodeWithCollapsibleConfig;

            sections.push(namespaceNode);
        }

        // Create sections for operations without namespace (grouped by type, then by fieldPath)
        for (const operationType of operationTypeOrder) {
            const operations = operationsWithoutNamespace[operationType];
            if (operations == null || operations.length === 0) {
                continue;
            }

            const sectionTitle = operationTypeLabels[operationType];
            const sectionSlug = parentSlug.append(kebabCase(sectionTitle));

            const children = this.#buildFieldPathGroupedChildren(
                operations,
                sectionSlug,
                parentAvailability,
                operationType
            );

            const sectionNode = {
                id: this.#idgen.get(`${this.apiDefinitionId}:graphql:${operationType}`),
                type: "apiPackage",
                collapsed: undefined,
                children,
                title: sectionTitle,
                slug: sectionSlug.get(),
                icon: undefined,
                hidden: this.hideChildren,
                overviewPageId: undefined,
                collapsible: undefined,
                collapsedByDefault: undefined,
                availability: convertDocsAvailability(parentAvailability),
                apiDefinitionId: this.apiDefinitionId,
                pointsTo: undefined,
                noindex: undefined,
                playground: undefined,
                authed: undefined,
                viewers: undefined,
                orphaned: undefined,
                featureFlags: undefined
            } as ApiPackageNodeWithCollapsibleConfig;

            sections.push(sectionNode);
        }

        return sections;
    }

    /**
     * Builds the GraphQL types navigation: a single "Types" section holding one sub-section
     * per GraphQL kind, each with one page per named type declared with that kind. Every GraphQL
     * spec in the API section contributes to this one section.
     *
     * Slugs are `<api>/types/<kind>/<type-name>`. Type IDs are already namespace-prefixed by the
     * GraphQL converter, so same-named types from two schemas get distinct slugs.
     */
    #convertGraphQLTypesToSection(
        parentSlug: FernNavigation.V1.SlugGenerator,
        parentAvailability?: docsYml.RawSchemas.Availability
    ): FernNavigation.V1.ApiPackageChild | undefined {
        const typeIdsByCategory = new Map<FernNavigation.GraphQlTypeCategory, FdrAPI.TypeId[]>();
        for (const [typeIdRaw, category] of Object.entries(this.#graphqlTypeCategories)) {
            const typeId = FdrAPI.TypeId(typeIdRaw);
            if (this.#holder.api.types[typeId] == null) {
                continue;
            }
            const existing = typeIdsByCategory.get(category);
            if (existing != null) {
                existing.push(typeId);
            } else {
                typeIdsByCategory.set(category, [typeId]);
            }
        }

        if (typeIdsByCategory.size === 0) {
            return undefined;
        }

        const typesSlug = parentSlug.append(GRAPHQL_TYPES_URL_SLUG);
        const sections: FernNavigation.V1.ApiPackageChild[] = [];

        for (const { category, title, urlSlug } of GRAPHQL_TYPE_SECTIONS) {
            const typeIds = typeIdsByCategory.get(category);
            if (typeIds == null || typeIds.length === 0) {
                continue;
            }

            const sectionSlug = typesSlug.append(urlSlug);
            const children: FernNavigation.V1.ApiPackageChild[] = typeIds
                .map((typeId) => this.#buildGraphqlTypeChildNode(typeId, category, sectionSlug, parentAvailability))
                .filter(isNonNullish)
                .sort((a, b) => a.title.localeCompare(b.title));

            if (children.length === 0) {
                continue;
            }

            sections.push({
                id: this.#idgen.get(`${this.apiDefinitionId}:graphql:types:${category}`),
                type: "apiPackage",
                collapsed: undefined,
                children,
                title,
                slug: sectionSlug.get(),
                icon: undefined,
                hidden: this.hideChildren,
                overviewPageId: undefined,
                collapsible: undefined,
                collapsedByDefault: undefined,
                availability: convertDocsAvailability(parentAvailability),
                apiDefinitionId: this.apiDefinitionId,
                pointsTo: undefined,
                noindex: undefined,
                playground: undefined,
                authed: undefined,
                viewers: undefined,
                orphaned: undefined,
                featureFlags: undefined
            } as ApiPackageNodeWithCollapsibleConfig);
        }

        if (sections.length === 0) {
            return undefined;
        }

        return {
            id: this.#idgen.get(`${this.apiDefinitionId}:graphql:types`),
            type: "apiPackage",
            collapsed: undefined,
            children: sections,
            title: GRAPHQL_TYPES_TITLE,
            slug: typesSlug.get(),
            icon: undefined,
            hidden: this.hideChildren,
            overviewPageId: undefined,
            collapsible: undefined,
            collapsedByDefault: undefined,
            availability: convertDocsAvailability(parentAvailability),
            apiDefinitionId: this.apiDefinitionId,
            pointsTo: undefined,
            noindex: undefined,
            playground: undefined,
            authed: undefined,
            viewers: undefined,
            orphaned: undefined,
            featureFlags: undefined
        } as ApiPackageNodeWithCollapsibleConfig;
    }

    /**
     * Every type id an endpoint, WebSocket, webhook or GraphQL operation of the API reaches,
     * directly or through another type. Those types are documented inline on the operation
     * pages; the remainder (e.g. a schema-only spec such as TwiML, or a webhook payload the
     * spec never wires to an operation) is what `types: true` gives a page to.
     */
    #collectReferencedTypeIds(): Set<FdrAPI.TypeId> {
        const api = this.#holder.api;
        const referenced = new Set<FdrAPI.TypeId>();
        const queue: FdrAPI.TypeId[] = [];
        const visit = (typeId: FdrAPI.TypeId): void => {
            if (!referenced.has(typeId)) {
                referenced.add(typeId);
                queue.push(typeId);
            }
        };
        for (const pkg of [api.rootPackage, ...Object.values(api.subpackages)]) {
            pkg.endpoints.forEach((endpoint) =>
                FernNavigation.ApiTypeIdVisitor.visitEndpointDefinition(endpoint, visit)
            );
            pkg.websockets.forEach((channel) => FernNavigation.ApiTypeIdVisitor.visitWebSocketChannel(channel, visit));
            pkg.webhooks.forEach((webhook) => FernNavigation.ApiTypeIdVisitor.visitWebhookDefinition(webhook, visit));
            // GraphQL operations can reference non-GraphQL (REST) types; GraphQL's own types are filtered
            // out later via `#graphqlTypeCategories`, since they have their own section.
            pkg.graphqlOperations?.forEach((operation) =>
                FernNavigation.ApiTypeIdVisitor.visitGraphQlOperation(operation, visit)
            );
        }
        for (let typeId = queue.shift(); typeId != null; typeId = queue.shift()) {
            const type = api.types[typeId];
            if (type != null) {
                FernNavigation.ApiTypeIdVisitor.visitTypeDefinition(type, visit);
            }
        }
        return referenced;
    }

    /**
     * One "Types" section at the API root with a page per schema no operation references (see
     * {@link #collectReferencedTypeIds}). GraphQL types have their own section, and types the importer
     * lifted out of an inline schema (an enum or object declared inside another schema's property) are
     * shown nested on their parent's page; both are left out.
     */
    #convertUnreferencedTypesToSection(
        parentSlug: FernNavigation.V1.SlugGenerator,
        parentAvailability?: docsYml.RawSchemas.Availability
    ): FernNavigation.V1.ApiPackageChild | undefined {
        const referenced = this.#collectReferencedTypeIds();
        // A GraphQL schema in the same API already owns `<api>/types`; keep the two sections apart.
        const hasGraphqlTypes = Object.keys(this.#graphqlTypeCategories).length > 0;
        const typesSlug = parentSlug.append(hasGraphqlTypes ? API_SCHEMAS_URL_SLUG : API_TYPES_URL_SLUG);
        const usedSlugs = new Set<string>();
        const children: FernNavigation.V1.ApiPackageChild[] = Object.keys(this.#holder.api.types)
            .map((typeIdRaw) => FdrAPI.TypeId(typeIdRaw))
            .filter(
                (typeId) =>
                    !referenced.has(typeId) &&
                    this.#graphqlTypeCategories[typeId] == null &&
                    !this.#inlineTypeIds.has(typeId)
            )
            .sort((a, b) => {
                const titleA = this.#holder.api.types[a]?.displayName ?? this.#holder.api.types[a]?.name ?? a;
                const titleB = this.#holder.api.types[b]?.displayName ?? this.#holder.api.types[b]?.name ?? b;
                return titleA.localeCompare(titleB, "en") || a.localeCompare(b, "en");
            })
            .map((typeId) => this.#buildApiTypeChildNode(typeId, typesSlug, usedSlugs, parentAvailability))
            .filter(isNonNullish);

        if (children.length === 0) {
            return undefined;
        }

        return {
            id: this.#idgen.get(`${this.apiDefinitionId}:types`),
            type: "apiPackage",
            collapsed: undefined,
            children,
            title: hasGraphqlTypes ? API_SCHEMAS_TITLE : API_TYPES_TITLE,
            slug: typesSlug.get(),
            icon: undefined,
            hidden: this.hideChildren,
            overviewPageId: undefined,
            collapsible: undefined,
            collapsedByDefault: undefined,
            availability: convertDocsAvailability(parentAvailability),
            apiDefinitionId: this.apiDefinitionId,
            pointsTo: undefined,
            noindex: undefined,
            playground: undefined,
            authed: undefined,
            viewers: undefined,
            orphaned: undefined,
            featureFlags: undefined
        } as ApiPackageNodeWithCollapsibleConfig;
    }

    #buildApiTypeChildNode(
        typeId: FdrAPI.TypeId,
        sectionSlug: FernNavigation.V1.SlugGenerator,
        usedSlugs: Set<string>,
        parentAvailability?: docsYml.RawSchemas.Availability
    ): ApiTypeChildNode | undefined {
        const type = this.#holder.api.types[typeId];
        if (type == null) {
            return undefined;
        }
        const title = type.displayName ?? type.name ?? typeId;
        // Titles that kebab-case alike (`SayV2` / `Say_V2`) get a numeric suffix so no two pages share a URL.
        const baseSlug = kebabCase(title);
        let slug = baseSlug;
        for (let n = 2; usedSlugs.has(slug); n++) {
            slug = `${baseSlug}-${n}`;
        }
        usedSlugs.add(slug);
        return {
            id: this.#idgen.get(`${this.apiDefinitionId}:apiType:${typeId}`),
            type: "apiType",
            collapsed: undefined,
            typeId: FernNavigation.TypeId(typeId),
            title,
            slug: sectionSlug.append(slug).get(),
            icon: undefined,
            hidden: this.hideChildren,
            apiDefinitionId: this.apiDefinitionId,
            availability:
                FernNavigation.V1.convertAvailability(type.availability) ?? convertDocsAvailability(parentAvailability),
            authed: undefined,
            viewers: undefined,
            orphaned: undefined,
            featureFlags: undefined
        };
    }

    /**
     * One hidden "Errors" section at the API root with a page per distinct error the API declares,
     * keyed by name and status code. Each page lives at `<api>/errors/<error-name>`; a name declared
     * with more than one status code gets the status code appended (`<error-name>-<status>`) so every
     * page keeps its own URL. Wildcard (`4XX`) and unnamed declarations are left out.
     */
    #convertErrorsToSection(
        errors: DeclaredApiError[],
        canClaimSlug: (slug: FernNavigation.V1.Slug) => boolean
    ): FernNavigation.V1.ApiPackageChild | undefined {
        if (errors.length === 0) {
            return undefined;
        }
        const errorsSlug = this.#slug.append(API_ERRORS_URL_SLUG);
        if (!canClaimSlug(errorsSlug.get())) {
            return undefined;
        }
        const parentAvailability = this.apiSection.availability ?? this.parentAvailability;
        const children: ApiErrorChildNode[] = errors
            .filter(({ urlSlug }) => canClaimSlug(errorsSlug.append(urlSlug).get()))
            .map(({ name, statusCode, availability, urlSlug }) => ({
                id: this.#idgen.get(`${this.apiDefinitionId}:apiError:${statusCode}:${name}`),
                type: "apiError",
                collapsed: undefined,
                errorName: name,
                statusCode,
                title: name,
                slug: errorsSlug.append(urlSlug).get(),
                icon: undefined,
                hidden: true,
                apiDefinitionId: this.apiDefinitionId,
                availability:
                    FernNavigation.V1.convertAvailability(availability) ?? convertDocsAvailability(parentAvailability),
                authed: undefined,
                viewers: undefined,
                orphaned: undefined,
                featureFlags: undefined
            }));
        if (children.length === 0) {
            return undefined;
        }

        return {
            id: this.#idgen.get(`${this.apiDefinitionId}:errors`),
            type: "apiPackage",
            collapsed: undefined,
            children,
            title: API_ERRORS_TITLE,
            slug: errorsSlug.get(),
            icon: undefined,
            hidden: true,
            overviewPageId: undefined,
            collapsible: undefined,
            collapsedByDefault: undefined,
            availability: convertDocsAvailability(parentAvailability),
            apiDefinitionId: this.apiDefinitionId,
            pointsTo: undefined,
            noindex: undefined,
            playground: undefined,
            authed: undefined,
            viewers: undefined,
            orphaned: undefined,
            featureFlags: undefined
        } as ApiPackageNodeWithCollapsibleConfig;
    }

    /**
     * Every distinct error the API declares, keyed by name and status code, sorted by status code
     * then name, each with its URL segment and the endpoints that declare it. A name declared with
     * more than one status code gets the status code appended to its segment. Wildcard (`4XX`) and
     * unnamed declarations are left out.
     */
    #collectDeclaredErrors(endpointIds?: ReadonlySet<FernNavigation.V1.EndpointId>): DeclaredApiError[] {
        const api = this.#holder.api;
        const errors = new Map<string, Omit<DeclaredApiError, "urlSlug">>();
        for (const pkg of [api.rootPackage, ...Object.values(api.subpackages)]) {
            for (const endpoint of pkg.endpoints) {
                const endpointId = this.#holder.getEndpointId(endpoint);
                if (endpointIds != null && (endpointId == null || !endpointIds.has(endpointId))) {
                    continue;
                }
                for (const error of endpoint.errorsV2 ?? []) {
                    if (error.name == null || error.name.length === 0 || error.isWildcard === true) {
                        continue;
                    }
                    const key = `${error.statusCode}:${error.name}`;
                    let entry = errors.get(key);
                    if (entry == null) {
                        entry = {
                            name: error.name,
                            statusCode: error.statusCode,
                            availability: error.availability ?? undefined,
                            endpointIds: []
                        };
                        errors.set(key, entry);
                    }
                    if (endpointId != null && !entry.endpointIds.includes(endpointId)) {
                        entry.endpointIds.push(endpointId);
                    }
                }
            }
        }

        const statusCountByName = new Map<string, number>();
        for (const { name } of errors.values()) {
            statusCountByName.set(name, (statusCountByName.get(name) ?? 0) + 1);
        }
        const usedSlugs = new Set<string>();
        return [...errors.values()]
            .sort((a, b) => a.statusCode - b.statusCode || a.name.localeCompare(b.name, "en"))
            .map((error) => {
                const baseSlug =
                    (statusCountByName.get(error.name) ?? 0) > 1
                        ? `${kebabCase(error.name)}-${error.statusCode}`
                        : kebabCase(error.name);
                let urlSlug = baseSlug;
                for (let n = 2; usedSlugs.has(urlSlug); n++) {
                    urlSlug = `${baseSlug}-${n}`;
                }
                usedSlugs.add(urlSlug);
                return { ...error, urlSlug };
            });
    }

    /**
     * With `error-pages` off, a redirect from each error's page URL to the first endpoint page that
     * returns the error, or to the API reference home when none of them has a page. Links to pages
     * from a publish with the setting on (for example in a released SDK) keep landing somewhere
     * useful. The redirects are temporary, so turning the setting back on serves the pages again.
     */
    public addErrorPages(
        apiReferenceNode: FernNavigation.V1.ApiReferenceNode,
        ancestors: readonly FernNavigation.V1.NavigationNode[],
        canClaimPageSlug: (slug: FernNavigation.V1.Slug) => boolean
    ): ErrorPageRedirect[] {
        const enabled = this.apiSection.errorPages === true;
        const sharedViewers = [...ancestors, apiReferenceNode].findLast(
            (node) => FernNavigation.V1.hasMetadata(node) && (node.viewers?.length ?? 0) > 0
        );
        const pageViewers =
            sharedViewers != null && FernNavigation.V1.hasMetadata(sharedViewers)
                ? restrictedViewers(sharedViewers.viewers)
                : [];
        const apiIsGated = [...ancestors, apiReferenceNode].some(
            (node) =>
                FernNavigation.V1.hasMetadata(node) &&
                (node.authed === true || restrictedViewers(node.viewers).length > 0 || node.featureFlags != null)
        );
        const endpointIds = new Set<FernNavigation.V1.EndpointId>();
        const endpointSlugs = new Map<FernNavigation.V1.EndpointId, string>();
        FernNavigation.V1.traverseDF(apiReferenceNode, (node, parents) => {
            if (node.type !== "endpoint") {
                return;
            }
            const branch = [...parents.slice(1), node].filter(FernNavigation.V1.hasMetadata);
            if (branch.some((entry) => entry.hidden === true)) {
                return;
            }
            const gated = branch.some(
                (entry) =>
                    entry.authed === true || restrictedViewers(entry.viewers).length > 0 || entry.featureFlags != null
            );
            if (
                enabled &&
                branch.some((entry) => {
                    const viewers = restrictedViewers(entry.viewers);
                    return (
                        entry.featureFlags != null ||
                        (viewers.length > 0
                            ? pageViewers.length === 0 || !pageViewers.every((viewer) => viewers.includes(viewer))
                            : entry.authed === true && pageViewers.length === 0)
                    );
                })
            ) {
                return;
            }
            endpointIds.add(node.endpointId);
            if (!apiIsGated && !gated && !endpointSlugs.has(node.endpointId)) {
                endpointSlugs.set(node.endpointId, node.slug);
            }
        });
        const errors = this.#collectDeclaredErrors(enabled ? endpointIds : undefined);
        if (enabled) {
            const section = this.#convertErrorsToSection(errors, canClaimPageSlug);
            if (section != null) {
                apiReferenceNode.children.push(section);
            }
            return [];
        }
        const errorsSlug = this.#slug.append(API_ERRORS_URL_SLUG);
        const home = apiReferenceNode.slug;
        return errors.flatMap(({ urlSlug, endpointIds }) => {
            const source = errorsSlug.append(urlSlug).get();
            const destination = endpointIds.map((id) => endpointSlugs.get(id)).find(isNonNullish) ?? home;
            return [{ source: `/${source}`, destination: `/${destination}`, permanent: false }];
        });
    }

    #buildGraphqlTypeChildNode(
        typeId: FdrAPI.TypeId,
        typeCategory: FernNavigation.GraphQlTypeCategory,
        sectionSlug: FernNavigation.V1.SlugGenerator,
        parentAvailability?: docsYml.RawSchemas.Availability
    ): GraphqlTypeChildNode | undefined {
        const type = this.#holder.api.types[typeId];
        if (type == null) {
            return undefined;
        }
        const title = type.displayName ?? type.name ?? typeId;
        return {
            id: this.#idgen.get(`${this.apiDefinitionId}:graphqlType:${typeId}`),
            type: "graphqlType",
            collapsed: undefined,
            typeId: FernNavigation.TypeId(typeId),
            typeCategory,
            title,
            slug: sectionSlug.append(kebabCase(title)).get(),
            icon: undefined,
            hidden: this.hideChildren,
            apiDefinitionId: this.apiDefinitionId,
            availability:
                FernNavigation.V1.convertAvailability(type.availability) ?? convertDocsAvailability(parentAvailability),
            authed: undefined,
            viewers: undefined,
            orphaned: undefined,
            featureFlags: undefined
        };
    }

    // Single source of truth for constructing a GraphQL navigation child node. Callers pass
    // the fields that vary; the fixed shape (type, apiDefinitionId, authed, ...) and the
    // availability conversion live here. Optional fields left unset serialize as `undefined`,
    // matching the previous inline literals exactly — `hidden` is passed explicitly by every
    // caller so its original value (which may be `undefined`) is preserved verbatim.
    #buildGraphqlChildNode({
        id,
        operationType,
        graphqlOperationId,
        graphqlOperationIds,
        title,
        slug,
        availability,
        hidden,
        icon,
        playground,
        viewers,
        orphaned,
        featureFlags
    }: {
        id: GraphqlChildNode["id"];
        operationType: GraphqlChildNode["operationType"];
        graphqlOperationId: GraphqlChildNode["graphqlOperationId"];
        graphqlOperationIds?: GraphqlChildNode["graphqlOperationIds"];
        title: GraphqlChildNode["title"];
        slug: GraphqlChildNode["slug"];
        availability: docsYml.RawSchemas.Availability | undefined;
        hidden: GraphqlChildNode["hidden"];
        icon?: GraphqlChildNode["icon"];
        playground?: GraphqlChildNode["playground"];
        viewers?: GraphqlChildNode["viewers"];
        orphaned?: GraphqlChildNode["orphaned"];
        featureFlags?: GraphqlChildNode["featureFlags"];
    }): GraphqlChildNode {
        return {
            id,
            type: "graphql",
            collapsed: undefined,
            operationType,
            graphqlOperationId,
            graphqlOperationIds,
            apiDefinitionId: this.apiDefinitionId,
            availability: convertDocsAvailability(availability),
            title,
            slug,
            icon,
            hidden,
            playground,
            authed: undefined,
            viewers,
            orphaned,
            featureFlags
        };
    }

    #buildFieldPathGroupedChildren(
        operations: APIV1Read.GraphQlOperation[],
        parentSlug: FernNavigation.V1.SlugGenerator,
        parentAvailability: docsYml.RawSchemas.Availability | undefined,
        operationType: string
    ): FernNavigation.V1.ApiPackageChild[] {
        // Only group queries by fieldPath; mutations and subscriptions stay flat.
        // Maintain insertion order: groups appear at the position of their first member.
        const shouldGroup = operationType === "QUERY";

        const groupedByParent = new Map<string, APIV1Read.GraphQlOperation[]>();
        const insertionOrder: Array<
            { type: "group"; parentField: string } | { type: "flat"; operation: APIV1Read.GraphQlOperation }
        > = [];

        for (const operation of operations) {
            const parentField = getFieldPath(operation)?.[0];
            if (shouldGroup && parentField != null) {
                const group = groupedByParent.get(parentField);
                if (group != null) {
                    group.push(operation);
                } else {
                    groupedByParent.set(parentField, [operation]);
                    insertionOrder.push({ type: "group", parentField });
                }
            } else {
                insertionOrder.push({ type: "flat", operation });
            }
        }

        // Absorb parent operations into their matching groups. A parent operation
        // is a flat entry whose name matches a group's parentField and has no
        // fieldPath (e.g. query_geography with returnType GeographyQueries). It
        // becomes the group's representative so the page renders the namespace
        // type's fields rather than a single child operation.
        const parentOpsByGroup = new Map<string, APIV1Read.GraphQlOperation>();
        for (const entry of insertionOrder) {
            if (entry.type === "flat") {
                const name = getOperationName(entry.operation);
                if (groupedByParent.has(name) && getFieldPath(entry.operation) == null) {
                    parentOpsByGroup.set(name, entry.operation);
                }
            }
        }

        const children: FernNavigation.V1.ApiPackageChild[] = [];

        for (const entry of insertionOrder) {
            if (entry.type === "flat") {
                const leafName = getOperationName(entry.operation);
                // Skip parent operations that were absorbed into a group above.
                if (parentOpsByGroup.has(leafName)) {
                    continue;
                }
                const fieldPath = getFieldPath(entry.operation);
                let operationSlug = parentSlug;
                // Nest fieldPath segments as URL path components so that namespaced
                // slugs (e.g. /mutations/account/create) never collide with top-level
                // operations whose camelCase name kebab-cases identically (e.g.
                // /mutations/account-create from "accountCreate").
                if (fieldPath != null && fieldPath.length > 0) {
                    for (const segment of fieldPath) {
                        operationSlug = operationSlug.append(kebabCase(segment));
                    }
                }
                operationSlug = operationSlug.append(kebabCase(leafName));
                children.push(
                    this.#buildGraphqlChildNode({
                        id: FernNavigation.V1.NodeId(`${this.apiDefinitionId}:${entry.operation.id}`),
                        operationType: entry.operation.operationType,
                        graphqlOperationId: APIV1Read.GraphQlOperationId(entry.operation.id),
                        title: entry.operation.displayName ?? entry.operation.name ?? entry.operation.id,
                        slug: operationSlug.get(),
                        availability: parentAvailability,
                        hidden: this.hideChildren
                    })
                );
            } else {
                // Render the parent field as a single sidebar entry. If a parent
                // operation exists (returnType points at the namespace type), use it
                // as the representative so the page renders the namespace type's
                // fields. Otherwise fall back to the first child operation.
                const groupOps = groupedByParent.get(entry.parentField) ?? [];
                const parentOp = parentOpsByGroup.get(entry.parentField);
                const representativeOp = parentOp ?? groupOps[0];
                if (representativeOp == null) {
                    continue;
                }
                const fieldSlug = parentSlug.append(kebabCase(entry.parentField));
                children.push(
                    this.#buildGraphqlChildNode({
                        id: FernNavigation.V1.NodeId(`${this.apiDefinitionId}:${representativeOp.id}`),
                        operationType: representativeOp.operationType,
                        graphqlOperationId: APIV1Read.GraphQlOperationId(representativeOp.id),
                        graphqlOperationIds: groupOps.map((op) => APIV1Read.GraphQlOperationId(op.id)),
                        title: entry.parentField,
                        slug: fieldSlug.get(),
                        availability: parentAvailability,
                        hidden: this.hideChildren
                    })
                );
            }
        }

        return children;
    }

    #convertApiDefinitionPackageId(
        packageId: string | undefined,
        parentSlug: FernNavigation.V1.SlugGenerator,
        parentAvailability?: docsYml.RawSchemas.Availability
    ): FernNavigation.V1.ApiPackageChild[] {
        const pkg =
            packageId != null
                ? this.#holder.resolveSubpackage(this.#holder.getSubpackageByIdOrLocator(packageId))
                : undefined;

        if (pkg == null) {
            this.taskContext.logger.debug(cannotFindSubpackageByLocatorError(packageId || "unknown", []));
            return [];
        }

        // if an endpoint, websocket, webhook, or subpackage is not visited, add it to the additional children list
        return this.#convertApiDefinitionPackage(pkg, parentSlug, parentAvailability);
    }

    #convertPlaygroundSettings(
        playgroundSettings?: docsYml.RawSchemas.PlaygroundSettings
    ): FernNavigation.V1.PlaygroundSettings | undefined {
        return convertPlaygroundSettings(playgroundSettings);
    }

    private mergeEndpointPairs(children: FernNavigation.V1.ApiPackageChild[]): FernNavigation.V1.ApiPackageChild[] {
        return mergeEndpointPairs({
            children,
            findEndpointById: (endpointId: APIV1Read.EndpointId) => this.#holder.endpoints.get(endpointId),
            stringifyEndpointPathParts: (endpoint: APIV1Read.EndpointDefinition) =>
                stringifyEndpointPathParts(endpoint.path.parts),
            disableEndpointPairs: this.disableEndpointPairs,
            apiDefinitionId: this.apiDefinitionId
        });
    }

    private getFileId(filepath: AbsoluteFilePath): string {
        const fileId = this.collectedFileIds.get(filepath);
        if (fileId == null) {
            return this.taskContext.failAndThrow("Failed to locate file after uploading: " + filepath, undefined, {
                code: CliError.Code.InternalError
            });
        }
        return fileId;
    }

    private resolveIconFileId(
        iconPath: string | AbsoluteFilePath | undefined
    ): FernNavigation.V1.FileId | string | undefined {
        if (iconPath == null) {
            return undefined;
        }

        if (this.collectedFileIds.has(iconPath as AbsoluteFilePath)) {
            return `file:${this.getFileId(iconPath as AbsoluteFilePath)}` as FernNavigation.V1.FileId;
        }

        return iconPath as string;
    }
}
