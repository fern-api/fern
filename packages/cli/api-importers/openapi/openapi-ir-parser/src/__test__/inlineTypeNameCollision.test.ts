import { SchemaWithExample, Source } from "@fern-api/openapi-ir";
import { TaskContext } from "@fern-api/task-context";
import { OpenAPIV3 } from "openapi-types";
import { describe, expect, it, vi } from "vitest";
import { OpenAPIV3ParserContext } from "../openapi/v3/OpenAPIV3ParserContext.js";
import { DEFAULT_PARSE_OPENAPI_SETTINGS, ParseOpenAPIOptions } from "../options.js";
import { convertSchema } from "../schema/convertSchemas.js";

const SOURCE: Source = Source.openapi({ file: "test.yaml" });

function createContext(
    schemas: Record<string, OpenAPIV3.SchemaObject>,
    options: Partial<ParseOpenAPIOptions> = { resolveSchemaCollisions: true }
): OpenAPIV3ParserContext {
    return new OpenAPIV3ParserContext({
        document: {
            openapi: "3.1.0",
            info: { title: "Test API", version: "1.0.0" },
            paths: {},
            components: { schemas }
        },
        taskContext: {
            logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
        } as unknown as TaskContext,
        authHeaders: new Set(),
        options: { ...DEFAULT_PARSE_OPENAPI_SETTINGS, ...options },
        source: SOURCE,
        namespace: undefined
    });
}

// Converts a component schema and returns the generated type name of each property's inline type.
function getInlinePropertyTypeNames(
    context: OpenAPIV3ParserContext,
    schemaName: string
): Record<string, string | undefined> {
    const schema = context.document.components?.schemas?.[schemaName];
    if (schema == null) {
        throw new Error(`schema ${schemaName} not found`);
    }
    const result = convertSchema(schema, false, false, context, [schemaName], SOURCE, undefined);
    if (result.type !== "object") {
        throw new Error(`expected ${schemaName} to convert to an object, got ${result.type}`);
    }
    return Object.fromEntries(result.properties.map((property) => [property.key, getGeneratedName(property.schema)]));
}

function getGeneratedName(schema: SchemaWithExample): string | undefined {
    if (schema.type === "optional" || schema.type === "nullable") {
        return getGeneratedName(schema.value);
    }
    if (schema.type === "oneOf") {
        return schema.value.generatedName;
    }
    return "generatedName" in schema ? schema.generatedName : undefined;
}

describe("inline property types whose name equals a component schema", () => {
    it("renames an inherited inline type that an allOf child makes required", () => {
        const context = createContext({
            ParentOutput: { type: "object", properties: { score: { type: "integer" } } },
            Parent: {
                type: "object",
                properties: { output: { type: "object", properties: { text: { type: "string" } } } }
            },
            Child: {
                allOf: [{ $ref: "#/components/schemas/Parent" }, { type: "object", required: ["output"] }]
            }
        });
        expect(getInlinePropertyTypeNames(context, "Parent").output).toBe("ParentOutputInline");
        expect(getInlinePropertyTypeNames(context, "Child").output).toBe("ParentOutputInline");
    });

    it("renames an inline type when a component is renamed to its name with x-fern-type-name", () => {
        const context = createContext({
            StoredOutput: {
                type: "object",
                properties: { score: { type: "integer" } },
                "x-fern-type-name": "JudgeOutput"
            } as OpenAPIV3.SchemaObject,
            Judge: {
                type: "object",
                properties: { output: { type: "object", properties: { text: { type: "string" } } } }
            }
        });
        expect(getInlinePropertyTypeNames(context, "Judge").output).toBe("JudgeOutputInline");
    });

    it("renames a const property that is converted to an enum", () => {
        const context = createContext(
            {
                PetType: { type: "object", properties: { name: { type: "string" } } },
                Pet: {
                    type: "object",
                    properties: { type: { type: "string", const: "dog" } as OpenAPIV3.SchemaObject }
                }
            },
            { resolveSchemaCollisions: true, coerceConstsTo: "enums" }
        );
        expect(getInlinePropertyTypeNames(context, "Pet").type).toBe("PetTypeInline");
    });

    it("renames a property with several types that is converted to a union", () => {
        // A list of types is OpenAPI 3.1 only, so it is not part of the OpenAPIV3 schema type.
        const value: OpenAPIV3.SchemaObject = {};
        Object.assign(value, { type: ["string", "integer"] });
        const context = createContext({
            ItemValue: { type: "object", properties: { name: { type: "string" } } },
            Item: { type: "object", properties: { value } }
        });
        expect(getInlinePropertyTypeNames(context, "Item").value).toBe("ItemValueInline");
    });

    it("renames a single-$ref allOf that keeps additionalProperties", () => {
        const context = createContext({
            Base: { type: "object", properties: { id: { type: "string" } } },
            BoxContent: { type: "object", properties: { name: { type: "string" } } },
            Box: {
                type: "object",
                properties: {
                    content: { allOf: [{ $ref: "#/components/schemas/Base" }], additionalProperties: true }
                }
            }
        });
        expect(getInlinePropertyTypeNames(context, "Box").content).toBe("BoxContentInline");
    });

    it("keeps the name unless resolveSchemaCollisions is set", () => {
        const schemas: Record<string, OpenAPIV3.SchemaObject> = {
            JudgeOutput: { type: "object", properties: { score: { type: "integer" } } },
            Judge: {
                type: "object",
                properties: { output: { type: "object", properties: { text: { type: "string" } } } }
            }
        };
        expect(getInlinePropertyTypeNames(createContext(schemas, {}), "Judge").output).toBe("JudgeOutput");
        expect(getInlinePropertyTypeNames(createContext(schemas), "Judge").output).toBe("JudgeOutputInline");
    });

    it.each([
        { "x-fern-type-name": "Verdict" },
        { "x-fern-ignore": true }
    ])("keeps the name when the component is not declared under it because of %j", (extension) => {
        const context = createContext({
            JudgeOutput: {
                type: "object",
                properties: { score: { type: "integer" } },
                ...extension
            } as OpenAPIV3.SchemaObject,
            Judge: {
                type: "object",
                properties: { output: { type: "object", properties: { text: { type: "string" } } } }
            }
        });
        expect(getInlinePropertyTypeNames(context, "Judge").output).toBe("JudgeOutput");
    });
});
