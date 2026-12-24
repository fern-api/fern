import {
    AbstractAPIWorkspace,
    BaseOpenAPIWorkspace,
    FernDefinition,
    FernWorkspace,
    GraphQLSpec,
    getAPIDefinitionSettings,
    getOpenAPISettings,
    groupGraphQLSpecsByNamespace,
    IdentifiableSource,
    OpenAPISettings,
    OpenAPISpec,
    ProtobufSpec,
    Spec
} from "@fern-api/api-workspace-commons";
import { AsyncAPIConverter, AsyncAPIConverterContext } from "@fern-api/asyncapi-to-ir";
import { constructCasingsGenerator } from "@fern-api/casings-generator";
import { Audiences, generatorsYml } from "@fern-api/configuration";
import { mergeApiAndSpecSettings, parseOpenApiDefinitionSettingsSchema } from "@fern-api/configuration-loader";
import { extractErrorMessage, isNonNullish } from "@fern-api/core-utils";
import { FdrAPI } from "@fern-api/fdr-sdk";
import { RawSchemas } from "@fern-api/fern-definition-schema";
import { AbsoluteFilePath, cwd, dirname, join, RelativeFilePath, relativize } from "@fern-api/fs-utils";
import type { GraphQlOperationExamplesInput } from "@fern-api/graphql-to-fdr";
import { IntermediateRepresentation, serialization } from "@fern-api/ir-sdk";
import { mergeIntermediateRepresentation } from "@fern-api/ir-utils";
import { OpenApiIntermediateRepresentation } from "@fern-api/openapi-ir";
import { type ParseOpenAPIOptions, parse } from "@fern-api/openapi-ir-parser";
import {
    OpenAPI3_1Converter,
    OpenAPIConverterContext3_1,
    resolveOAuthEndpointReferences
} from "@fern-api/openapi-to-ir";
import { OpenRPCConverter, OpenRPCConverterContext3_1 } from "@fern-api/openrpc-to-ir";
import { CliError, TaskContext } from "@fern-api/task-context";

import { ErrorCollector } from "@fern-api/v3-importer-commons";
import { statSync } from "fs";
import { readFile } from "fs/promises";
import yaml from "js-yaml";
import { OpenAPIV3_1 } from "openapi-types";
import { v4 as uuidv4 } from "uuid";
import { loadOpenRpc } from "./loaders/index.js";
import { OpenAPILoader } from "./loaders/OpenAPILoader.js";
import { ProtobufIRGenerator } from "./protobuf/ProtobufIRGenerator.js";
import { getAllOpenAPISpecs } from "./utils/getAllOpenAPISpecs.js";
import { hashCacheKey, hashFilesWithLocalRefs, PersistentResultCache } from "./utils/PersistentResultCache.js";

export declare namespace OSSWorkspace {
    export interface Args extends AbstractAPIWorkspace.Args {
        allSpecs: Spec[];
        specs: (OpenAPISpec | ProtobufSpec)[];
    }

    export type Settings = BaseOpenAPIWorkspace.Settings;
}

// `structuredClone` rejects IR union values, which carry `_visit` methods; copy those by reference.
function cloneIntermediateRepresentation<T>(value: T): T {
    if (Array.isArray(value)) {
        return value.map(cloneIntermediateRepresentation) as T;
    }
    if (value == null || typeof value !== "object") {
        return value;
    }
    const clone: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
        clone[key] = cloneIntermediateRepresentation(entry);
    }
    return clone as T;
}

function getOrCreateCached<T>(cache: Map<string, Promise<T>>, key: string, create: () => Promise<T>): Promise<T> {
    let cached = cache.get(key);
    if (cached == null) {
        cached = create();
        cache.set(key, cached);
        cached.catch(() => {
            if (cache.get(key) === cached) {
                cache.delete(key);
            }
        });
    }
    return cached;
}

/** Restores `sourceDerivedGlobalHeaderNames`, which `FernDefinitionConverter` sets as non-enumerable. */
function withSourceDerivedGlobalHeaderNames(
    definition: FernDefinition,
    sourceDerivedGlobalHeaderNames: string[] | undefined
): FernDefinition {
    if (sourceDerivedGlobalHeaderNames != null) {
        Object.defineProperty(definition, "sourceDerivedGlobalHeaderNames", {
            configurable: true,
            enumerable: false,
            value: sourceDerivedGlobalHeaderNames,
            writable: true
        });
    }
    return definition;
}

/**
 * Collapses a boolean per-spec setting into a single workspace-level value.
 *
 * - If no spec explicitly defines the setting (all undefined) → returns undefined (defaults apply)
 * - If at least one spec defines it → returns true only if no spec explicitly sets it to false
 *   (undefined specs are treated as neutral / "don't care")
 *
 * This ensures that enabling a setting on a subset of specs works correctly,
 * without breaking users who don't set it at all. See https://github.com/fern-api/fern/issues/6408
 */
function collapseSpecBooleanSetting(
    specs: (OpenAPISpec | ProtobufSpec)[],
    getter: (settings: OpenAPISettings | undefined) => boolean | undefined
): boolean | undefined {
    const values = specs.map((spec) => getter(spec.settings));
    const hasAnyExplicit = values.some((v) => v != null);
    if (!hasAnyExplicit) {
        return undefined;
    }
    // If at least one spec explicitly defines the setting, treat undefined as neutral.
    // Only return false if a spec explicitly sets it to false.
    return values.every((v) => v == null || v === true);
}

function toRelativePath(raw: string, field: string): RelativeFilePath {
    try {
        return RelativeFilePath.of(raw);
    } catch {
        throw new CliError({
            message: `"${field}: ${raw}" must be a relative path, not an absolute one.`,
            code: CliError.Code.ConfigError
        });
    }
}

function convertRemoveDiscriminantsFromSchemas(
    specs: (OpenAPISpec | ProtobufSpec)[]
): generatorsYml.RemoveDiscriminantsFromSchemas {
    // If any spec has removeDiscriminantsFromSchemas set to Never, return Never
    if (
        specs.every(
            (spec) =>
                spec.settings?.removeDiscriminantsFromSchemas === generatorsYml.RemoveDiscriminantsFromSchemas.Never
        )
    ) {
        return generatorsYml.RemoveDiscriminantsFromSchemas.Never;
    }
    // Otherwise, return Always
    return generatorsYml.RemoveDiscriminantsFromSchemas.Always;
}

/** Bump when the shape of persisted results changes, so older entries are ignored. */
const PERSISTENT_CACHE_FORMAT_VERSION = 1;

interface PersistedIntermediateRepresentation {
    /** The IR in its serialized (wire) form; parsing it restores the `_visit` methods on union values. */
    ir: unknown;
    validationSummaries: ValidationSummary[];
}

interface ValidationSummary {
    level: "error" | "warn";
    message: string;
}

/**
 * Instance state that doesn't affect build output, left out of the persistent cache key. Everything
 * else on the instance (parser options, specs, config) is part of the key, so a new option can't
 * cause a stale hit.
 */
const RUNTIME_STATE_PROPERTIES = new Set<string>([
    "loader",
    "converter",
    "graphqlOperations",
    "graphqlTypes",
    "openApiSpecsCache",
    // Source ids are random per process; the source files are already keyed through `specs`.
    "sources",
    "hasWarnedOrphanedAuthSchemes",
    "intermediateRepresentationCache",
    "fernWorkspaceCache",
    "persistentResultCache"
]);

const IR_SERIALIZATION_OPTIONS = { unrecognizedObjectKeys: "passthrough", skipValidation: true } as const;

interface PersistedFernDefinition {
    definition: FernDefinition;
    sourceDerivedGlobalHeaderNames: string[] | undefined;
}

let cachedCliBuildId: string | undefined;

/** Identifies the running CLI build, so a reinstalled or rebuilt CLI doesn't reuse results from an older build. */
function getCliBuildId(): string {
    if (cachedCliBuildId == null) {
        const entrypoint = process.argv[1];
        try {
            const stats = entrypoint != null ? statSync(entrypoint) : undefined;
            cachedCliBuildId = `${entrypoint}:${stats?.size}:${stats?.mtimeMs}`;
        } catch {
            cachedCliBuildId = `${entrypoint}`;
        }
    }
    return cachedCliBuildId;
}

export class OSSWorkspace extends BaseOpenAPIWorkspace {
    public type: string = "oss";
    public readonly exposesSourceSpecs = true;
    public allSpecs: Spec[];
    public specs: (OpenAPISpec | ProtobufSpec)[];
    public sources: IdentifiableSource[];

    private loader: OpenAPILoader;
    private readonly parseOptions: Partial<ParseOpenAPIOptions>;
    private readonly groupMultiApiEnvironments: boolean;

    private graphqlOperations: Record<FdrAPI.GraphQlOperationId, FdrAPI.api.v1.register.GraphQlOperation> = {};
    private graphqlTypes: Record<FdrAPI.TypeId, FdrAPI.api.v1.register.TypeDefinition> = {};

    // Cache for protobuf → OpenAPI generation results, keyed by relativePathToDependency.
    // This avoids running buf generate twice when both toFernWorkspace() and
    // validateOSSWorkspace() need the same OpenAPI specs.
    private openApiSpecsCache: Map<string, Promise<OpenAPISpec[]>> = new Map();
    /** Guards the orphaned-`auth-schemes` warning so one command warns once. */
    private hasWarnedOrphanedAuthSchemes = false;
    // Set by `enableResultCaching()`, keyed by the call's arguments.
    private intermediateRepresentationCache: Map<string, Promise<IntermediateRepresentation>> | undefined;
    private fernWorkspaceCache: Map<string, Promise<FernWorkspace>> | undefined;
    // Set by `enablePersistentResultCaching()`.
    private persistentResultCache: PersistentResultCache | undefined;

    constructor({ allSpecs, specs, ...superArgs }: OSSWorkspace.Args) {
        const openapiSpecs = specs.filter((spec) => spec.type === "openapi" && spec.source.type === "openapi");
        super({
            ...superArgs,
            respectReadonlySchemas: collapseSpecBooleanSetting(specs, (s) => s?.respectReadonlySchemas),
            useReadVariantForResponses: collapseSpecBooleanSetting(specs, (s) => s?.useReadVariantForResponses),
            respectNullableSchemas: collapseSpecBooleanSetting(specs, (s) => s?.respectNullableSchemas),
            wrapReferencesToNullableInOptional: collapseSpecBooleanSetting(
                specs,
                (s) => s?.wrapReferencesToNullableInOptional
            ),
            removeDiscriminantsFromSchemas: convertRemoveDiscriminantsFromSchemas(specs),
            coerceOptionalSchemasToNullable: collapseSpecBooleanSetting(
                specs,
                (s) => s?.coerceOptionalSchemasToNullable
            ),
            coerceEnumsToLiterals: collapseSpecBooleanSetting(specs, (s) => s?.coerceEnumsToLiterals),
            onlyIncludeReferencedSchemas: collapseSpecBooleanSetting(specs, (s) => s?.onlyIncludeReferencedSchemas),
            inlinePathParameters: collapseSpecBooleanSetting(specs, (s) => s?.inlinePathParameters),
            objectQueryParameters: collapseSpecBooleanSetting(specs, (s) => s?.objectQueryParameters),
            useBytesForBinaryResponse: collapseSpecBooleanSetting(openapiSpecs, (s) => s?.useBytesForBinaryResponse),
            explodeMultipartArraysWithBrackets: collapseSpecBooleanSetting(
                openapiSpecs,
                (s) => s?.explodeMultipartArraysWithBrackets
            ),
            respectForwardCompatibleEnums: collapseSpecBooleanSetting(
                openapiSpecs,
                (s) => s?.respectForwardCompatibleEnums
            ),
            respectOptionalRequestBody: collapseSpecBooleanSetting(openapiSpecs, (s) => s?.respectOptionalRequestBody),
            inlineAllOfSchemas: collapseSpecBooleanSetting(specs, (s) => s?.inlineAllOfSchemas),
            resolveAliases: (() => {
                // Only collapse if at least one spec explicitly defines resolveAliases
                const values = specs.map((spec) => spec.settings?.resolveAliases);
                const hasAnyExplicit = values.some((v) => v != null);
                if (!hasAnyExplicit) {
                    return undefined;
                }
                // If any spec explicitly sets it to false, return false
                if (values.some((v) => v === false)) {
                    return false;
                }

                // Merge all except arrays into a single array
                const excepts = specs.flatMap((spec) =>
                    typeof spec.settings?.resolveAliases === "object" ? (spec.settings.resolveAliases.except ?? []) : []
                );
                return { except: excepts };
            })(),
            exampleGeneration: specs[0]?.settings?.exampleGeneration,
            groupEnvironmentsByHost: specs.some((spec) => spec.settings?.groupEnvironmentsByHost),
            multiServerStrategy: specs.find((spec) => spec.settings?.multiServerStrategy != null)?.settings
                ?.multiServerStrategy,
            inferDefaultEnvironment: collapseSpecBooleanSetting(specs, (s) => s?.inferDefaultEnvironment),
            defaultIntegerFormat: specs[0]?.settings?.defaultIntegerFormat,
            pathParameterOrder: specs[0]?.settings?.pathParameterOrder,
            coerceConstsTo: specs[0]?.settings?.coerceConstsTo,
            respectOperationIdWordBoundaries: collapseSpecBooleanSetting(
                specs,
                (s) => s?.respectOperationIdWordBoundaries
            )
        });
        this.specs = specs;
        this.allSpecs = allSpecs;
        this.sources = this.convertSpecsToIdentifiableSources(specs);
        this.loader = new OpenAPILoader(this.absoluteFilePath);
        this.groupMultiApiEnvironments = this.specs.some((spec) => spec.settings?.groupMultiApiEnvironments);
        const hasProtobufSpecs = specs.some((spec) => spec.type === "protobuf");
        this.parseOptions = {
            onlyIncludeReferencedSchemas: this.onlyIncludeReferencedSchemas,
            respectReadonlySchemas: this.respectReadonlySchemas,
            respectNullableSchemas: this.respectNullableSchemas,
            wrapReferencesToNullableInOptional: this.wrapReferencesToNullableInOptional,
            coerceOptionalSchemasToNullable: this.coerceOptionalSchemasToNullable,
            coerceEnumsToLiterals: this.coerceEnumsToLiterals,
            inlinePathParameters: this.inlinePathParameters,
            objectQueryParameters: this.objectQueryParameters,
            exampleGeneration: this.exampleGeneration,
            useBytesForBinaryResponse: this.useBytesForBinaryResponse,
            explodeMultipartArraysWithBrackets: this.explodeMultipartArraysWithBrackets,
            respectForwardCompatibleEnums: this.respectForwardCompatibleEnums,
            inlineAllOfSchemas: this.inlineAllOfSchemas,
            resolveAliases: this.resolveAliases,
            removeDiscriminantsFromSchemas: this.removeDiscriminantsFromSchemas,
            groupMultiApiEnvironments: this.groupMultiApiEnvironments,
            groupEnvironmentsByHost: this.groupEnvironmentsByHost,
            defaultIntegerFormat: this.defaultIntegerFormat,
            pathParameterOrder: this.pathParameterOrder,
            coerceConstsTo: this.coerceConstsTo,
            respectByteFormat: hasProtobufSpecs
        };
    }

    public getGraphqlOperations(): Record<FdrAPI.GraphQlOperationId, FdrAPI.api.v1.register.GraphQlOperation> {
        return this.graphqlOperations;
    }

    public getGraphqlTypes(): Record<FdrAPI.TypeId, FdrAPI.api.v1.register.TypeDefinition> {
        return this.graphqlTypes;
    }

    public getGraphqlOperationsCount(): number {
        return Object.keys(this.graphqlOperations).length;
    }

    public getGraphqlTypesCount(): number {
        return Object.keys(this.graphqlTypes).length;
    }

    public async processGraphQLSpecs(context: TaskContext): Promise<void> {
        const { GraphQLConverter } = await import("@fern-api/graphql-to-fdr");
        const graphqlSpecs = this.allSpecs.filter((spec): spec is GraphQLSpec => spec.type === "graphql");

        // Specs that share a namespace describe one schema (e.g. federated subgraphs owned by
        // different teams), so they are converted together rather than as independent schemas.
        for (const [, specs] of groupGraphQLSpecsByNamespace(graphqlSpecs)) {
            const filePaths = specs.map((spec) => spec.absoluteFilepath);
            try {
                const examples = (
                    await Promise.all(
                        specs.map((spec) => loadGraphQlExamples(spec.absoluteFilepathToExamples, context))
                    )
                )
                    .filter(isNonNullish)
                    .flat();
                const converter = new GraphQLConverter({
                    context,
                    filePath: filePaths,
                    namespace: specs[0]?.namespace,
                    examples
                });
                const result = await converter.convert();

                // Merge GraphQL operations and types into workspace
                Object.assign(this.graphqlOperations, result.graphqlOperations);
                Object.assign(this.graphqlTypes, result.types);
            } catch (error) {
                context.logger.error(
                    `Failed to process GraphQL spec(s) ${filePaths.join(", ")}:`,
                    extractErrorMessage(error)
                );
            }
        }
    }

    /**
     * Returns cached OpenAPI specs (including protobuf → OpenAPI conversions).
     * The expensive buf generate work is performed once per unique
     * relativePathToDependency and reused across getOpenAPIIr(),
     * getIntermediateRepresentation(), and workspace validation.
     */
    public getOpenAPISpecsCached({
        context,
        relativePathToDependency
    }: {
        context: TaskContext;
        relativePathToDependency?: RelativeFilePath;
    }): Promise<OpenAPISpec[]> {
        const key = relativePathToDependency ?? "";
        let cached = this.openApiSpecsCache.get(key);
        if (cached == null) {
            cached = getAllOpenAPISpecs({ context, specs: this.specs, relativePathToDependency });
            this.openApiSpecsCache.set(key, cached);
        }
        return cached;
    }

    public async getOpenAPIIr(
        {
            context,
            relativePathToDependency,
            loadAiExamples = false
        }: {
            context: TaskContext;
            relativePathToDependency?: RelativeFilePath;
            loadAiExamples?: boolean;
        },
        settings?: OSSWorkspace.Settings
    ): Promise<OpenApiIntermediateRepresentation> {
        const openApiSpecs = await this.getOpenAPISpecsCached({ context, relativePathToDependency });
        return parse({
            context,
            documents: await this.loader.loadDocuments({
                context,
                specs: openApiSpecs,
                loadAiExamples
            }),
            options: {
                ...settings,
                ...this.parseOptions
            }
        });
    }

    /**
     * The OpenAPI tags declared across this workspace's specs, keyed by tag name; when two
     * specs declare the same tag, the later spec wins. Equals `getOpenAPIIr().tags.tagsById`
     * but skips parsing the specs, which is what makes that call slow on large specs.
     */
    public async getOpenAPITags({
        context
    }: {
        context: TaskContext;
    }): Promise<OpenApiIntermediateRepresentation["tags"]["tagsById"]> {
        const specs = await this.getOpenAPISpecsCached({ context });
        const documents = await this.loader.loadDocuments({ context, specs });
        return Object.fromEntries(
            documents.flatMap((document) =>
                document.type === "openapi"
                    ? (document.value.tags ?? []).map((tag) => [
                          tag.name,
                          { id: tag.name, description: tag.description }
                      ])
                    : []
            )
        );
    }

    /**
     * @internal
     * @owner dsinghvi
     */
    /**
     * Memoizes `getIntermediateRepresentation()` and `toFernWorkspace()` on this workspace
     * for the rest of the process, so a command that resolves the same docs more than once
     * (`fern generate --docs` validates, then publishes) builds each API once. Only IR calls that
     * pass `cacheResult: true` are cached, so one-off IRs aren't kept in memory. Specs must not
     * change on disk while caching is enabled. Each IR caller gets its own clone, since the
     * docs resolver rewrites IR descriptions in place. Failed calls are not cached.
     */
    public enableResultCaching(): void {
        this.intermediateRepresentationCache ??= new Map();
        this.fernWorkspaceCache ??= new Map();
    }

    /** Drops the results cached by `enableResultCaching()` (so they can be garbage-collected) and stops caching. */
    public disableResultCaching(): void {
        this.intermediateRepresentationCache = undefined;
        this.fernWorkspaceCache = undefined;
    }

    /**
     * Persists `getIntermediateRepresentation()` (for calls that pass `cacheResult: true`) and the
     * definition behind `toFernWorkspace()` in `directory`, so a later CLI process (e.g. the next
     * `fern docs dev`) skips rebuilding unchanged APIs. Entries are keyed by the CLI build, the
     * call's arguments, the workspace config and a hash of every spec, override and overlay file
     * plus the local files they `$ref`. Specs with remote `$ref`s and non-OpenAPI specs aren't persisted.
     */
    public enablePersistentResultCaching({ directory }: { directory: AbsoluteFilePath }): void {
        this.persistentResultCache ??= new PersistentResultCache({ directory });
    }

    public async getIntermediateRepresentation(
        args: {
            context: TaskContext;
            audiences: Audiences;
            enableUniqueErrorsPerEndpoint: boolean;
            generateV1Examples: boolean;
            logWarnings: boolean;
            /** Reuse the result across calls once `enableResultCaching()` is on. */
            cacheResult?: boolean;
        },
        settings?: OSSWorkspace.Settings
    ): Promise<IntermediateRepresentation> {
        const cache = this.intermediateRepresentationCache;
        if (args.cacheResult !== true || (cache == null && this.persistentResultCache == null)) {
            return this.buildIntermediateRepresentation(args, settings);
        }
        const { context, cacheResult, ...cacheArgs } = args;
        if (cache == null) {
            return this.buildIntermediateRepresentationWithPersistentCache(args, { ...cacheArgs, settings }, settings);
        }
        const ir = await getOrCreateCached(cache, JSON.stringify({ ...cacheArgs, settings }), () =>
            this.buildIntermediateRepresentationWithPersistentCache(args, { ...cacheArgs, settings }, settings)
        );
        return cloneIntermediateRepresentation(ir);
    }

    private async buildIntermediateRepresentationWithPersistentCache(
        args: Parameters<OSSWorkspace["buildIntermediateRepresentation"]>[0],
        cacheArgs: Record<string, unknown>,
        settings: OSSWorkspace.Settings | undefined
    ): Promise<IntermediateRepresentation> {
        const persistentCache = this.persistentResultCache;
        const key = persistentCache != null ? await this.getPersistentCacheKey("ir", cacheArgs) : undefined;
        if (persistentCache == null || key == null) {
            return this.buildIntermediateRepresentation(args, settings);
        }
        const cached = await persistentCache.read(key);
        if (cached != null) {
            try {
                // Written by this method below from a successfully built IR.
                const persisted = JSON.parse(cached) as PersistedIntermediateRepresentation;
                const ir = serialization.IntermediateRepresentation.parseOrThrow(
                    persisted.ir,
                    IR_SERIALIZATION_OPTIONS
                );
                args.context.logger.debug(`Reusing cached API definition for ${this.getCacheLabel()}`);
                for (const { level, message } of persisted.validationSummaries) {
                    args.context.logger.log(
                        level,
                        `${message} (cached; edit the spec or delete ${persistentCache.getDirectory()} to see details)`
                    );
                }
                return ir;
            } catch (error) {
                args.context.logger.debug(`Ignoring unreadable cached API definition: ${extractErrorMessage(error)}`);
            }
        }
        const validationSummaries: ValidationSummary[] = [];
        const ir = await this.buildIntermediateRepresentation(args, settings, validationSummaries);
        // Serialize before returning: callers mutate the IR in place.
        const persisted: PersistedIntermediateRepresentation = {
            ir: serialization.IntermediateRepresentation.jsonOrThrow(ir, IR_SERIALIZATION_OPTIONS),
            validationSummaries
        };
        this.writePersistentCacheEntry({ context: args.context, key, contents: JSON.stringify(persisted) });
        return ir;
    }

    private writePersistentCacheEntry({
        context,
        key,
        contents
    }: {
        context: TaskContext;
        key: string;
        contents: string;
    }): void {
        // Not awaited: a cache write shouldn't delay the command, and a failed write is only a future cache miss.
        void this.persistentResultCache?.write(key, contents).catch((error: unknown) => {
            context.logger.debug(`Failed to write API definition cache: ${extractErrorMessage(error)}`);
        });
    }

    private getCacheLabel(): string {
        return this.workspaceName ?? this.absoluteFilePath;
    }

    private async getPersistentCacheKey(kind: string, args: Record<string, unknown>): Promise<string | undefined> {
        if (this.allSpecs.some((spec) => spec.type !== "openapi")) {
            return undefined;
        }
        const inputFiles = this.allSpecs.flatMap((spec) =>
            spec.type === "openapi"
                ? [
                      spec.absoluteFilepath,
                      ...[spec.absoluteFilepathToOverrides ?? []].flat(),
                      ...(spec.absoluteFilepathToOverlays != null ? [spec.absoluteFilepathToOverlays] : []),
                      ...(typeof spec.settings?.errorResponses?.schema === "string"
                          ? [AbsoluteFilePath.of(spec.settings.errorResponses.schema)]
                          : [])
                  ]
                : []
        );
        const inputsHash = await hashFilesWithLocalRefs(inputFiles);
        if (inputsHash == null) {
            return undefined;
        }
        const instanceState = Object.fromEntries(
            Object.entries(this).filter(([name]) => !RUNTIME_STATE_PROPERTIES.has(name))
        );
        try {
            return hashCacheKey({
                formatVersion: PERSISTENT_CACHE_FORMAT_VERSION,
                cliBuildId: getCliBuildId(),
                kind,
                args,
                instanceState,
                inputsHash
            });
        } catch {
            // Config that can't be serialized can't be keyed; build without the cache.
            return undefined;
        }
    }

    private async buildIntermediateRepresentation(
        {
            context,
            audiences,
            enableUniqueErrorsPerEndpoint,
            generateV1Examples,
            logWarnings
        }: {
            context: TaskContext;
            audiences: Audiences;
            enableUniqueErrorsPerEndpoint: boolean;
            generateV1Examples: boolean;
            logWarnings: boolean;
        },
        settings?: OSSWorkspace.Settings,
        validationSummaries?: ValidationSummary[]
    ): Promise<IntermediateRepresentation> {
        // Start protobuf IR generation in parallel with OpenAPI processing
        const protobufIRResultsPromise = this.generateAllProtobufIRs({ context });

        const specs = await this.getOpenAPISpecsCached({ context });
        const documents = await this.loader.loadDocuments({ context, specs });

        let authOverrides: RawSchemas.WithAuthSchema | undefined =
            this.generatorsConfiguration?.api?.auth != null ? { ...this.generatorsConfiguration?.api } : undefined;

        // This gate reads `auth`, not `auth-schemes` — see
        // `getOrphanedAuthSchemeWarning` for what that silently discards.
        this.warnOnOrphanedAuthSchemes(context);

        // Fallback: read auth/auth-schemes from the spec's overrides file if not in generators.yml
        if (authOverrides == null) {
            authOverrides = await getAuthFromOverrideFiles(specs);
        }
        const environmentOverrides =
            this.generatorsConfiguration?.api?.environments != null
                ? { ...this.generatorsConfiguration?.api }
                : undefined;
        if (environmentOverrides) {
            context.logger.trace("Using environment overrides from generators configuration");
        }

        const globalHeaderOverrides =
            this.generatorsConfiguration?.api?.headers != null ? { ...this.generatorsConfiguration?.api } : undefined;
        if (globalHeaderOverrides) {
            context.logger.trace("Using global header overrides from generators configuration");
        }

        let mergedIr: IntermediateRepresentation | undefined;

        const errorCollectors: ErrorCollector[] = [];

        for (const document of documents) {
            const absoluteFilepathToSpec = join(
                this.absoluteFilePath,
                RelativeFilePath.of(document.source?.file ?? "")
            );
            const relativeFilepathToSpec = relativize(cwd(), absoluteFilepathToSpec);

            const errorCollector = new ErrorCollector({ logger: context.logger, relativeFilepathToSpec });
            errorCollectors.push(errorCollector);

            let result: IntermediateRepresentation | undefined = undefined;

            switch (document.type) {
                case "openapi": {
                    const spec = document.value as OpenAPIV3_1.Document;
                    const namespace =
                        document.namespace ??
                        ((spec as Record<string, unknown>)["x-fern-sdk-namespace"] as string | undefined);
                    const converterContext = new OpenAPIConverterContext3_1({
                        namespace,
                        generationLanguage: "typescript",
                        logger: context.logger,
                        smartCasing: false,
                        spec,
                        exampleGenerationArgs: { disabled: false },
                        errorCollector,
                        authOverrides,
                        environmentOverrides,
                        globalHeaderOverrides,
                        enableUniqueErrorsPerEndpoint,
                        generateV1Examples,
                        settings: getOpenAPISettings({ options: document.settings, overrides: settings }),
                        documentBaseDir: dirname(absoluteFilepathToSpec)
                    });
                    const converter = new OpenAPI3_1Converter({ context: converterContext, audiences });
                    result = await converter.convert();
                    break;
                }
                case "asyncapi": {
                    const asyncApiNamespace =
                        document.namespace ??
                        ((document.value as unknown as Record<string, unknown>)["x-fern-sdk-namespace"] as
                            | string
                            | undefined);
                    const converterContext = new AsyncAPIConverterContext({
                        namespace: asyncApiNamespace,
                        generationLanguage: "typescript",
                        logger: context.logger,
                        smartCasing: false,
                        // biome-ignore lint/suspicious/noExplicitAny: allow explicit any
                        spec: document.value as any,
                        exampleGenerationArgs: { disabled: false },
                        errorCollector,
                        authOverrides,
                        enableUniqueErrorsPerEndpoint,
                        settings: getOpenAPISettings({ options: document.settings }),
                        generateV1Examples
                    });
                    const converter = new AsyncAPIConverter({ context: converterContext, audiences });
                    result = await converter.convert();
                    break;
                }
                default:
                    errorCollector.collect({
                        message: `Unsupported document type: ${document}`,
                        path: []
                    });
                    break;
            }

            const casingsGenerator = constructCasingsGenerator({
                generationLanguage: "typescript",
                keywords: undefined,
                smartCasing: false
            });

            if (result != null) {
                mergedIr =
                    mergedIr === undefined
                        ? result
                        : mergeIntermediateRepresentation(mergedIr, result, casingsGenerator);
            }
        }
        for (const spec of this.allSpecs) {
            if (spec.type === "openrpc") {
                const absoluteFilepathToSpec = spec.absoluteFilepath;
                const relativeFilepathToSpec = relativize(cwd(), absoluteFilepathToSpec);

                const errorCollector = new ErrorCollector({ logger: context.logger, relativeFilepathToSpec });
                errorCollectors.push(errorCollector);

                const converterContext = new OpenRPCConverterContext3_1({
                    namespace: spec.namespace,
                    generationLanguage: "typescript",
                    logger: context.logger,
                    smartCasing: false,
                    spec: await loadOpenRpc({
                        context,
                        absoluteFilePath: spec.absoluteFilepath,
                        absoluteFilePathToOverrides: spec.absoluteFilepathToOverrides
                    }),
                    exampleGenerationArgs: { disabled: false },
                    errorCollector,
                    enableUniqueErrorsPerEndpoint,
                    generateV1Examples,
                    settings: getOpenAPISettings()
                });

                const converter = new OpenRPCConverter({ context: converterContext, audiences });
                const result = await converter.convert();

                const casingsGenerator = constructCasingsGenerator({
                    generationLanguage: "typescript",
                    keywords: undefined,
                    smartCasing: false
                });

                if (result != null) {
                    mergedIr =
                        mergedIr === undefined
                            ? result
                            : mergeIntermediateRepresentation(mergedIr, result, casingsGenerator);
                }
            }
        }

        // Await and merge protobuf IR results (generated in parallel with OpenAPI processing)
        const protobufIRResults = await protobufIRResultsPromise;
        const protobufCasingsGenerator = constructCasingsGenerator({
            generationLanguage: "typescript",
            keywords: undefined,
            smartCasing: false
        });
        for (const ir of protobufIRResults) {
            mergedIr =
                mergedIr === undefined ? ir : mergeIntermediateRepresentation(mergedIr, ir, protobufCasingsGenerator);
        }

        for (const errorCollector of errorCollectors) {
            if (errorCollector.hasErrors()) {
                const errorStats = errorCollector.getErrorStats();
                const specInfo = errorCollector.relativeFilepathToSpec
                    ? ` for ${errorCollector.relativeFilepathToSpec}`
                    : "";

                if (errorStats.numErrors > 0) {
                    const message = `API validation${specInfo} completed with ${errorStats.numErrors} errors.`;
                    validationSummaries?.push({ level: "error", message });
                    context.logger.log("error", message);
                } else if (errorStats.numWarnings > 0 && logWarnings) {
                    const message = `API validation${specInfo} completed with ${errorStats.numWarnings} warnings.`;
                    validationSummaries?.push({ level: "warn", message });
                    context.logger.log("warn", message);
                }

                await errorCollector.logErrors({ logWarnings });
            }
        }

        if (mergedIr === undefined) {
            throw new CliError({
                message: "Failed to generate intermediate representation",
                code: CliError.Code.IrConversionError
            });
        }

        // Resolve OAuth endpoint references after all specs have been merged,
        // because the token endpoint may be in a different spec than the auth scheme.
        if (authOverrides != null) {
            mergedIr = resolveOAuthEndpointReferences({ ir: mergedIr, authOverrides });
        }

        return mergedIr;
    }

    private async generateAllProtobufIRs({ context }: { context: TaskContext }): Promise<IntermediateRepresentation[]> {
        const protobufSpecs = this.allSpecs.filter((spec): spec is ProtobufSpec => spec.type === "protobuf");
        if (protobufSpecs.length === 0) {
            return [];
        }

        // Process specs sequentially because ProtobufIRGenerator.generate()
        // runs `npm install -g` which is not safe to invoke concurrently.
        const results: IntermediateRepresentation[] = [];
        for (const spec of protobufSpecs) {
            try {
                const protobufIRGenerator = new ProtobufIRGenerator({ context });
                const protobufIRFilepath = await protobufIRGenerator.generate({
                    absoluteFilepathToProtobufRoot: spec.absoluteFilepathToProtobufRoot,
                    absoluteFilepathToProtobufTarget: spec.absoluteFilepathToProtobufTarget,
                    local: true,
                    deps: spec.dependencies
                });

                const result = await readFile(protobufIRFilepath, "utf-8");
                if (result != null) {
                    const serializedIr = serialization.IntermediateRepresentation.parse(JSON.parse(result), {
                        allowUnrecognizedEnumValues: true,
                        skipValidation: true
                    });
                    if (serializedIr.ok) {
                        results.push(serializedIr.value);
                        continue;
                    }
                    context.logger.log("error", "Failed to parse protobuf IR");
                }
            } catch (error) {
                context.logger.log("warn", "Failed to parse protobuf IR: " + error);
            }
        }

        return results;
    }

    /**
     * Emit the orphaned-`auth-schemes` warning, at most once per workspace.
     *
     * Called from BOTH `toFernWorkspace` and `getIntermediateRepresentation`,
     * because they are different entry points: `fern generate` and plain
     * `fern check` go through the former, and only `fern check --from-openapi`
     * reaches the latter (see `validateWorkspaces.ts`, where that branch is
     * gated on `directFromOpenapi`). Warning from only one of them meant the
     * customer who hits this bug — silently, on `fern generate` — saw nothing,
     * which is the entire failure mode.
     */
    private warnOnOrphanedAuthSchemes(context: TaskContext): void {
        if (this.hasWarnedOrphanedAuthSchemes) {
            return;
        }
        const warning = getOrphanedAuthSchemeWarning(this.generatorsConfiguration?.api);
        if (warning != null) {
            this.hasWarnedOrphanedAuthSchemes = true;
            context.logger.warn(warning);
        }
    }

    public async toFernWorkspace(
        { context }: { context: TaskContext },
        settings?: OSSWorkspace.Settings,
        specsOverride?: generatorsYml.ApiConfigurationV2SpecsSchema
    ): Promise<FernWorkspace> {
        // Before the `specsOverride` early return, not after: both generation
        // paths pass `generatorInvocation.apiOverride?.specs` into this method
        // (`runLocalGenerationForWorkspace.ts`, `runRemoteGenerationForAPIWorkspace.ts`),
        // so warning after the return meant any generator declaring
        // `apiOverride.specs` silently skipped it — the same class of
        // unreachability this change set out to fix. Safe here: the override
        // branch builds a temporary workspace and calls `getDefinition` on it,
        // never `toFernWorkspace`, so this cannot double-warn through the copy.
        this.warnOnOrphanedAuthSchemes(context);

        // If specs override is provided, create a temporary workspace with the override specs
        if (specsOverride != null) {
            return this.createWorkspaceWithSpecsOverride({ context }, specsOverride, settings);
        }

        const cache = this.fernWorkspaceCache;
        if (cache == null) {
            return this.buildFernWorkspace({ context }, settings);
        }
        return getOrCreateCached(cache, JSON.stringify(settings ?? null), () =>
            this.buildFernWorkspace({ context }, settings)
        );
    }

    private async buildFernWorkspace(
        { context }: { context: TaskContext },
        settings?: OSSWorkspace.Settings
    ): Promise<FernWorkspace> {
        // If auth is not in generators.yml and not in settings, try to read it from the spec's overrides files
        let effectiveSettings = settings;
        if (this.generatorsConfiguration?.api?.auth == null && settings?.auth == null) {
            const specs = await this.getOpenAPISpecsCached({ context });
            const authFromOverrides = await getAuthFromOverrideFiles(specs);
            if (authFromOverrides != null) {
                effectiveSettings = {
                    ...settings,
                    auth: authFromOverrides.auth as RawSchemas.ApiAuthSchema,
                    authSchemes: authFromOverrides["auth-schemes"] as Record<
                        string,
                        RawSchemas.AuthSchemeDeclarationSchema
                    >
                };
            }
        }

        const definition = await this.getDefinitionWithPersistentCache({ context }, effectiveSettings);
        return new FernWorkspace({
            absoluteFilePath: this.absoluteFilePath,
            workspaceName: this.workspaceName,
            generatorsConfiguration: this.generatorsConfiguration,
            dependenciesConfiguration: {
                dependencies: {}
            },
            definition,
            cliVersion: this.cliVersion,
            sources: this.sources
        });
    }

    private async getDefinitionWithPersistentCache(
        { context }: { context: TaskContext },
        settings: OSSWorkspace.Settings | undefined
    ): Promise<FernDefinition> {
        const persistentCache = this.persistentResultCache;
        const key = persistentCache != null ? await this.getPersistentCacheKey("definition", { settings }) : undefined;
        if (persistentCache == null || key == null) {
            return this.getDefinition({ context }, settings);
        }
        const cached = await persistentCache.read(key);
        if (cached != null) {
            try {
                // Written by this method below from a successfully built definition.
                const persisted = JSON.parse(cached) as PersistedFernDefinition;
                context.logger.debug(`Reusing cached Fern definition for ${this.getCacheLabel()}`);
                return withSourceDerivedGlobalHeaderNames(
                    persisted.definition,
                    persisted.sourceDerivedGlobalHeaderNames
                );
            } catch (error) {
                context.logger.debug(`Ignoring unreadable cached Fern definition: ${extractErrorMessage(error)}`);
            }
        }
        const definition = await this.getDefinition({ context }, settings);
        const persisted: PersistedFernDefinition = {
            definition,
            sourceDerivedGlobalHeaderNames: definition.sourceDerivedGlobalHeaderNames
        };
        this.writePersistentCacheEntry({ context, key, contents: JSON.stringify(persisted) });
        return definition;
    }

    public async getSourceSpecs(): Promise<Spec[]> {
        return this.allSpecs;
    }

    public async getAllSpecsForGenerator(
        specsOverride: generatorsYml.ApiConfigurationV2SpecsSchema | undefined
    ): Promise<Spec[]> {
        if (specsOverride == null) {
            return this.allSpecs;
        }
        const overrideSpecs = await this.convertSpecsOverrideToSpecs(specsOverride);
        return overrideSpecs.filter((spec) => spec.type !== "protobuf" || !spec.fromOpenAPI);
    }

    private async createWorkspaceWithSpecsOverride(
        { context }: { context: TaskContext },
        specsOverride: generatorsYml.ApiConfigurationV2SpecsSchema,
        settings?: OSSWorkspace.Settings
    ): Promise<FernWorkspace> {
        // Convert specsOverride to Spec[] format directly
        const overrideSpecs = await this.convertSpecsOverrideToSpecs(specsOverride);
        const overrideAllSpecs = overrideSpecs.filter((spec) => spec.type !== "protobuf" || !spec.fromOpenAPI);

        // Create a new temporary workspace with the override specs
        const tempWorkspace = new OSSWorkspace({
            allSpecs: overrideAllSpecs,
            specs: overrideSpecs.filter((spec) => spec.type === "openapi" || spec.type === "protobuf") as (
                | OpenAPISpec
                | ProtobufSpec
            )[],
            generatorsConfiguration: this.generatorsConfiguration,
            workspaceName: this.workspaceName,
            cliVersion: this.cliVersion,
            absoluteFilePath: this.absoluteFilePath,
            changelog: this.changelog
        });

        // Get the definition from the temporary workspace
        const definition = await tempWorkspace.getDefinition({ context }, settings);

        return new FernWorkspace({
            absoluteFilePath: this.absoluteFilePath,
            workspaceName: this.workspaceName,
            generatorsConfiguration: this.generatorsConfiguration,
            dependenciesConfiguration: {
                dependencies: {}
            },
            definition,
            cliVersion: this.cliVersion,
            sources: tempWorkspace.sources
        });
    }

    protected async convertSpecsOverrideToSpecs(
        specsOverride: generatorsYml.ApiConfigurationV2SpecsSchema
    ): Promise<Spec[]> {
        // Handle conjure schema case
        if (!Array.isArray(specsOverride)) {
            throw new CliError({
                message: "Conjure specs override is not yet supported",
                code: CliError.Code.InternalError
            });
        }

        const specs: Spec[] = [];

        for (const spec of specsOverride) {
            if (generatorsYml.isOpenApiSpecSchema(spec)) {
                if (typeof spec.openapi !== "string") {
                    throw new Error(
                        "Git remote sources are not supported in specs overrides. " +
                            `Please use a local path instead of the git source for repo '${spec.openapi.git.repo}'.`
                    );
                }
                const specPath = spec.openapi;
                const absoluteFilepath = join(this.absoluteFilePath, toRelativePath(specPath, "openapi"));
                // Handle both single override path and array of override paths
                let absoluteFilepathToOverrides: AbsoluteFilePath | AbsoluteFilePath[] | undefined;
                const specOverridePaths: AbsoluteFilePath[] = [];

                // Add spec-level overrides
                if (spec.overrides != null) {
                    if (Array.isArray(spec.overrides)) {
                        specOverridePaths.push(
                            ...spec.overrides.map((override) =>
                                join(this.absoluteFilePath, toRelativePath(override, "overrides"))
                            )
                        );
                    } else {
                        specOverridePaths.push(
                            join(this.absoluteFilePath, toRelativePath(spec.overrides, "overrides"))
                        );
                    }
                }

                // Set the final overrides array
                if (specOverridePaths.length > 0) {
                    absoluteFilepathToOverrides =
                        specOverridePaths.length === 1 ? specOverridePaths[0] : specOverridePaths;
                }
                const absoluteFilepathToOverlays = spec.overlays
                    ? join(this.absoluteFilePath, toRelativePath(spec.overlays, "overlays"))
                    : undefined;
                const settingsOverrides = mergeApiAndSpecSettings(
                    this.generatorsConfiguration?.api?.settings ?? parseOpenApiDefinitionSettingsSchema(undefined),
                    parseOpenApiDefinitionSettingsSchema(spec.settings)
                );

                // Create a minimal OpenAPI spec with default settings
                const openApiSpec: OpenAPISpec = {
                    type: "openapi",
                    absoluteFilepath,
                    absoluteFilepathToOverrides,
                    absoluteFilepathToOverlays,
                    settings: getAPIDefinitionSettings(settingsOverrides),
                    settingsOverrides:
                        settingsOverrides.respectPerSpecBasePath == null
                            ? undefined
                            : { respectPerSpecBasePath: settingsOverrides.respectPerSpecBasePath },
                    source: {
                        type: "openapi",
                        file: absoluteFilepath
                    },
                    namespace: spec.namespace ?? undefined
                };

                specs.push(openApiSpec);
            } else {
                // For now, only support OpenAPI specs override to keep it simple
                throw new CliError({
                    message: `Spec type override not yet supported. Only OpenAPI specs are currently supported in specs override.`,
                    code: CliError.Code.InternalError
                });
            }
        }

        return specs;
    }

    public getAbsoluteFilePaths(): AbsoluteFilePath[] {
        return [
            this.absoluteFilePath,
            ...this.allSpecs
                .flatMap((spec) => {
                    const mainPath =
                        spec.type === "protobuf" ? spec.absoluteFilepathToProtobufTarget : spec.absoluteFilepath;
                    // Handle both single override path and array of override paths
                    const overridePaths = Array.isArray(spec.absoluteFilepathToOverrides)
                        ? spec.absoluteFilepathToOverrides
                        : spec.absoluteFilepathToOverrides != null
                          ? [spec.absoluteFilepathToOverrides]
                          : [];
                    const examplesPath = spec.type === "graphql" ? spec.absoluteFilepathToExamples : undefined;
                    return [mainPath, ...overridePaths, ...(examplesPath != null ? [examplesPath] : [])];
                })
                .filter(isNonNullish)
        ];
    }

    public getSources(): IdentifiableSource[] {
        return this.sources;
    }

    private convertSpecsToIdentifiableSources(specs: (OpenAPISpec | ProtobufSpec)[]): IdentifiableSource[] {
        const seen = new Set<string>();
        const result: IdentifiableSource[] = [];
        return specs.reduce((acc, spec) => {
            const absoluteFilePath =
                spec.type === "protobuf" ? spec.absoluteFilepathToProtobufRoot : spec.absoluteFilepath;

            if (!seen.has(absoluteFilePath)) {
                seen.add(absoluteFilePath);
                acc.push({
                    type: spec.type,
                    id: uuidv4(),
                    absoluteFilePath,
                    absoluteFilePathToOverrides: spec.type === "openapi" ? spec.absoluteFilepathToOverrides : undefined
                });
            }

            return acc;
        }, result);
    }
}

async function loadGraphQlExamples(
    absoluteFilepathToExamples: AbsoluteFilePath | undefined,
    context: TaskContext
): Promise<GraphQlOperationExamplesInput[] | undefined> {
    if (absoluteFilepathToExamples == null) {
        return undefined;
    }
    try {
        const contents = (await readFile(absoluteFilepathToExamples)).toString();
        const parsed = yaml.load(contents);
        if (!Array.isArray(parsed)) {
            return undefined;
        }
        for (const entry of parsed) {
            if (typeof entry !== "object" || entry == null) {
                context.logger.warn(
                    `Skipping invalid entry in GraphQL examples file ${absoluteFilepathToExamples}: expected object`
                );
                continue;
            }
            if (typeof entry.operation !== "string") {
                context.logger.warn(
                    `Skipping entry in GraphQL examples file ${absoluteFilepathToExamples}: missing or invalid 'operation' field`
                );
                continue;
            }
            if (!Array.isArray(entry.examples)) {
                context.logger.warn(
                    `Skipping entry for operation '${entry.operation}' in ${absoluteFilepathToExamples}: 'examples' must be an array`
                );
                continue;
            }
        }
        const validEntries = parsed
            .filter(
                (entry): entry is { operation: string; operationType?: string; examples: unknown[] } =>
                    typeof entry === "object" &&
                    entry != null &&
                    typeof entry.operation === "string" &&
                    Array.isArray(entry.examples)
            )
            .map((entry) => {
                const validExamples = entry.examples.filter((ex: unknown) => {
                    if (
                        typeof ex !== "object" ||
                        ex == null ||
                        typeof (ex as Record<string, unknown>).query !== "string"
                    ) {
                        context.logger.warn(
                            `Skipping malformed example for operation '${entry.operation}' in ${absoluteFilepathToExamples}: missing or invalid 'query' field`
                        );
                        return false;
                    }
                    return true;
                });
                if (entry.operationType != null) {
                    const lower = entry.operationType.toLowerCase();
                    if (lower !== "query" && lower !== "mutation" && lower !== "subscription") {
                        context.logger.warn(
                            `Invalid operationType '${entry.operationType}' for operation '${entry.operation}' in ${absoluteFilepathToExamples}: must be 'query', 'mutation', or 'subscription'`
                        );
                    }
                }
                return { ...entry, examples: validExamples } as GraphQlOperationExamplesInput;
            })
            .filter((entry) => entry.examples.length > 0);
        return validEntries.length > 0 ? validEntries : undefined;
    } catch (error) {
        context.logger.error(
            `Failed to load GraphQL examples from ${absoluteFilepathToExamples}:`,
            extractErrorMessage(error)
        );
        return undefined;
    }
}

async function getAuthFromOverrideFiles(specs: Spec[]): Promise<RawSchemas.WithAuthSchema | undefined> {
    for (const spec of specs) {
        if (spec.type !== "openapi") {
            continue;
        }
        const overridePaths =
            spec.absoluteFilepathToOverrides == null
                ? []
                : Array.isArray(spec.absoluteFilepathToOverrides)
                  ? spec.absoluteFilepathToOverrides
                  : [spec.absoluteFilepathToOverrides];

        for (const overridePath of overridePaths) {
            try {
                const contents = (await readFile(overridePath)).toString();
                const parsed = yaml.load(contents) as Record<string, unknown> | null | undefined;
                if (parsed != null && parsed["auth"] != null) {
                    return {
                        auth: parsed["auth"] as RawSchemas.WithAuthSchema["auth"],
                        ...(parsed["auth-schemes"] != null
                            ? { "auth-schemes": parsed["auth-schemes"] as RawSchemas.WithAuthSchema["auth-schemes"] }
                            : {})
                    };
                }
            } catch {
                // ignore unreadable override files
            }
        }
    }
    return undefined;
}

/**
 * Warning text for an `auth-schemes` block that no `api.auth` selects, or
 * `undefined` when the configuration is fine.
 *
 * `getIntermediateRepresentation` only reads the `auth-schemes` block when
 * `api.auth` is set, so declaring schemes without selecting them discards the
 * whole block — `env:` overrides included — before the importer sees it. The
 * importer then re-derives auth from `components.securitySchemes`, which
 * carries no environment variable, and each generator applies its own default
 * name (the CLI generator `<BINARY>_TOKEN`). The result is a client reading an
 * environment variable the user never configured.
 *
 * Nothing about the config is invalid, so `fern check` stays clean and
 * generation succeeds — the bug is invisible by construction, which makes this
 * warning the only thing between the user and that outcome. Hence it is pulled
 * out here: the condition and the guidance are testable without standing up a
 * workspace.
 *
 * Warning rather than widening the gate is deliberate. `buildAuthSchemes`
 * returns early on the override path without selecting a scheme when `auth` is
 * absent, so admitting this config there would trade a wrong environment
 * variable for no auth at all; making it work needs the selection logic
 * settled, which changes behavior for every generator.
 */
export function getOrphanedAuthSchemeWarning(api: generatorsYml.APIDefinition | undefined): string | undefined {
    if (api?.auth != null) {
        return undefined;
    }
    const names = Object.keys(api?.["auth-schemes"] ?? {});
    const first = names[0];
    if (first == null) {
        return undefined;
    }
    return (
        `generators.yml declares auth-schemes (${names.join(", ")}) but no \`api.auth\`, ` +
        "so the entire auth-schemes block is ignored — including any `env:` overrides. " +
        `Add \`auth: ${first}\` under \`api\`` +
        (names.length > 1 ? ", or list them all under an `auth.any` key" : "") +
        ". Without it, auth is re-derived from the spec's securitySchemes and each " +
        "generator falls back to its own default environment variable name."
    );
}
