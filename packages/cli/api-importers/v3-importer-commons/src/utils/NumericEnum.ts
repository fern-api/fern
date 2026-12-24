import { OpenAPIV3_1 } from "openapi-types";

const NUMERIC_TYPES = new Set(["integer", "number"]);

/**
 * Whether the schema is an `integer`/`number` enum (e.g. `{ type: integer, enum: [0, 1, 2] }`).
 * IR enums are string-valued on the wire, so these are imported as the numeric primitive
 * instead, with the allowed values listed in the docs (see `getNumericEnumDocs`).
 */
export function isNumericEnumSchema(schema: OpenAPIV3_1.SchemaObject | OpenAPIV3_1.ReferenceObject): boolean {
    if ("$ref" in schema || !Array.isArray(schema.enum) || schema.enum.length === 0) {
        return false;
    }
    const types: unknown[] = Array.isArray(schema.type) ? schema.type : [schema.type];
    const nonNullTypes = types.filter((type) => type !== "null");
    if (nonNullTypes.length !== 1 || !NUMERIC_TYPES.has(nonNullTypes[0] as string)) {
        return false;
    }
    const values = schema.enum.filter((value) => value !== null);
    return values.length > 0 && values.every((value) => typeof value === "number");
}

export function getNumericEnumDocs(
    schema: OpenAPIV3_1.SchemaObject | OpenAPIV3_1.ReferenceObject,
    docs: string | undefined
): string | undefined {
    if (!isNumericEnumSchema(schema) || "$ref" in schema) {
        return docs;
    }
    const allowedValues = `Allowed values: ${(schema.enum ?? [])
        .filter((value) => value !== null)
        .map((value) => `\`${value}\``)
        .join(", ")}`;
    return docs != null && docs.length > 0 ? `${docs}\n\n${allowedValues}` : allowedValues;
}
