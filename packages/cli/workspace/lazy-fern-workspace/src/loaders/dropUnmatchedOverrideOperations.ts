import { Logger } from "@fern-api/logger";
import { isPlainObject } from "lodash-es";

const HTTP_METHODS = ["get", "put", "post", "delete", "options", "head", "patch", "trace"];

/**
 * An override that names an operation the spec does not have would be merged in as a brand new,
 * empty operation: Fern then invents an endpoint from the override alone (no response, a name
 * derived from the path). That surfaces as a confusing error when the override sets
 * `x-fern-pagination`, and as a phantom SDK method when it sets anything else.
 *
 * An operation without `responses` cannot be a deliberate addition, so it is dropped with a
 * warning that names the override file. One that declares `responses` is a full operation the
 * author meant to add and is kept.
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
            if (isUnmatchedOperation(overrideItem, method, basePaths[path])) {
                delete (overrideItem as Record<string, unknown>)[method];
                logger.warn(
                    `Ignoring the override for ${method.toUpperCase()} ${path} in ${overridesFilePath}: the OpenAPI spec has no such operation. ` +
                        "If the path or one of its path parameters was renamed, update the override to match."
                );
            }
        }
    }
}

function isUnmatchedOperation(overrideItem: unknown, method: string, baseItem: unknown): boolean {
    if (!isPlainObject(overrideItem)) {
        return false;
    }
    const operation = (overrideItem as Record<string, unknown>)[method];
    if (!isPlainObject(operation) || (operation as Record<string, unknown>).responses != null) {
        return false;
    }
    if (!isPlainObject(baseItem)) {
        return true;
    }
    const baseOperations = baseItem as Record<string, unknown>;
    // A path item that is still a `$ref` cannot be inspected, so it gets the benefit of the doubt.
    return !("$ref" in baseOperations) && !isPlainObject(baseOperations[method]);
}

function pathsOf(value: unknown): Record<string, unknown> | undefined {
    if (!isPlainObject(value)) {
        return undefined;
    }
    const paths = (value as Record<string, unknown>).paths;
    return isPlainObject(paths) ? (paths as Record<string, unknown>) : undefined;
}
