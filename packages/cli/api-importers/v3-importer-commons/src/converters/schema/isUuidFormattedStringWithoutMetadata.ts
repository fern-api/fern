import { OpenAPIV3_1 } from "openapi-types";

export function isUuidFormattedStringWithoutMetadata(schema: OpenAPIV3_1.SchemaObject): boolean {
    return (
        schema.format === "uuid" &&
        typeof schema.default !== "string" &&
        schema.pattern == null &&
        schema.minLength == null &&
        schema.maxLength == null
    );
}
