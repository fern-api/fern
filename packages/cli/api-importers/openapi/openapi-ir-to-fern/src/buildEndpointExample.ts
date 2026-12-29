import { isNonNullish, noop } from "@fern-api/core-utils";
import { RawSchemas, recursivelyVisitRawTypeReference } from "@fern-api/fern-definition-schema";
import {
    EndpointExample,
    FullExample,
    LiteralExample,
    PathParameterExample,
    PrimitiveExample
} from "@fern-api/openapi-ir";

import { getAuthHeaderNames } from "./buildGlobalHeaders.js";
import { OpenApiIrConverterContext } from "./OpenApiIrConverterContext.js";
import { convertEndpointResponseExample, convertFullExample } from "./utils/convertFullExample.js";

export function buildEndpointExample({
    endpointExample,
    context,
    pathParameterRenames,
    requestPropertyRenames
}: {
    endpointExample: EndpointExample;
    context: OpenApiIrConverterContext;
    pathParameterRenames?: Record<string, string>;
    requestPropertyRenames?: Record<string, string>;
}): RawSchemas.ExampleEndpointCallSchema {
    const example: RawSchemas.ExampleEndpointCallSchema = {};
    if (endpointExample.type !== "full") {
        const rawExample = endpointExample.value as RawSchemas.ExampleEndpointCallSchema;
        if (rawExample != null && typeof rawExample === "object" && rawExample.request != null) {
            const renamedRequest = renameRequestExampleProperties(rawExample.request, requestPropertyRenames);
            if (renamedRequest !== rawExample.request) {
                return removeAuthHeaders({ ...rawExample, request: renamedRequest }, context);
            }
        }
        return removeAuthHeaders(rawExample, context);
    }

    if (endpointExample.name != null) {
        example.name = endpointExample.name;
    }

    if (endpointExample.description != null) {
        example.docs = endpointExample.description;
    }

    const pathParametersForExample: Record<string, RawSchemas.ExampleTypeReferenceSchema> = {};
    // Seed with values for any root-level path parameters declared via the
    // structured `x-fern-base-path` extension. Use `clientDefault` when set;
    // otherwise fall back to the parameter name so the emitted example is a
    // valid string segment that satisfies the validator's required-param check.
    if (context.ir.basePathParameters != null) {
        for (const param of context.ir.basePathParameters) {
            const value = param.clientDefault ?? param.name;
            if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
                pathParametersForExample[param.name] = value;
            }
        }
    }
    if (endpointExample.pathParameters != null && endpointExample.pathParameters.length > 0) {
        Object.assign(
            pathParametersForExample,
            convertPathParameterExample(endpointExample.pathParameters, pathParameterRenames)
        );
    }
    if (Object.keys(pathParametersForExample).length > 0) {
        example["path-parameters"] = pathParametersForExample;
    }

    if (endpointExample.queryParameters != null && endpointExample.queryParameters.length > 0) {
        example["query-parameters"] = convertQueryParameterExample(endpointExample.queryParameters);
    }

    const hasEndpointHeaders = endpointExample.headers != null && endpointExample.headers.length > 0;
    const globalHeaders = context.builder.getGlobalHeaders();
    const hasGlobalHeaders = Object.keys(globalHeaders).length > 0;

    const globalHeaderNamesByLowercase = new Map(
        Object.keys(globalHeaders).map((headerName) => [headerName.toLowerCase(), headerName])
    );
    const endpointHeaderExamples = (endpointExample.headers ?? []).map((header) => ({
        ...header,
        name: globalHeaderNamesByLowercase.get(header.name.toLowerCase()) ?? header.name
    }));
    const endpointHeaderNames = new Set(endpointHeaderExamples.map((header) => header.name));
    const authHeaderName = context.builder.getAuthHeaderName()?.toLowerCase();

    // Generate examples for headers
    if (hasEndpointHeaders || hasGlobalHeaders) {
        const namedFullExamples: NamedFullExample[] = [];

        // Auth header handling
        for (const header of endpointHeaderExamples) {
            // ignore auth headers for example generation
            if (header.name.toLowerCase() !== authHeaderName) {
                namedFullExamples.push(header);
            }
        }

        // Global header handling
        for (const [header, info] of Object.entries(globalHeaders)) {
            // set global header example value
            if (info != null && typeof info === "object" && info.type != null) {
                // Extract the literal value from the type if it's a literal type.
                // Only literal types have a fixed, known value we can use for examples.
                const valueToUse = recursivelyVisitRawTypeReference<void | string>({
                    type: info.type,
                    _default: undefined,
                    validation: undefined,
                    visitor: {
                        primitive: noop,
                        map: noop,
                        list: noop,
                        optional: (inner) => inner,
                        nullable: (inner) => inner,
                        set: noop,
                        named: noop,
                        literal: (literal) => {
                            if (literal.type === "string") {
                                return literal.string;
                            } else if (literal.type === "boolean") {
                                return literal.boolean.toString();
                            }
                            return undefined;
                        },
                        unknown: noop
                    }
                });

                if (valueToUse != null) {
                    // If this header already exists from endpoint, override it; otherwise add it
                    const existingIdx = namedFullExamples.findIndex((e) => e.name === header);
                    const newExample = {
                        name: header,
                        value: FullExample.literal(LiteralExample.string(valueToUse))
                    };
                    if (existingIdx >= 0) {
                        namedFullExamples[existingIdx] = newExample;
                    } else {
                        namedFullExamples.push(newExample);
                    }
                    continue;
                }
            }

            // Skip if already in endpoint headers (use existing example value)
            if (endpointHeaderNames.has(header)) {
                continue;
            }

            // Generate a type-appropriate placeholder example based on the header's
            // declared type (unwrapping optional/nullable wrappers first).
            const headerType =
                info != null && typeof info === "object" ? info.type : typeof info === "string" ? info : undefined;
            namedFullExamples.push({
                name: header,
                value: FullExample.primitive(buildPrimitiveExampleForType(unwrapType(headerType), header))
            });
        }

        example.headers = convertHeaderExamples({
            context,
            namedFullExamples
        });
    }

    if (endpointExample.request != null) {
        example.request = renameRequestExampleProperties(
            convertFullExample(endpointExample.request),
            requestPropertyRenames
        );
    }

    if (endpointExample.response != null) {
        example.response = convertEndpointResponseExample(endpointExample.response);
    }

    if (endpointExample.codeSamples != null && endpointExample.codeSamples.length > 0) {
        example["code-samples"] = endpointExample.codeSamples
            .map((codeSample) => {
                if (codeSample.type === "language") {
                    return {
                        name: codeSample.name ?? undefined,
                        docs: codeSample.description ?? undefined,
                        language: codeSample.language,
                        code: codeSample.code,
                        install: codeSample.install ?? undefined
                    };
                } else {
                    return {
                        name: codeSample.name ?? undefined,
                        docs: codeSample.description ?? undefined,
                        sdk: codeSample.sdk,
                        code: codeSample.code
                    };
                }
            })
            .filter(isNonNullish);
    }

    return example;
}

interface NamedFullExample {
    name: string;
    value: FullExample;
}

function convertPathParameterExample(
    pathParameterExamples: PathParameterExample[],
    pathParameterRenames?: Record<string, string>
): Record<string, RawSchemas.ExampleTypeReferenceSchema> {
    const result: Record<string, RawSchemas.ExampleTypeReferenceSchema> = {};
    pathParameterExamples.forEach((pathParameterExample) => {
        const convertedExample = convertFullExample(pathParameterExample.value);
        if (convertedExample != null) {
            const name =
                pathParameterExample.parameterNameOverride ??
                pathParameterRenames?.[pathParameterExample.name] ??
                pathParameterExample.name;
            result[name] = convertedExample;
        }
    });
    return result;
}

function convertQueryParameterExample(
    namedFullExamples: NamedFullExample[]
): Record<string, RawSchemas.ExampleTypeReferenceSchema> {
    const result: Record<string, RawSchemas.ExampleTypeReferenceSchema> = {};
    namedFullExamples.forEach((namedFullExample) => {
        const convertedExample = convertFullExample(namedFullExample.value);
        if (convertedExample != null) {
            result[namedFullExample.name] = convertedExample;
        }
    });
    return result;
}

function unwrapType(type: string | undefined): string | undefined {
    if (type == null) {
        return undefined;
    }
    const match = type.match(/^(?:optional|nullable)<(.+)>$/);
    return match != null ? unwrapType(match[1]) : type;
}

function buildPrimitiveExampleForType(headerType: string | undefined, headerName: string): PrimitiveExample {
    switch (headerType) {
        case "integer":
        case "int":
            return PrimitiveExample.int(0);
        case "int64":
        case "long":
            return PrimitiveExample.int64(0);
        case "uint":
            return PrimitiveExample.uint(0);
        case "uint64":
            return PrimitiveExample.uint64(0);
        case "float":
            return PrimitiveExample.float(0.0);
        case "double":
            return PrimitiveExample.double(0.0);
        case "boolean":
            return PrimitiveExample.boolean(true);
        case "date":
            return PrimitiveExample.date("2024-01-01");
        case "date-time":
        case "datetime":
            return PrimitiveExample.datetime("2024-01-01T00:00:00Z");
        case "base64":
            return PrimitiveExample.base64("SGVsbG8=");
        default:
            return PrimitiveExample.string(headerName);
    }
}

function convertHeaderExamples({
    context,
    namedFullExamples
}: {
    context: OpenApiIrConverterContext;
    namedFullExamples: NamedFullExample[];
}): Record<string, RawSchemas.ExampleTypeReferenceSchema> {
    const result: Record<string, RawSchemas.ExampleTypeReferenceSchema> = {};
    namedFullExamples.forEach((namedFullExample) => {
        const convertedExample = convertFullExample(namedFullExample.value);
        if (convertedExample != null) {
            result[namedFullExample.name] = convertedExample;
        }
    });
    return result;
}

function renameRequestExampleProperties(
    request: RawSchemas.ExampleTypeReferenceSchema,
    requestPropertyRenames: Record<string, string> | undefined
): RawSchemas.ExampleTypeReferenceSchema {
    if (
        requestPropertyRenames == null ||
        Object.keys(requestPropertyRenames).length === 0 ||
        request == null ||
        typeof request !== "object" ||
        Array.isArray(request)
    ) {
        return request;
    }
    const entries = Object.entries(request);
    if (!entries.some(([key]) => Object.hasOwn(requestPropertyRenames, key))) {
        return request;
    }
    const renamedRequest: Record<string, RawSchemas.ExampleTypeReferenceSchema> = {};
    for (const [key, value] of entries) {
        const renamedKey = Object.hasOwn(requestPropertyRenames, key) ? (requestPropertyRenames[key] ?? key) : key;
        renamedRequest[renamedKey] = value;
    }
    return renamedRequest;
}

function removeAuthHeaders(
    example: RawSchemas.ExampleEndpointCallSchema,
    context: OpenApiIrConverterContext
): RawSchemas.ExampleEndpointCallSchema {
    if (example.headers == null) {
        return example;
    }
    const globalHeaderNames = new Set(
        Object.keys(context.builder.getGlobalHeaders()).map((headerName) => headerName.toLowerCase())
    );
    const authHeaderNames = new Set(
        getAuthHeaderNames(context).filter((headerName) => !globalHeaderNames.has(headerName))
    );
    const headers = Object.fromEntries(
        Object.entries(example.headers).filter(([headerName]) => !authHeaderNames.has(headerName.toLowerCase()))
    );
    return { ...example, headers: Object.keys(headers).length > 0 ? headers : undefined };
}
