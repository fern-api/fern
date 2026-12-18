import { generatorsYml } from "@fern-api/configuration";

/**
 * Which `x-twilio.*Visibility` tiers to keep.
 * - `all`: no filtering.
 * - `public`: keep only `public` elements.
 * - `private`: keep `public` and `private` elements.
 * `hidden` elements are never kept when filtering is enabled.
 */
export type VisibilityFilter = "all" | "public" | "private";

export interface ParseOpenAPIOptions {
    /* Whether or not to disable OpenAPI example generation */
    disableExamples: boolean;
    /*
     * Parses discriminated unions as undiscriminated unions with literals.
     * This is more idiomatic in Python, TypeScript (duck typed languages).
     */
    discriminatedUnionV2: boolean;
    /* Whether or not to use the schema title as a name */
    useTitlesAsName: boolean;
    /* The audiences that the OpenAPI must be filtered down into */
    audiences: string[] | undefined;
    /* Whether or not to make additional property values optional */
    optionalAdditionalProperties: boolean;
    /* Whether or not to coerce enums as literals */
    coerceEnumsToLiterals: boolean;
    /* Whether or not to respect readonly properties in schemas */
    respectReadonlySchemas: boolean;
    /* Whether or not to respect nullable properties in schemas */
    respectNullableSchemas: boolean;
    /* Whether or not to only include endpoint referenced schemas */
    onlyIncludeReferencedSchemas: boolean;
    /* Whether or not to include path parameters in the in-lined request */
    inlinePathParameters: boolean;
    /* Whether or not to preserve original schema Ids in the IR */
    preserveSchemaIds: boolean;
    /* Whether or not to parse object query parameters. */
    objectQueryParameters: boolean;
    /* Whether or not to use undiscriminated unions with literals. */
    shouldUseUndiscriminatedUnionsWithLiterals: boolean;
    /* Whether or not to use idiomatic request names for endpoints. */
    shouldUseIdiomaticRequestNames: boolean;
    /* What the default encoding should be for form data parameters. */
    defaultFormParameterEncoding: "form" | "json" | undefined;
    /* Whether or not to use the `bytes` type for binary responses. */
    useBytesForBinaryResponse: boolean;
    /* Whether to append `[]` to wire keys of explicitly exploded multipart/form-data array properties. */
    explodeMultipartArraysWithBrackets: boolean;
    /* Whether or not to respect forward compatible enums in OpenAPI specifications. */
    respectForwardCompatibleEnums: boolean;
    /* Whether or not to inline allOf schemas. */
    inlineAllOfSchemas: boolean;
    /* Whether to resolve aliases. If provided, all aliases will be resolved except for the ones in the except array. */
    resolveAliases: generatorsYml.ResolveAliases;

    /* The filter to apply to the OpenAPI document. */
    filter: generatorsYml.OpenApiFilterSchema | undefined;

    /**
     * Filters elements by their `x-twilio.libraryVisibility` (operation -> path item -> info, then
     * schema/property/parameter level). Defaults to `all`; SDK generation uses `public`
     * (`fern generate`) or `private` (`fern generate --private`).
     */
    libraryVisibility: VisibilityFilter;

    /**
     * Filters elements by their `x-twilio.docsVisibility`, with the same resolution rules as
     * `libraryVisibility`. Defaults to `all`; docs generation uses `public`
     * (`fern generate --docs`, `fern docs dev`) or `private` (`--private`).
     */
    docsVisibility: VisibilityFilter;

    // For now, we include an AsyncAPI-specific option here, but this is better
    // handled with a discriminated union.
    asyncApiNaming: "v1" | "v2";

    exampleGeneration: generatorsYml.OpenApiExampleGenerationSchema | undefined;

    /**
     * Configure what `additionalProperties` should default to when not explicitly defined on a schema. Defaults to `false`.
     */
    additionalPropertiesDefaultsTo: boolean;

    /**
     * If true, convert strings with format date to strings.
     * If false, convert strings with format date to dates.
     */
    typeDatesAsStrings: boolean;
    /**
     * If true, promote UUID-formatted strings to UUID where their metadata can be preserved.
     * If false, keep them as strings with UUID format validation.
     */
    typeUuidAsUuid: boolean;

    /**
     * If true, preserve the oneOf structure when there is only one schema in the oneOf array.
     */
    preserveSingleSchemaOneOf: boolean;

    /**
     * If true, an allOf whose members include a oneOf/anyOf is distributed into a union, where each
     * variant is the union member merged with the remaining allOf members. If false, the variants'
     * properties are flattened into a single object and marked optional.
     */
    preserveOneOfInAllOf: boolean;

    /**
     * A schema may declare `properties` alongside an `anyOf` whose branches only
     * re-declare those same properties as required. The `anyOf` is then a
     * validation constraint ("at least one of these"), not a set of variants.
     *
     * If true, such a schema is converted as an object from its own `properties`.
     * If false, it is converted to a union, which discards the sibling
     * `properties`. Defaults to false.
     */
    anyOfSiblingPropertiesAsObject: boolean;

    /**
     * If true, automatically group multiple APIs with matching environments into unified environments with multiple base URLs.
     * This is useful for organizations with multiple APIs deployed to the same set of environments.
     */
    groupMultiApiEnvironments: boolean;

    /**
     * With `groupMultiApiEnvironments`, the name of this spec's base URL in each grouped environment.
     * If undefined, the name is derived from the hostname of the spec's first server.
     */
    baseUrlName: string | undefined;

    /**
     * If true, group servers by host into unified environments regardless of protocol.
     * This allows APIs with multiple protocols (REST, WebSocket, etc.) to share environment configuration.
     * When enabled, environment URL IDs are generated with collision resolution.
     */
    groupEnvironmentsByHost: boolean;

    wrapReferencesToNullableInOptional: boolean;
    coerceOptionalSchemasToNullable: boolean;

    /**
     * If `always`, remove discriminant properties from schemas in the IR, unless the schema is also used outside of a discriminated union.
     * If `never`, discriminant properties are preserved in the schemas.
     *
     * Defaults to `always`.
     */
    removeDiscriminantsFromSchemas: generatorsYml.RemoveDiscriminantsFromSchemas;

    /**
     * The default format to use for integer types when no format is specified.
     * Defaults to 'int32' for backward compatibility.
     */
    defaultIntegerFormat: generatorsYml.DefaultIntegerFormat;

    /**
     * The order to use for path parameters in generated code.
     */
    pathParameterOrder: generatorsYml.PathParameterOrder;

    /**
     * If true, resolve schema name collisions by appending numbers (e.g., Schema2, Schema3) and emit warnings.
     * If false, throw hard errors when schema collisions are detected.
     * Defaults to false.
     */
    resolveSchemaCollisions: boolean;

    /**
     * If true, infer forward-compatible enums expressed as `oneOf: [enum, string]` or `anyOf: [enum, string]`
     * in OpenAPI specs, and lower them to a single enum type with the `forwardCompatible` flag set to true.
     * Defaults to false.
     */
    inferForwardCompatible: boolean;

    /**
     * Controls how `const` values in OpenAPI specs are represented.
     * - `literals`: Convert const values directly to literals with defaults.
     * - `enums`: Convert const values to single-element enums; blocks transitive coercion via `coerce-enums-to-literals`.
     * - `enums-coerceable-to-literals`: Convert const values to single-element enums, but allow `coerce-enums-to-literals` to coerce them transitively.
     * Defaults to `enums-coerceable-to-literals`.
     */
    coerceConstsTo: "literals" | "enums" | "enums-coerceable-to-literals";

    /**
     * If true, treat OpenAPI `type: string, format: byte` as a base64/bytes primitive
     * instead of a plain string. Defaults to false.
     */
    respectByteFormat: boolean;

    /**
     * If true, when converting a discriminated `oneOf`, intersect the resolved
     * (allOf-flattened) property maps of every variant and lift properties that
     * are present in all variants with structurally-equal schemas into the
     * union's commonProperties. The discriminant itself and any properties
     * already declared at the union's top-level are excluded.
     * Defaults to false.
     */
    shouldInferDiscriminatedUnionBaseProperties: boolean;

    /**
     * If true, a named object schema keeps its `example`/`examples` (or one assembled from its
     * property-level examples) as type examples, which reach the Fern definition and the IR.
     * Off by default so SDK and definition output do not change; the docs type pages turn it on.
     */
    objectSchemaExamples: boolean;

    /**
     * If true, disambiguate generated request wrapper names that collide with
     * component schema names by replacing the "Request" suffix with "Body".
     * If false, keep the original "Request" suffix regardless of collisions.
     * Defaults to true.
     */
    disambiguateRequestNames: boolean;

    /**
     * If true, ignore operation-level tags when determining the SDK structure.
     * Endpoints fall back to the root package (or their namespace) and method
     * names are derived from each operation's operationId.
     * Defaults to false.
     */
    ignoreTags: boolean;

    /**
     * If true, header parameters that declare their schema under `content` (e.g. a header
     * whose value is a JSON-encoded object) are typed from that schema instead of falling
     * back to a string.
     * Defaults to false.
     */
    respectParameterContent: boolean;

    /**
     * If true, apply each OpenAPI document's plain `x-fern-base-path` to that document's endpoints.
     * Defaults to false.
     */
    respectPerSpecBasePath: boolean;

    /**
     * If true, operation ids are tokenized on every word boundary (camelCase transitions and digits)
     * when deriving endpoint names, so that a redundant tag prefix is stripped and the remaining words
     * are preserved (e.g. tag `sharing` + `Sharing_ListFolderMembers` -> `listFolderMembers`).
     * If false, only separator-delimited chunks are tokenized, so operation ids containing an
     * underscore or a digit keep their tag prefix and lose their internal word boundaries
     * (e.g. `listfoldermembers`).
     *
     * Only the v3 OpenAPI parser reads this, so it changes generated API reference URLs. Changing it
     * renames already published pages, so it defaults to false.
     */
    respectOperationIdWordBoundaries: boolean;

    /**
     * If true, an error whose response object (`components.responses[...]`) carries `x-fern-sdk-namespace`
     * is declared in, and shared within, that namespace instead of the endpoint's namespace. Errors without
     * the extension are unaffected. Defaults to false.
     */
    namespacedErrors: boolean;

    /**
     * Standardizes every 4xx/5xx response body on a single configured schema (e.g. RFC 9457 Problem
     * Details) and optionally adds missing error responses. Applied by the workspace loader to the
     * OpenAPI document before it reaches either parser. Undefined disables it.
     */
    errorResponses: generatorsYml.OpenApiErrorResponsesSchema | undefined;

    /**
     * True when `errorResponses` comes from the API-wide `api.settings` (shared by every spec of
     * the API) rather than from a single spec. In that case the configured error body schema and
     * the status-code errors produced from it are declared in the root package instead of being
     * duplicated under each spec's namespace. Defaults to false.
     */
    sharedErrorResponses: boolean;
}

export const DEFAULT_PARSE_OPENAPI_SETTINGS: ParseOpenAPIOptions = {
    disableExamples: false,
    discriminatedUnionV2: false,
    useTitlesAsName: false,
    audiences: undefined,
    optionalAdditionalProperties: true,
    coerceEnumsToLiterals: false,
    respectReadonlySchemas: false,
    respectNullableSchemas: true,
    onlyIncludeReferencedSchemas: false,
    inlinePathParameters: true,
    preserveSchemaIds: false,
    objectQueryParameters: true,
    shouldUseUndiscriminatedUnionsWithLiterals: false,
    shouldUseIdiomaticRequestNames: true,
    filter: undefined,
    libraryVisibility: "all",
    docsVisibility: "all",
    asyncApiNaming: "v1",
    exampleGeneration: undefined,
    defaultFormParameterEncoding: "json",
    useBytesForBinaryResponse: false,
    explodeMultipartArraysWithBrackets: false,
    respectForwardCompatibleEnums: false,
    additionalPropertiesDefaultsTo: false,
    typeDatesAsStrings: false,
    typeUuidAsUuid: false,
    preserveSingleSchemaOneOf: false,
    preserveOneOfInAllOf: false,
    anyOfSiblingPropertiesAsObject: false,
    inlineAllOfSchemas: false,
    resolveAliases: false,
    groupMultiApiEnvironments: false,
    baseUrlName: undefined,
    groupEnvironmentsByHost: false,
    wrapReferencesToNullableInOptional: false,
    coerceOptionalSchemasToNullable: false,
    removeDiscriminantsFromSchemas: generatorsYml.RemoveDiscriminantsFromSchemas.Always,
    defaultIntegerFormat: generatorsYml.DefaultIntegerFormat.Int32,
    pathParameterOrder: generatorsYml.PathParameterOrder.UrlOrder,
    resolveSchemaCollisions: false,
    inferForwardCompatible: false,
    coerceConstsTo: "enums-coerceable-to-literals",
    respectByteFormat: false,
    shouldInferDiscriminatedUnionBaseProperties: false,
    objectSchemaExamples: false,
    disambiguateRequestNames: true,
    ignoreTags: false,
    respectParameterContent: false,
    respectPerSpecBasePath: false,
    respectOperationIdWordBoundaries: false,
    namespacedErrors: false,
    errorResponses: undefined,
    sharedErrorResponses: false
};

function mergeOptions<T extends object>(params: {
    defaults: T;
    options?: Partial<T>;
    overrides?: Partial<T>;
    overrideOnly?: Set<keyof T>;
    undefinedIfAbsent?: Set<keyof T>;
}): T {
    const { defaults, options, overrides, overrideOnly = new Set(), undefinedIfAbsent = new Set() } = params;
    const result = {} as T;

    for (const key of Object.keys(defaults) as (keyof T)[]) {
        if (overrideOnly.has(key)) {
            result[key] = (overrides?.[key] !== undefined ? overrides[key] : defaults[key]) as T[typeof key];
        } else if (undefinedIfAbsent.has(key)) {
            result[key] = (
                overrides?.[key] !== undefined
                    ? overrides[key]
                    : options?.[key] !== undefined
                      ? options[key]
                      : undefined
            ) as T[typeof key];
        } else {
            result[key] = (overrides?.[key] ?? options?.[key] ?? defaults[key]) as T[typeof key];
        }
    }

    return result;
}

export function getParseOptions({
    options,
    overrides
}: {
    options?: Partial<ParseOpenAPIOptions>;
    overrides?: Partial<ParseOpenAPIOptions>;
}): ParseOpenAPIOptions {
    const overrideOnly = new Set<keyof ParseOpenAPIOptions>(["disableExamples", "preserveSchemaIds"]);
    const undefinedIfAbsent = new Set<keyof ParseOpenAPIOptions>([
        "exampleGeneration",
        "defaultFormParameterEncoding",
        "baseUrlName"
    ]);

    return mergeOptions<ParseOpenAPIOptions>({
        defaults: DEFAULT_PARSE_OPENAPI_SETTINGS,
        options,
        overrides,
        overrideOnly,
        undefinedIfAbsent
    });
}
