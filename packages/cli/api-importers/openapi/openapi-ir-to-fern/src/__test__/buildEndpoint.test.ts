import { RawSchemas } from "@fern-api/fern-definition-schema";
import { Endpoint, EndpointExample, HttpMethod, ObjectSchema, Request, Schema } from "@fern-api/openapi-ir";
import { RelativeFilePath } from "@fern-api/path-utils";
import { createMockTaskContext } from "@fern-api/task-context";
import { describe, expect, it } from "vitest";
import { buildEndpoint } from "../buildEndpoint.js";
import { buildEndpointExample } from "../buildEndpointExample.js";
import { getConvertOptions } from "../ConvertOpenAPIOptions.js";
import { OpenApiIrConverterContext } from "../OpenApiIrConverterContext.js";

function stringSchema(): Schema {
    return Schema.primitive({
        schema: {
            type: "string",
            default: undefined,
            pattern: undefined,
            format: undefined,
            minLength: undefined,
            maxLength: undefined,
            // biome-ignore lint/suspicious/noExplicitAny: test helper for a generated union visitor
            _visit: (visitor: any) =>
                visitor.string({
                    type: "string",
                    default: undefined,
                    pattern: undefined,
                    format: undefined,
                    minLength: undefined,
                    maxLength: undefined
                })
        } as never,
        generatedName: "string",
        nameOverride: undefined,
        title: undefined,
        description: undefined,
        availability: undefined,
        namespace: undefined,
        groupName: undefined
    });
}

function objectSchemaWithProperties(keys: string[]): Schema {
    const objectSchema: ObjectSchema = {
        allOf: [],
        properties: keys.map((key) => ({
            key,
            nameOverride: undefined,
            generatedName: key,
            schema: stringSchema(),
            readonly: false,
            writeonly: false,
            description: undefined,
            encoding: undefined,
            availability: undefined,
            conflict: {},
            source: undefined,
            xml: undefined,
            audiences: []
        })),
        allOfPropertyConflicts: [],
        additionalProperties: false,
        minProperties: undefined,
        maxProperties: undefined,
        examples: undefined,
        generatedName: "RequestBody",
        nameOverride: undefined,
        title: undefined,
        description: undefined,
        availability: undefined,
        namespace: undefined,
        groupName: undefined,
        inline: undefined,
        encoding: undefined,
        source: undefined
    };
    return {
        type: "object",
        ...objectSchema,
        _visit: (visitor) => visitor.object(objectSchema)
    } as Schema;
}

function makeQueryParameter(name: string, parameterNameOverride?: string) {
    return {
        name,
        parameterNameOverride,
        schema: Schema.optional({
            nameOverride: undefined,
            generatedName: name,
            title: undefined,
            value: stringSchema(),
            description: undefined,
            availability: undefined,
            namespace: undefined,
            groupName: undefined,
            inline: undefined
        }),
        description: undefined,
        availability: undefined,
        style: undefined,
        explode: undefined,
        contentType: undefined,
        clientDefault: undefined,
        source: undefined
    };
}

function makeJsonRequest(propertyKeys: string[]): Request {
    return Request.json({
        schema: objectSchemaWithProperties(propertyKeys),
        contentType: "application/json",
        description: undefined,
        required: true,
        additionalProperties: false,
        source: undefined
    });
}

function makeEndpoint({
    pathParameters = [],
    queryParameters = [],
    request
}: {
    pathParameters?: Endpoint["pathParameters"];
    queryParameters?: Endpoint["queryParameters"];
    request?: Request;
}): Endpoint {
    return {
        authed: false,
        security: undefined,
        internal: undefined,
        idempotent: undefined,
        method: HttpMethod.Put,
        audiences: [],
        path: "/accounts/{accountId}/envelopes/status",
        summary: undefined,
        subtitle: undefined,
        operationId: "updateEnvelopeStatus",
        tags: [],
        pathParameters,
        queryParameters,
        headers: [],
        sdkName: undefined,
        generatedRequestName: "UpdateEnvelopeStatusRequest",
        requestNameOverride: undefined,
        request,
        response: undefined,
        errors: {},
        servers: [],
        examples: [],
        pagination: undefined,
        retries: undefined,
        description: undefined,
        availability: undefined,
        source: undefined,
        namespace: undefined,
        globalParameterIds: []
    };
}

function makeContext(deconflictRequestParameters = true): OpenApiIrConverterContext {
    return new OpenApiIrConverterContext({
        taskContext: createMockTaskContext(),
        options: getConvertOptions({ options: { deconflictRequestParameters } }),
        ir: {
            apiVersion: undefined,
            specVersion: undefined,
            title: "Test API",
            description: undefined,
            baseUrlEnv: undefined,
            basePath: undefined,
            basePathParameters: undefined,
            servers: [],
            websocketServers: [],
            groups: {},
            tags: { tagsById: {}, orderedTagIds: [] },
            hasEndpointsMarkedInternal: false,
            endpoints: [],
            webhooks: [],
            channels: {},
            groupedSchemas: { rootSchemas: {}, namespacedSchemas: {} },
            variables: {},
            nonRequestReferencedSchemas: new Set(),
            securitySchemes: {},
            security: undefined,
            globalHeaders: undefined,
            globalParameters: undefined,
            idempotencyHeaders: undefined
        }
    });
}

describe("buildEndpoint query parameter deconfliction", () => {
    it("renames a query parameter whose SDK name camelCases to the same name as a body property", () => {
        const endpoint = makeEndpoint({
            pathParameters: [
                {
                    name: "accountId",
                    parameterNameOverride: undefined,
                    schema: stringSchema(),
                    description: undefined,
                    availability: undefined,
                    variableReference: undefined,
                    clientDefault: undefined,
                    source: undefined
                }
            ],
            queryParameters: [makeQueryParameter("envelope_ids"), makeQueryParameter("transaction_ids")],
            request: makeJsonRequest(["envelopeIds", "transactionIds"])
        });

        const context = makeContext();
        const converted = buildEndpoint({
            endpoint,
            declarationFile: RelativeFilePath.of("service.yml"),
            context
        });

        expect(converted.value.request).not.toBeUndefined();
        const request = converted.value.request as RawSchemas.HttpRequestSchema;
        const queryParams = request["query-parameters"] as Record<string, RawSchemas.HttpQueryParameterSchema>;
        expect(queryParams["envelope_ids"]).toMatchObject({ name: "envelope_ids_query" });
        expect(queryParams["transaction_ids"]).toMatchObject({ name: "transaction_ids_query" });

        const body = request.body as RawSchemas.HttpRequestBodySchema;
        if (typeof body === "string" || !("properties" in body)) {
            throw new Error("expected inline request body");
        }
        expect(body.properties).toHaveProperty("envelopeIds");
        expect(body.properties).toHaveProperty("transactionIds");
    });

    it("does not rename a query parameter when the colliding name is only a header", () => {
        const endpoint = makeEndpoint({
            pathParameters: [],
            queryParameters: [makeQueryParameter("envelope_ids")],
            request: makeJsonRequest(["transaction_ids"])
        });
        endpoint.headers = [
            {
                name: "envelope-ids",
                parameterNameOverride: undefined,
                schema: stringSchema(),
                description: undefined,
                availability: undefined,
                source: undefined,
                env: undefined,
                clientDefault: undefined
            }
        ];

        const context = makeContext();
        const converted = buildEndpoint({
            endpoint,
            declarationFile: RelativeFilePath.of("service.yml"),
            context
        });

        const request = converted.value.request as RawSchemas.HttpRequestSchema;
        const queryParams = request["query-parameters"] as Record<string, RawSchemas.HttpQueryParameterSchema>;
        // The query parameter camelCases to the same value as the header (envelopeIds),
        // but since it does NOT collide with a body property it is left untouched.
        expect(queryParams["envelope_ids"]).toBe("optional<string>");
    });

    it("leaves query parameters with an explicit parameterNameOverride untouched", () => {
        const endpoint = makeEndpoint({
            pathParameters: [],
            queryParameters: [makeQueryParameter("envelope_ids", "envelopeIds")],
            request: makeJsonRequest(["envelopeIds"])
        });

        const context = makeContext();
        const converted = buildEndpoint({
            endpoint,
            declarationFile: RelativeFilePath.of("service.yml"),
            context
        });

        const request = converted.value.request as RawSchemas.HttpRequestSchema;
        const queryParams = request["query-parameters"] as Record<string, RawSchemas.HttpQueryParameterSchema>;
        // explicit override kept, even though it camel-cases to the same value as the body property
        expect(queryParams["envelope_ids"]).toMatchObject({ name: "envelopeIds" });
    });

    it("appends a counter when the _query candidate also collides", () => {
        const endpoint = makeEndpoint({
            pathParameters: [],
            queryParameters: [makeQueryParameter("envelope_ids")],
            request: makeJsonRequest(["envelopeIds", "envelopeIdsQuery"])
        });

        const context = makeContext();
        const converted = buildEndpoint({
            endpoint,
            declarationFile: RelativeFilePath.of("service.yml"),
            context
        });

        const request = converted.value.request as RawSchemas.HttpRequestSchema;
        const queryParams = request["query-parameters"] as Record<string, RawSchemas.HttpQueryParameterSchema>;
        // envelope_ids_query camel-cases to envelopeIdsQuery, which is taken, so _query2
        expect(queryParams["envelope_ids"]).toMatchObject({ name: "envelope_ids_query2" });
    });
});

describe("deconflictRequestParameters disabled (legacy generators)", () => {
    it("leaves a colliding query parameter unrenamed", () => {
        const endpoint = makeEndpoint({
            pathParameters: [],
            queryParameters: [makeQueryParameter("envelope_ids")],
            request: makeJsonRequest(["envelopeIds"])
        });
        const converted = buildEndpoint({
            endpoint,
            declarationFile: RelativeFilePath.of("service.yml"),
            context: makeContext(false)
        });
        const request = converted.value.request as RawSchemas.HttpRequestSchema;
        const queryParams = request["query-parameters"] as Record<string, RawSchemas.HttpQueryParameterSchema>;
        expect(queryParams["envelope_ids"]).not.toMatchObject({ name: expect.anything() });
    });

    it("returns free-form examples verbatim", () => {
        const example = buildEndpointExample({
            endpointExample: EndpointExample.unknown({ "path-parameters": { signatureId: "abc123" } }),
            context: makeContext(false),
            pathParameterRenames: { signatureId: "signatureIdPathParam" }
        });
        expect(example["path-parameters"]).toEqual({ signatureId: "abc123" });
    });
});

describe("buildEndpointExample free-form x-fern-examples path-parameter rename", () => {
    it("renames path-parameters keys in non-full examples", () => {
        const example = buildEndpointExample({
            endpointExample: EndpointExample.unknown({
                name: "example",
                "path-parameters": { signatureId: "abc123" },
                "query-parameters": { envelope_ids: ["1", "2"] }
            }),
            context: makeContext(),
            pathParameterRenames: { signatureId: "signatureIdPathParam" }
        });

        expect(example["path-parameters"]).toEqual({ signatureIdPathParam: "abc123" });
    });
});
