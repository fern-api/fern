import { Values } from "@fern-api/core-utils";
import { RawSchemas } from "@fern-api/fern-definition-schema";
import { AbsoluteFilePath } from "@fern-api/path-utils";

import { FernFiddle } from "@fern-fern/fiddle-sdk";
import { Audiences } from "../commons/index.js";
import { generatorsYml } from "../index.js";
import {
    ApiConfigurationV2SpecsSchema,
    ApiDefinitionSettingsSchema,
    GeneratorInvocationSchema,
    GeneratorsConfigurationSchema,
    OpenApiErrorResponsesSchema,
    OpenApiFilterSchema,
    ReadmeSchema,
    RemoveDiscriminantsFromSchemas
} from "./schemas/index.js";

export interface GeneratorsConfiguration {
    api?: APIDefinition;
    defaultGroup: string | undefined;
    /**
     * Aliases that map to multiple groups. When running `fern generate <alias>`,
     * all groups in the alias will be run.
     */
    groupAliases: Record<string, string[]>;
    reviewers: Reviewers | undefined;
    groups: GeneratorGroup[];
    whitelabel: FernFiddle.WhitelabelConfig | undefined;
    ai: generatorsYml.AiServicesSchema | undefined;
    replay: generatorsYml.ReplayConfigSchema | undefined;

    rawConfiguration: GeneratorsConfigurationSchema;
    absolutePathToConfiguration: AbsoluteFilePath;
}

export type APIDefinition = SingleNamespaceAPIDefinition | MultiNamespaceAPIDefinition | ConjureAPIDefinition;

export interface SingleNamespaceAPIDefinition
    extends RawSchemas.WithEnvironmentsSchema,
        RawSchemas.WithAuthSchema,
        RawSchemas.WithHeadersSchema {
    type: "singleNamespace";
    definitions: APIDefinitionLocation[];
    settings?: APIDefinitionSettings;
}

export interface MultiNamespaceAPIDefinition
    extends RawSchemas.WithEnvironmentsSchema,
        RawSchemas.WithAuthSchema,
        RawSchemas.WithHeadersSchema {
    type: "multiNamespace";
    rootDefinitions: APIDefinitionLocation[] | undefined;
    definitions: Record<string, APIDefinitionLocation[]>;
    settings?: APIDefinitionSettings;
}

export interface ConjureAPIDefinition
    extends RawSchemas.WithEnvironmentsSchema,
        RawSchemas.WithAuthSchema,
        RawSchemas.WithHeadersSchema {
    type: "conjure";
    pathToConjureDefinition: string;
    settings?: APIDefinitionSettings;
}

export interface APIDefinitionSettings {
    shouldUseTitleAsName: boolean | undefined;
    shouldUseUndiscriminatedUnionsWithLiterals: boolean | undefined;
    shouldUseIdiomaticRequestNames: boolean | undefined;
    asyncApiMessageNaming: "v1" | "v2" | undefined;
    shouldUseOptionalAdditionalProperties: boolean | undefined;
    coerceEnumsToLiterals: boolean | undefined;
    objectQueryParameters: boolean | undefined;
    respectReadonlySchemas: boolean | undefined;
    useReadVariantForResponses: boolean | undefined;
    respectNullableSchemas: boolean | undefined;
    onlyIncludeReferencedSchemas: boolean | undefined;
    inlinePathParameters: boolean | undefined;
    useBytesForBinaryResponse: boolean | undefined;
    respectForwardCompatibleEnums: boolean | undefined;
    respectOptionalRequestBody: boolean | undefined;
    filter: OpenApiFilterSchema | undefined;
    defaultFormParameterEncoding: "form" | "json" | undefined;
    explodeMultipartArraysWithBrackets: boolean | undefined;
    exampleGeneration: generatorsYml.OpenApiExampleGenerationSchema | undefined;
    additionalPropertiesDefaultsTo: boolean | undefined;
    typeDatesAsStrings: boolean | undefined;
    typeUuidAsUuid?: boolean;
    preserveSingleSchemaOneOf: boolean | undefined;
    preserveOneOfInAllOf: boolean | undefined;
    anyOfSiblingPropertiesAsObject: boolean | undefined;
    inlineAllOfSchemas: boolean | undefined;
    resolveAliases: generatorsYml.ResolveAliases | undefined;
    groupMultiApiEnvironments: boolean | undefined;
    baseUrlName: string | undefined;
    groupEnvironmentsByHost: boolean | undefined;
    multiServerStrategy: generatorsYml.MultiServerStrategy | undefined;
    inferDefaultEnvironment: boolean | undefined;
    wrapReferencesToNullableInOptional: boolean | undefined;
    coerceOptionalSchemasToNullable: boolean | undefined;
    removeDiscriminantsFromSchemas: RemoveDiscriminantsFromSchemas | undefined;
    pathParameterOrder: generatorsYml.PathParameterOrder | undefined;
    defaultIntegerFormat: generatorsYml.DefaultIntegerFormat | undefined;
    resolveSchemaCollisions: boolean | undefined;
    inferForwardCompatible: boolean | undefined;
    coerceConstsTo: "literals" | "enums" | "enums-coerceable-to-literals" | undefined;
    shouldInferDiscriminatedUnionBaseProperties: boolean | undefined;
    disambiguateRequestNames: boolean | undefined;
    ignoreTags: boolean | undefined;
    respectParameterContent: boolean | undefined;
    respectPerSpecBasePath: boolean | undefined;
    respectOperationIdWordBoundaries: boolean | undefined;
    namespacedErrors: boolean | undefined;
    errorResponses: OpenApiErrorResponsesSchema | undefined;
    /**
     * True when `errorResponses` was inherited from the API-wide `api.settings` rather than set on
     * the spec itself. The generated error body type and status-code errors are then declared once
     * in the root package and shared by every namespaced spec.
     */
    sharedErrorResponses: boolean | undefined;
}

export interface GitSource {
    repo: string;
    ref?: string;
    path: string;
}

export interface APIDefinitionLocation {
    schema: APIDefinitionSchema;
    origin: string | undefined;
    overrides: string | string[] | undefined;
    overlays: string | undefined;
    audiences: string[] | undefined;
    settings: APIDefinitionSettings | undefined;
    gitSource?: GitSource;
    /** Set to true when the path was resolved from a remote git source and is an absolute local path. */
    resolvedAbsolutePath?: boolean;
}

export type APIDefinitionSchema =
    | ProtoAPIDefinitionSchema
    | OSSAPIDefinitionSchema
    | OpenRPCDefinitionSchema
    | GraphQLDefinitionSchema;

export interface ProtoAPIDefinitionSchema {
    type: "protobuf";
    root: string;
    target: string;
    localGeneration: boolean;
    fromOpenAPI: boolean;
    dependencies: string[];
}

export interface OSSAPIDefinitionSchema {
    type: "oss";
    path: string;
    sourceType?: "openapi" | "asyncapi";
}

export interface OpenRPCDefinitionSchema {
    type: "openrpc";
    path: string;
}

export interface GraphQLDefinitionSchema {
    type: "graphql";
    path: string;
    examples: string | undefined;
}

/**
 * Resolved automation configuration with all fields populated.
 * Resolution order: generator → group → root → default (all true).
 */
export interface ResolvedAutomationConfig {
    generate: boolean;
    upgrade: boolean;
    preview: boolean;
    verify: boolean;
}

export interface GeneratorGroup {
    groupName: string;
    audiences: Audiences;
    generators: GeneratorInvocation[];
    reviewers: Reviewers | undefined;
}

export interface Reviewer {
    name: string;
}

export interface Reviewers {
    teams?: Reviewer[] | undefined;
    users?: Reviewer[] | undefined;
}

export interface GeneratorInvocation {
    raw?: GeneratorInvocationSchema;

    /** Resolved automation configuration (generator → group → root → default true). */
    automation: ResolvedAutomationConfig;
    name: string;
    sdkConfigTargetIndex?: number;
    /** Fully-qualified container image for local generation (e.g., `ghcr.io/myorg/fernapi/fern-typescript-sdk`). Undefined means use Docker Hub default. */
    containerImage: string | undefined;
    irVersionOverride: string | undefined;
    version: string;
    config: unknown;
    /**
     * Resolved `auto-generate-idempotency-key` value for this generator: the generator's own
     * `config.auto-generate-idempotency-key` when present, otherwise the API-level default from
     * `api.settings.auto-generate-idempotency-key`. Left as the raw boolean/object; normalized
     * into the IR downstream.
     */
    idempotencyKeyGenerationConfig?: unknown;
    /**
     * Raw `api.settings.webhook-signature` value from generators.yml: an API-wide webhook
     * signature scheme in the same shape as a Fern-definition webhook `signature` block.
     * Validated and normalized into the IR (`SdkConfig.webhookSignatureVerification`) downstream.
     */
    webhookSignatureConfig?: unknown;
    // Note this also includes a reviewers block for PR mode, it's from fiddle
    // and the same schema
    outputMode: FernFiddle.remoteGen.OutputMode;
    absolutePathToLocalOutput: AbsoluteFilePath | undefined;
    /**
     * Set when `output.location` is `fern-hosted`: this invocation's generated MCP server is
     * deployed to Fern's hosted platform after generation. `slug` is the user-configured URL
     * slug; when undefined it is derived from the generated server's metadata.
     */
    fernHostedOutput?: { slug: string | undefined };
    absolutePathToLocalSnippets: AbsoluteFilePath | undefined;
    keywords: string[] | undefined;
    smartCasing: boolean;
    smartCasingDigitWordBoundary: boolean;
    disableExamples: boolean;
    language: GenerationLanguage | undefined;
    publishMetadata: FernFiddle.remoteGen.PublishingMetadata | undefined;
    readme: ReadmeSchema | undefined;
    settings: ApiDefinitionSettingsSchema | undefined;
    /**
     * Override the API configuration for this generator.
     * When provided, these values take precedence over the top-level api configuration.
     */
    apiOverride?: {
        specs?: ApiConfigurationV2SpecsSchema;
        auth?: RawSchemas.ApiAuthSchema;
        "auth-schemes"?: Record<string, RawSchemas.AuthSchemeDeclarationSchema>;
        headers?: Record<string, RawSchemas.HttpHeaderSchema>;
    };
}

export const GenerationLanguage = {
    TYPESCRIPT: "typescript",
    JAVA: "java",
    PYTHON: "python",
    GO: "go",
    RUBY: "ruby",
    CSHARP: "csharp",
    SWIFT: "swift",
    PHP: "php",
    RUST: "rust",
    CLI: "cli"
} as const;

export type GenerationLanguage = Values<typeof GenerationLanguage>;

export function getPackageName({
    generatorInvocation
}: {
    generatorInvocation: GeneratorInvocation;
}): string | undefined {
    if (generatorInvocation.language === "go") {
        return getGoPackageName(generatorInvocation);
    }
    return generatorInvocation.outputMode._visit<string | undefined>({
        downloadFiles: () => undefined,
        github: (val) =>
            val.publishInfo?._visit<string | undefined>({
                maven: (val) => val.coordinate,
                npm: (val) => val.packageName,
                pypi: (val) => val.packageName,
                postman: () => undefined,
                rubygems: (val) => val.packageName,
                nuget: (val) => val.packageName,
                crates: (val) => val.packageName,
                _other: () => undefined
            }),
        githubV2: (val) =>
            val.publishInfo?._visit<string | undefined>({
                maven: (val) => val.coordinate,
                npm: (val) => val.packageName,
                pypi: (val) => val.packageName,
                postman: () => undefined,
                rubygems: (val) => val.packageName,
                nuget: (val) => val.packageName,
                crates: (val) => val.packageName,
                _other: () => undefined
            }),
        publish: () => undefined,
        publishV2: () => undefined,
        _other: () => undefined
    });
}

/**
 * Go doesn't use a central package manager; the Go Module Proxy simply uses the name
 * of the GitHub repository.
 */
function getGoPackageName(generatorInvocation: GeneratorInvocation): string | undefined {
    return generatorInvocation.outputMode._visit<string | undefined>({
        downloadFiles: () => undefined,
        github: (val) => `github.com/${val.owner}/${val.repo}`,
        githubV2: (val) => `github.com/${val.owner}/${val.repo}`,
        publish: () => undefined,
        publishV2: () => undefined,
        _other: () => undefined
    });
}
