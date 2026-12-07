import { FERN_PACKAGE_MARKER_FILENAME } from "@fern-api/configuration";
import { assertNever, MediaType } from "@fern-api/core-utils";
import { RawSchemas } from "@fern-api/fern-definition-schema";
import {
    Endpoint,
    EndpointExample,
    ObjectProperty,
    Request,
    RetriesConfiguration,
    Schema,
    SchemaId
} from "@fern-api/openapi-ir";
import { RelativeFilePath } from "@fern-api/path-utils";
import { CliError } from "@fern-api/task-context";
import { camelCase } from "lodash-es";
import { buildEndpointExample } from "./buildEndpointExample.js";
import { ERROR_DECLARATIONS_FILENAME, EXTERNAL_AUDIENCE } from "./buildFernDefinition.js";
import { buildHeader } from "./buildHeader.js";
import { buildPathParameter } from "./buildPathParameter.js";
import { buildQueryParameter } from "./buildQueryParameter.js";
import { getAllParentSchemasToInline, getProperties, getSchemaIdOfResolvedType } from "./buildTypeDeclaration.js";
import { buildTypeReference } from "./buildTypeReference.js";
import { OpenApiIrConverterContext } from "./OpenApiIrConverterContext.js";
import { State } from "./State.js";
import { convertAvailability } from "./utils/convertAvailability.js";
import { convertFullExample } from "./utils/convertFullExample.js";
import { convertSdkGroupNameToFile, resolveLocationWithNamespace } from "./utils/convertSdkGroupName.js";
import { convertXmlPropertyToEncodingSchema } from "./utils/convertToEncodingSchema.js";
import { convertToHttpMethod } from "./utils/convertToHttpMethod.js";
import { convertToSourceSchema } from "./utils/convertToSourceSchema.js";
import { getGroupNameForSchema } from "./utils/getGroupNameForSchema.js";
import { getEndpointNamespace, getErrorNamespace } from "./utils/getNamespaceFromGroup.js";
import {
    getDocsFromTypeReference,
    getTypeFromTypeReference,
    stripNullableWrapperForExtends
} from "./utils/getTypeFromTypeReference.js";
import { isWriteMethod } from "./utils/isWriteMethod.js";

const PATH_PARAM_DECONFLICT_SUFFIX = "PathParam";
const QUERY_PARAM_DECONFLICT_SUFFIX = "_query";

/**
 * Collects the SDK-facing names of the request body properties for an endpoint:
 * the multipart property keys, the inlined json/formUrlEncoded object properties
 * (including allOf-inherited properties), or `body` when the request body is
 * emitted as a single referenced property.
 */
function getRequestBodyPropertyNames({
    request,
    context,
    namespace
}: {
    request: Request | undefined;
    context: OpenApiIrConverterContext;
    namespace: string | undefined;
}): Set<string> {
    const bodyPropertyNames = new Set<string>();

    if (request == null) {
        return bodyPropertyNames;
    }
    switch (request.type) {
        case "multipart":
            for (const property of request.properties) {
                bodyPropertyNames.add(property.key);
            }
            break;
        case "json":
        case "formUrlEncoded": {
            const maybeSchemaId = request.schema.type === "reference" ? request.schema.schema : undefined;
            const resolvedSchema =
                request.schema.type === "reference"
                    ? context.getSchema(request.schema.schema, namespace)
                    : request.schema;
            if (
                resolvedSchema?.type !== "object" ||
                (maybeSchemaId != null && context.isResponseReachable(maybeSchemaId))
            ) {
                // the request body is emitted as a single referenced `body` property
                bodyPropertyNames.add("body");
                break;
            }
            for (const property of resolvedSchema.properties) {
                bodyPropertyNames.add(property.nameOverride ?? property.key);
            }
            for (const allOfRef of resolvedSchema.allOf) {
                const { properties: allOfProperties } = getProperties(context, allOfRef.schema, namespace);
                for (const property of allOfProperties) {
                    bodyPropertyNames.add(property.nameOverride ?? property.key);
                }
            }
            break;
        }
        case "octetStream":
            break;
        default:
            assertNever(request);
    }

    return bodyPropertyNames;
}

/**
 * Collects the SDK-facing names of all non-path request properties (query parameters,
 * headers, and request body properties) for an endpoint. Path parameters whose names
 * collide with these are automatically renamed (see deconflictPathParameterName), which
 * is wire-safe because path parameter names never appear on the wire.
 */
function getReservedRequestPropertyNames({
    endpoint,
    context,
    namespace
}: {
    endpoint: Endpoint;
    context: OpenApiIrConverterContext;
    namespace: string | undefined;
}): Set<string> {
    const reservedNames = getRequestBodyPropertyNames({ request: endpoint.request, context, namespace });

    for (const queryParameter of endpoint.queryParameters) {
        reservedNames.add(queryParameter.name);
    }
    for (const header of endpoint.headers) {
        reservedNames.add(header.parameterNameOverride ?? header.name);
    }

    return reservedNames;
}

/**
 * Returns a deterministic, non-colliding SDK name for a path parameter whose name
 * collides with another request property (e.g. `idType` -> `idTypePathParam`).
 * The wire format is unchanged: path parameter names never appear on the wire.
 */
function deconflictPathParameterName({
    pathParameterName,
    reservedNames,
    pathParameters
}: {
    pathParameterName: string;
    reservedNames: Set<string>;
    pathParameters: Endpoint["pathParameters"];
}): string {
    const otherPathParameterNames = new Set<string>();
    for (const pathParameter of pathParameters) {
        const name = pathParameter.parameterNameOverride ?? pathParameter.name;
        if (name !== pathParameterName) {
            otherPathParameterNames.add(name);
        }
    }
    let candidate = `${pathParameterName}${PATH_PARAM_DECONFLICT_SUFFIX}`;
    let counter = 2;
    while (reservedNames.has(candidate) || otherPathParameterNames.has(candidate)) {
        candidate = `${pathParameterName}${PATH_PARAM_DECONFLICT_SUFFIX}${counter}`;
        counter++;
    }
    return candidate;
}

/**
 * Returns a deterministic, non-colliding SDK name for a query parameter whose SDK name
 * resolves (after camelCase normalization) to the same generated name as an inlined
 * request body property. The wire format is unchanged: the rename only sets the `name`
 * override on the query parameter schema, so the query parameter key (the wire name)
 * stays the same.
 */
function deconflictQueryParameterName({
    queryParameterName,
    camelCaseNormalizedReservedNames
}: {
    queryParameterName: string;
    camelCaseNormalizedReservedNames: Set<string>;
}): string {
    let candidate = `${queryParameterName}${QUERY_PARAM_DECONFLICT_SUFFIX}`;
    let counter = 2;
    while (camelCaseNormalizedReservedNames.has(camelCase(candidate))) {
        candidate = `${queryParameterName}${QUERY_PARAM_DECONFLICT_SUFFIX}${counter}`;
        counter++;
    }
    return candidate;
}

export interface ConvertedEndpoint {
    value: RawSchemas.HttpEndpointSchema;
    schemaIdsToExclude: string[];
}

export function buildEndpoint({
    endpoint,
    declarationFile,
    context
}: {
    context: OpenApiIrConverterContext;
    declarationFile: RelativeFilePath;
    endpoint: Endpoint;
}): ConvertedEndpoint {
    let schemaIdsToExclude: string[] = [];

    const names = new Set<string>();

    let path = endpoint.path;

    const maybeEndpointNamespace = getEndpointNamespace(endpoint.sdkName, endpoint.namespace);

    const reservedRequestPropertyNames = getReservedRequestPropertyNames({
        endpoint,
        context,
        namespace: maybeEndpointNamespace
    });

    const pathParameterRenames: Record<string, string> = {};
    const pathParameters: Record<string, RawSchemas.HttpPathParameterSchema> = {};
    for (const pathParameter of endpoint.pathParameters) {
        let parameterNameOverride = pathParameter.parameterNameOverride;
        if (parameterNameOverride == null && reservedRequestPropertyNames.has(pathParameter.name)) {
            parameterNameOverride = deconflictPathParameterName({
                pathParameterName: pathParameter.name,
                reservedNames: reservedRequestPropertyNames,
                pathParameters: endpoint.pathParameters
            });
            pathParameterRenames[pathParameter.name] = parameterNameOverride;
        }
        if (parameterNameOverride) {
            path = path.replace(`{${pathParameter.name}}`, `{${parameterNameOverride}}`);
        }
        pathParameters[parameterNameOverride ?? pathParameter.name] = buildPathParameter({
            pathParameter,
            context,
            fileContainingReference: declarationFile,
            namespace: maybeEndpointNamespace
        });
    }

    // A query parameter whose SDK name camelCases to the same generated name as an inlined
    // request body property (e.g. query `envelope_ids` vs body property `envelopeIds`) trips the
    // validator's no-conflicting-request-wrapper-properties rule, so give the query parameter a
    // non-colliding `name` override. The wire name (the query parameter key) is unchanged.
    const requestBodyPropertyNames = getRequestBodyPropertyNames({
        request: endpoint.request,
        context,
        namespace: maybeEndpointNamespace
    });
    const camelCaseNormalizedBodyPropertyNames = new Set<string>();
    for (const bodyPropertyName of requestBodyPropertyNames) {
        camelCaseNormalizedBodyPropertyNames.add(camelCase(bodyPropertyName));
    }
    const camelCaseNormalizedReservedNames = new Set<string>();
    for (const reservedName of reservedRequestPropertyNames) {
        camelCaseNormalizedReservedNames.add(camelCase(reservedName));
    }
    for (const pathParameter of endpoint.pathParameters) {
        camelCaseNormalizedReservedNames.add(camelCase(pathParameter.parameterNameOverride ?? pathParameter.name));
    }
    const queryParameterSdkNameOverrides: Record<string, string> = {};
    for (const queryParameter of context.options.deconflictRequestParameters ? endpoint.queryParameters : []) {
        if (queryParameter.parameterNameOverride != null) {
            // an explicit x-fern-parameter-name override is left untouched
            camelCaseNormalizedReservedNames.add(camelCase(queryParameter.parameterNameOverride));
            continue;
        }
        if (camelCaseNormalizedBodyPropertyNames.has(camelCase(queryParameter.name))) {
            const sdkNameOverride = deconflictQueryParameterName({
                queryParameterName: queryParameter.name,
                camelCaseNormalizedReservedNames
            });
            queryParameterSdkNameOverrides[queryParameter.name] = sdkNameOverride;
            camelCaseNormalizedReservedNames.add(camelCase(sdkNameOverride));
        }
    }

    const queryParameters: Record<string, RawSchemas.HttpQueryParameterSchema> = {};
    for (const queryParameter of endpoint.queryParameters) {
        const sdkNameOverride = queryParameterSdkNameOverrides[queryParameter.name];
        const convertedQueryParameter = buildQueryParameter({
            queryParameter,
            context,
            fileContainingReference: declarationFile,
            namespace: maybeEndpointNamespace
        });
        if (convertedQueryParameter == null) {
            // TODO(dsinghvi): HACKHACK we are just excluding certain query params from the SDK
            continue;
        }
        if (sdkNameOverride != null) {
            queryParameters[queryParameter.name] =
                typeof convertedQueryParameter === "string"
                    ? { type: convertedQueryParameter, name: sdkNameOverride }
                    : { ...convertedQueryParameter, name: sdkNameOverride };
        } else {
            queryParameters[queryParameter.name] = convertedQueryParameter;
        }
        names.add(sdkNameOverride ?? queryParameter.name);
    }

    let pagination: RawSchemas.PaginationSchema | undefined = undefined;
    if (endpoint.pagination != null) {
        switch (endpoint.pagination.type) {
            case "cursor":
                pagination = {
                    cursor: endpoint.pagination.cursor,
                    next_cursor: endpoint.pagination.nextCursor,
                    results: endpoint.pagination.results
                };
                break;
            case "offset":
                pagination = {
                    offset: endpoint.pagination.offset,
                    step: endpoint.pagination.step,
                    results: endpoint.pagination.results,
                    "has-next-page": endpoint.pagination.hasNextPage
                };
                break;
            case "custom":
                pagination = {
                    type: "custom",
                    results: endpoint.pagination.results
                };
                break;
            case "uri":
                pagination = {
                    next_uri: endpoint.pagination.nextUri,
                    results: endpoint.pagination.results
                };
                break;
            case "path":
                pagination = {
                    next_path: endpoint.pagination.nextPath,
                    results: endpoint.pagination.results
                };
                break;
            default:
                assertNever(endpoint.pagination);
        }
    }
    const convertedEndpoint: RawSchemas.HttpEndpointSchema = {
        path,
        method: convertToHttpMethod(endpoint.method),
        auth: convertEndpointAuth({ endpoint, context }),
        docs: endpoint.description ?? undefined,
        pagination,
        source: endpoint.source != null ? convertToSourceSchema(endpoint.source) : undefined
    };

    if (
        !endpointRequestSupportsInlinedPathParameters({ context, request: endpoint.request }) &&
        Object.keys(pathParameters).length > 0
    ) {
        convertedEndpoint["path-parameters"] = pathParameters;
    }

    if (endpoint.summary != null) {
        convertedEndpoint["display-name"] = endpoint.summary;
    }

    if (endpoint.subtitle != null) {
        convertedEndpoint["subtitle"] = endpoint.subtitle;
    }

    const headers: Record<string, RawSchemas.HttpHeaderSchema> = {};
    const alreadyUsedHeaders = context.builder.getGlobalHeaderNames();
    const authHeaderName = context.builder.getAuthHeaderName();
    if (authHeaderName != null) {
        alreadyUsedHeaders.add(authHeaderName);
    }
    const endpointSpecificHeaders = endpoint.headers.filter((header) => {
        return !alreadyUsedHeaders.has(header.name);
    });
    for (const header of endpointSpecificHeaders) {
        const headerSchema = buildHeader({
            header,
            context,
            fileContainingReference: declarationFile,
            namespace: maybeEndpointNamespace
        });
        headers[header.name] = headerSchema;
        names.add(typeof headerSchema === "string" ? header.name : (headerSchema.name ?? header.name));
    }

    if (endpoint.request != null) {
        context.setInState(State.Request);
        const convertedRequest = getRequest({
            endpoint,
            context,
            declarationFile,
            request: endpoint.request,
            generatedRequestName: endpoint.generatedRequestName,
            requestNameOverride: endpoint.requestNameOverride ?? undefined,
            pathParameters:
                context.options.inlinePathParameters && Object.keys(pathParameters).length > 0
                    ? pathParameters
                    : undefined,
            queryParameters: Object.keys(queryParameters).length > 0 ? queryParameters : undefined,
            headers: Object.keys(headers).length > 0 ? headers : undefined,
            usedNames: names,
            namespace: maybeEndpointNamespace
        });
        convertedEndpoint.request = convertedRequest.value;
        schemaIdsToExclude = [...schemaIdsToExclude, ...(convertedRequest.schemaIdsToExclude ?? [])];
        context.unsetInState(State.Request);
    } else {
        const hasPathParams = context.options.inlinePathParameters && Object.keys(pathParameters).length > 0;
        const hasQueryParams = Object.keys(queryParameters).length > 0;
        const hasHeaders = Object.keys(headers).length > 0;

        const convertedRequest: RawSchemas.HttpRequestSchema = {};

        if (hasPathParams || hasQueryParams || hasHeaders) {
            convertedRequest.name = endpoint.requestNameOverride ?? endpoint.generatedRequestName;
        }
        if (hasPathParams) {
            convertedRequest["path-parameters"] = pathParameters;
        }
        if (hasQueryParams) {
            convertedRequest["query-parameters"] = queryParameters;
        }
        if (hasHeaders) {
            convertedRequest.headers = headers;
        }

        if (Object.keys(convertedRequest).length > 0) {
            convertedEndpoint.request = convertedRequest;
        }
    }

    if (endpoint.response != null) {
        endpoint.response._visit({
            json: (jsonResponse) => {
                const responseTypeReference = buildTypeReference({
                    schema: jsonResponse.schema,
                    context,
                    fileContainingReference: declarationFile,
                    namespace: maybeEndpointNamespace,
                    declarationDepth: 0,
                    variant:
                        context.options.respectReadonlySchemas && context.options.useReadVariantForResponses
                            ? "read"
                            : undefined
                });
                convertedEndpoint.response = {
                    docs: jsonResponse.description ?? undefined,
                    type: getTypeFromTypeReference(responseTypeReference)
                };
                if (jsonResponse.statusCode != null) {
                    convertedEndpoint.response["status-code"] = jsonResponse.statusCode;
                }
                if (jsonResponse.responseProperty != null) {
                    convertedEndpoint.response.property = jsonResponse.responseProperty;
                }
            },
            streamingJson: (jsonResponse) => {
                const responseTypeReference = buildTypeReference({
                    schema: jsonResponse.schema,
                    context,
                    fileContainingReference: declarationFile,
                    namespace: maybeEndpointNamespace,
                    declarationDepth: 0,
                    variant:
                        context.options.respectReadonlySchemas && context.options.useReadVariantForResponses
                            ? "read"
                            : undefined
                });
                convertedEndpoint["response-stream"] = {
                    docs: jsonResponse.description ?? undefined,
                    type: getTypeFromTypeReference(responseTypeReference),
                    format: "json",
                    terminator: jsonResponse.terminator ?? undefined
                };
            },
            streamingSse: (jsonResponse) => {
                const responseTypeReference = buildTypeReference({
                    schema: jsonResponse.schema,
                    context,
                    fileContainingReference: declarationFile,
                    namespace: maybeEndpointNamespace,
                    declarationDepth: 0,
                    variant:
                        context.options.respectReadonlySchemas && context.options.useReadVariantForResponses
                            ? "read"
                            : undefined
                });
                convertedEndpoint["response-stream"] = {
                    docs: jsonResponse.description ?? undefined,
                    type: getTypeFromTypeReference(responseTypeReference),
                    format: "sse",
                    terminator: jsonResponse.terminator ?? undefined,
                    resumable: jsonResponse.resumable ?? undefined
                };
            },
            file: (fileResponse) => {
                convertedEndpoint.response = {
                    docs: fileResponse.description ?? undefined,
                    type: "file",
                    "status-code": fileResponse.statusCode
                };
            },
            bytes: (bytesResponse) => {
                convertedEndpoint.response = {
                    docs: bytesResponse.description ?? undefined,
                    type: "bytes",
                    "status-code": bytesResponse.statusCode
                };
            },
            streamingText: (textResponse) => {
                convertedEndpoint["response-stream"] = {
                    docs: textResponse.description ?? undefined,
                    type: "text"
                };
            },
            text: (textResponse) => {
                convertedEndpoint.response = {
                    docs: textResponse.description ?? undefined,
                    type: "text",
                    "status-code": textResponse.statusCode,
                    "content-type": textResponse.contentType ?? undefined
                };
            },
            _other: () => {
                throw new CliError({
                    message: "Unrecognized Response type: " + endpoint.response?.type,
                    code: CliError.Code.InternalError
                });
            }
        });
    }

    if (context.builder.getEnvironmentType() === "multi") {
        const defaultServer = context.getDefaultServerName();
        const serverOverride = endpoint.servers[0];
        if (serverOverride == null) {
            if (defaultServer != null) {
                convertedEndpoint.url = defaultServer;
            }
        } else {
            const urlId = serverOverride.url != null ? context.getUrlId(serverOverride.url) : undefined;
            convertedEndpoint.url = urlId ?? serverOverride.name ?? undefined;
        }
    }

    if (endpoint.idempotent) {
        convertedEndpoint.idempotent = true;
    }

    if (endpoint.availability != null) {
        convertedEndpoint.availability = convertAvailability(endpoint.availability);
    }

    Object.entries(endpoint.errors).forEach(([statusCode, httpError]) => {
        let errorName = httpError.generatedName;
        const fileContainingReference = RelativeFilePath.of(FERN_PACKAGE_MARKER_FILENAME);
        if (context.builder.enableUniqueErrorsPerEndpoint) {
            errorName = `${endpoint.generatedRequestName}${httpError.generatedName}`;
            if (httpError.schema != null) {
                if (httpError.schema.type !== "reference" && httpError.schema.type !== "oneOf") {
                    httpError.schema.generatedName = `${endpoint.generatedRequestName}${httpError.schema.generatedName}`;
                } else if (httpError.schema.type === "oneOf") {
                    httpError.schema.value.generatedName = `${endpoint.generatedRequestName}${httpError.schema.value.generatedName}`;
                }
            }
            // fileContainingReference = declarationFile;
        }

        const errorDeclaration: RawSchemas.ErrorDeclarationSchema = {
            "status-code": httpError.isWildcardStatusCode === true ? statusCode : parseInt(statusCode)
        };

        const errorNamespace = getErrorNamespace({
            endpointNamespace: maybeEndpointNamespace,
            error: httpError
        });
        const errorDeclarationFile = resolveLocationWithNamespace({
            location: ERROR_DECLARATIONS_FILENAME,
            namespaceOverride: errorNamespace
        });

        if (httpError.schema != null) {
            const typeReference = buildTypeReference({
                schema: httpError.schema,
                context,
                fileContainingReference: errorDeclarationFile,
                declarationFile: errorDeclarationFile,
                namespace: errorNamespace,
                declarationDepth: 0
            });
            errorDeclaration.type = getTypeFromTypeReference(typeReference);
            errorDeclaration.docs = httpError.description;
        }

        context.builder.addError(errorDeclarationFile, {
            name: errorName,
            schema: context.isErrorUnknownSchema({
                statusCode,
                namespace: httpError.namespace
            })
                ? { ...errorDeclaration, type: "unknown" }
                : errorDeclaration
        });

        if (convertedEndpoint.errors == null) {
            convertedEndpoint.errors = [];
        }
        const prefix = context.builder.addImport({
            file: declarationFile,
            fileToImport: errorDeclarationFile
        });
        convertedEndpoint.errors.push(prefix != null ? `${prefix}.${errorName}` : errorName);

        const errorTypeReference = errorDeclaration.type;
        if (errorTypeReference != null) {
            httpError.examples?.forEach((example) => {
                const convertedExample: RawSchemas.ExampleTypeSchema = {
                    value: convertFullExample(example.example),
                    name: example.name,
                    docs: example.description
                };

                context.builder.addErrorExample(errorDeclarationFile, {
                    name: errorName,
                    example: convertedExample
                });
            });
        }
    });

    if (endpoint.examples.length > 0) {
        convertedEndpoint.examples = convertEndpointExamples({
            endpointExamples: endpoint.examples,
            context,
            pathParameterRenames
        });
    }

    if (endpoint.retries != null) {
        convertedEndpoint.retries = convertEndpointRetries({
            retries: endpoint.retries
        });
    }

    if (endpoint.globalParameterIds != null && endpoint.globalParameterIds.length > 0) {
        convertedEndpoint["global-parameters"] = endpoint.globalParameterIds;
    }

    // if any internal endpoints exist, then set the audience to external if this endpoint is not internal
    if (context.ir.hasEndpointsMarkedInternal && (endpoint.internal == null || !endpoint.internal)) {
        convertedEndpoint.audiences = [EXTERNAL_AUDIENCE, ...endpoint.audiences];
    } else if (endpoint.audiences.length > 0) {
        convertedEndpoint.audiences = endpoint.audiences;
    }

    return {
        value: convertedEndpoint,
        schemaIdsToExclude
    };
}

/**
 * Returns security array, boolean, or undefined.
 * Returns false for explicit empty security arrays (security: []).
 * Returns undefined to inherit from service-level auth.
 */
function convertEndpointAuth({
    endpoint,
    context
}: {
    endpoint: Endpoint;
    context: OpenApiIrConverterContext;
}): boolean | undefined | RawSchemas.HttpEndpointSecurity {
    if (endpoint.security == null) {
        if (context.authOverrides?.auth != null) {
            return true;
        }

        if (context.ir.security == null) {
            return undefined;
        }
        if (context.ir.security.length > 0) {
            return true;
        }
        return undefined;
    }
    // explicit empty array means no auth
    if (endpoint.security.length === 0) {
        return false;
    }

    // deep equality for endpoint and global security
    if (JSON.stringify(endpoint.security) === JSON.stringify(context.ir.security)) {
        // if same, use true to inherit auth from global security
        return true;
    }

    return endpoint.security;
}

function convertEndpointExamples({
    endpointExamples,
    context,
    pathParameterRenames
}: {
    endpointExamples: EndpointExample[];
    context: OpenApiIrConverterContext;
    pathParameterRenames: Record<string, string>;
}): RawSchemas.ExampleEndpointCallSchema[] {
    return endpointExamples.map((endpointExample) => {
        try {
            return buildEndpointExample({ endpointExample, context, pathParameterRenames });
        } catch (e) {
            // biome-ignore lint/suspicious/noConsole: allow console
            console.error(`Error building endpoint example: ${e}`);
            throw e;
        }
    });
}

function convertEndpointRetries({
    retries
}: {
    retries: RetriesConfiguration | null;
}): RawSchemas.RetriesConfiguration | undefined {
    if (retries == null) {
        return undefined;
    }
    switch (retries.type) {
        case "disabled":
            return {
                disabled: retries.value ?? undefined
            };
        default:
            assertNever(retries as never);
    }
}

interface ConvertedRequest {
    value: RawSchemas.HttpRequestSchema | string;
    schemaIdsToExclude?: string[];
}

function getRequest({
    endpoint,
    declarationFile,
    context,
    request,
    requestNameOverride,
    generatedRequestName,
    pathParameters,
    queryParameters,
    headers,
    usedNames,
    namespace
}: {
    endpoint: Endpoint;
    declarationFile: RelativeFilePath;
    context: OpenApiIrConverterContext;
    request: Request;
    requestNameOverride?: string;
    generatedRequestName: string;
    pathParameters?: Record<string, RawSchemas.HttpPathParameterSchema>;
    queryParameters?: Record<string, RawSchemas.HttpQueryParameterSchema>;
    headers?: Record<string, RawSchemas.HttpHeaderSchema>;
    usedNames: Set<string>;
    namespace: string | undefined;
}): ConvertedRequest {
    if (request.type === "json" || request.type === "formUrlEncoded") {
        const maybeSchemaId = request.schema.type === "reference" ? request.schema.schema : undefined;
        const resolvedSchema =
            request.schema.type === "reference" ? context.getSchema(request.schema.schema, namespace) : request.schema;

        // the request body is referenced if it is not an object or if other parts of the spec
        // refer to the same type
        if (
            resolvedSchema?.type !== "object" ||
            (maybeSchemaId != null && context.isResponseReachable(maybeSchemaId))
        ) {
            // When respectReadonlySchemas is enabled on a write endpoint, resolve schema
            // references to the write variant (without readOnly properties)
            const useWriteVariant = context.options.respectReadonlySchemas && isWriteMethod(endpoint.method);
            const variant: "read" | "write" | undefined = useWriteVariant ? "write" : undefined;
            const requestTypeReference = buildTypeReference({
                schema: request.schema,
                fileContainingReference: declarationFile,
                context,
                namespace,
                declarationDepth: 0,
                variant
            });
            const requestValue: RawSchemas.HttpRequestSchema = {
                body: requestTypeReference
            };

            const hasPathParams = Object.keys(pathParameters ?? {}).length > 0;
            const hasQueryParams = Object.keys(queryParameters ?? {}).length > 0;
            const hasHeaders = Object.keys(headers ?? {}).length > 0;

            if (hasPathParams) {
                requestValue["path-parameters"] = pathParameters;
            }
            if (hasQueryParams) {
                requestValue["query-parameters"] = queryParameters;
            }
            if (hasHeaders) {
                requestValue.headers = headers;
            }
            if (hasPathParams || hasQueryParams || hasHeaders) {
                requestValue.name = requestNameOverride ?? generatedRequestName;
            }

            if (request.contentType != null) {
                requestValue["content-type"] = request.contentType;
            }

            if (request.description != null) {
                requestValue.docs = request.description;
            }

            // Collapse `{ body: <ref> }` to the scalar shorthand `request: <ref>`
            // when nothing else is present and the content-type is the SDK default.
            const canCollapse =
                typeof requestValue.body === "string" &&
                requestValue["path-parameters"] == null &&
                requestValue["query-parameters"] == null &&
                requestValue.headers == null &&
                requestValue.name == null &&
                requestValue.docs == null &&
                (requestValue["content-type"] == null || requestValue["content-type"] === "application/json");

            // A body the spec marks as not required may be omitted by the caller. That is spelled
            // as `optional` on the referenced body, which the IR carries as `required: false`; the
            // body's own type is left alone. Generators only act on it when they opt in.
            const mayOmitBody = isOptionalJsonBody(request);
            if (mayOmitBody) {
                if (canCollapse) {
                    // `optional` has no scalar shorthand, so keep the object form — minus the
                    // content-type that collapsing would have dropped as the default anyway.
                    delete requestValue["content-type"];
                }
                requestValue.body =
                    typeof requestTypeReference === "string"
                        ? { type: requestTypeReference, optional: true }
                        : { ...requestTypeReference, optional: true };
            }

            return {
                schemaIdsToExclude: [],
                value: canCollapse && !mayOmitBody ? (requestValue.body as string) : requestValue
            };
        }

        // Build a map from property key to the declaration file of its source allOf schema.
        // This ensures that nested types from allOf references are declared in the same file
        // as the allOf schema, not in the endpoint file.
        const propertyToDeclarationFile = new Map<string, RelativeFilePath>();
        for (const allOfRef of resolvedSchema.allOf) {
            const allOfSchema = context.getSchema(allOfRef.schema, namespace);
            if (allOfSchema == null) {
                continue;
            }
            const groupName = getGroupNameForSchema(allOfSchema);
            const allOfDeclarationFile = convertSdkGroupNameToFile(groupName);
            const { properties: allOfProperties } = getProperties(context, allOfRef.schema, namespace);
            for (const prop of allOfProperties) {
                propertyToDeclarationFile.set(prop.key, allOfDeclarationFile);
            }
        }

        // Determine which schemas need to be inlined due to property conflicts
        const schemasToInline = new Set<SchemaId>();
        const propertiesToSetToUnknown = new Set<string>();
        for (const allOfPropertyConflict of resolvedSchema.allOfPropertyConflicts) {
            allOfPropertyConflict.allOfSchemaIds.forEach((schemaId) => schemasToInline.add(schemaId));
            if (allOfPropertyConflict.conflictingTypeSignatures) {
                propertiesToSetToUnknown.add(allOfPropertyConflict.propertyKey);
            }
        }

        const writeEndpoint = isWriteMethod(endpoint.method) === true;
        const shouldSkipProperty = (property: ObjectProperty): boolean => writeEndpoint && property.readonly === true;

        for (const property of resolvedSchema.properties) {
            if (shouldSkipProperty(property)) {
                continue;
            }
            const conflicts = Object.entries(property.conflict);
            if (conflicts.every(([_, conflict]) => !conflict.differentSchema)) {
                continue;
            }
            for (const [schemaId] of conflicts) {
                for (const schemaToInline of getAllParentSchemasToInline({
                    property: property.key,
                    schemaId,
                    context,
                    namespace
                })) {
                    schemasToInline.add(schemaToInline);
                }
            }
        }

        const buildRequestBodyProperty = (
            property: ObjectProperty,
            propDeclarationFile: RelativeFilePath
        ): RawSchemas.ObjectPropertySchema => {
            const propertyTypeReference = buildTypeReference({
                schema: property.schema,
                fileContainingReference: declarationFile,
                declarationFile: propDeclarationFile,
                context,
                namespace,
                declarationDepth: 1 // 1 level deep for request body properties
            });

            const encoding = property.xml != null ? convertXmlPropertyToEncodingSchema(property.xml) : undefined;
            const withEncoding = (schema: RawSchemas.ObjectPropertySchema): RawSchemas.ObjectPropertySchema =>
                encoding == null ? schema : { ...(typeof schema === "string" ? { type: schema } : schema), encoding };

            // TODO: clean up conditional logic
            const name = property.nameOverride ?? property.key;
            const availability = convertAvailability(property.availability);
            if (!usedNames.has(name) && property.audiences.length <= 0) {
                usedNames.add(name);
                if (property.nameOverride != null) {
                    return withEncoding({
                        type: getTypeFromTypeReference(propertyTypeReference),
                        docs: getDocsFromTypeReference(propertyTypeReference),
                        name: property.nameOverride,
                        availability
                    });
                }
                return withEncoding(
                    availability
                        ? {
                              ...(typeof propertyTypeReference === "string"
                                  ? { type: propertyTypeReference }
                                  : propertyTypeReference),
                              availability
                          }
                        : propertyTypeReference
                );
            }

            const typeReference: RawSchemas.ObjectPropertySchema = {
                type: getTypeFromTypeReference(propertyTypeReference),
                docs: getDocsFromTypeReference(propertyTypeReference)
            };

            if (usedNames.has(name)) {
                typeReference.name = property.generatedName;
            }

            if (property.audiences.length > 0) {
                typeReference.audiences = property.audiences;
            }

            if (availability != null) {
                typeReference.availability = availability;
            }

            usedNames.add(name);
            return withEncoding(typeReference);
        };

        const properties: Record<string, RawSchemas.ObjectPropertySchema> = {};
        for (const property of resolvedSchema.properties) {
            if (shouldSkipProperty(property)) {
                continue;
            }
            // Use the declaration file from the source allOf schema if the property comes from one,
            // otherwise use the endpoint's declaration file.
            properties[property.key] = buildRequestBodyProperty(
                property,
                propertyToDeclarationFile.get(property.key) ?? declarationFile
            );
        }
        // Build extended schemas, skipping those that need to be inlined
        const extendedSchemas: string[] = [];
        for (const referencedSchema of resolvedSchema.allOf) {
            const resolvedSchemaId = getSchemaIdOfResolvedType({
                schema: referencedSchema.schema,
                context,
                namespace
            });
            if (resolvedSchemaId == null) {
                continue;
            }
            if (schemasToInline.has(referencedSchema.schema) || schemasToInline.has(resolvedSchemaId)) {
                continue; // don't extend from schemas that need to be inlined
            }
            const allOfTypeReference = buildTypeReference({
                schema: Schema.reference(referencedSchema),
                fileContainingReference: declarationFile,
                context,
                namespace,
                declarationDepth: 0
            });
            const schemaType = stripNullableWrapperForExtends(getTypeFromTypeReference(allOfTypeReference));
            if (schemaType !== "unknown") {
                extendedSchemas.push(schemaType);
            }
        }

        // Inline properties from schemas that have conflicts
        for (const inlineSchemaId of schemasToInline) {
            const inlinedSchemaPropertyInfo = getProperties(context, inlineSchemaId, namespace);
            // Get the declaration file for the inlined schema
            const inlinedSchema = context.getSchema(inlineSchemaId, namespace);
            const inlinedSchemaDeclarationFile =
                inlinedSchema != null
                    ? convertSdkGroupNameToFile(getGroupNameForSchema(inlinedSchema))
                    : declarationFile;
            for (const propertyToInline of inlinedSchemaPropertyInfo.properties) {
                if (properties[propertyToInline.key] != null) {
                    continue;
                }
                if (shouldSkipProperty(propertyToInline)) {
                    continue;
                }
                if (propertiesToSetToUnknown.has(propertyToInline.key)) {
                    properties[propertyToInline.key] = "unknown";
                    continue;
                }
                properties[propertyToInline.key] = buildRequestBodyProperty(
                    propertyToInline,
                    inlinedSchemaDeclarationFile
                );
            }
            // Also extend from any non-conflicting parents of the inlined schema
            for (const extendedSchema of inlinedSchemaPropertyInfo.allOf) {
                if (schemasToInline.has(extendedSchema.schema)) {
                    continue; // don't extend from schemas that need to be inlined
                }
                const extendedSchemaTypeReference = buildTypeReference({
                    schema: Schema.reference(extendedSchema),
                    fileContainingReference: declarationFile,
                    context,
                    namespace,
                    declarationDepth: 0
                });
                const schemaType = stripNullableWrapperForExtends(
                    getTypeFromTypeReference(extendedSchemaTypeReference)
                );
                if (schemaType !== "unknown" && !extendedSchemas.includes(schemaType)) {
                    extendedSchemas.push(schemaType);
                }
            }
        }

        const requestBodySchema: RawSchemas.HttpRequestBodySchema = {
            properties
        };
        if (extendedSchemas.length > 0) {
            requestBodySchema.extends = extendedSchemas;
        }
        if (request.additionalProperties) {
            requestBodySchema["extra-properties"] = true;
        }
        if (isOptionalJsonBody(request)) {
            requestBodySchema.optional = true;
        }

        const convertedRequestValue: RawSchemas.HttpRequestSchema = {
            name: requestNameOverride ?? resolvedSchema.nameOverride ?? resolvedSchema.generatedName,
            "path-parameters": pathParameters,
            "query-parameters": queryParameters,
            headers,
            body: requestBodySchema
        };
        if (request.contentType != null) {
            convertedRequestValue["content-type"] = request.contentType;
        }
        if (request.description != null) {
            convertedRequestValue.docs = request.description;
        }
        return {
            schemaIdsToExclude: maybeSchemaId != null ? [maybeSchemaId] : [],
            value: convertedRequestValue
        };
    } else if (request.type === "octetStream") {
        const convertedRequestValue: RawSchemas.HttpRequestSchema = {
            body: "bytes",
            "content-type": request.contentType ?? MediaType.APPLICATION_OCTET_STREAM,
            "query-parameters": queryParameters
        };
        if (queryParameters != null) {
            convertedRequestValue.name = requestNameOverride ?? generatedRequestName;
        }
        if (request.description != null) {
            convertedRequestValue.docs = request.description;
        }
        return {
            schemaIdsToExclude: [],
            value: convertedRequestValue
        };
    } else if (request.type === "multipart") {
        // multipart
        const properties = Object.fromEntries(
            request.properties.map((property) => {
                if (property.schema.type === "file") {
                    let fileType = property.schema.isArray ? "list<file>" : "file";
                    fileType = property.schema.isOptional ? `optional<${fileType}>` : fileType;
                    if (property.description != null || property.contentType != null) {
                        const propertyTypeReference: RawSchemas.HttpInlineRequestBodyPropertySchema = {
                            type: fileType
                        };
                        if (property.description != null) {
                            propertyTypeReference.docs = property.description;
                        }
                        if (property.contentType != null) {
                            const contentType = property.contentType.split(",")[0];
                            propertyTypeReference["content-type"] = contentType;
                        }
                        return [property.key, propertyTypeReference];
                    }
                    return [property.key, fileType];
                } else {
                    let propertyTypeReference: RawSchemas.HttpInlineRequestBodyPropertySchema = buildTypeReference({
                        schema: property.schema.value,
                        fileContainingReference: declarationFile,
                        context,
                        namespace,
                        declarationDepth: 1 // 1 level deep for request body properties
                    });

                    if (property.contentType || property.exploded || property.encoding) {
                        const propertySchema: RawSchemas.HttpInlineRequestBodyPropertySchema =
                            typeof propertyTypeReference === "string"
                                ? { type: propertyTypeReference }
                                : propertyTypeReference;

                        if (property.contentType != null) {
                            propertySchema["content-type"] = property.contentType;
                        }

                        if (property.encoding === "form") {
                            propertySchema.style = "form";
                        } else if (property.encoding === "json") {
                            propertySchema.style = "json";
                        } else if (property.exploded) {
                            propertySchema.style = "exploded";
                        }

                        propertyTypeReference = propertySchema;
                    }
                    return [property.key, propertyTypeReference];
                }
            })
        );
        return {
            schemaIdsToExclude: request.name == null ? [] : [request.name],
            value: {
                name: requestNameOverride ?? request.name ?? generatedRequestName,
                "path-parameters": pathParameters,
                "query-parameters": queryParameters,
                headers,
                body: {
                    properties
                },
                "content-type": MediaType.MULTIPART_FORM_DATA,
                ...(request.description ? { docs: request.description } : {})
            }
        };
    } else {
        assertNever(request);
    }
}

/**
 * Whether the endpoint may be called without a request body.
 *
 * Only JSON requests carry `requestBody.required` in the OpenAPI IR, and per the OpenAPI spec
 * the flag defaults to false when absent.
 */
function isOptionalJsonBody(request: Request): boolean {
    return request.type === "json" && request.required !== true;
}

function endpointRequestSupportsInlinedPathParameters({
    context,
    request
}: {
    context: OpenApiIrConverterContext;
    request: Request | undefined;
}): boolean {
    if (!context.options.inlinePathParameters) {
        return false;
    }
    if (request == null) {
        return true;
    }
    switch (request.type) {
        case "octetStream":
            // octet-stream requests do not support named request wrappers,
            // so we can't inline path parameters for them.
            return false;
        case "multipart":
            return true;
        case "json":
            return true;
        case "formUrlEncoded":
            return true;
        default:
            assertNever(request);
    }
}
