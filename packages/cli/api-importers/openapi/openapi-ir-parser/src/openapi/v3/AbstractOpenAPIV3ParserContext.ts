import type { Logger } from "@fern-api/logger";
import type { Namespace, SchemaId, SdkGroup, SdkGroupName, Source } from "@fern-api/openapi-ir";
import { CliError, type TaskContext } from "@fern-api/task-context";

import type { OpenAPIV3 } from "openapi-types";

import { getExtension } from "../../getExtension.js";
import type { ParseOpenAPIOptions } from "../../options.js";
import type { SchemaParserContext } from "../../schema/SchemaParserContext.js";
import { getReferenceOccurrences } from "../../schema/utils/getReferenceOccurrences.js";
import { getGeneratedTypeName } from "../../schema/utils/getSchemaName.js";
import { isReferenceObject } from "../../schema/utils/isReferenceObject.js";
import { getSharedErrorResponsesSchemaName } from "../../utils/getErrorResponsesSchemaName.js";
import { FernOpenAPIExtension } from "./extensions/fernExtensions.js";
import { OpenAPIFilter } from "./OpenAPIFilter.js";

export const PARAMETER_REFERENCE_PREFIX = "#/components/parameters/";
export const RESPONSE_REFERENCE_PREFIX = "#/components/responses/";
export const EXAMPLES_REFERENCE_PREFIX = "#/components/examples/";
export const REQUEST_BODY_REFERENCE_PREFIX = "#/components/requestBodies/";
export const SECURITY_SCHEME_REFERENCE_PREFIX = "#/components/securitySchemes/";

export interface DiscriminatedUnionReference {
    discriminants: Set<string>;
    numReferences: number;
}

export interface DiscriminatedUnionMetadata {
    // Map of the field name to the field value
    discriminants: Map<string, string>;
}

export abstract class AbstractOpenAPIV3ParserContext implements SchemaParserContext {
    public readonly logger: Logger;
    public readonly document: OpenAPIV3.Document;
    public readonly taskContext: TaskContext;
    public readonly authHeaders: Set<string>;
    public readonly refOccurrences: Record<string, number>;
    public readonly DUMMY: AbstractOpenAPIV3ParserContext;
    public readonly options: ParseOpenAPIOptions;
    public readonly source: Source;
    public readonly filter: OpenAPIFilter;
    public readonly namespace: string | undefined;
    private readonly schemaNamespaceMapping: Map<SchemaId, string | undefined> | undefined;
    // Type names of the top-level component schemas (generated or set by x-fern-type-name), built on first use.
    private componentSchemaGeneratedNames: Set<string> | undefined;
    constructor({
        document,
        taskContext,
        authHeaders,
        options,
        source,
        namespace,
        refOccurrences
    }: {
        document: OpenAPIV3.Document;
        taskContext: TaskContext;
        authHeaders: Set<string>;
        options: ParseOpenAPIOptions;
        source: Source;
        namespace: string | undefined;
        /** Precomputed `getReferenceOccurrences(document)`, reused by contexts over the same document. */
        refOccurrences?: Record<string, number>;
    }) {
        this.document = document;
        this.logger = taskContext.logger;
        this.taskContext = taskContext;
        this.authHeaders = authHeaders;
        this.refOccurrences = refOccurrences ?? getReferenceOccurrences(document);
        this.options = options;
        this.source = source;
        this.filter = new OpenAPIFilter({ context: taskContext, options });
        this.DUMMY = this.getDummy();

        this.namespace = namespace;
        this.schemaNamespaceMapping = this.buildSchemaNamespaceMapping();
    }

    public getNumberOfOccurrencesForRef(schema: OpenAPIV3.ReferenceObject): number {
        return this.refOccurrences[schema.$ref] ?? 0;
    }

    public resolveTagsToTagIds(operationTags: string[] | undefined): string[] {
        const tags: string[] = [];
        if (this.namespace != null) {
            tags.push(this.namespace);
        }
        return tags.concat(operationTags ?? []);
    }

    public resolveTags(operationTags: string[] | undefined): SdkGroup[] {
        const tags: SdkGroup[] = [];
        if (this.namespace != null) {
            const namespaceSegment: Namespace = {
                type: "namespace",
                name: this.namespace
            };

            tags.push(namespaceSegment);
        }
        return tags.concat(operationTags ?? []);
    }

    public resolveGroupName(groupName: SdkGroupName): SdkGroupName {
        if (this.namespace != null) {
            return [{ type: "namespace", name: this.namespace }, ...groupName];
        }

        return groupName;
    }

    public resolveSchemaReference(schema: OpenAPIV3.ReferenceObject): OpenAPIV3.SchemaObject {
        // Step 1: Get keys
        const keys = schema.$ref
            .substring(2)
            .split("/")
            .map((key) => key.replace(/~1/g, "/"));

        // Step 2: Index recursively into the document with all the keys
        // biome-ignore lint/suspicious/noExplicitAny: allow explicit any
        let resolvedSchema: any = this.document;
        for (const key of keys) {
            if (typeof resolvedSchema !== "object" || resolvedSchema == null) {
                return {
                    "x-fern-type": "unknown"
                    // biome-ignore lint/suspicious/noExplicitAny: allow explicit any
                } as any as OpenAPIV3.SchemaObject;
            }

            // Handle both objects and arrays
            if (Array.isArray(resolvedSchema)) {
                const index = parseInt(key, 10);
                if (isNaN(index) || index < 0 || index >= resolvedSchema.length) {
                    return {
                        "x-fern-type": "unknown"
                        // biome-ignore lint/suspicious/noExplicitAny: allow explicit any
                    } as any as OpenAPIV3.SchemaObject;
                }
                resolvedSchema = resolvedSchema[index];
            } else {
                resolvedSchema = resolvedSchema[key];
            }
        }
        if (resolvedSchema == null) {
            this.logger.debug(`Encountered undefined reference: ${schema.$ref}`);
            return {
                "x-fern-type": "unknown"
                // biome-ignore lint/suspicious/noExplicitAny: allow explicit any
            } as any as OpenAPIV3.SchemaObject;
        }

        // Step 3: If the result is another reference object, make a recursive call
        if (isReferenceObject(resolvedSchema)) {
            resolvedSchema = this.resolveSchemaReference(resolvedSchema);
        }

        // Step 4: If the result is a schema object, return it
        return resolvedSchema;
    }

    public resolveParameterReference(parameter: OpenAPIV3.ReferenceObject): OpenAPIV3.ParameterObject {
        if (
            this.document.components == null ||
            this.document.components.parameters == null ||
            !parameter.$ref.startsWith(PARAMETER_REFERENCE_PREFIX)
        ) {
            throw new CliError({ message: `Failed to resolve ${parameter.$ref}`, code: CliError.Code.ReferenceError });
        }
        const parameterKey = parameter.$ref.substring(PARAMETER_REFERENCE_PREFIX.length);
        const resolvedParameter = this.document.components.parameters[parameterKey];
        if (resolvedParameter == null) {
            throw new CliError({ message: `${parameter.$ref} is undefined`, code: CliError.Code.ReferenceError });
        }
        if (isReferenceObject(resolvedParameter)) {
            return this.resolveParameterReference(resolvedParameter);
        }
        return resolvedParameter;
    }

    public resolveRequestBodyReference(requestBody: OpenAPIV3.ReferenceObject): OpenAPIV3.RequestBodyObject {
        if (
            this.document.components == null ||
            this.document.components.requestBodies == null ||
            !requestBody.$ref.startsWith(REQUEST_BODY_REFERENCE_PREFIX)
        ) {
            throw new CliError({
                message: `Failed to resolve ${requestBody.$ref}`,
                code: CliError.Code.ReferenceError
            });
        }
        const requestBodyKey = requestBody.$ref.substring(REQUEST_BODY_REFERENCE_PREFIX.length);
        const resolvedRequestBody = this.document.components.requestBodies[requestBodyKey];
        if (resolvedRequestBody == null) {
            throw new CliError({ message: `${requestBody.$ref} is undefined`, code: CliError.Code.ReferenceError });
        }
        if (isReferenceObject(resolvedRequestBody)) {
            return this.resolveRequestBodyReference(resolvedRequestBody);
        }
        return resolvedRequestBody;
    }

    public resolveResponseReference(response: OpenAPIV3.ReferenceObject): OpenAPIV3.ResponseObject {
        if (
            this.document.components == null ||
            this.document.components.responses == null ||
            !response.$ref.startsWith(RESPONSE_REFERENCE_PREFIX)
        ) {
            throw new CliError({ message: `Failed to resolve ${response.$ref}`, code: CliError.Code.ReferenceError });
        }
        const parameterKey = response.$ref.substring(RESPONSE_REFERENCE_PREFIX.length);
        const resolvedResponse = this.document.components.responses[parameterKey];
        if (resolvedResponse == null) {
            throw new CliError({ message: `${response.$ref} is undefined`, code: CliError.Code.ReferenceError });
        }
        if (isReferenceObject(resolvedResponse)) {
            return this.resolveResponseReference(resolvedResponse);
        }
        return resolvedResponse;
    }

    public resolveExampleReference(example: OpenAPIV3.ReferenceObject): OpenAPIV3.ExampleObject {
        if (
            this.document.components == null ||
            this.document.components.examples == null ||
            !example.$ref.startsWith(EXAMPLES_REFERENCE_PREFIX)
        ) {
            throw new CliError({ message: `Failed to resolve ${example.$ref}`, code: CliError.Code.ReferenceError });
        }
        const parameterKey = example.$ref.substring(EXAMPLES_REFERENCE_PREFIX.length);
        const resolvedExample = this.document.components.examples[parameterKey];
        if (resolvedExample == null) {
            throw new CliError({ message: `${example.$ref} is undefined`, code: CliError.Code.ReferenceError });
        }
        if (isReferenceObject(resolvedExample)) {
            return this.resolveExampleReference(resolvedExample);
        }
        return resolvedExample;
    }

    public resolveSecuritySchemeReference(securityScheme: OpenAPIV3.ReferenceObject): OpenAPIV3.SecuritySchemeObject {
        if (
            this.document.components == null ||
            this.document.components.securitySchemes == null ||
            !securityScheme.$ref.startsWith(SECURITY_SCHEME_REFERENCE_PREFIX)
        ) {
            throw new CliError({
                message: `Failed to resolve ${securityScheme.$ref}`,
                code: CliError.Code.ReferenceError
            });
        }
        const securitySchemeKey = securityScheme.$ref.substring(SECURITY_SCHEME_REFERENCE_PREFIX.length);
        const resolvedSecurityScheme = this.document.components.securitySchemes[securitySchemeKey];
        if (resolvedSecurityScheme == null) {
            throw new CliError({ message: `${securityScheme.$ref} is undefined`, code: CliError.Code.ReferenceError });
        }
        if (isReferenceObject(resolvedSecurityScheme)) {
            return this.resolveSecuritySchemeReference(resolvedSecurityScheme);
        }
        return resolvedSecurityScheme;
    }

    public referenceExists(ref: string): boolean {
        // Step 1: Get keys
        const keys = ref
            .substring(2)
            .split("/")
            .map((key) => key.replace(/~1/g, "/"));

        // Step 2: Index recursively into the document with all the keys
        // biome-ignore lint/suspicious/noExplicitAny: allow explicit any
        let resolvedSchema: any = this.document;
        for (const key of keys) {
            if (typeof resolvedSchema !== "object" || resolvedSchema == null) {
                return false;
            }
            resolvedSchema = resolvedSchema[key];
        }
        return true;
    }

    public getNamespace(schemaId: SchemaId): string | undefined {
        return this.schemaNamespaceMapping?.get(schemaId);
    }

    public hasComponentSchemaWithGeneratedName(generatedName: string): boolean {
        this.componentSchemaGeneratedNames ??= new Set(
            Object.entries(this.document.components?.schemas ?? {})
                .filter(([_, schema]) => getExtension<boolean>(schema, FernOpenAPIExtension.IGNORE) !== true)
                .map(
                    ([schemaId, schema]) =>
                        // x-fern-type-name declares the component under that name instead.
                        getExtension<string>(schema, FernOpenAPIExtension.TYPE_NAME) ??
                        getGeneratedTypeName([schemaId], this.options.preserveSchemaIds)
                )
        );
        return this.componentSchemaGeneratedNames.has(generatedName);
    }

    public abstract markSchemaAsReferencedByNonRequest(schemaId: SchemaId): void;

    public abstract markSchemaAsReferencedByRequest(schemaId: SchemaId): void;

    public abstract getReferencedSchemas(): Set<SchemaId>;

    public abstract getDummy(): AbstractOpenAPIV3ParserContext;

    public abstract markReferencedByDiscriminatedUnion(
        schema: OpenAPIV3.ReferenceObject,
        discriminant: string,
        times: number
    ): void;

    public abstract markSchemaWithDiscriminantValue(
        schema: OpenAPIV3.ReferenceObject,
        discriminant: string,
        discriminantValue: string
    ): void;

    public abstract getDiscriminatedUnionMetadata(
        schema: OpenAPIV3.ReferenceObject
    ): DiscriminatedUnionMetadata | undefined;

    public abstract getReferencesFromDiscriminatedUnion(
        schema: OpenAPIV3.ReferenceObject
    ): DiscriminatedUnionReference | undefined;

    public abstract excludeSchema(schemaId: SchemaId): void;

    public abstract isSchemaExcluded(schemaId: SchemaId): boolean;

    private buildSchemaNamespaceMapping(): Map<SchemaId, string | undefined> | undefined {
        const mapping = new Map<SchemaId, string | undefined>();

        if (!this.document.components?.schemas) {
            return mapping;
        }

        const sharedErrorSchemaName =
            this.namespace != null ? getSharedErrorResponsesSchemaName(this.options) : undefined;
        for (const [schemaName, schemaDefinition] of Object.entries(this.document.components.schemas)) {
            if (!schemaDefinition || isReferenceObject(schemaDefinition)) {
                continue;
            }
            if (schemaName === sharedErrorSchemaName) {
                // The API-wide `error-responses` body lives in the root package, not in this spec's namespace.
                mapping.set(schemaName, undefined);
                continue;
            }
            mapping.set(
                schemaName,
                getExtension<string>(schemaDefinition, FernOpenAPIExtension.SDK_NAMESPACE) || this.namespace
            );
        }

        return mapping;
    }
}
