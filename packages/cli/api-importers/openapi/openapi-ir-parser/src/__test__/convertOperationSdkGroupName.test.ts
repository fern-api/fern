import { HttpMethod, Source } from "@fern-api/openapi-ir";
import { TaskContext } from "@fern-api/task-context";
import { OpenAPIV3 } from "openapi-types";
import { describe, expect, it, vi } from "vitest";

import { PathItemContext } from "../openapi/v3/converters/contexts.js";
import { convertOperation } from "../openapi/v3/converters/operation/convertOperation.js";
import { OpenAPIV3ParserContext } from "../openapi/v3/OpenAPIV3ParserContext.js";
import { DEFAULT_PARSE_OPENAPI_SETTINGS, ParseOpenAPIOptions } from "../options.js";

function createMockTaskContext(): TaskContext {
    return {
        logger: {
            debug: vi.fn(),
            info: vi.fn(),
            warn: vi.fn(),
            error: vi.fn()
        }
    } as unknown as TaskContext;
}

function createParserContext({
    document,
    namespace,
    options
}: {
    document: OpenAPIV3.Document;
    namespace?: string;
    options?: Partial<ParseOpenAPIOptions>;
}): OpenAPIV3ParserContext {
    return new OpenAPIV3ParserContext({
        document,
        taskContext: createMockTaskContext(),
        authHeaders: new Set(),
        options: { ...DEFAULT_PARSE_OPENAPI_SETTINGS, ...options },
        source: Source.openapi({ file: "test.yaml" }),
        namespace
    });
}

function runConvertOperation({
    operation,
    method = HttpMethod.Get,
    path = "/things/{id}",
    convertToWebhook = false,
    namespace,
    options
}: {
    operation: Record<string, unknown>;
    method?: HttpMethod;
    path?: string;
    convertToWebhook?: boolean;
    namespace?: string;
    options?: Partial<ParseOpenAPIOptions>;
}) {
    const document: OpenAPIV3.Document = {
        openapi: "3.0.3",
        info: { title: "Test API", version: "1.0.0" },
        paths: {}
    };
    const context = createParserContext({ document, namespace, options });
    const pathItemContext: PathItemContext = {
        document,
        method,
        path,
        pathItemParameters: [],
        pathItem: {}
    };

    return convertOperation({
        context,
        pathItemContext,
        operation: {
            responses: { "200": { description: "OK" } },
            ...operation
        } as OpenAPIV3.OperationObject,
        convertToWebhook
    });
}

describe("convertOperation x-fern-sdk-group-name without x-fern-sdk-method-name", () => {
    it("preserves array x-fern-sdk-group-name and infers methodName from operationId", () => {
        const result = runConvertOperation({
            operation: {
                operationId: "getThing",
                "x-fern-sdk-group-name": ["beta", "things"]
            }
        });

        expect(result?.type).toBe("http");
        if (result?.type === "http") {
            expect(result.value[0]?.sdkName).toEqual({
                groupName: ["beta", "things"],
                methodName: "getThing"
            });
        }
    });

    it("preserves string x-fern-sdk-group-name without x-fern-sdk-method-name", () => {
        const result = runConvertOperation({
            operation: {
                operationId: "getThing",
                "x-fern-sdk-group-name": "things"
            }
        });

        expect(result?.type).toBe("http");
        if (result?.type === "http") {
            expect(result.value[0]?.sdkName).toEqual({
                groupName: ["things"],
                methodName: "getThing"
            });
        }
    });

    it("strips matching tag prefix from operationId when inferring methodName", () => {
        const result = runConvertOperation({
            operation: {
                tags: ["legacy"],
                operationId: "legacy_getThing",
                "x-fern-sdk-group-name": ["beta", "things"]
            },
            options: { respectOperationIdWordBoundaries: true }
        });

        expect(result?.type).toBe("http");
        if (result?.type === "http") {
            expect(result.value[0]?.sdkName).toEqual({
                groupName: ["beta", "things"],
                methodName: "getThing"
            });
        }
    });

    it("sanitizes dotted operationIds and handles summary/path fallbacks", () => {
        const dotted = runConvertOperation({
            operation: {
                operationId: "beta.things.getThing",
                "x-fern-sdk-group-name": ["beta", "things"]
            }
        });
        expect(dotted?.type).toBe("http");
        if (dotted?.type === "http") {
            expect(dotted.value[0]?.sdkName).toEqual({
                groupName: ["beta", "things"],
                methodName: "betaThingsGetThing"
            });
        }

        const fromSummary = runConvertOperation({
            operation: {
                summary: "Get thing",
                "x-fern-sdk-group-name": ["beta", "things"]
            }
        });
        expect(fromSummary?.type).toBe("http");
        if (fromSummary?.type === "http") {
            expect(fromSummary.value[0]?.sdkName).toEqual({
                groupName: ["beta", "things"],
                methodName: "getThing"
            });
        }

        const fromPath = runConvertOperation({
            operation: {
                "x-fern-sdk-group-name": ["beta", "things"]
            },
            method: HttpMethod.Get,
            path: "/things/{id}"
        });
        expect(fromPath?.type).toBe("http");
        if (fromPath?.type === "http") {
            expect(fromPath.value[0]?.sdkName).toEqual({
                groupName: ["beta", "things"],
                methodName: "getThingsId"
            });
        }
    });

    it("applies namespace resolution to x-fern-sdk-group-name without x-fern-sdk-method-name", () => {
        const result = runConvertOperation({
            operation: {
                operationId: "getThing",
                "x-fern-sdk-group-name": ["beta", "things"]
            },
            namespace: "acme"
        });

        expect(result?.type).toBe("http");
        if (result?.type === "http") {
            expect(result.value[0]?.sdkName).toEqual({
                groupName: [{ type: "namespace", name: "acme" }, "beta", "things"],
                methodName: "getThing"
            });
        }
    });

    it("preserves x-fern-sdk-group-name on webhooks without x-fern-sdk-method-name", () => {
        const result = runConvertOperation({
            operation: {
                operationId: "thingCreated",
                "x-fern-sdk-group-name": ["beta", "webhooks"],
                requestBody: {
                    content: {
                        "application/json": {
                            schema: {
                                type: "object",
                                properties: { id: { type: "string" } }
                            }
                        }
                    }
                }
            },
            method: HttpMethod.Post,
            path: "thingCreated",
            convertToWebhook: true
        });

        expect(result?.type).toBe("webhook");
        if (result?.type === "webhook") {
            expect(result.value[0]?.sdkName).toEqual({
                groupName: ["beta", "webhooks"],
                methodName: "thingCreated"
            });
        }
    });

    it("infers webhook methodName from generated webhook operationId when operationId is absent", () => {
        const result = runConvertOperation({
            operation: {
                summary: "Thing was created",
                "x-fern-sdk-group-name": ["beta", "webhooks"],
                requestBody: {
                    content: {
                        "application/json": {
                            schema: {
                                type: "object",
                                properties: { id: { type: "string" } }
                            }
                        }
                    }
                }
            },
            method: HttpMethod.Post,
            path: "thingCreated",
            convertToWebhook: true
        });

        expect(result?.type).toBe("webhook");
        if (result?.type === "webhook") {
            expect(result.value[0]?.sdkName).toEqual({
                groupName: ["beta", "webhooks"],
                methodName: "thingCreated"
            });
        }
    });

    it("prefers explicit x-fern-sdk-method-name and ignores empty x-fern-sdk-group-name", () => {
        const explicit = runConvertOperation({
            operation: {
                operationId: "getThing",
                "x-fern-sdk-group-name": ["beta", "things"],
                "x-fern-sdk-method-name": "fetchThing"
            }
        });
        expect(explicit?.type).toBe("http");
        if (explicit?.type === "http") {
            expect(explicit.value[0]?.sdkName).toEqual({
                groupName: ["beta", "things"],
                methodName: "fetchThing"
            });
        }

        const empty = runConvertOperation({
            operation: {
                operationId: "getThing",
                "x-fern-sdk-group-name": []
            }
        });
        expect(empty?.type).toBe("http");
        if (empty?.type === "http") {
            expect(empty.value[0]?.sdkName).toBeUndefined();
        }

        const emptyString = runConvertOperation({
            operation: {
                operationId: "getThing",
                "x-fern-sdk-group-name": ""
            }
        });
        expect(emptyString?.type).toBe("http");
        if (emptyString?.type === "http") {
            expect(emptyString.value[0]?.sdkName).toBeUndefined();
        }
    });
});
