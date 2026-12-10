import { Logger } from "@fern-api/logger";
import { isPlainObject } from "lodash-es";

const HTTP_METHODS = ["get", "put", "post", "delete", "options", "head", "patch", "trace"];

/**
 * An override that targets an operation the spec does not have is merged in as a brand new, empty
 * operation, and Fern creates an endpoint from the override alone (no response, a name derived
 * from the path). With only configuration on it (say `x-fern-pagination`) that surfaces as a
 * confusing error, so such an operation is dropped with a warning that names the override file.
 *
 * Two kinds stay. One that declares `responses` is a full operation the author meant to add. One
 * that names itself with `x-fern-sdk-method-name` or `x-fern-sdk-group-name` is an override-only
 * method that existing SDKs rely on, so it is still generated and only warned about.
 */
export function dropUnmatchedOverrideOperations({
    data,
    overrides,
    overridesFilePath,
    logger
}: {
    data: object;
    overrides: unknown;
    overridesFilePath: string;
    logger: Logger;
}): void {
    const overridePaths = pathsOf(overrides);
    if (overridePaths == null) {
        return;
    }
    const basePaths = pathsOf(data) ?? {};
    for (const [path, overrideItem] of Object.entries(overridePaths)) {
        for (const method of HTTP_METHODS) {
            const operation = unmatchedOperation(overrideItem, method, basePaths[path]);
            if (operation == null) {
                continue;
            }
            const where = `${method.toUpperCase()} ${path} in ${overridesFilePath}`;
            const hint = "If the path or one of its path parameters was renamed, update the override to match.";
            if (namesItself(operation)) {
                logger.warn(
                    `The override for ${where} names an operation the OpenAPI spec does not define; it is generated from the override alone. ${hint}`
                );
            } else {
                delete (overrideItem as Record<string, unknown>)[method];
                logger.warn(`Ignoring the override for ${where}: the OpenAPI spec has no such operation. ${hint}`);
            }
        }
    }
}

function namesItself(operation: Record<string, unknown>): boolean {
    return operation["x-fern-sdk-method-name"] != null || operation["x-fern-sdk-group-name"] != null;
}

function unmatchedOperation(
    overrideItem: unknown,
    method: string,
    baseItem: unknown
): Record<string, unknown> | undefined {
    if (!isPlainObject(overrideItem)) {
        return undefined;
    }
    const operation = (overrideItem as Record<string, unknown>)[method];
    if (!isPlainObject(operation) || (operation as Record<string, unknown>).responses != null) {
        return undefined;
    }
    if (!isPlainObject(baseItem)) {
        return operation as Record<string, unknown>;
    }
    const baseOperations = baseItem as Record<string, unknown>;
    // A path item that is still a `$ref` cannot be inspected, so it gets the benefit of the doubt.
    const matched = "$ref" in baseOperations || isPlainObject(baseOperations[method]);
    return matched ? undefined : (operation as Record<string, unknown>);
}

function pathsOf(value: unknown): Record<string, unknown> | undefined {
    if (!isPlainObject(value)) {
        return undefined;
    }
    const paths = (value as Record<string, unknown>).paths;
    return isPlainObject(paths) ? (paths as Record<string, unknown>) : undefined;
}
