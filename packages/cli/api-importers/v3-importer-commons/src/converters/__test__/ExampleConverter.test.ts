import { OpenAPIV3_1 } from "openapi-types";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AbstractConverterContext } from "../../AbstractConverterContext.js";
import { ExampleConverter } from "../ExampleConverter.js";

// Mock logger
const mockLogger = {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn()
};

const mockSettings = { typeUuidAsUuid: false };

// Mock context
const mockContext = {
    logger: mockLogger,
    settings: mockSettings,
    isReferenceObject: vi.fn().mockReturnValue(false),
    resolveMaybeReference: vi.fn()
} as unknown as AbstractConverterContext<object>;

describe("ExampleConverter", () => {
    let converter: ExampleConverter;

    // Helper function to access private method
    const callAdjustNumberToConstraints = (number: number, schemaObj?: OpenAPIV3_1.SchemaObject): number => {
        return (
            converter as unknown as {
                adjustNumberToConstraints: (number: number, schemaObj?: OpenAPIV3_1.SchemaObject) => number;
            }
        ).adjustNumberToConstraints(number, schemaObj);
    };

    beforeEach(() => {
        vi.clearAllMocks();
        mockSettings.typeUuidAsUuid = false;
        converter = new ExampleConverter({
            breadcrumbs: [],
            context: mockContext,
            schema: { type: "number" },
            example: 42
        });
    });

    it.each([
        { enabled: false, example: undefined, expected: "string" },
        { enabled: true, example: undefined, expected: "d5e9c84f-c2b2-4bf4-b4b0-7ffd7a9ffc32" },
        {
            enabled: true,
            example: "6bd20427-80c8-48f4-bfae-91747224a4a3",
            expected: "6bd20427-80c8-48f4-bfae-91747224a4a3"
        }
    ])("converts a UUID example with the flag set to $enabled and example $example", ({
        enabled,
        example,
        expected
    }) => {
        mockSettings.typeUuidAsUuid = enabled;
        const schema: OpenAPIV3_1.SchemaObject = { type: "string", format: "uuid" };
        vi.mocked(mockContext.resolveMaybeReference).mockReturnValueOnce(schema);
        const result = new ExampleConverter({
            breadcrumbs: [],
            context: mockContext,
            schema,
            example
        }).convert();

        expect(result.validExample).toEqual(expected);
    });

    describe("adjustNumberToConstraints", () => {
        it("should return original number when schemaObj is undefined", () => {
            const result = callAdjustNumberToConstraints(42, undefined);

            expect(result).toBe(42);
            expect(mockLogger.debug).toHaveBeenCalledWith(
                "[ExampleConverter.adjustNumberToConstraints] Schema object is null, returning original number",
                "number:",
                "42"
            );
        });

        it("should return original number when no constraints are defined", () => {
            const schemaObj: OpenAPIV3_1.SchemaObject = { type: "number" };
            const result = callAdjustNumberToConstraints(42, schemaObj);

            expect(result).toBe(42);
        });

        it("should handle minimum constraint", () => {
            const schemaObj: OpenAPIV3_1.SchemaObject = {
                type: "number",
                minimum: 10
            };
            const result = callAdjustNumberToConstraints(5, schemaObj);

            expect(result).toBeGreaterThanOrEqual(10);
            expect(result).toBeLessThanOrEqual(11); // Should be lowerBound + 10% of lowerBound = 10 + 1 = 11
        });

        it("should handle maximum constraint", () => {
            const schemaObj: OpenAPIV3_1.SchemaObject = {
                type: "number",
                maximum: 100
            };
            const result = callAdjustNumberToConstraints(150, schemaObj);

            expect(result).toBeLessThanOrEqual(100);
            expect(result).toBeGreaterThanOrEqual(90); // Should be upperBound - 10% of upperBound = 100 - 10 = 90
        });

        it("should handle both minimum and maximum constraints", () => {
            const schemaObj: OpenAPIV3_1.SchemaObject = {
                type: "number",
                minimum: 10,
                maximum: 100
            };
            const result = callAdjustNumberToConstraints(5, schemaObj);

            expect(result).toBeGreaterThanOrEqual(10);
            expect(result).toBeLessThanOrEqual(100);
        });

        it("should handle both minimum and maximum constraints when number is above maximum", () => {
            const schemaObj: OpenAPIV3_1.SchemaObject = {
                type: "number",
                minimum: 10,
                maximum: 100
            };
            const result = callAdjustNumberToConstraints(150, schemaObj);

            expect(result).toBeGreaterThanOrEqual(10);
            expect(result).toBeLessThanOrEqual(100);
        });

        it("should handle exclusiveMinimum as boolean true", () => {
            const schemaObj: OpenAPIV3_1.SchemaObject = {
                type: "number",
                minimum: 10,
                exclusiveMinimum: true
            };
            const result = callAdjustNumberToConstraints(5, schemaObj);

            expect(result).toBeGreaterThan(10);
            expect(result).toBeLessThanOrEqual(11); // Should be lowerBound + 10% of lowerBound
        });

        it("should handle exclusiveMinimum as number", () => {
            const schemaObj: OpenAPIV3_1.SchemaObject = {
                type: "number",
                exclusiveMinimum: 10
            };
            const result = callAdjustNumberToConstraints(5, schemaObj);

            expect(result).toBeGreaterThan(10);
            expect(result).toBeLessThanOrEqual(11); // Should be lowerBound + 10% of lowerBound
        });

        it("should handle exclusiveMaximum as boolean true", () => {
            const schemaObj: OpenAPIV3_1.SchemaObject = {
                type: "number",
                maximum: 100,
                exclusiveMaximum: true
            };
            const result = callAdjustNumberToConstraints(150, schemaObj);

            expect(result).toBeLessThan(100);
            expect(result).toBeGreaterThanOrEqual(90); // Should be upperBound - 10% of upperBound
        });

        it("should handle exclusiveMaximum as number", () => {
            const schemaObj: OpenAPIV3_1.SchemaObject = {
                type: "number",
                exclusiveMaximum: 100
            };
            const result = callAdjustNumberToConstraints(150, schemaObj);

            expect(result).toBeLessThan(100);
            expect(result).toBeGreaterThanOrEqual(90); // Should be upperBound - 10% of upperBound
        });

        it("should not adjust number when it's within bounds", () => {
            const schemaObj: OpenAPIV3_1.SchemaObject = {
                type: "number",
                minimum: 10,
                maximum: 100
            };
            const result = callAdjustNumberToConstraints(50, schemaObj);

            expect(result).toBe(50);
        });

        it("should not adjust number when it's within exclusive bounds", () => {
            const schemaObj: OpenAPIV3_1.SchemaObject = {
                type: "number",
                exclusiveMinimum: 10,
                exclusiveMaximum: 100
            };
            const result = callAdjustNumberToConstraints(50, schemaObj);

            expect(result).toBe(50);
        });

        it("should round result to 3 significant digits", () => {
            const schemaObj: OpenAPIV3_1.SchemaObject = {
                type: "number",
                minimum: 10,
                maximum: 100
            };

            const result = callAdjustNumberToConstraints(5, schemaObj);
            // Should be rounded to 3 significant digits
            expect(result.toString()).toMatch(/^\d+\.?\d*$/);
            expect(result.toString().length).toBeLessThanOrEqual(4); // 3 digits + potential decimal
        });

        it("should handle edge case with exclusiveMinimum boolean and no minimum", () => {
            const schemaObj: OpenAPIV3_1.SchemaObject = {
                type: "number",
                exclusiveMinimum: true
            };
            const result = callAdjustNumberToConstraints(5, schemaObj);

            // Should return original number since no minimum is defined
            expect(result).toBe(5);
        });

        it("should handle edge case with exclusiveMaximum boolean and no maximum", () => {
            const schemaObj: OpenAPIV3_1.SchemaObject = {
                type: "number",
                exclusiveMaximum: true
            };
            const result = callAdjustNumberToConstraints(150, schemaObj);

            // Should return original number since no maximum is defined
            expect(result).toBe(150);
        });

        it("should handle zero values correctly", () => {
            const schemaObj: OpenAPIV3_1.SchemaObject = {
                type: "number",
                minimum: 0,
                maximum: 10
            };
            const result = callAdjustNumberToConstraints(-5, schemaObj);

            expect(result).toBeGreaterThanOrEqual(0);
            expect(result).toBeLessThanOrEqual(10);
        });

        it("should handle negative numbers with constraints", () => {
            const schemaObj: OpenAPIV3_1.SchemaObject = {
                type: "number",
                minimum: -10,
                maximum: -5
            };
            const result = callAdjustNumberToConstraints(-15, schemaObj);

            expect(result).toBeGreaterThanOrEqual(-10);
            expect(result).toBeLessThanOrEqual(-5);
        });

        it("should handle very small numbers with precision", () => {
            const schemaObj: OpenAPIV3_1.SchemaObject = {
                type: "number",
                minimum: 0.001,
                maximum: 0.01
            };
            const result = callAdjustNumberToConstraints(0.0001, schemaObj);

            expect(result).toBeGreaterThanOrEqual(0.001);
            expect(result).toBeLessThanOrEqual(0.01);
        });
    });

    describe("patternProperties", () => {
        const mockContextWithResolve = () =>
            ({
                ...mockContext,
                resolveMaybeReference: vi.fn().mockImplementation(({ schemaOrReference }) => schemaOrReference)
            }) as unknown as AbstractConverterContext<object>;

        it("should accept properties matching a patternProperties regex even when additionalProperties is false", () => {
            const schema: OpenAPIV3_1.SchemaObject = {
                type: "object",
                properties: {
                    name: { type: "string" }
                },
                required: ["name"],
                additionalProperties: false,
                // patternProperties is not modeled by openapi-types; cast through the schema object
                ...({ patternProperties: { "^x-": { type: "string" } } } as object)
            };

            const example = {
                name: "My Item",
                "x-custom": "value",
                "x-another": "value2"
            };

            const converter = new ExampleConverter({
                breadcrumbs: [],
                context: mockContextWithResolve(),
                schema,
                example
            });

            const result = converter.convert();

            expect(result.isValid).toBe(true);
            expect(result.errors).toHaveLength(0);
            expect(result.validExample).toEqual({
                name: "My Item",
                "x-custom": "value",
                "x-another": "value2"
            });
        });

        it("should accept any additional key when patternProperties is present (patterns are not matched)", () => {
            // We deliberately do not compile or match the patterns: the mere presence of
            // patternProperties means example keys are not rejected, even ones that wouldn't
            // match the declared pattern. This keeps the fix minimal (no regex engine involved).
            const schema: OpenAPIV3_1.SchemaObject = {
                type: "object",
                properties: {
                    name: { type: "string" }
                },
                required: ["name"],
                additionalProperties: false,
                ...({ patternProperties: { "^x-": { type: "string" } } } as object)
            };

            const example = {
                name: "My Item",
                "x-allowed": "value",
                doesNotMatchPattern: "still accepted"
            };

            const converter = new ExampleConverter({
                breadcrumbs: [],
                context: mockContextWithResolve(),
                schema,
                example
            });

            const result = converter.convert();

            expect(result.isValid).toBe(true);
            expect(result.errors).toHaveLength(0);
            expect(result.validExample).toEqual({
                name: "My Item",
                "x-allowed": "value",
                doesNotMatchPattern: "still accepted"
            });
        });
    });

    describe("additionalProperties", () => {
        it("should preserve additional properties when additionalProperties is true", () => {
            const schema: OpenAPIV3_1.SchemaObject = {
                type: "object",
                properties: {
                    name: { type: "string" },
                    slug: { type: "string" }
                },
                required: ["name", "slug"],
                additionalProperties: true
            };

            const example = {
                name: "My Item",
                slug: "my-item",
                customField: "custom value",
                anotherField: 42
            };

            const mockContextWithResolve = {
                ...mockContext,
                resolveMaybeReference: vi.fn().mockImplementation(({ schemaOrReference }) => schemaOrReference)
            } as unknown as AbstractConverterContext<object>;

            const converter = new ExampleConverter({
                breadcrumbs: [],
                context: mockContextWithResolve,
                schema,
                example
            });

            const result = converter.convert();

            expect(result.isValid).toBe(true);
            expect(result.validExample).toEqual({
                name: "My Item",
                slug: "my-item",
                customField: "custom value",
                anotherField: 42
            });
            expect(result.errors).toHaveLength(0);
        });

        it("should reject additional properties when additionalProperties is false", () => {
            const schema: OpenAPIV3_1.SchemaObject = {
                type: "object",
                properties: {
                    name: { type: "string" }
                },
                required: ["name"],
                additionalProperties: false
            };

            const example = {
                name: "My Item",
                extraField: "should not be allowed"
            };

            const mockContextWithResolve = {
                ...mockContext,
                resolveMaybeReference: vi.fn().mockImplementation(({ schemaOrReference }) => schemaOrReference)
            } as unknown as AbstractConverterContext<object>;

            const converter = new ExampleConverter({
                breadcrumbs: [],
                context: mockContextWithResolve,
                schema,
                example
            });

            const result = converter.convert();

            expect(result.isValid).toBe(false);
            expect(result.errors.length).toBeGreaterThan(0);
            expect(result.errors[0]?.message).toContain("extraField");
        });

        it("should preserve additional properties with various types when additionalProperties is true", () => {
            const schema: OpenAPIV3_1.SchemaObject = {
                type: "object",
                properties: {
                    name: { type: "string" }
                },
                required: ["name"],
                additionalProperties: true
            };

            const example = {
                name: "Test",
                stringField: "hello",
                numberField: 123,
                booleanField: true,
                arrayField: [1, 2, 3],
                objectField: { nested: "value" }
            };

            const mockContextWithResolve = {
                ...mockContext,
                resolveMaybeReference: vi.fn().mockImplementation(({ schemaOrReference }) => schemaOrReference)
            } as unknown as AbstractConverterContext<object>;

            const converter = new ExampleConverter({
                breadcrumbs: [],
                context: mockContextWithResolve,
                schema,
                example
            });

            const result = converter.convert();

            expect(result.isValid).toBe(true);
            expect(result.validExample).toEqual(example);
            expect(result.errors).toHaveLength(0);
        });

        it("should preserve additional properties when additionalProperties is a string schema", () => {
            const schema: OpenAPIV3_1.SchemaObject = {
                type: "object",
                properties: {
                    id: { type: "string" }
                },
                required: ["id"],
                additionalProperties: { type: "string" }
            };

            const example = {
                id: "123",
                customField1: "value1",
                customField2: "value2"
            };

            const mockContextWithResolve = {
                ...mockContext,
                resolveMaybeReference: vi.fn().mockImplementation(({ schemaOrReference }) => schemaOrReference)
            } as unknown as AbstractConverterContext<object>;

            const converter = new ExampleConverter({
                breadcrumbs: [],
                context: mockContextWithResolve,
                schema,
                example
            });

            const result = converter.convert();

            expect(result.isValid).toBe(true);
            expect(result.validExample).toEqual(example);
            expect(result.errors).toHaveLength(0);
        });

        it("should preserve additional properties when additionalProperties is a number schema", () => {
            const schema: OpenAPIV3_1.SchemaObject = {
                type: "object",
                properties: {
                    name: { type: "string" }
                },
                required: ["name"],
                additionalProperties: { type: "number" }
            };

            const example = {
                name: "Metrics",
                score: 95.5,
                count: 42,
                rating: 4.8
            };

            const mockContextWithResolve = {
                ...mockContext,
                resolveMaybeReference: vi.fn().mockImplementation(({ schemaOrReference }) => schemaOrReference)
            } as unknown as AbstractConverterContext<object>;

            const converter = new ExampleConverter({
                breadcrumbs: [],
                context: mockContextWithResolve,
                schema,
                example
            });

            const result = converter.convert();

            expect(result.isValid).toBe(true);
            expect(result.validExample).toEqual(example);
            expect(result.errors).toHaveLength(0);
        });

        it("should preserve additional properties when additionalProperties is an object schema", () => {
            const schema: OpenAPIV3_1.SchemaObject = {
                type: "object",
                properties: {
                    name: { type: "string" }
                },
                required: ["name"],
                additionalProperties: {
                    type: "object",
                    properties: {
                        value: { type: "string" }
                    }
                }
            };

            const example = {
                name: "Container",
                metadata1: { value: "first" },
                metadata2: { value: "second", extra: "data" }
            };

            const mockContextWithResolve = {
                ...mockContext,
                resolveMaybeReference: vi.fn().mockImplementation(({ schemaOrReference }) => schemaOrReference)
            } as unknown as AbstractConverterContext<object>;

            const converter = new ExampleConverter({
                breadcrumbs: [],
                context: mockContextWithResolve,
                schema,
                example
            });

            const result = converter.convert();

            expect(result.isValid).toBe(true);
            expect(result.validExample).toEqual(example);
            expect(result.errors).toHaveLength(0);
        });

        it("should preserve additional properties when additionalProperties is an array schema", () => {
            const schema: OpenAPIV3_1.SchemaObject = {
                type: "object",
                properties: {
                    name: { type: "string" }
                },
                required: ["name"],
                additionalProperties: {
                    type: "array",
                    items: { type: "string" }
                }
            };

            const example = {
                name: "Lists",
                tags: ["tag1", "tag2"],
                categories: ["cat1", "cat2", "cat3"]
            };

            const mockContextWithResolve = {
                ...mockContext,
                resolveMaybeReference: vi.fn().mockImplementation(({ schemaOrReference }) => schemaOrReference)
            } as unknown as AbstractConverterContext<object>;

            const converter = new ExampleConverter({
                breadcrumbs: [],
                context: mockContextWithResolve,
                schema,
                example
            });

            const result = converter.convert();

            expect(result.isValid).toBe(true);
            expect(result.validExample).toEqual(example);
            expect(result.errors).toHaveLength(0);
        });

        it("should preserve additional properties when additionalProperties is an empty object (any type)", () => {
            const schema: OpenAPIV3_1.SchemaObject = {
                type: "object",
                properties: {
                    name: { type: "string" }
                },
                required: ["name"],
                additionalProperties: {}
            };

            const example = {
                name: "Flexible",
                stringProp: "hello",
                numberProp: 42,
                boolProp: true,
                arrayProp: [1, 2, 3],
                objectProp: { nested: "value" }
            };

            const mockContextWithResolve = {
                ...mockContext,
                resolveMaybeReference: vi.fn().mockImplementation(({ schemaOrReference }) => schemaOrReference)
            } as unknown as AbstractConverterContext<object>;

            const converter = new ExampleConverter({
                breadcrumbs: [],
                context: mockContextWithResolve,
                schema,
                example
            });

            const result = converter.convert();

            expect(result.isValid).toBe(true);
            expect(result.validExample).toEqual(example);
            expect(result.errors).toHaveLength(0);
        });

        it("should preserve additional properties when additionalProperties is undefined (default allows)", () => {
            const schema: OpenAPIV3_1.SchemaObject = {
                type: "object",
                properties: {
                    name: { type: "string" }
                },
                required: ["name"]
            };

            const example = {
                name: "Default",
                extraField: "should be preserved"
            };

            const mockContextWithResolve = {
                ...mockContext,
                resolveMaybeReference: vi.fn().mockImplementation(({ schemaOrReference }) => schemaOrReference)
            } as unknown as AbstractConverterContext<object>;

            const converter = new ExampleConverter({
                breadcrumbs: [],
                context: mockContextWithResolve,
                schema,
                example
            });

            const result = converter.convert();

            expect(result.isValid).toBe(true);
            expect(result.validExample).toEqual(example);
            expect(result.errors).toHaveLength(0);
        });

        it("should preserve nested additional properties in fieldData-like structures", () => {
            const schema: OpenAPIV3_1.SchemaObject = {
                type: "object",
                properties: {
                    id: { type: "string" },
                    fieldData: {
                        type: "object",
                        properties: {
                            name: { type: "string" },
                            slug: { type: "string" }
                        },
                        required: ["name", "slug"],
                        additionalProperties: true
                    }
                },
                required: ["id", "fieldData"]
            };

            const example = {
                id: "123",
                fieldData: {
                    name: "Test Item",
                    slug: "test-item",
                    "plain-text": "Some text content",
                    "rich-text": "<p>HTML content</p>",
                    "main-image": {
                        fileId: "abc123",
                        url: "/files/abc123.png"
                    },
                    "is-featured": true,
                    "view-count": 42
                }
            };

            const mockContextWithResolve = {
                ...mockContext,
                resolveMaybeReference: vi.fn().mockImplementation(({ schemaOrReference }) => schemaOrReference)
            } as unknown as AbstractConverterContext<object>;

            const converter = new ExampleConverter({
                breadcrumbs: [],
                context: mockContextWithResolve,
                schema,
                example
            });

            const result = converter.convert();

            expect(result.isValid).toBe(true);
            expect(result.validExample).toEqual(example);
            expect(result.errors).toHaveLength(0);
        });

        it("should report error when additionalProperties is string schema but example contains array", () => {
            const schema: OpenAPIV3_1.SchemaObject = {
                type: "object",
                properties: {
                    id: { type: "string" }
                },
                required: ["id"],
                additionalProperties: { type: "string" }
            };

            const example = {
                id: "123",
                invalidField: ["not", "a", "string"]
            };

            const mockContextWithResolve = {
                ...mockContext,
                resolveMaybeReference: vi.fn().mockImplementation(({ schemaOrReference }) => schemaOrReference)
            } as unknown as AbstractConverterContext<object>;

            const converter = new ExampleConverter({
                breadcrumbs: [],
                context: mockContextWithResolve,
                schema,
                example
            });

            const result = converter.convert();

            expect(result.isValid).toBe(false);
            expect(result.errors.length).toBeGreaterThan(0);
        });

        it("should coerce number to string when additionalProperties is string schema", () => {
            // Numbers can be coerced to strings, so this should be valid with coercion
            const schema: OpenAPIV3_1.SchemaObject = {
                type: "object",
                properties: {
                    id: { type: "string" }
                },
                required: ["id"],
                additionalProperties: { type: "string" }
            };

            const example = {
                id: "123",
                coercedField: 42
            };

            const mockContextWithResolve = {
                ...mockContext,
                resolveMaybeReference: vi.fn().mockImplementation(({ schemaOrReference }) => schemaOrReference)
            } as unknown as AbstractConverterContext<object>;

            const converter = new ExampleConverter({
                breadcrumbs: [],
                context: mockContextWithResolve,
                schema,
                example
            });

            const result = converter.convert();

            // Numbers are coerced to strings, so this is valid
            expect(result.isValid).toBe(true);
            expect(result.validExample).toEqual({
                id: "123",
                coercedField: "42"
            });
        });

        it("should report error when additionalProperties is number schema but example contains string", () => {
            const schema: OpenAPIV3_1.SchemaObject = {
                type: "object",
                properties: {
                    name: { type: "string" }
                },
                required: ["name"],
                additionalProperties: { type: "number" }
            };

            const example = {
                name: "Test",
                invalidField: "not a number"
            };

            const mockContextWithResolve = {
                ...mockContext,
                resolveMaybeReference: vi.fn().mockImplementation(({ schemaOrReference }) => schemaOrReference)
            } as unknown as AbstractConverterContext<object>;

            const converter = new ExampleConverter({
                breadcrumbs: [],
                context: mockContextWithResolve,
                schema,
                example
            });

            const result = converter.convert();

            expect(result.isValid).toBe(false);
            expect(result.errors.length).toBeGreaterThan(0);
        });

        it("should report error when additionalProperties is object schema with required fields but example contains string", () => {
            const schema: OpenAPIV3_1.SchemaObject = {
                type: "object",
                properties: {
                    name: { type: "string" }
                },
                required: ["name"],
                additionalProperties: {
                    type: "object",
                    properties: {
                        value: { type: "string" }
                    },
                    required: ["value"]
                }
            };

            const example = {
                name: "Test",
                invalidField: "not an object"
            };

            const mockContextWithResolve = {
                ...mockContext,
                resolveMaybeReference: vi.fn().mockImplementation(({ schemaOrReference }) => schemaOrReference)
            } as unknown as AbstractConverterContext<object>;

            const converter = new ExampleConverter({
                breadcrumbs: [],
                context: mockContextWithResolve,
                schema,
                example
            });

            const result = converter.convert();

            expect(result.isValid).toBe(false);
            expect(result.errors.length).toBeGreaterThan(0);
        });

        it("should report error when additionalProperties is array schema but example contains object", () => {
            const schema: OpenAPIV3_1.SchemaObject = {
                type: "object",
                properties: {
                    name: { type: "string" }
                },
                required: ["name"],
                additionalProperties: {
                    type: "array",
                    items: { type: "string" }
                }
            };

            const example = {
                name: "Test",
                invalidField: { not: "an array" }
            };

            const mockContextWithResolve = {
                ...mockContext,
                resolveMaybeReference: vi.fn().mockImplementation(({ schemaOrReference }) => schemaOrReference)
            } as unknown as AbstractConverterContext<object>;

            const converter = new ExampleConverter({
                breadcrumbs: [],
                context: mockContextWithResolve,
                schema,
                example
            });

            const result = converter.convert();

            expect(result.isValid).toBe(false);
            expect(result.errors.length).toBeGreaterThan(0);
        });

        it("should report error when additionalProperties is boolean schema but example contains array", () => {
            const schema: OpenAPIV3_1.SchemaObject = {
                type: "object",
                properties: {
                    name: { type: "string" }
                },
                required: ["name"],
                additionalProperties: { type: "boolean" }
            };

            const example = {
                name: "Test",
                invalidField: [1, 2, 3]
            };

            const mockContextWithResolve = {
                ...mockContext,
                resolveMaybeReference: vi.fn().mockImplementation(({ schemaOrReference }) => schemaOrReference)
            } as unknown as AbstractConverterContext<object>;

            const converter = new ExampleConverter({
                breadcrumbs: [],
                context: mockContextWithResolve,
                schema,
                example
            });

            const result = converter.convert();

            expect(result.isValid).toBe(false);
            expect(result.errors.length).toBeGreaterThan(0);
        });

        it("should report multiple errors when multiple additional properties have type mismatches", () => {
            // Using number schema since strings/numbers/booleans can be coerced to strings
            // but arrays/objects/strings cannot be coerced to numbers
            const schema: OpenAPIV3_1.SchemaObject = {
                type: "object",
                properties: {
                    name: { type: "string" }
                },
                required: ["name"],
                additionalProperties: { type: "number" }
            };

            const example = {
                name: "Test",
                invalidField1: "not a number",
                invalidField2: ["array"],
                invalidField3: { object: true }
            };

            const mockContextWithResolve = {
                ...mockContext,
                resolveMaybeReference: vi.fn().mockImplementation(({ schemaOrReference }) => schemaOrReference)
            } as unknown as AbstractConverterContext<object>;

            const converter = new ExampleConverter({
                breadcrumbs: [],
                context: mockContextWithResolve,
                schema,
                example
            });

            const result = converter.convert();

            expect(result.isValid).toBe(false);
            expect(result.errors.length).toBeGreaterThanOrEqual(3);
        });
    });

    describe("anyOf unions", () => {
        const mockContextWithResolve = {
            ...mockContext,
            resolveMaybeReference: vi
                .fn()
                .mockImplementation(({ schemaOrReference }: { schemaOrReference: unknown }) => schemaOrReference)
        } as unknown as AbstractConverterContext<object>;

        it("should select the correct variant when example matches a non-first anyOf variant", () => {
            const schema: OpenAPIV3_1.SchemaObject = {
                anyOf: [
                    {
                        type: "object",
                        properties: {
                            status: { type: "string", enum: ["waiting"], default: "waiting" }
                        }
                    },
                    {
                        type: "object",
                        properties: {
                            status: { type: "string", enum: ["progress"], default: "progress" },
                            total: { type: "number" },
                            done: { type: "number" }
                        }
                    },
                    {
                        type: "object",
                        properties: {
                            status: { type: "string", enum: ["success"], default: "success" },
                            uuid: { type: "string" }
                        }
                    }
                ]
            };

            const progressExample = { status: "progress", total: 732434, done: 134427 };

            const conv = new ExampleConverter({
                breadcrumbs: [],
                context: mockContextWithResolve,
                schema,
                example: progressExample
            });

            const result = conv.convert();

            expect(result.isValid).toBe(true);
            expect(result.usedProvidedExample).toBe(true);
            expect(result.validExample).toEqual(expect.objectContaining({ status: "progress" }));
        });

        it("should select the last variant when example matches only the last anyOf variant", () => {
            const schema: OpenAPIV3_1.SchemaObject = {
                anyOf: [
                    {
                        type: "object",
                        properties: {
                            status: { type: "string", enum: ["waiting"], default: "waiting" }
                        }
                    },
                    {
                        type: "object",
                        properties: {
                            status: { type: "string", enum: ["error"], default: "error" },
                            error: { type: "string" }
                        }
                    },
                    {
                        type: "object",
                        properties: {
                            status: { type: "string", enum: ["unknown"], default: "unknown" }
                        }
                    }
                ]
            };

            const unknownExample = { status: "unknown" };

            const conv = new ExampleConverter({
                breadcrumbs: [],
                context: mockContextWithResolve,
                schema,
                example: unknownExample
            });

            const result = conv.convert();

            expect(result.isValid).toBe(true);
            expect(result.usedProvidedExample).toBe(true);
            expect(result.validExample).toEqual(expect.objectContaining({ status: "unknown" }));
        });

        it("should fall back to first valid variant when example matches no variant", () => {
            const schema: OpenAPIV3_1.SchemaObject = {
                anyOf: [
                    {
                        type: "object",
                        properties: {
                            status: { type: "string", enum: ["waiting"], default: "waiting" }
                        }
                    },
                    {
                        type: "object",
                        properties: {
                            status: { type: "string", enum: ["progress"], default: "progress" }
                        }
                    }
                ]
            };

            const nomatchExample = { status: "nonexistent" };

            const conv = new ExampleConverter({
                breadcrumbs: [],
                context: mockContextWithResolve,
                schema,
                example: nomatchExample
            });

            const result = conv.convert();

            expect(result.isValid).toBe(true);
            expect(result.usedProvidedExample).toBe(false);
        });

        it("should validate null example against anyOf with null type variant", () => {
            const schema: OpenAPIV3_1.SchemaObject = {
                anyOf: [{ type: "string" }, { type: "null" }]
            };

            const conv = new ExampleConverter({
                breadcrumbs: [],
                context: mockContextWithResolve,
                schema,
                example: null
            });

            const result = conv.convert();

            expect(result.isValid).toBe(true);
            expect(result.usedProvidedExample).toBe(true);
            expect(result.validExample).toBeNull();
        });

        it("should validate null example in an object property with anyOf string/null", () => {
            const schema: OpenAPIV3_1.SchemaObject = {
                type: "object",
                properties: {
                    name: { type: "string" },
                    query: {
                        anyOf: [{ type: "string" }, { type: "null" }]
                    }
                },
                required: ["name", "query"]
            };

            const conv = new ExampleConverter({
                breadcrumbs: [],
                context: mockContextWithResolve,
                schema,
                example: { name: "test", query: null }
            });

            const result = conv.convert();

            expect(result.isValid).toBe(true);
            expect(result.usedProvidedExample).toBe(true);
            expect(result.validExample).toEqual({ name: "test", query: null });
        });

        it("should produce a valid result when no example is provided (auto-generation)", () => {
            const schema: OpenAPIV3_1.SchemaObject = {
                anyOf: [
                    {
                        type: "object",
                        properties: {
                            status: { type: "string", enum: ["waiting"], default: "waiting" }
                        }
                    },
                    {
                        type: "object",
                        properties: {
                            status: { type: "string", enum: ["progress"], default: "progress" }
                        }
                    }
                ]
            };

            const conv = new ExampleConverter({
                breadcrumbs: [],
                context: mockContextWithResolve,
                schema,
                example: undefined
            });

            const result = conv.convert();

            expect(result.isValid).toBe(true);
            expect(result.usedProvidedExample).toBe(false);
        });
    });

    describe("nested allOf $ref resolution in examples", () => {
        const schemas: Record<string, OpenAPIV3_1.SchemaObject> = {
            UserStrict: {
                type: "object",
                required: ["firstName", "lastName", "email"],
                properties: {
                    firstName: { type: "string" },
                    lastName: { type: "string" },
                    email: { type: "string", format: "email" }
                }
            },
            UserBase: {
                allOf: [
                    { $ref: "#/components/schemas/UserStrict" } as unknown as OpenAPIV3_1.SchemaObject,
                    {
                        type: "object",
                        properties: {
                            role: { type: "string" },
                            companyId: { type: "integer" }
                        }
                    }
                ]
            },
            UserPost: {
                allOf: [
                    { $ref: "#/components/schemas/UserBase" } as unknown as OpenAPIV3_1.SchemaObject,
                    {
                        required: ["firstName", "lastName", "email", "companyId", "role", "channelIds"],
                        properties: {
                            channelIds: {
                                type: "array",
                                items: { type: "integer" }
                            }
                        }
                    }
                ]
            }
        };

        const nestedAllOfContext = {
            ...mockContext,
            isReferenceObject: vi.fn().mockImplementation((obj: unknown) => {
                return typeof obj === "object" && obj !== null && "$ref" in obj;
            }),
            resolveMaybeReference: vi.fn().mockImplementation(({ schemaOrReference }) => {
                if (
                    typeof schemaOrReference === "object" &&
                    schemaOrReference !== null &&
                    "$ref" in schemaOrReference
                ) {
                    const ref = (schemaOrReference as { $ref: string }).$ref;
                    const name = ref.split("/").pop();
                    if (name != null && name in schemas) {
                        return schemas[name];
                    }
                }
                return schemaOrReference;
            }),
            getExamplesFromSchema: vi.fn().mockReturnValue([])
        } as unknown as AbstractConverterContext<object>;

        it("should include grandparent properties in auto-generated example (no spec example)", () => {
            const conv = new ExampleConverter({
                breadcrumbs: [],
                context: nestedAllOfContext,
                schema: schemas.UserPost as OpenAPIV3_1.SchemaObject,
                example: undefined,
                exampleGenerationStrategy: "request"
            });

            const result = conv.convert();
            const example = result.validExample as Record<string, unknown>;

            expect(example).toHaveProperty("firstName");
            expect(example).toHaveProperty("lastName");
            expect(example).toHaveProperty("email");
            expect(example).toHaveProperty("role");
            expect(example).toHaveProperty("companyId");
            expect(example).toHaveProperty("channelIds");
        });

        it("should backfill missing required fields when spec provides partial example", () => {
            const conv = new ExampleConverter({
                breadcrumbs: [],
                context: nestedAllOfContext,
                schema: schemas.UserPost as OpenAPIV3_1.SchemaObject,
                example: { channelIds: [101, 202] },
                exampleGenerationStrategy: "request"
            });

            const result = conv.convert();
            const example = result.validExample as Record<string, unknown>;

            // Spec-provided value preserved
            expect(example.channelIds).toEqual([101, 202]);

            // Required fields from grandparent (UserStrict) backfilled
            expect(example).toHaveProperty("firstName");
            expect(example).toHaveProperty("lastName");
            expect(example).toHaveProperty("email");

            // Required fields from parent (UserBase) backfilled
            expect(example).toHaveProperty("role");
            expect(example).toHaveProperty("companyId");
        });

        it("should preserve inherited array types when an allOf branch overrides items", () => {
            const overrideSchemas: Record<string, OpenAPIV3_1.SchemaObject> = {
                SearchResponse: {
                    type: "object",
                    required: ["results"],
                    properties: {
                        results: {
                            type: "array",
                            items: { type: "string" }
                        }
                    }
                }
            };
            const context = {
                ...mockContext,
                isReferenceObject: vi.fn().mockImplementation((obj: unknown) => {
                    return typeof obj === "object" && obj !== null && "$ref" in obj;
                }),
                resolveMaybeReference: vi.fn().mockImplementation(({ schemaOrReference }) => {
                    if (
                        typeof schemaOrReference === "object" &&
                        schemaOrReference !== null &&
                        "$ref" in schemaOrReference
                    ) {
                        const name = (schemaOrReference as { $ref: string }).$ref.split("/").pop();
                        return name == null ? undefined : overrideSchemas[name];
                    }
                    return schemaOrReference;
                }),
                getExamplesFromSchema: vi.fn().mockReturnValue([])
            } as unknown as AbstractConverterContext<object>;
            const schema: OpenAPIV3_1.SchemaObject = {
                allOf: [
                    { $ref: "#/components/schemas/SearchResponse" },
                    {
                        type: "object",
                        properties: {
                            results: {
                                items: { type: "integer" }
                            }
                        }
                    }
                ]
            };

            const result = new ExampleConverter({
                breadcrumbs: [],
                context,
                schema,
                example: undefined,
                exampleGenerationStrategy: "response"
            }).convert();
            const example = result.validExample as Record<string, unknown>;

            expect(example.results).toEqual([1]);
        });

        it("should generate examples for deep allOf chains", () => {
            const chainSchemas: Record<string, OpenAPIV3_1.SchemaObject> = {};
            let rootSchema: OpenAPIV3_1.SchemaObject = {
                type: "object",
                required: ["level0"],
                properties: {
                    level0: { type: "string" }
                }
            };
            chainSchemas.Level0 = rootSchema;
            const expectedKeys = ["level0"];

            for (let level = 1; level <= 10; level++) {
                const property = `level${level}`;
                rootSchema = {
                    allOf: [
                        { $ref: `#/components/schemas/Level${level - 1}` },
                        {
                            type: "object",
                            required: [property],
                            properties: {
                                [property]: { type: "string" }
                            }
                        }
                    ]
                };
                chainSchemas[`Level${level}`] = rootSchema;
                expectedKeys.push(property);
            }

            const context = {
                ...mockContext,
                isReferenceObject: vi.fn().mockImplementation((obj: unknown) => {
                    return typeof obj === "object" && obj !== null && "$ref" in obj;
                }),
                resolveMaybeReference: vi.fn().mockImplementation(({ schemaOrReference }) => {
                    if (
                        typeof schemaOrReference === "object" &&
                        schemaOrReference !== null &&
                        "$ref" in schemaOrReference
                    ) {
                        const name = (schemaOrReference as { $ref: string }).$ref.split("/").pop();
                        return name == null ? undefined : chainSchemas[name];
                    }
                    return schemaOrReference;
                }),
                getExamplesFromSchema: vi.fn().mockReturnValue([])
            } as unknown as AbstractConverterContext<object>;

            const result = new ExampleConverter({
                breadcrumbs: [],
                context,
                schema: rootSchema,
                example: undefined,
                exampleGenerationStrategy: "response"
            }).convert();

            expect(Object.keys(result.validExample as Record<string, unknown>).sort()).toEqual(expectedKeys.sort());
        });

        it("should avoid exponential traversal of shared allOf ancestors when generating examples", () => {
            const baseSchema: OpenAPIV3_1.SchemaObject = {
                type: "object",
                required: ["base"],
                properties: {
                    base: { type: "string" }
                }
            };
            const diamondSchemas: Record<string, OpenAPIV3_1.SchemaObject> = {
                Base: baseSchema
            };
            let previousName = "Base";
            let rootSchema = baseSchema;
            const expectedKeys = ["base"];

            for (let level = 1; level <= 5; level++) {
                const leftName = `Left${level}`;
                const rightName = `Right${level}`;
                const combinedName = `Combined${level}`;
                const leftProperty = `left${level}`;
                const rightProperty = `right${level}`;
                diamondSchemas[leftName] = {
                    allOf: [
                        { $ref: `#/components/schemas/${previousName}` },
                        {
                            type: "object",
                            required: [leftProperty],
                            properties: {
                                [leftProperty]: { type: "string" }
                            }
                        }
                    ]
                };
                diamondSchemas[rightName] = {
                    allOf: [
                        { $ref: `#/components/schemas/${previousName}` },
                        {
                            type: "object",
                            required: [rightProperty],
                            properties: {
                                [rightProperty]: { type: "string" }
                            }
                        }
                    ]
                };
                rootSchema = {
                    allOf: [{ $ref: `#/components/schemas/${leftName}` }, { $ref: `#/components/schemas/${rightName}` }]
                };
                diamondSchemas[combinedName] = rootSchema;
                previousName = combinedName;
                expectedKeys.push(leftProperty, rightProperty);
            }

            const resolveMaybeReference = vi.fn().mockImplementation(({ schemaOrReference }) => {
                if (
                    typeof schemaOrReference === "object" &&
                    schemaOrReference !== null &&
                    "$ref" in schemaOrReference
                ) {
                    const name = (schemaOrReference as { $ref: string }).$ref.split("/").pop();
                    return name == null ? undefined : diamondSchemas[name];
                }
                return schemaOrReference;
            });
            const context = {
                ...mockContext,
                isReferenceObject: vi.fn().mockImplementation((obj: unknown) => {
                    return typeof obj === "object" && obj !== null && "$ref" in obj;
                }),
                resolveMaybeReference,
                getExamplesFromSchema: vi.fn().mockReturnValue([])
            } as unknown as AbstractConverterContext<object>;

            const result = new ExampleConverter({
                breadcrumbs: [],
                context,
                schema: rootSchema,
                example: undefined,
                exampleGenerationStrategy: "response"
            }).convert();

            expect(Object.keys(result.validExample as Record<string, unknown>).sort()).toEqual(expectedKeys.sort());
            expect(resolveMaybeReference.mock.calls.length).toBeLessThan(200);
        });

        it("should preserve allOf validation breadcrumbs for provided examples", () => {
            const schema: OpenAPIV3_1.SchemaObject = {
                allOf: [
                    {
                        type: "object",
                        required: ["profile"],
                        properties: {
                            profile: {
                                type: "object",
                                required: ["name"],
                                properties: {
                                    name: { type: "string" }
                                }
                            }
                        }
                    }
                ]
            };
            const context = {
                ...mockContext,
                resolveMaybeReference: vi.fn().mockImplementation(({ schemaOrReference }) => schemaOrReference),
                getExamplesFromSchema: vi.fn().mockReturnValue([])
            } as unknown as AbstractConverterContext<object>;

            const result = new ExampleConverter({
                breadcrumbs: [],
                context,
                schema,
                example: { profile: "invalid" },
                exampleGenerationStrategy: "request"
            }).convert();

            expect(result.isValid).toBe(false);
            expect(result.errors.some((error) => error.path?.includes("allOf[0]") === true)).toBe(true);
        });

        it("should safely generate examples for cyclic allOf schemas", () => {
            const cyclicSchema: OpenAPIV3_1.SchemaObject = {
                type: "object",
                required: ["id"],
                properties: {
                    id: { type: "string" }
                },
                allOf: [{ $ref: "#/components/schemas/Cyclic" }]
            };
            const context = {
                ...mockContext,
                isReferenceObject: vi.fn().mockImplementation((obj: unknown) => {
                    return typeof obj === "object" && obj !== null && "$ref" in obj;
                }),
                resolveMaybeReference: vi.fn().mockImplementation(({ schemaOrReference }) => {
                    if (
                        typeof schemaOrReference === "object" &&
                        schemaOrReference !== null &&
                        "$ref" in schemaOrReference
                    ) {
                        return cyclicSchema;
                    }
                    return schemaOrReference;
                }),
                getExamplesFromSchema: vi.fn().mockReturnValue([])
            } as unknown as AbstractConverterContext<object>;

            const result = new ExampleConverter({
                breadcrumbs: [],
                context,
                schema: cyclicSchema,
                example: undefined,
                exampleGenerationStrategy: "response"
            }).convert();

            expect(result.validExample).toHaveProperty("id");
        });
    });
});
