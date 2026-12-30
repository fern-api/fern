import { tokenizeOperationId } from "@fern-api/core-utils";
import { RawSchemas } from "@fern-api/fern-definition-schema";
import { Deprecation, HttpHeader, HttpMethod, HttpRequestBody, PathParameter, QueryParameter } from "@fern-api/ir-sdk";
import { getOriginalName, getWireValue } from "@fern-api/ir-utils";
import { AbstractConverter, Converters, Extensions } from "@fern-api/v3-importer-commons";
import { camelCase, isEqual } from "lodash-es";
import { OpenAPIV3_1 } from "openapi-types";

import { FernStreamingExtension } from "../../../extensions/x-fern-streaming.js";
import { GroupNameAndLocation } from "../../../types/GroupNameAndLocation.js";
import { OpenAPIConverterContext3_1 } from "../../OpenAPIConverterContext3_1.js";
import { ParameterConverter } from "../ParameterConverter.js";
import { RequestBodyConverter } from "../RequestBodyConverter.js";

const PATH_PARAM_REGEX = /{([^}]+)}/g;

const HEADERS_TO_SKIP = new Set([
    "user-agent",
    "content-length",
    "content-type",
    "x-forwarded-for",
    "cookie",
    "origin",
    "content-disposition",
    "x-ping-custom-domain"
]);

export declare namespace AbstractOperationConverter {
    export interface Args extends AbstractConverter.Args<OpenAPIConverterContext3_1> {
        operation: OpenAPIV3_1.OperationObject;
        method: OpenAPIV3_1.HttpMethods;
        path: string;
        pathItemParameters?: (OpenAPIV3_1.ReferenceObject | OpenAPIV3_1.ParameterObject)[];
    }

    export interface Output {
        group?: string[];
        groupDisplayName?: string;
        groupDescription?: string;
        inlinedTypes: Record<string, Converters.SchemaConverters.SchemaConverter.ConvertedSchema>;
    }
}
interface ConvertedRequestBody {
    requestBody: HttpRequestBody;
    streamRequestBody: HttpRequestBody | undefined;
    examples?: Record<string, OpenAPIV3_1.ExampleObject>;
    inlinedPropertiesByAudience?: Record<string, Set<string>>;
}

export abstract class AbstractOperationConverter extends AbstractConverter<
    OpenAPIConverterContext3_1,
    AbstractOperationConverter.Output
> {
    protected readonly operation: OpenAPIV3_1.OperationObject;
    protected readonly method: OpenAPIV3_1.HttpMethods;
    protected readonly path: string;
    protected readonly pathItemParameters: (OpenAPIV3_1.ReferenceObject | OpenAPIV3_1.ParameterObject)[];
    protected inlinedTypes: Record<string, Converters.SchemaConverters.SchemaConverter.ConvertedSchema> = {};

    constructor({
        context,
        breadcrumbs,
        operation,
        method,
        path,
        pathItemParameters
    }: AbstractOperationConverter.Args) {
        super({ context, breadcrumbs });
        this.operation = operation;
        this.method = method;
        this.path = path;
        this.pathItemParameters = pathItemParameters ?? [];
    }

    public abstract convert(): AbstractOperationConverter.Output | undefined;

    protected convertDeprecation(): Deprecation | undefined {
        return new Extensions.FernDeprecationExtension({
            breadcrumbs: this.breadcrumbs,
            node: this.operation,
            context: this.context
        }).convert();
    }

    protected convertHttpMethod(): HttpMethod | undefined {
        switch (this.method) {
            case "get":
                return HttpMethod.Get;
            case "post":
                return HttpMethod.Post;
            case "put":
                return HttpMethod.Put;
            case "delete":
                return HttpMethod.Delete;
            case "patch":
                return HttpMethod.Patch;
            case "head":
                return HttpMethod.Head;
            default:
                return undefined;
        }
    }

    protected convertParameters({ breadcrumbs }: { breadcrumbs: string[] }): {
        pathParameters: PathParameter[];
        queryParameters: QueryParameter[];
        headers: HttpHeader[];
    } {
        const pathParameters: PathParameter[] = [];
        const queryParameters: QueryParameter[] = [];
        const headers: HttpHeader[] = [];

        const mergedParameters = this.mergeParameters(this.pathItemParameters, this.operation.parameters ?? []);

        if (mergedParameters.length === 0) {
            this.checkMissingPathParameters(pathParameters);
            return { pathParameters, queryParameters, headers };
        }

        for (const parameter of mergedParameters) {
            const resolvedParameter = this.context.resolveMaybeReference<OpenAPIV3_1.ParameterObject>({
                schemaOrReference: parameter,
                breadcrumbs
            });
            if (resolvedParameter == null) {
                continue;
            }

            const parameterConverter = new ParameterConverter({
                context: this.context,
                breadcrumbs,
                parameter: resolvedParameter
            });

            const convertedParameter = parameterConverter.convert();
            if (convertedParameter != null) {
                this.inlinedTypes = { ...this.inlinedTypes, ...convertedParameter.inlinedTypes };
                switch (convertedParameter.type) {
                    case "path":
                        pathParameters.push(convertedParameter.parameter);
                        break;
                    case "query":
                        queryParameters.push(convertedParameter.parameter);
                        break;
                    case "header": {
                        const headerName = getOriginalName(convertedParameter.parameter.name);
                        const headerWireValue = getWireValue(convertedParameter.parameter.name);

                        let duplicateHeader = false;
                        const authSchemes = this.context.authOverrides?.["auth-schemes"];
                        if (authSchemes != null) {
                            for (const authScheme of Object.values(authSchemes)) {
                                if (
                                    isHeaderAuthScheme(authScheme) &&
                                    authScheme.header.toLowerCase() === headerWireValue.toLowerCase()
                                ) {
                                    duplicateHeader = true;
                                    break;
                                }
                            }
                        }

                        const globalHeaderNames = this.context.globalHeaderNames;
                        if (globalHeaderNames != null) {
                            for (const globalHeaderName of globalHeaderNames) {
                                if (globalHeaderName.toLowerCase() === headerWireValue.toLowerCase()) {
                                    duplicateHeader = true;
                                    break;
                                }
                            }
                        }

                        if (!HEADERS_TO_SKIP.has(headerName.toLowerCase()) && !duplicateHeader) {
                            headers.push(convertedParameter.parameter);
                        }
                        break;
                    }
                }
            }
        }

        this.checkMissingPathParameters(pathParameters);
        return { pathParameters, queryParameters, headers };
    }

    /**
     * Per the OpenAPI spec, path-level parameters are inherited by all operations
     * unless overridden by an operation-level parameter with the same name and location.
     */
    protected mergeParameters(
        pathItemParams: (OpenAPIV3_1.ReferenceObject | OpenAPIV3_1.ParameterObject)[],
        operationParams: (OpenAPIV3_1.ReferenceObject | OpenAPIV3_1.ParameterObject)[]
    ): (OpenAPIV3_1.ReferenceObject | OpenAPIV3_1.ParameterObject)[] {
        if (pathItemParams.length === 0) {
            return operationParams;
        }
        if (operationParams.length === 0) {
            return pathItemParams;
        }

        const resolvedOperationParams = new Set<string>();
        for (const param of operationParams) {
            const resolved = this.context.resolveMaybeReference<OpenAPIV3_1.ParameterObject>({
                schemaOrReference: param,
                breadcrumbs: this.breadcrumbs
            });
            if (resolved != null) {
                resolvedOperationParams.add(`${resolved.in}:${resolved.name}`);
            }
        }

        const inheritedParams = pathItemParams.filter((param) => {
            const resolved = this.context.resolveMaybeReference<OpenAPIV3_1.ParameterObject>({
                schemaOrReference: param,
                breadcrumbs: this.breadcrumbs
            });
            if (resolved == null) {
                return false;
            }
            return !resolvedOperationParams.has(`${resolved.in}:${resolved.name}`);
        });

        return [...inheritedParams, ...operationParams];
    }

    protected checkMissingPathParameters(pathParameters: PathParameter[]): void {
        const pathParams = [...this.path.matchAll(PATH_PARAM_REGEX)].map((match) => match[1]);
        const missingPathParams = pathParams.filter(
            (param) => !pathParameters.some((p) => getOriginalName(p.name) === param)
        );
        for (const param of missingPathParams) {
            if (param == null) {
                continue;
            }
            const exampleName = `${param}_example`;
            pathParameters.push({
                name: this.context.casingsGenerator.generateName(param),
                valueType: AbstractConverter.STRING,
                docs: undefined,
                location: "ENDPOINT",
                variable: undefined,
                v2Examples: {
                    userSpecifiedExamples: {},
                    autogeneratedExamples: {
                        [exampleName]: this.generateStringParameterExample({ example: param })
                    }
                },
                explode: undefined,
                clientDefault: undefined
            });
        }
    }

    protected convertRequestBody({
        breadcrumbs,
        group,
        method,
        streamingExtension,
        queryParameters
    }: {
        breadcrumbs: string[];
        group: string[] | undefined;
        method: string;
        streamingExtension: FernStreamingExtension.Output | undefined;
        queryParameters?: QueryParameter[];
    }): ConvertedRequestBody[] | undefined | null {
        if (this.operation.requestBody == null) {
            return undefined;
        }

        const resolvedRequestBody = this.context.resolveMaybeReference<OpenAPIV3_1.RequestBodyObject>({
            schemaOrReference: this.operation.requestBody,
            breadcrumbs
        });

        if (resolvedRequestBody == null) {
            return null;
        }

        const convertedRequestBodies: ConvertedRequestBody[] = [];

        for (const [contentType, mediaType] of Object.entries(resolvedRequestBody.content)) {
            const requestBodyConverter = new RequestBodyConverter({
                context: this.context,
                breadcrumbs,
                contentType,
                mediaType,
                description: resolvedRequestBody.description,
                required: resolvedRequestBody.required,
                group: group ?? [],
                method,
                streamingExtension,
                queryParameters
            });
            const convertedRequestBody = requestBodyConverter.convert();
            if (convertedRequestBody != null) {
                this.inlinedTypes = {
                    ...this.inlinedTypes,
                    ...convertedRequestBody.inlinedTypes
                };
                convertedRequestBodies.push({
                    requestBody: convertedRequestBody.requestBody,
                    streamRequestBody: convertedRequestBody.streamRequestBody,
                    examples: convertedRequestBody.examples,
                    inlinedPropertiesByAudience: convertedRequestBody.inlinedPropertiesByAudience
                });
            }
        }

        return convertedRequestBodies;
    }

    protected computeGroupNameAndLocationFromExtensions(): GroupNameAndLocation | undefined {
        const methodNameExtension = new Extensions.SdkMethodNameExtension({
            breadcrumbs: this.breadcrumbs,
            operation: this.operation,
            context: this.context
        });
        const method = methodNameExtension.convert()?.methodName;

        const groupNameExtension = new Extensions.SdkGroupNameExtension({
            breadcrumbs: this.breadcrumbs,
            operation: this.operation,
            context: this.context
        });
        const group = groupNameExtension.convert()?.groups ?? [];

        if (method != null) {
            return { group, method };
        }

        const nonEmptyGroup = group.filter((segment) => segment.length > 0);
        if (nonEmptyGroup.length > 0) {
            return {
                group: nonEmptyGroup,
                method: this.computeGroupNameFromTagAndOperationId().method
            };
        }

        return undefined;
    }

    protected evaluateMethodNameFromOperation(): string {
        const operationId = this.operation.operationId;
        if (operationId == null) {
            return this.operation.summary != null
                ? camelCase(this.operation.summary)
                : camelCase(`${this.method}_${this.path.split("/").join("_")}`);
        }
        return operationId;
    }

    // A dot in a method name is parsed as a reference to another file (`import.endpoint`),
    // so dotted operation ids must be collapsed into a single name. This runs after
    // tokenization so that grouping still sees the individual tokens.
    protected sanitizeMethodName(methodName: string): string {
        return methodName.includes(".") ? camelCase(methodName) : methodName;
    }

    protected computeGroupNameFromTagAndOperationId(): GroupNameAndLocation {
        const tag = this.operation.tags?.[0];
        const methodName = this.evaluateMethodNameFromOperation();

        if (tag == null) {
            return { method: this.sanitizeMethodName(methodName) };
        }

        const respectWordBoundaries = this.context.settings.respectOperationIdWordBoundaries;
        const tagTokens = tokenizeOperationId(tag, respectWordBoundaries);
        const methodNameTokens = tokenizeOperationId(methodName, respectWordBoundaries);

        if (isEqual(tagTokens, methodNameTokens)) {
            return {
                method: tag
            };
        }
        return this.computeGroupAndMethodFromTokens({
            tag,
            tagTokens,
            methodName,
            methodNameTokens
        });
    }

    protected computeGroupAndMethodFromTokens({
        tag,
        tagTokens,
        methodName,
        methodNameTokens
    }: {
        tag: string;
        tagTokens: string[];
        methodName: string;
        methodNameTokens: string[];
    }): GroupNameAndLocation {
        const tagIsNotPrefixOfMethodName = tagTokens.some((tagToken, index) => tagToken !== methodNameTokens[index]);

        if (tagIsNotPrefixOfMethodName) {
            return {
                group: [tag],
                method: this.sanitizeMethodName(methodName)
            };
        }

        const methodTokens = methodNameTokens.slice(tagTokens.length);

        // A leading digit is not a valid identifier, so keep the whole method name rather than
        // stripping the tag prefix (e.g. tag `files` + `files2GetThumbnail`).
        if (methodTokens[0] != null && /^\d/.test(methodTokens[0])) {
            return {
                group: [tag],
                method: this.sanitizeMethodName(methodName)
            };
        }

        return {
            group: [tag],
            method: camelCase(methodTokens.join("_"))
        };
    }

    private generateStringParameterExample({ example }: { example: unknown }): unknown {
        const exampleConverter = new Converters.ExampleConverter({
            breadcrumbs: this.breadcrumbs,
            context: this.context,
            schema: { type: "string" },
            example
        });
        const { validExample } = exampleConverter.convert();
        return validExample;
    }
}

function isHeaderAuthScheme(
    scheme: RawSchemas.AuthSchemeDeclarationSchema
): scheme is RawSchemas.HeaderAuthSchemeSchema {
    return (scheme as RawSchemas.HeaderAuthSchemeSchema)?.header != null;
}
