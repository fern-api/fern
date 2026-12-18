import { generatorsYml } from "@fern-api/configuration";
import { assertNever } from "@fern-api/core-utils";
import { AbsoluteFilePath, dirname, join, RelativeFilePath, resolve } from "@fern-api/fs-utils";
import { parseRepository } from "@fern-api/github";
import { CliError, TaskContext } from "@fern-api/task-context";

import { FernFiddle } from "@fern-fern/fiddle-sdk";
import { readFile } from "fs/promises";
import path from "path";

import { addDefaultDockerOrgIfNotPresent, correctIncorrectDockerOrgWithWarning } from "./getGeneratorName.js";
import { resolveCliBannerFile } from "./resolveCliBannerFile.js";

function parseSpecSource(source: generatorsYml.SpecSourceSchema): {
    path: string;
    gitSource: generatorsYml.GitSource | undefined;
} {
    if (typeof source === "string") {
        return { path: source, gitSource: undefined };
    }
    return {
        path: source.git.path,
        gitSource: {
            repo: source.git.repo,
            ref: source.git.ref,
            path: source.git.path
        }
    };
}

/**
 * Union type representing any spec-level settings schema.
 * Used for parsing global api.settings which may contain settings from any spec type.
 */
type AnySpecSettingsSchema =
    | generatorsYml.OpenApiSettingsSchema
    | generatorsYml.AsyncApiSettingsSchema
    | generatorsYml.BaseApiSettingsSchema;

const UNDEFINED_API_DEFINITION_SETTINGS: generatorsYml.APIDefinitionSettings = {
    shouldUseTitleAsName: undefined,
    shouldUseUndiscriminatedUnionsWithLiterals: undefined,
    shouldUseIdiomaticRequestNames: undefined,
    asyncApiMessageNaming: undefined,
    onlyIncludeReferencedSchemas: undefined,
    shouldUseOptionalAdditionalProperties: undefined,
    coerceEnumsToLiterals: undefined,
    objectQueryParameters: undefined,
    respectReadonlySchemas: undefined,
    useReadVariantForResponses: undefined,
    respectNullableSchemas: undefined,
    inlinePathParameters: undefined,
    useBytesForBinaryResponse: undefined,
    respectForwardCompatibleEnums: undefined,
    respectOptionalRequestBody: undefined,
    filter: undefined,
    exampleGeneration: undefined,
    defaultFormParameterEncoding: undefined,
    explodeMultipartArraysWithBrackets: undefined,
    additionalPropertiesDefaultsTo: undefined,
    typeDatesAsStrings: undefined,
    preserveSingleSchemaOneOf: undefined,
    preserveOneOfInAllOf: undefined,
    anyOfSiblingPropertiesAsObject: undefined,
    inlineAllOfSchemas: undefined,
    resolveAliases: undefined,
    groupMultiApiEnvironments: undefined,
    baseUrlName: undefined,
    groupEnvironmentsByHost: undefined,
    multiServerStrategy: undefined,
    inferDefaultEnvironment: undefined,
    wrapReferencesToNullableInOptional: undefined,
    coerceOptionalSchemasToNullable: undefined,
    removeDiscriminantsFromSchemas: undefined,
    pathParameterOrder: undefined,
    defaultIntegerFormat: undefined,
    resolveSchemaCollisions: undefined,
    inferForwardCompatible: undefined,
    coerceConstsTo: undefined,
    shouldInferDiscriminatedUnionBaseProperties: undefined,
    disambiguateRequestNames: undefined,
    ignoreTags: undefined,
    respectParameterContent: undefined,
    respectPerSpecBasePath: undefined,
    respectOperationIdWordBoundaries: undefined,
    namespacedErrors: undefined,
    errorResponses: undefined,
    sharedErrorResponses: undefined
};

export async function convertGeneratorsConfiguration({
    absolutePathToGeneratorsConfiguration,
    rawGeneratorsConfiguration,
    context
}: {
    absolutePathToGeneratorsConfiguration: AbsoluteFilePath;
    rawGeneratorsConfiguration: generatorsYml.GeneratorsConfigurationSchema;
    context: TaskContext;
}): Promise<generatorsYml.GeneratorsConfiguration> {
    const maybeTopLevelMetadata = getOutputMetadata(rawGeneratorsConfiguration.metadata);
    const readme = rawGeneratorsConfiguration.readme;
    warnForDeprecatedConfiguration(context, rawGeneratorsConfiguration);

    const parsedApiConfiguration = await parseAPIConfiguration(rawGeneratorsConfiguration);
    // API-level idempotency-key default (`api.settings.auto-generate-idempotency-key`): applied to
    // every generator in this API unless the generator overrides it in its own `config`. Resolved
    // into the IR downstream.
    const apiConfiguration = rawGeneratorsConfiguration.api;
    const globalIdempotencyKeyGeneration =
        apiConfiguration != null && generatorsYml.isApiConfigurationV2Schema(apiConfiguration)
            ? apiConfiguration.settings?.["auto-generate-idempotency-key"]
            : undefined;
    const globalWebhookSignature =
        apiConfiguration != null && generatorsYml.isApiConfigurationV2Schema(apiConfiguration)
            ? apiConfiguration.settings?.["webhook-signature"]
            : undefined;
    return {
        absolutePathToConfiguration: absolutePathToGeneratorsConfiguration,
        api: parsedApiConfiguration,
        rawConfiguration: rawGeneratorsConfiguration,
        defaultGroup: rawGeneratorsConfiguration["default-group"],
        groupAliases: rawGeneratorsConfiguration.aliases ?? {},
        reviewers: rawGeneratorsConfiguration.reviewers,
        groups:
            rawGeneratorsConfiguration.groups != null
                ? await Promise.all(
                      Object.entries(rawGeneratorsConfiguration.groups).map(([groupName, group]) =>
                          convertGroup({
                              absolutePathToGeneratorsConfiguration,
                              groupName,
                              group,
                              maybeTopLevelMetadata,
                              maybeTopLevelReviewers: rawGeneratorsConfiguration.reviewers,
                              maybeRootAutomation: rawGeneratorsConfiguration.automation,
                              globalIdempotencyKeyGeneration,
                              globalWebhookSignature,
                              readme,
                              context
                          })
                      )
                  )
                : [],
        whitelabel:
            rawGeneratorsConfiguration.whitelabel != null && rawGeneratorsConfiguration.whitelabel.github != null
                ? {
                      github: rawGeneratorsConfiguration.whitelabel.github
                  }
                : undefined,
        ai: rawGeneratorsConfiguration.ai,
        replay: rawGeneratorsConfiguration.replay
    };
}

function parseDeprecatedApiDefinitionSettingsSchema(
    settings: generatorsYml.ApiDefinitionSettingsSchema | undefined
): generatorsYml.APIDefinitionSettings {
    return {
        ...UNDEFINED_API_DEFINITION_SETTINGS,
        shouldUseTitleAsName: settings?.["use-title"],
        shouldUseUndiscriminatedUnionsWithLiterals: settings?.unions === "v1",
        asyncApiMessageNaming: settings?.["message-naming"],
        respectNullableSchemas: settings?.["respect-nullable-schemas"],
        wrapReferencesToNullableInOptional: settings?.["wrap-references-to-nullable-in-optional"],
        coerceOptionalSchemasToNullable: settings?.["coerce-optional-schemas-to-nullable"],
        onlyIncludeReferencedSchemas: settings?.["only-include-referenced-schemas"],
        inlinePathParameters: settings?.["inline-path-parameters"],
        shouldUseIdiomaticRequestNames: settings?.["idiomatic-request-names"],
        removeDiscriminantsFromSchemas: parseRemoveDiscriminantsFromSchemas(
            settings?.["remove-discriminants-from-schemas"]
        ),
        pathParameterOrder: settings?.["path-parameter-order"]
    };
}

export function parseOpenApiDefinitionSettingsSchema(
    settings: generatorsYml.OpenApiSettingsSchema | undefined
): generatorsYml.APIDefinitionSettings {
    return {
        ...parseBaseApiDefinitionSettingsSchema(settings),
        shouldUseUndiscriminatedUnionsWithLiterals: settings?.["prefer-undiscriminated-unions-with-literals"],
        onlyIncludeReferencedSchemas: settings?.["only-include-referenced-schemas"],
        objectQueryParameters: settings?.["object-query-parameters"],
        respectReadonlySchemas: settings?.["respect-readonly-schemas"],
        useReadVariantForResponses: settings?.["use-read-variant-for-responses"],
        inlinePathParameters: settings?.["inline-path-parameters"],
        filter: settings?.filter,
        exampleGeneration: settings?.["example-generation"],
        defaultFormParameterEncoding: settings?.["default-form-parameter-encoding"],
        explodeMultipartArraysWithBrackets: settings?.["explode-multipart-arrays-with-brackets"],
        useBytesForBinaryResponse: settings?.["use-bytes-for-binary-response"],
        respectForwardCompatibleEnums: settings?.["respect-forward-compatible-enums"],
        respectOptionalRequestBody: settings?.["respect-optional-request-body"],
        additionalPropertiesDefaultsTo: settings?.["additional-properties-defaults-to"],
        typeDatesAsStrings: settings?.["type-dates-as-strings"],
        preserveSingleSchemaOneOf: settings?.["preserve-single-schema-oneof"],
        preserveOneOfInAllOf: settings?.["preserve-one-of-in-all-of"],
        anyOfSiblingPropertiesAsObject: settings?.["any-of-sibling-properties-as-object"],
        inlineAllOfSchemas: settings?.["inline-all-of-schemas"],
        resolveAliases: settings?.["resolve-aliases"],
        groupMultiApiEnvironments: settings?.["group-multi-api-environments"],
        baseUrlName: settings?.["base-url-name"],
        groupEnvironmentsByHost: settings?.["group-environments-by-host"],
        multiServerStrategy: settings?.["multi-server-strategy"],
        defaultIntegerFormat: settings?.["default-integer-format"],
        pathParameterOrder: settings?.["path-parameter-order"],
        shouldInferDiscriminatedUnionBaseProperties: settings?.["infer-discriminated-union-base-properties"],
        disambiguateRequestNames: settings?.["disambiguate-request-names"],
        ignoreTags: settings?.["ignore-tags"],
        respectParameterContent: settings?.["respect-parameter-content"],
        respectPerSpecBasePath: settings?.["respect-per-spec-base-path"],
        respectOperationIdWordBoundaries: settings?.["respect-operation-id-word-boundaries"],
        namespacedErrors: settings?.["namespaced-errors"],
        errorResponses: settings?.["error-responses"]
    };
}

function parseAsyncApiDefinitionSettingsSchema(
    settings: generatorsYml.AsyncApiSettingsSchema | undefined
): generatorsYml.APIDefinitionSettings {
    return {
        ...parseBaseApiDefinitionSettingsSchema(settings),
        asyncApiMessageNaming: settings?.["message-naming"]
    };
}

export function parseBaseApiDefinitionSettingsSchema(
    settings: AnySpecSettingsSchema | undefined
): generatorsYml.APIDefinitionSettings {
    return {
        ...UNDEFINED_API_DEFINITION_SETTINGS,
        shouldUseTitleAsName: settings?.["title-as-schema-name"],
        shouldUseIdiomaticRequestNames: settings?.["idiomatic-request-names"],
        shouldUseOptionalAdditionalProperties: settings?.["optional-additional-properties"],
        coerceEnumsToLiterals: settings?.["coerce-enums-to-literals"],
        respectNullableSchemas: settings?.["respect-nullable-schemas"],
        wrapReferencesToNullableInOptional: settings?.["wrap-references-to-nullable-in-optional"],
        coerceOptionalSchemasToNullable: settings?.["coerce-optional-schemas-to-nullable"],
        groupEnvironmentsByHost: settings?.["group-environments-by-host"],
        multiServerStrategy: settings?.["multi-server-strategy"],
        inferDefaultEnvironment: settings?.["infer-default-environment"],
        groupMultiApiEnvironments:
            settings != null && "group-multi-api-environments" in settings
                ? settings["group-multi-api-environments"]
                : undefined,
        removeDiscriminantsFromSchemas: parseRemoveDiscriminantsFromSchemas(
            settings?.["remove-discriminants-from-schemas"]
        ),
        pathParameterOrder: settings?.["path-parameter-order"],
        resolveSchemaCollisions: settings?.["resolve-schema-collisions"],
        inferForwardCompatible: settings?.["infer-forward-compatible"],
        coerceConstsTo: settings?.["coerce-consts-to"],
        typeUuidAsUuid: settings != null && "type-uuid-as-uuid" in settings ? settings["type-uuid-as-uuid"] : undefined,
        errorResponses: hasErrorResponsesSetting(settings) ? settings["error-responses"] : undefined
    };
}

function hasErrorResponsesSetting(
    settings: AnySpecSettingsSchema | undefined
): settings is generatorsYml.OpenApiSettingsSchema {
    return settings != null && "error-responses" in settings;
}

function parseRemoveDiscriminantsFromSchemas(
    option: string | undefined
): generatorsYml.RemoveDiscriminantsFromSchemas | undefined {
    if (option == null || option === "always") {
        return generatorsYml.RemoveDiscriminantsFromSchemas.Always;
    } else if (option === "never") {
        return generatorsYml.RemoveDiscriminantsFromSchemas.Never;
    }
    throw new CliError({
        message: `Unknown value for generators.yml API setting: remove-discriminants-from-schemas: ${option}`,
        code: CliError.Code.ConfigError
    });
}

/**
 * Merges settings with override precedence.
 * Higher-level settings override lower-level settings when explicitly defined.
 * Undefined values in higher-level settings don't override lower-level values.
 *
 * @param base - Base settings (lower priority)
 * @param override - Override settings (higher priority)
 * @returns Merged settings where override values take precedence over base values
 */
/**
 * Merges API-wide `api.settings` with a spec's own settings and records whether `error-responses`
 * is shared across specs (inherited from `api.settings`) or specific to this spec.
 */
export function mergeApiAndSpecSettings(
    apiSettings: generatorsYml.APIDefinitionSettings,
    specSettings: generatorsYml.APIDefinitionSettings
): generatorsYml.APIDefinitionSettings {
    const merged = mergeSettings(apiSettings, specSettings);
    return {
        ...merged,
        sharedErrorResponses:
            apiSettings.errorResponses != null && specSettings.errorResponses == null ? true : undefined
    };
}

export function mergeSettings(
    base: generatorsYml.APIDefinitionSettings,
    override: generatorsYml.APIDefinitionSettings
): generatorsYml.APIDefinitionSettings {
    return {
        ...base,
        ...Object.fromEntries(Object.entries(override).filter(([_, value]) => value !== undefined))
    } as generatorsYml.APIDefinitionSettings;
}

async function parseAPIConfigurationToApiLocations(
    apiConfiguration: generatorsYml.ApiConfigurationSchemaInternal | undefined,
    rawConfiguration: generatorsYml.GeneratorsConfigurationSchema,
    rootSettings: generatorsYml.APIDefinitionSettings
): Promise<generatorsYml.APIDefinitionLocation[]> {
    const apiDefinitions: generatorsYml.APIDefinitionLocation[] = [];

    if (apiConfiguration != null) {
        if (typeof apiConfiguration === "string") {
            apiDefinitions.push({
                schema: {
                    type: "oss",
                    path: apiConfiguration
                },
                origin: undefined,
                overrides: undefined,
                overlays: undefined,
                audiences: [],
                settings: rootSettings
            });
        } else if (generatorsYml.isRawProtobufAPIDefinitionSchema(apiConfiguration)) {
            const { path: rootPath, gitSource } = parseSpecSource(apiConfiguration.proto.root);
            apiDefinitions.push({
                schema: {
                    type: "protobuf",
                    root: rootPath,
                    target: apiConfiguration.proto.target ?? "",
                    localGeneration: apiConfiguration.proto["local-generation"] ?? false,
                    fromOpenAPI: apiConfiguration.proto["from-openapi"] ?? false,
                    dependencies: apiConfiguration.proto.dependencies ?? []
                },
                origin: undefined,
                overrides: apiConfiguration.proto.overrides,
                overlays: undefined,
                audiences: [],
                settings: rootSettings,
                gitSource
            });
        } else if (Array.isArray(apiConfiguration)) {
            for (const definition of apiConfiguration) {
                if (typeof definition === "string") {
                    apiDefinitions.push({
                        schema: {
                            type: "oss",
                            path: definition
                        },
                        origin: undefined,
                        overrides: undefined,
                        overlays: undefined,
                        audiences: [],
                        settings: rootSettings
                    });
                } else if (generatorsYml.isRawProtobufAPIDefinitionSchema(definition)) {
                    const { path: rootPath, gitSource } = parseSpecSource(definition.proto.root);
                    apiDefinitions.push({
                        schema: {
                            type: "protobuf",
                            root: rootPath,
                            target: definition.proto.target ?? "",
                            localGeneration: definition.proto["local-generation"] ?? false,
                            fromOpenAPI: definition.proto["from-openapi"] ?? false,
                            dependencies: definition.proto.dependencies ?? []
                        },
                        origin: undefined,
                        overrides: definition.proto.overrides,
                        overlays: undefined,
                        audiences: [],
                        settings: rootSettings,
                        gitSource
                    });
                } else {
                    apiDefinitions.push({
                        schema: {
                            type: "oss",
                            path: definition.path
                        },
                        origin: definition.origin,
                        overrides: definition.overrides,
                        overlays: undefined,
                        audiences: definition.audiences,
                        settings: mergeSettings(
                            rootSettings,
                            parseDeprecatedApiDefinitionSettingsSchema(definition.settings)
                        )
                    });
                }
            }
        } else {
            apiDefinitions.push({
                schema: {
                    type: "oss",
                    path: apiConfiguration.path
                },
                origin: apiConfiguration.origin,
                overrides: apiConfiguration.overrides,
                overlays: undefined,
                audiences: apiConfiguration.audiences,
                settings: mergeSettings(
                    rootSettings,
                    parseDeprecatedApiDefinitionSettingsSchema(apiConfiguration.settings)
                )
            });
        }
    } else {
        const deprecatedApiSettings = rawConfiguration[generatorsYml.API_SETTINGS_KEY];
        const openapi = rawConfiguration[generatorsYml.OPENAPI_LOCATION_KEY];
        const apiOrigin = rawConfiguration[generatorsYml.API_ORIGIN_LOCATION_KEY];
        const openapiOverrides = rawConfiguration[generatorsYml.OPENAPI_OVERRIDES_LOCATION_KEY];
        const asyncapi = rawConfiguration[generatorsYml.ASYNC_API_LOCATION_KEY];
        if (openapi != null) {
            if (typeof openapi === "string") {
                apiDefinitions.push({
                    schema: {
                        type: "oss",
                        path: openapi
                    },
                    origin: apiOrigin,
                    overrides: openapiOverrides,
                    overlays: undefined,
                    audiences: [],
                    settings: mergeSettings(
                        rootSettings,
                        parseDeprecatedApiDefinitionSettingsSchema(deprecatedApiSettings)
                    )
                });
            } else if (typeof openapi === "object") {
                apiDefinitions.push({
                    schema: {
                        type: "oss",
                        path: openapi.path
                    },
                    origin: openapi.origin,
                    overrides: openapi.overrides,
                    overlays: undefined,
                    audiences: [],
                    settings: mergeSettings(rootSettings, parseOpenApiDefinitionSettingsSchema(openapi.settings))
                });
            }
        }

        if (asyncapi != null) {
            apiDefinitions.push({
                schema: {
                    type: "oss",
                    path: asyncapi,
                    sourceType: "asyncapi"
                },
                origin: apiOrigin,
                overrides: undefined,
                overlays: undefined,
                audiences: [],
                settings: mergeSettings(rootSettings, parseDeprecatedApiDefinitionSettingsSchema(deprecatedApiSettings))
            });
        }
    }

    return apiDefinitions;
}

async function parseApiConfigurationV2Schema({
    apiConfiguration,
    rawConfiguration,
    apiSettings
}: {
    apiConfiguration: generatorsYml.ApiConfigurationV2Schema;
    rawConfiguration: generatorsYml.GeneratorsConfigurationSchema;
    apiSettings: generatorsYml.APIDefinitionSettings;
}): Promise<generatorsYml.APIDefinition> {
    const partialConfig = {
        "auth-schemes": rawConfiguration["auth-schemes"],
        ...apiConfiguration
    };

    if (generatorsYml.isConjureSchema(apiConfiguration.specs)) {
        return {
            type: "conjure",
            pathToConjureDefinition: apiConfiguration.specs.conjure,
            ...partialConfig,
            settings: apiSettings
        };
    }

    const rootDefinitions: generatorsYml.APIDefinitionLocation[] = [];
    const namespacedDefinitions: Record<string, generatorsYml.APIDefinitionLocation[]> = {};

    for (const spec of apiConfiguration.specs ?? []) {
        let definitionLocation: generatorsYml.APIDefinitionLocation;
        if (generatorsYml.isOpenApiSpecSchema(spec)) {
            const { path: specPath, gitSource } = parseSpecSource(spec.openapi);
            definitionLocation = {
                schema: {
                    type: "oss",
                    path: specPath
                },
                origin: spec.origin,
                overrides: spec.overrides,
                overlays: spec.overlays,
                audiences: [],
                settings: mergeApiAndSpecSettings(apiSettings, parseOpenApiDefinitionSettingsSchema(spec.settings)),
                gitSource
            };
        } else if (generatorsYml.isAsyncApiSpecSchema(spec)) {
            const { path: specPath, gitSource } = parseSpecSource(spec.asyncapi);
            definitionLocation = {
                schema: {
                    type: "oss",
                    path: specPath,
                    sourceType: "asyncapi"
                },
                origin: spec.origin,
                overrides: spec.overrides,
                overlays: undefined,
                audiences: [],
                settings: mergeSettings(apiSettings, parseAsyncApiDefinitionSettingsSchema(spec.settings)),
                gitSource
            };
        } else if (generatorsYml.isProtoSpecSchema(spec)) {
            const { path: rootPath, gitSource } = parseSpecSource(spec.proto.root);
            definitionLocation = {
                schema: {
                    type: "protobuf",
                    root: rootPath,
                    target: spec.proto.target ?? "",
                    localGeneration: spec.proto["local-generation"] ?? false,
                    fromOpenAPI: spec.proto["from-openapi"] ?? false,
                    dependencies: spec.proto.dependencies ?? []
                },
                origin: undefined,
                overrides: spec.proto.overrides,
                overlays: undefined,
                audiences: [],
                settings: apiSettings,
                gitSource
            };
        } else if (generatorsYml.isOpenRpcSpecSchema(spec)) {
            definitionLocation = {
                schema: {
                    type: "openrpc",
                    path: spec.openrpc
                },
                origin: undefined,
                overrides: spec.overrides,
                overlays: undefined,
                audiences: [],
                settings: apiSettings
            };
        } else if (generatorsYml.isGraphQLSpecSchema(spec)) {
            definitionLocation = {
                schema: {
                    type: "graphql",
                    path: spec.graphql,
                    examples: spec.examples
                },
                origin: spec.origin,
                overrides: spec.overrides,
                overlays: undefined,
                audiences: [],
                settings: apiSettings
            };
        } else {
            continue;
        }
        // Handle namespace for most specs, but use "name" for GraphQL specs
        const namespaceValue =
            generatorsYml.isGraphQLSpecSchema(spec) && "name" in spec
                ? spec.name
                : "namespace" in spec
                  ? spec.namespace
                  : undefined;
        if (namespaceValue != null) {
            namespacedDefinitions[namespaceValue] ??= [];
            // biome-ignore lint/style/noNonNullAssertion: allow
            namespacedDefinitions[namespaceValue]!.push(definitionLocation);
        } else {
            rootDefinitions.push(definitionLocation);
        }
    }

    // No namespaces
    if (Object.keys(namespacedDefinitions).length === 0) {
        return {
            type: "singleNamespace",
            definitions: rootDefinitions,
            ...partialConfig,
            settings: apiSettings
        };
    }
    // Yes namespaces
    return {
        type: "multiNamespace",
        rootDefinitions,
        definitions: namespacedDefinitions,
        ...partialConfig,
        settings: apiSettings
    };
}

async function parseAPIConfiguration(
    rawGeneratorsConfiguration: generatorsYml.GeneratorsConfigurationSchema
): Promise<generatorsYml.APIDefinition> {
    const apiConfiguration = rawGeneratorsConfiguration.api;

    if (apiConfiguration != null) {
        if (generatorsYml.isApiConfigurationV2Schema(apiConfiguration)) {
            // Parse api-level settings (global defaults for this API)
            const apiSettings = parseBaseApiDefinitionSettingsSchema(apiConfiguration.settings);
            return parseApiConfigurationV2Schema({
                apiConfiguration,
                rawConfiguration: rawGeneratorsConfiguration,
                apiSettings
            });
        }

        if (generatorsYml.isNamespacedApiConfiguration(apiConfiguration)) {
            const namespacedDefinitions: Record<string, generatorsYml.APIDefinitionLocation[]> = {};
            // No api-level settings for namespaced config, pass empty settings
            const emptySettings = {} as generatorsYml.APIDefinitionSettings;
            for (const [namespace, configuration] of Object.entries(apiConfiguration.namespaces)) {
                namespacedDefinitions[namespace] = await parseAPIConfigurationToApiLocations(
                    configuration,
                    rawGeneratorsConfiguration,
                    emptySettings
                );
            }
            return {
                type: "multiNamespace",
                rootDefinitions: undefined,
                definitions: namespacedDefinitions
            };
        }
    }

    // Legacy configuration without api v2 schema - no api-level settings
    const emptySettings = {} as generatorsYml.APIDefinitionSettings;
    return {
        type: "singleNamespace",
        definitions: await parseAPIConfigurationToApiLocations(
            apiConfiguration,
            rawGeneratorsConfiguration,
            emptySettings
        )
    };
}

async function convertGroup({
    absolutePathToGeneratorsConfiguration,
    groupName,
    group,
    maybeTopLevelMetadata,
    maybeTopLevelReviewers,
    maybeRootAutomation,
    globalIdempotencyKeyGeneration,
    globalWebhookSignature,
    readme,
    context
}: {
    absolutePathToGeneratorsConfiguration: AbsoluteFilePath;
    groupName: string;
    group: generatorsYml.GeneratorGroupSchema;
    maybeTopLevelMetadata: FernFiddle.OutputMetadata | undefined;
    maybeTopLevelReviewers: generatorsYml.ReviewersSchema | undefined;
    maybeRootAutomation: generatorsYml.AutomationSchema | undefined;
    globalIdempotencyKeyGeneration: unknown;
    globalWebhookSignature: unknown;
    readme: generatorsYml.ReadmeSchema | undefined;
    context: TaskContext;
}): Promise<generatorsYml.GeneratorGroup> {
    const maybeGroupLevelMetadata = getOutputMetadata(group.metadata);
    return {
        groupName,
        reviewers: group.reviewers,
        audiences:
            group.audiences == null
                ? { type: "all" }
                : {
                      type: "select",
                      audiences: group.audiences,
                      includeUntaggedEndpoints: group.untaggedEndpointsInAllAudiences ?? false
                  },
        generators: await Promise.all(
            group.generators.map((generator) =>
                convertGenerator({
                    absolutePathToGeneratorsConfiguration,
                    generator,
                    maybeTopLevelMetadata,
                    maybeGroupLevelMetadata,
                    maybeTopLevelReviewers,
                    maybeGroupLevelReviewers: group.reviewers,
                    maybeRootAutomation,
                    maybeGroupAutomation: group.automation,
                    globalIdempotencyKeyGeneration,
                    globalWebhookSignature,
                    readme,
                    context
                })
            )
        )
    };
}

/**
 * Separates an optional `@sha256:...` digest from an image name.
 *
 * Pinning by digest is how an immutable deployment is expressed: a tag can be repointed, a digest
 * cannot. The digest is carried on the image reference while the generator name stays clean, because
 * the name is also what IR version resolution is keyed on.
 */
export function splitImageDigest(
    imageName: string,
    context: TaskContext
): { name: string; digest: string | undefined } {
    const atIndex = imageName.indexOf("@");
    if (atIndex === -1) {
        return { name: imageName, digest: undefined };
    }

    const name = imageName.slice(0, atIndex);
    const digest = imageName.slice(atIndex + 1);

    // Rejected rather than passed through: an unusable digest that reaches the container runtime
    // fails with a runtime error that does not name generators.yml as the cause.
    if (!/^sha256:[0-9a-f]{64}$/.test(digest)) {
        context.failAndThrow(
            `Invalid image digest "${digest}" in generators.yml. ` +
                "A digest must look like sha256: followed by 64 lowercase hex characters."
        );
    }

    return { name, digest };
}

function getGeneratorNameAndImage(
    generator: generatorsYml.GeneratorInvocationSchema,
    context: TaskContext
): {
    normalizedName: string;
    containerImage: string | undefined;
} {
    if ("image" in generator) {
        // CustomGeneratorInvocationSchema — normalize the image name for IR version resolution
        // (FDR expects fully-qualified names like "fernapi/fern-typescript-sdk"), but use the
        // corrected (non-prefixed) name for the containerImage since the fernapi/ Docker Hub
        // org should not appear in custom registry paths.
        //
        // A digest is split off before normalization: it belongs to the image reference, not to the
        // generator identity, and IR version resolution must still see a clean name.
        const { name: imageNameWithoutDigest, digest } = splitImageDigest(generator.image.name, context);
        const correctedImageName = correctIncorrectDockerOrgWithWarning(imageNameWithoutDigest, context);
        const normalizedImageName = addDefaultDockerOrgIfNotPresent(correctedImageName);
        return {
            normalizedName: normalizedImageName,
            containerImage: `${generator.image.registry}/${correctedImageName}${digest != null ? `@${digest}` : ""}`
        };
    }
    // DefaultGeneratorInvocationSchema — apply Docker Hub org normalization.
    //
    // The digest is split off here too, and for the same reason as above: `normalizedName` is what
    // IR version resolution and the on-prem adapter cutover check are keyed on, and both match
    // exactly. A digest left glued to the name would miss every lookup, so a pinned adapter image
    // would run while being handed Fern's `GeneratorConfig` instead of SDK Config IR.
    const { name: nameWithoutDigest, digest } = splitImageDigest(generator.name, context);
    const correctedName = correctIncorrectDockerOrgWithWarning(nameWithoutDigest, context);
    const normalizedName = addDefaultDockerOrgIfNotPresent(correctedName);
    return {
        normalizedName,
        containerImage: digest != null ? `${normalizedName}@${digest}` : undefined
    };
}

async function convertGenerator({
    absolutePathToGeneratorsConfiguration,
    generator,
    maybeGroupLevelMetadata,
    maybeTopLevelMetadata,
    maybeGroupLevelReviewers,
    maybeTopLevelReviewers,
    maybeRootAutomation,
    maybeGroupAutomation,
    globalIdempotencyKeyGeneration,
    globalWebhookSignature,
    readme,
    context
}: {
    absolutePathToGeneratorsConfiguration: AbsoluteFilePath;
    generator: generatorsYml.GeneratorInvocationSchema;
    maybeGroupLevelMetadata: FernFiddle.OutputMetadata | undefined;
    maybeTopLevelMetadata: FernFiddle.OutputMetadata | undefined;
    maybeGroupLevelReviewers: generatorsYml.ReviewersSchema | undefined;
    maybeTopLevelReviewers: generatorsYml.ReviewersSchema | undefined;
    maybeRootAutomation: generatorsYml.AutomationSchema | undefined;
    maybeGroupAutomation: generatorsYml.AutomationSchema | undefined;
    globalIdempotencyKeyGeneration: unknown;
    globalWebhookSignature: unknown;
    readme: generatorsYml.ReadmeSchema | undefined;
    context: TaskContext;
}): Promise<generatorsYml.GeneratorInvocation> {
    const { normalizedName, containerImage } = getGeneratorNameAndImage(generator, context);
    const perGeneratorIdempotencyKeyGeneration =
        typeof generator.config === "object" && generator.config !== null
            ? (generator.config as { "auto-generate-idempotency-key"?: unknown })["auto-generate-idempotency-key"]
            : undefined;
    return {
        raw: generator,
        idempotencyKeyGenerationConfig: perGeneratorIdempotencyKeyGeneration ?? globalIdempotencyKeyGeneration,
        webhookSignatureConfig: globalWebhookSignature,
        automation: generatorsYml.resolveAutomationConfig({
            rootAutomation: maybeRootAutomation,
            groupAutomation: maybeGroupAutomation,
            generatorAutomation: generator.automation
        }),
        name: normalizedName,
        containerImage,
        version: generator.version,
        config: await resolveCliBannerFile({
            generatorName: normalizedName,
            config: generator.config,
            absolutePathToGeneratorsConfiguration
        }),
        outputMode: await convertOutputMode({
            absolutePathToGeneratorsConfiguration,
            generator,
            maybeGroupLevelMetadata,
            maybeTopLevelMetadata,
            maybeGroupLevelReviewers,
            maybeTopLevelReviewers
        }),
        keywords: generator.keywords,
        smartCasing: generator["smart-casing"] ?? true,
        smartCasingDigitWordBoundary: generator["smart-casing-digit-word-boundary"] ?? false,
        disableExamples: generator["disable-examples"] ?? false,
        absolutePathToLocalOutput:
            generator.output?.location === "local-file-system"
                ? resolve(dirname(absolutePathToGeneratorsConfiguration), generator.output.path)
                : undefined,
        fernHostedOutput: generator.output?.location === "fern-hosted" ? { slug: generator.output.slug } : undefined,
        absolutePathToLocalSnippets:
            generator.snippets?.path != null
                ? resolve(dirname(absolutePathToGeneratorsConfiguration), generator.snippets.path)
                : undefined,
        language: getLanguageFromGeneratorName(normalizedName),
        irVersionOverride: generator["ir-version"] ?? undefined,
        publishMetadata: getPublishMetadata({ generatorInvocation: generator }),
        readme,
        settings: generator.api?.settings ?? undefined,
        apiOverride: getApiOverride({ generator })
    };
}

function getApiOverride({
    generator
}: {
    generator: generatorsYml.GeneratorInvocationSchema;
}): generatorsYml.GeneratorInvocation["apiOverride"] {
    // Generator-level overrides take priority
    if (
        generator.api?.specs != null ||
        generator.api?.auth != null ||
        generator.api?.["auth-schemes"] != null ||
        generator.api?.headers != null
    ) {
        return {
            specs: generator.api?.specs,
            auth: generator.api?.auth,
            "auth-schemes": generator.api?.["auth-schemes"],
            headers: generator.api?.headers
        };
    }

    return undefined;
}

function getPublishMetadata({
    generatorInvocation
}: {
    generatorInvocation: generatorsYml.GeneratorInvocationSchema;
}): FernFiddle.PublishingMetadata | undefined {
    const publishMetadata = generatorInvocation["publish-metadata"];
    if (publishMetadata != null) {
        return {
            packageDescription: publishMetadata["package-description"],
            publisherEmail: publishMetadata.email,
            publisherName: publishMetadata.author,
            referenceUrl: publishMetadata["reference-url"]
        };
    } else if (generatorInvocation.metadata != null) {
        return {
            packageDescription: generatorInvocation.metadata["package-description"],
            publisherEmail: generatorInvocation.metadata.email,
            publisherName: generatorInvocation.metadata.author,
            referenceUrl: generatorInvocation.metadata["reference-url"]
        };
    }
    return undefined;
}

function _getPypiMetadata({
    pypiOutputMetadata,
    maybeGroupLevelMetadata,
    maybeTopLevelMetadata
}: {
    pypiOutputMetadata: generatorsYml.PypiOutputMetadataSchema | undefined;
    maybeGroupLevelMetadata: FernFiddle.OutputMetadata | undefined;
    maybeTopLevelMetadata: FernFiddle.OutputMetadata | undefined;
}): FernFiddle.PypiMetadata | undefined {
    let maybePyPiMetadata: FernFiddle.PypiMetadata | undefined;
    if (pypiOutputMetadata != null) {
        maybePyPiMetadata = getPyPiMetadata(pypiOutputMetadata);
        maybePyPiMetadata = { ...maybeTopLevelMetadata, ...maybeGroupLevelMetadata, ...maybePyPiMetadata };
    }
    return maybePyPiMetadata;
}

function _getReviewers({
    topLevelReviewers,
    groupLevelReviewers,
    outputModeReviewers
}: {
    topLevelReviewers: generatorsYml.ReviewersSchema | undefined;
    groupLevelReviewers: generatorsYml.ReviewersSchema | undefined;
    outputModeReviewers: generatorsYml.ReviewersSchema | undefined;
}): FernFiddle.GithubPullRequestReviewer[] {
    const teamNames = new Set<string>();
    const userNames = new Set<string>();

    const reviewers: FernFiddle.GithubPullRequestReviewer[] = [];

    const allTeamReviewers = [
        ...(topLevelReviewers?.teams ?? []),
        ...(groupLevelReviewers?.teams ?? []),
        ...(outputModeReviewers?.teams ?? [])
    ];
    const allUserReviewers = [
        ...(topLevelReviewers?.users ?? []),
        ...(groupLevelReviewers?.users ?? []),
        ...(outputModeReviewers?.users ?? [])
    ];

    for (const team of allTeamReviewers) {
        if (!teamNames.has(team.name)) {
            reviewers.push(FernFiddle.GithubPullRequestReviewer.team({ name: team.name }));
            teamNames.add(team.name);
        }
    }

    for (const user of allUserReviewers) {
        if (!userNames.has(user.name)) {
            reviewers.push(FernFiddle.GithubPullRequestReviewer.user({ name: user.name }));
            userNames.add(user.name);
        }
    }

    return reviewers;
}

async function convertOutputMode({
    absolutePathToGeneratorsConfiguration,
    generator,
    maybeGroupLevelMetadata = {},
    maybeTopLevelMetadata = {},
    maybeGroupLevelReviewers,
    maybeTopLevelReviewers
}: {
    absolutePathToGeneratorsConfiguration: AbsoluteFilePath;
    generator: generatorsYml.GeneratorInvocationSchema;
    maybeGroupLevelMetadata: FernFiddle.OutputMetadata | undefined;
    maybeTopLevelMetadata: FernFiddle.OutputMetadata | undefined;
    maybeGroupLevelReviewers: generatorsYml.ReviewersSchema | undefined;
    maybeTopLevelReviewers: generatorsYml.ReviewersSchema | undefined;
}): Promise<FernFiddle.OutputMode> {
    const downloadSnippets = generator.snippets != null && generator.snippets.path !== "";
    if (generator.github) {
        const repoString = isGithubSelfhosted(generator.github) ? generator.github.uri : generator.github.repository;
        let owner: string;
        let repo: string;
        let remote: string;
        try {
            ({ owner, repo, remote } = parseRepository(repoString));
        } catch {
            throw new CliError({
                message: `Invalid GitHub repository "${repoString}" in generators.yml. Expected a repository like "owner/repo", "github.com/owner/repo", or "https://github.com/owner/repo.git".`,
                code: CliError.Code.ConfigError
            });
        }
        const host = remote !== "github.com" ? remote : undefined;

        const publishInfo =
            generator.output != null
                ? getGithubPublishInfo(generator.output, maybeGroupLevelMetadata, maybeTopLevelMetadata)
                : undefined;
        const licenseSchema = getGithubLicenseSchema(generator);
        const license =
            licenseSchema != null
                ? await getGithubLicense({
                      absolutePathToGeneratorsConfiguration,
                      githubLicense: licenseSchema
                  })
                : undefined;
        const workflows = generator.github.workflows ?? true;
        const mode = generator.github.mode ?? "release";
        switch (mode) {
            case "commit":
            case "release":
            case "commit-and-release": {
                const releaseConfig = generator.github as generatorsYml.GithubCommitAndReleaseSchema;
                const commitAndReleaseValue = {
                    owner,
                    repo,
                    host,
                    branch: releaseConfig.branch,
                    license,
                    publishInfo,
                    downloadSnippets,
                    workflows
                };
                return FernFiddle.OutputMode.githubV2(
                    FernFiddle.GithubOutputModeV2.commitAndRelease(commitAndReleaseValue)
                );
            }
            case "pull-request": {
                const pullRequestConfig = generator.github as generatorsYml.GithubPullRequestSchema;
                const reviewers = _getReviewers({
                    topLevelReviewers: maybeTopLevelReviewers,
                    groupLevelReviewers: maybeGroupLevelReviewers,
                    outputModeReviewers: pullRequestConfig.reviewers
                });
                const pullRequestValue = {
                    owner,
                    repo,
                    host,
                    license,
                    publishInfo,
                    downloadSnippets,
                    reviewers,
                    branch: pullRequestConfig.branch,
                    workflows
                };
                return FernFiddle.OutputMode.githubV2(FernFiddle.GithubOutputModeV2.pullRequest(pullRequestValue));
            }
            case "push": {
                const pushValue = {
                    owner,
                    repo,
                    host,
                    branch: generator.github.mode === "push" ? generator.github.branch : undefined,
                    license,
                    publishInfo,
                    downloadSnippets,
                    workflows
                };
                return FernFiddle.OutputMode.githubV2(FernFiddle.GithubOutputModeV2.push(pushValue));
            }
            default:
                assertNever(mode);
        }
    }
    if (generator.output == null) {
        return FernFiddle.remoteGen.OutputMode.publish({ registryOverrides: {} });
    }
    switch (generator.output.location) {
        case "local-file-system":
        case "fern-hosted":
            // Always request snippets for filesystem output: generators only emit README.md/reference.md
            // when given a snippet path (as `--local` always does). The snippet JSON is only written to
            // disk when `snippets.path` is configured.
            return FernFiddle.OutputMode.downloadFiles({
                downloadSnippets: true
            });
        case "npm":
            return FernFiddle.OutputMode.publishV2(
                FernFiddle.remoteGen.PublishOutputModeV2.npmOverride({
                    registryUrl: generator.output.url ?? "https://registry.npmjs.org",
                    packageName: generator.output["package-name"],
                    token: generator.output.token ?? "",
                    downloadSnippets
                })
            );
        case "maven": {
            return FernFiddle.OutputMode.publishV2(
                FernFiddle.remoteGen.PublishOutputModeV2.mavenOverride({
                    registryUrl: getMavenRegistryUrl(generator.output),
                    username: generator.output.username ?? "",
                    password: generator.output.password ?? "",
                    coordinate: generator.output.coordinate,
                    signature:
                        generator.output.signature != null
                            ? {
                                  keyId: generator.output.signature.keyId,
                                  secretKey: generator.output.signature.secretKey,
                                  password: generator.output.signature.password
                              }
                            : undefined,
                    downloadSnippets
                })
            );
        }
        case "postman":
            return FernFiddle.OutputMode.publishV2(
                FernFiddle.remoteGen.PublishOutputModeV2.postman({
                    apiKey: generator.output["api-key"],
                    workspaceId: generator.output["workspace-id"]
                })
            );
        case "pypi":
            return FernFiddle.OutputMode.publishV2(
                FernFiddle.remoteGen.PublishOutputModeV2.pypiOverride({
                    registryUrl: generator.output.url ?? "https://upload.pypi.org/legacy/",
                    username: generator.output.token != null ? "__token__" : (generator.output.username ?? ""),
                    password: generator.output.token ?? generator.output.password ?? "",
                    coordinate: generator.output["package-name"],
                    downloadSnippets,
                    pypiMetadata: _getPypiMetadata({
                        pypiOutputMetadata: generator.output.metadata,
                        maybeGroupLevelMetadata,
                        maybeTopLevelMetadata
                    })
                })
            );
        case "nuget":
            return FernFiddle.OutputMode.publishV2(
                FernFiddle.remoteGen.PublishOutputModeV2.nugetOverride({
                    registryUrl: generator.output.url ?? "https://nuget.org/",
                    packageName: generator.output["package-name"],
                    apiKey: generator.output["api-key"] ?? "",
                    downloadSnippets
                })
            );
        case "rubygems":
            return FernFiddle.OutputMode.publishV2(
                FernFiddle.remoteGen.PublishOutputModeV2.rubyGemsOverride({
                    registryUrl: generator.output.url ?? "https://rubygems.org/",
                    packageName: generator.output["package-name"],
                    apiKey: generator.output["api-key"] ?? "",
                    downloadSnippets
                })
            );
        case "crates":
            return FernFiddle.OutputMode.publishV2(
                FernFiddle.remoteGen.PublishOutputModeV2.cratesOverride({
                    registryUrl: generator.output.url ?? "https://crates.io/api/v1/crates",
                    packageName: generator.output["package-name"],
                    token: generator.output.token ?? "",
                    downloadSnippets
                })
            );
        default:
            assertNever(generator.output);
    }
}

async function getGithubLicense({
    absolutePathToGeneratorsConfiguration,
    githubLicense
}: {
    absolutePathToGeneratorsConfiguration: AbsoluteFilePath;
    githubLicense: generatorsYml.GithubLicenseSchema;
}): Promise<FernFiddle.GithubLicense> {
    if (typeof githubLicense === "string") {
        switch (githubLicense) {
            case "MIT":
                return FernFiddle.GithubLicense.basic({
                    id: FernFiddle.GithubLicenseId.Mit
                });
            case "Apache-2.0":
                return FernFiddle.GithubLicense.basic({
                    id: FernFiddle.GithubLicenseId.Apache
                });
            default:
                assertNever(githubLicense);
        }
    }
    const absolutePathToLicense = join(
        AbsoluteFilePath.of(path.dirname(absolutePathToGeneratorsConfiguration)),
        RelativeFilePath.of(githubLicense.custom)
    );
    const licenseContent = await readFile(absolutePathToLicense);
    return FernFiddle.GithubLicense.custom({
        contents: licenseContent.toString()
    });
}

// TODO: This is where we should add support for Go and PHP.
function getGithubPublishInfo(
    output: generatorsYml.GeneratorOutputSchema,
    maybeGroupLevelMetadata: FernFiddle.OutputMetadata | undefined,
    maybeTopLevelMetadata: FernFiddle.OutputMetadata | undefined
): FernFiddle.GithubPublishInfo {
    switch (output.location) {
        case "local-file-system":
            throw new CliError({
                message: "Cannot use local-file-system with github publishing",
                code: CliError.Code.ConfigError
            });
        case "fern-hosted":
            throw new CliError({
                message: "Cannot use fern-hosted with github publishing",
                code: CliError.Code.ConfigError
            });
        case "npm":
            return FernFiddle.GithubPublishInfo.npm({
                registryUrl: output.url ?? "https://registry.npmjs.org",
                packageName: output["package-name"],
                token: output.token
            });
        case "maven":
            return FernFiddle.GithubPublishInfo.maven({
                registryUrl: getMavenRegistryUrl(output),
                coordinate: output.coordinate,
                credentials:
                    output.username != null && output.password != null
                        ? {
                              username: output.username,
                              password: output.password
                          }
                        : undefined,
                signature:
                    output.signature != null
                        ? {
                              keyId: output.signature.keyId,
                              password: output.signature.password,
                              secretKey: output.signature.secretKey
                          }
                        : undefined
            });
        case "postman":
            return FernFiddle.GithubPublishInfo.postman({
                apiKey: output["api-key"],
                workspaceId: output["workspace-id"]
            });
        case "pypi":
            return FernFiddle.GithubPublishInfo.pypi({
                registryUrl: output.url ?? "https://upload.pypi.org/legacy/",
                packageName: output["package-name"],
                credentials:
                    output.token != null
                        ? {
                              username: "__token__",
                              password: output.token
                          }
                        : {
                              username: output.username ?? "",
                              password: output.password ?? ""
                          },
                pypiMetadata: _getPypiMetadata({
                    pypiOutputMetadata: output.metadata,
                    maybeGroupLevelMetadata,
                    maybeTopLevelMetadata
                })
            });
        case "nuget":
            return FernFiddle.GithubPublishInfo.nuget({
                registryUrl: output.url ?? "https://nuget.org/",
                packageName: output["package-name"],
                apiKey: output["api-key"]
            });
        case "rubygems":
            return FernFiddle.GithubPublishInfo.rubygems({
                registryUrl: output.url ?? "https://rubygems.org/",
                packageName: output["package-name"],
                apiKey: output["api-key"]
            });
        case "crates":
            return FernFiddle.GithubPublishInfo.crates({
                registryUrl: output.url ?? "https://crates.io/api/v1/crates",
                packageName: output["package-name"],
                token: output.token
            });
        default:
            assertNever(output);
    }
}

function getLanguageFromGeneratorName(generatorName: string) {
    // Checked first and matched specifically so a custom name like `acme/go-cli-generator` is not
    // mis-resolved as CLI (or Go).
    if (generatorName.includes("fern-cli-generator")) {
        return generatorsYml.GenerationLanguage.CLI;
    }
    if (generatorName.includes("csharp")) {
        return generatorsYml.GenerationLanguage.CSHARP;
    }
    if (generatorName.includes("go")) {
        return generatorsYml.GenerationLanguage.GO;
    }
    if (generatorName.includes("java") || generatorName.includes("spring")) {
        return generatorsYml.GenerationLanguage.JAVA;
    }
    if (generatorName.includes("php")) {
        return generatorsYml.GenerationLanguage.PHP;
    }
    if (generatorName.includes("python") || generatorName.includes("fastapi") || generatorName.includes("pydantic")) {
        return generatorsYml.GenerationLanguage.PYTHON;
    }
    if (generatorName.includes("ruby")) {
        return generatorsYml.GenerationLanguage.RUBY;
    }
    if (generatorName.includes("rust")) {
        return generatorsYml.GenerationLanguage.RUST;
    }
    if (generatorName.includes("swift")) {
        return generatorsYml.GenerationLanguage.SWIFT;
    }
    if (generatorName.includes("typescript")) {
        return generatorsYml.GenerationLanguage.TYPESCRIPT;
    }
    return undefined;
}

/**
 * Default Maven upload URL when `url` is not configured. Sonatype retired OSSRH (oss.sonatype.org,
 * s01.oss.sonatype.org) in June 2025; Maven Central publishing now goes through the Central Portal. This is the
 * Portal's OSSRH Staging API compatibility endpoint, which accepts Maven-style uploads authenticated with a Central
 * Portal user token. Uploads must then be handed to the Portal (`POST /manual/upload/defaultRepository/<namespace>`),
 * which the sdk-gen-api publisher does automatically for this host. Releases to Maven Central also require signed
 * artifacts, so the same default is used whether or not a signature is configured. An unsigned upload with no `url`
 * stays staged and never reaches Central; `generatorsYml.isUnsignedMavenPublishingWithoutUrl` detects that shape so
 * `fern check` and `fern generate` warn about it.
 */
export const DEFAULT_MAVEN_REGISTRY_URL =
    "https://ossrh-staging-api.central.sonatype.com/service/local/staging/deploy/maven2/";

function getMavenRegistryUrl(maven: generatorsYml.MavenOutputLocationSchema): string {
    return maven.url ?? DEFAULT_MAVEN_REGISTRY_URL;
}

function getGithubLicenseSchema(
    generator: generatorsYml.GeneratorInvocationSchema
): generatorsYml.GithubLicenseSchema | undefined {
    if (generator["publish-metadata"]?.license != null) {
        return generator["publish-metadata"].license;
    } else if (generator.metadata?.license != null) {
        return generator.metadata.license;
    } else if (isGithubSelfhosted(generator.github) && generator.github.license != null) {
        return generator.github.license;
    }
    return generator.github?.license;
}

function getOutputMetadata(
    metadata: generatorsYml.OutputMetadataSchema | undefined
): FernFiddle.OutputMetadata | undefined {
    return metadata != null
        ? {
              description: metadata.description,
              authors: metadata.authors?.map((author) => ({ name: author.name, email: author.email }))
          }
        : undefined;
}

function getPyPiMetadata(
    metadata: generatorsYml.PypiOutputMetadataSchema | undefined
): FernFiddle.PypiMetadata | undefined {
    return metadata != null
        ? {
              description: metadata.description,
              authors: metadata.authors?.map((author) => ({ name: author.name, email: author.email })),
              keywords: metadata.keywords,
              documentationLink: metadata["documentation-link"],
              homepageLink: metadata["homepage-link"]
          }
        : undefined;
}

function warnForDeprecatedConfiguration(context: TaskContext, config: generatorsYml.GeneratorsConfigurationSchema) {
    const warnings = [];
    if (config["api-settings"] != null) {
        warnings.push(
            '"api-settings" is deprecated. Please use "api.settings" for global defaults or "api.specs[].settings" for spec-specific settings instead.'
        );
    }
    if (config["async-api"] != null) {
        warnings.push('"async-api" is deprecated. Please use "api.specs[].asyncapi" instead.');
    }
    if (config.openapi != null) {
        warnings.push('"openapi" is deprecated. Please use "api.specs[].openapi" instead.');
    }
    if (config["openapi-overrides"] != null) {
        warnings.push('"openapi-overrides" is deprecated. Please use "api.specs[].overrides" instead.');
    }
    if (config["spec-origin"]) {
        warnings.push('"spec-origin" is deprecated. Please use "api.specs[].origin" instead.');
    }
    if (config.api != null) {
        if (typeof config.api === "string") {
            warnings.push(
                'Using an OpenAPI or AsyncAPI path string for "api" is deprecated. Please use "api.specs[].openapi" or "api.specs[].asyncapi" instead.'
            );
        }
        if (Array.isArray(config.api)) {
            warnings.push(
                'Using an array for "api" is deprecated. Please use "api.specs[].openapi", "api.specs[].asyncapi", or "api.specs[].proto" instead.'
            );
        } else if (typeof config.api === "object") {
            if ("path" in config.api) {
                warnings.push(
                    'Using "api.path" is deprecated. Please use "api.specs[].openapi" or "api.specs[].asyncapi" instead.'
                );
            }
            if ("proto" in config.api) {
                warnings.push('Using "api.proto" is deprecated. Please use "api.specs[].proto" instead.');
            }
            if ("namespaces" in config.api) {
                warnings.push(
                    'Using "api.namespaces" is deprecated. Please use "api.specs[].openapi", "api.specs[].asyncapi", or "api.specs[].proto" with the "namespace" property instead.'
                );
            }
        }
    }

    if (warnings.length > 0) {
        context.logger.warn("Warnings for generators.yml:");
        context.logger.warn("\t" + warnings.join("\n\t"));
    }
}

/**
 * Type guard to check if a GitHub configuration is a self-hosted configuration
 */
export function isGithubSelfhosted(
    github: generatorsYml.GithubConfigurationSchema | undefined
): github is generatorsYml.GithubSelfhostedSchema {
    if (github == null) {
        return false;
    }
    return "uri" in github && "token" in github;
}
