import { isRecord } from "@fern-api/core-utils";
import { Deprecation, DeprecationSuccessor } from "@fern-api/ir-sdk";

import { AbstractExtension } from "../AbstractExtension.js";

export declare namespace FernDeprecationExtension {
    export interface Args extends AbstractExtension.Args {
        node: unknown;
    }
}

/**
 * Reads `x-fern-deprecation` on an operation:
 *
 * ```yaml
 * x-fern-deprecation:
 *   announced: "2026-10-29"
 *   sunset: "2027-01-15T00:00:00Z"
 *   successor:
 *     method: GET
 *     path: /v3.2/revenue
 *     docsUrl: https://docs.example.com/api-reference/revenue/list
 * ```
 */
export class FernDeprecationExtension extends AbstractExtension<Deprecation> {
    private readonly node: unknown;
    public readonly key = "x-fern-deprecation";

    constructor({ breadcrumbs, node, context }: FernDeprecationExtension.Args) {
        super({ breadcrumbs, context });
        this.node = node;
    }

    public convert(): Deprecation | undefined {
        const extensionValue = this.getExtensionValue(this.node);
        if (!isRecord(extensionValue)) {
            return undefined;
        }
        const announced = asDateString(extensionValue.announced);
        const sunset = asDateString(extensionValue.sunset);
        const successor = convertSuccessor(extensionValue.successor);
        if (announced == null && sunset == null && successor == null) {
            return undefined;
        }
        return { announced, sunset, successor };
    }
}

function convertSuccessor(value: unknown): DeprecationSuccessor | undefined {
    if (!isRecord(value)) {
        return undefined;
    }
    const method = asString(value.method)?.toUpperCase();
    const path = asString(value.path);
    const url = asString(value.docsUrl) ?? asString(value.url);
    if (method == null && path == null && url == null) {
        return undefined;
    }
    return { method, path, url };
}

function asString(value: unknown): string | undefined {
    return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

// Unquoted YAML dates (e.g. `announced: 2026-10-29`) are parsed into Date objects.
function asDateString(value: unknown): string | undefined {
    if (value instanceof Date && !Number.isNaN(value.getTime())) {
        const iso = value.toISOString();
        return iso.endsWith("T00:00:00.000Z") ? iso.slice(0, 10) : iso.replace(".000Z", "Z");
    }
    return asString(value);
}
