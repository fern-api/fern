import type {
    OpenAPISettings,
    OpenAPISpec,
    Spec,
    GraphQLSpec as V1GraphQLSpec,
    OpenRPCSpec as V1OpenRPCSpec,
    ProtobufSpec as V1ProtobufSpec
} from "@fern-api/api-workspace-commons";

/**
 * Partitions v1 specs into two groups:
 *
 * - `filteredSpecs`: IR-generating specs (OpenAPI, AsyncAPI, protobuf-from-openapi).
 *   Docs-only types (graphql, openrpc) and raw protobuf are excluded.
 * - `allSpecs`: All specs except protobuf-from-openapi (used by OSSWorkspace for doc rendering).
 */
export function partitionV1Specs(v1Specs: Spec[]): {
    filteredSpecs: (OpenAPISpec | V1ProtobufSpec)[];
    allSpecs: Spec[];
} {
    const filteredSpecs = v1Specs.filter((spec): spec is OpenAPISpec | V1ProtobufSpec => {
        if (spec.type === "openrpc" || spec.type === "graphql") {
            return false;
        }
        if (spec.type === "protobuf" && !spec.fromOpenAPI) {
            return false;
        }
        return true;
    });

    const allSpecs = v1Specs.filter((spec) => {
        if (spec.type === "protobuf" && spec.fromOpenAPI) {
            return false;
        }
        return true;
    });

    return { filteredSpecs, allSpecs };
}

import type { schemas } from "@fern-api/config";
import { generatorsYml } from "@fern-api/configuration";
import { relativize } from "@fern-api/fs-utils";
import { CliError } from "@fern-api/task-context";
import type { Context } from "../../context/Context.js";
import type { ApiSpec } from "../config/ApiSpec.js";
import type { AsyncApiSpec } from "../config/AsyncApiSpec.js";
import { isAsyncApiSpec } from "../config/AsyncApiSpec.js";
import type { GraphQlSpec } from "../config/GraphQlSpec.js";
import { isGraphQlSpec } from "../config/GraphQlSpec.js";
import type { OpenApiSpec } from "../config/OpenApiSpec.js";
import { isOpenApiSpec } from "../config/OpenApiSpec.js";
import type { OpenRpcSpec } from "../config/OpenRpcSpec.js";
import { isOpenRpcSpec } from "../config/OpenRpcSpec.js";
import type { ProtobufSpec } from "../config/ProtobufSpec.js";
import { isProtobufSpec } from "../config/ProtobufSpec.js";

export namespace LegacyApiSpecAdapter {
    export interface Config {
        /** The CLI context */
        context: Context;
    }
}

/**
 * Adapts ApiSpec types to legacy Spec types.
 */
export class LegacyApiSpecAdapter {
    private readonly context: Context;

    constructor(config: LegacyApiSpecAdapter.Config) {
        this.context = config.context;
    }

    public adapt(spec: ApiSpec): Spec {
        if (isOpenApiSpec(spec)) {
            return this.adaptOpenApiSpec(spec);
        }
        if (isAsyncApiSpec(spec)) {
            return this.adaptAsyncApiSpec(spec);
        }
        if (isProtobufSpec(spec)) {
            return this.adaptProtobufSpec(spec);
        }
        if (isOpenRpcSpec(spec)) {
            return this.adaptOpenRpcSpec(spec);
        }
        if (isGraphQlSpec(spec)) {
            return this.adaptGraphQlSpec(spec);
        }
        throw new CliError({
            message: `Unsupported spec type: ${JSON.stringify(spec)}`,
            code: CliError.Code.InternalError
        });
    }

    public convertAll(specs: ApiSpec[]): Spec[] {
        return specs.map((spec) => this.adapt(spec));
    }

    private adaptOpenApiSpec(spec: OpenApiSpec): OpenAPISpec {
        return {
            type: "openapi" as const,
            absoluteFilepath: spec.openapi,
            absoluteFilepathToOverrides: spec.overrides,
            absoluteFilepathToOverlays: spec.overlays,
            namespace: spec.namespace,
            source: {
                type: "openapi" as const,
                file: spec.openapi
            },
            settings: this.adaptOpenApiSettings(spec.settings)
        };
    }

    private adaptAsyncApiSpec(spec: AsyncApiSpec): OpenAPISpec {
        return {
            type: "openapi" as const,
            absoluteFilepath: spec.asyncapi,
            absoluteFilepathToOverrides: spec.overrides,
            absoluteFilepathToOverlays: undefined,
            namespace: spec.namespace,
            source: {
                type: "asyncapi" as const,
                file: spec.asyncapi
            },
            settings: this.adaptAsyncApiSettings(spec.settings)
        };
    }

    private adaptProtobufSpec(spec: ProtobufSpec): V1ProtobufSpec {
        const proto = spec.proto;
        return {
            type: "protobuf" as const,
            absoluteFilepathToProtobufRoot: proto.root,
            absoluteFilepathToProtobufTarget: proto.target,
            absoluteFilepathToOverrides: proto.overrides,
            relativeFilepathToProtobufRoot: relativize(this.context.cwd, proto.root),
            generateLocally: proto.localGeneration ?? false,
            fromOpenAPI: proto.fromOpenapi ?? false,
            dependencies: proto.dependencies?.map((dep) => dep.toString()) ?? [],
            settings: undefined
        };
    }

    private adaptOpenRpcSpec(spec: OpenRpcSpec): V1OpenRPCSpec {
        return {
            type: "openrpc" as const,
            absoluteFilepath: spec.openrpc,
            absoluteFilepathToOverrides: spec.overrides,
            namespace: undefined
        };
    }

    private adaptGraphQlSpec(spec: GraphQlSpec): V1GraphQLSpec {
        return {
            type: "graphql" as const,
            absoluteFilepath: spec.graphql,
            absoluteFilepathToOverrides: spec.overrides,
            absoluteFilepathToExamples: spec.examples,
            namespace: spec.name
        };
    }

    private adaptOpenApiSettings(settings: OpenApiSpec["settings"]): OpenAPISettings | undefined {
        if (settings == null) {
            return undefined;
        }

        const result: Partial<OpenAPISettings> = {
            // Base API settings
            respectNullableSchemas: settings.respectNullableSchemas,
            wrapReferencesToNullableInOptional: settings.wrapReferencesToNullableInOptional,
            coerceOptionalSchemasToNullable: settings.coerceOptionalSchemasToNullable,
            useTitlesAsName: settings.titleAsSchemaName,
            coerceEnumsToLiterals: settings.coerceEnumsToLiterals,
            optionalAdditionalProperties: settings.optionalAdditionalProperties,
            shouldUseIdiomaticRequestNames: settings.idiomaticRequestNames,
            groupEnvironmentsByHost: settings.groupEnvironmentsByHost,
            multiServerStrategy: this.adaptMultiServerStrategy(settings.multiServerStrategy),
            removeDiscriminantsFromSchemas: this.adaptRemoveDiscriminantsFromSchemas(
                settings.removeDiscriminantsFromSchemas
            ),
            pathParameterOrder: this.adaptPathParameterOrder(settings.pathParameterOrder),

            // OpenAPI-specific settings
            respectReadonlySchemas: settings.respectReadonlySchemas,
            useReadVariantForResponses: settings.useReadVariantForResponses,
            onlyIncludeReferencedSchemas: settings.onlyIncludeReferencedSchemas,
            inlinePathParameters: settings.inlinePathParameters,
            shouldUseUndiscriminatedUnionsWithLiterals: settings.preferUndiscriminatedUnionsWithLiterals,
            objectQueryParameters: settings.objectQueryParameters,
            respectForwardCompatibleEnums: settings.respectForwardCompatibleEnums,
            respectOptionalRequestBody: settings.respectOptionalRequestBody,
            useBytesForBinaryResponse: settings.useBytesForBinaryResponse,
            defaultFormParameterEncoding: settings.defaultFormParameterEncoding,
            explodeMultipartArraysWithBrackets: settings.explodeMultipartArraysWithBrackets,
            filter: settings.filter,
            exampleGeneration: this.adaptExampleGeneration(settings.exampleGeneration),
            additionalPropertiesDefaultsTo: settings.additionalPropertiesDefaultsTo,
            typeDatesAsStrings: settings.typeDatesAsStrings,
            preserveSingleSchemaOneOf: settings.preserveSingleSchemaOneof,
            preserveOneOfInAllOf: settings.preserveOneOfInAllOf,
            anyOfSiblingPropertiesAsObject: settings.anyOfSiblingPropertiesAsObject,
            inlineAllOfSchemas: settings.inlineAllOfSchemas,
            resolveAliases: settings.resolveAliases,
            groupMultiApiEnvironments: settings.groupMultiApiEnvironments,
            baseUrlName: settings.baseUrlName,
            defaultIntegerFormat: this.adaptDefaultIntegerFormat(settings.defaultIntegerFormat),
            coerceConstsTo: settings.coerceConstsTo,
            shouldInferDiscriminatedUnionBaseProperties: settings.inferDiscriminatedUnionBaseProperties,
            disambiguateRequestNames: settings["disambiguate-request-names"],
            ignoreTags: settings["ignore-tags"],
            respectParameterContent: settings["respect-parameter-content"],
            respectPerSpecBasePath: settings["respect-per-spec-base-path"],
            respectOperationIdWordBoundaries: settings["respect-operation-id-word-boundaries"],
            namespacedErrors: settings["namespaced-errors"],
            errorResponses: this.adaptErrorResponses(settings.errorResponses)
        };

        const hasSettings = Object.values(result).some((v) => v != null);
        return hasSettings ? (result as OpenAPISettings) : undefined;
    }

    private adaptErrorResponses(
        value: schemas.OpenApiErrorResponsesSchema | undefined
    ): generatorsYml.OpenApiErrorResponsesSchema | undefined {
        if (value == null) {
            return undefined;
        }
        return {
            schema: value.schema,
            name: value.name,
            "apply-to": value.applyTo,
            ensure: value.ensure?.map((ensure) => ({
                "status-code": ensure.statusCode,
                methods: ensure.methods
            }))
        };
    }

    private adaptAsyncApiSettings(settings: AsyncApiSpec["settings"]): OpenAPISettings | undefined {
        if (settings == null) {
            return undefined;
        }

        const result: Partial<OpenAPISettings> = {
            // Base API settings (shared)
            respectNullableSchemas: settings.respectNullableSchemas,
            wrapReferencesToNullableInOptional: settings.wrapReferencesToNullableInOptional,
            coerceOptionalSchemasToNullable: settings.coerceOptionalSchemasToNullable,
            useTitlesAsName: settings.titleAsSchemaName,
            coerceEnumsToLiterals: settings.coerceEnumsToLiterals,
            optionalAdditionalProperties: settings.optionalAdditionalProperties,
            shouldUseIdiomaticRequestNames: settings.idiomaticRequestNames,
            groupEnvironmentsByHost: settings.groupEnvironmentsByHost,
            multiServerStrategy: this.adaptMultiServerStrategy(settings.multiServerStrategy),
            removeDiscriminantsFromSchemas: this.adaptRemoveDiscriminantsFromSchemas(
                settings.removeDiscriminantsFromSchemas
            ),
            pathParameterOrder: this.adaptPathParameterOrder(settings.pathParameterOrder),

            // AsyncAPI-specific settings
            asyncApiNaming: settings.messageNaming,
            coerceConstsTo: settings.coerceConstsTo
        };

        const hasSettings = Object.values(result).some((v) => v != null);
        return hasSettings ? (result as OpenAPISettings) : undefined;
    }

    private adaptRemoveDiscriminantsFromSchemas(
        value: schemas.RemoveDiscriminantsFromSchemasSchema | undefined
    ): generatorsYml.RemoveDiscriminantsFromSchemas | undefined {
        if (value == null) {
            return undefined;
        }
        switch (value) {
            case "always":
                return generatorsYml.RemoveDiscriminantsFromSchemas.Always;
            case "never":
                return generatorsYml.RemoveDiscriminantsFromSchemas.Never;
            default:
                return undefined;
        }
    }

    private adaptMultiServerStrategy(
        value: schemas.MultiServerStrategySchema | undefined
    ): generatorsYml.MultiServerStrategy | undefined {
        if (value == null) {
            return undefined;
        }
        switch (value) {
            case "environmentPerServer":
                return generatorsYml.MultiServerStrategy.EnvironmentPerServer;
            case "urlsPerEnvironment":
                return generatorsYml.MultiServerStrategy.UrlsPerEnvironment;
            default:
                return undefined;
        }
    }

    private adaptPathParameterOrder(
        value: schemas.PathParameterOrderSchema | undefined
    ): generatorsYml.PathParameterOrder | undefined {
        if (value == null) {
            return undefined;
        }
        switch (value) {
            case "urlOrder":
                return generatorsYml.PathParameterOrder.UrlOrder;
            case "specOrder":
                return generatorsYml.PathParameterOrder.SpecOrder;
            default:
                return undefined;
        }
    }

    private adaptDefaultIntegerFormat(
        value: schemas.DefaultIntegerFormatSchema | undefined
    ): generatorsYml.DefaultIntegerFormat | undefined {
        if (value == null) {
            return undefined;
        }
        switch (value) {
            case "int32":
                return generatorsYml.DefaultIntegerFormat.Int32;
            case "int64":
                return generatorsYml.DefaultIntegerFormat.Int64;
            case "uint32":
                return generatorsYml.DefaultIntegerFormat.Uint32;
            case "uint64":
                return generatorsYml.DefaultIntegerFormat.Uint64;
            default:
                return undefined;
        }
    }

    private adaptExampleGeneration(
        value: schemas.OpenApiExampleGenerationSchema | undefined
    ): generatorsYml.OpenApiExampleGenerationSchema | undefined {
        if (value == null) {
            return undefined;
        }
        const result: generatorsYml.OpenApiExampleGenerationSchema = {};
        if (value.request != null) {
            result.request = { "max-depth": value.request.maxDepth };
        }
        if (value.response != null) {
            result.response = { "max-depth": value.response.maxDepth };
        }
        return result;
    }
}
