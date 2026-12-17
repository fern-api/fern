import { isDeepStrictEqual } from "node:util";
import { errorMessageOrString, isRecord } from "@fern-api/core-utils";
import { CliError } from "@fern-api/task-context";
import { validateSdkConfigV1 } from "@postman/sdk-config/sdk-config/v1";
import YAML, { isSeq } from "yaml";
import type { MappingResult } from "./mapFernGroupToSdkConfig.js";

export function mergeSdkConfig({
    existingContents,
    legacyPlaceholderSdkName,
    mapped,
    outputPath,
    onNotice
}: {
    existingContents: string | undefined;
    legacyPlaceholderSdkName?: string;
    mapped: MappingResult;
    outputPath: string;
    onNotice?: (message: string) => void;
}): string {
    if (existingContents == null) {
        return ensureTrailingNewline(YAML.stringify(mapped.sdkConfig, { lineWidth: 0 }));
    }

    const document = YAML.parseDocument(existingContents);
    if (document.errors.length > 0) {
        throw configError(
            `Could not parse existing SDK Config at ${outputPath}: ${document.errors.map((error) => error.message).join("; ")}`
        );
    }

    let existing: ReturnType<typeof validateSdkConfigV1>;
    try {
        existing = validateSdkConfigV1(document.toJS());
    } catch (error) {
        throw configError(`Existing SDK Config at ${outputPath} is invalid: ${errorMessageOrString(error)}`);
    }

    const upgradedHeaders = upgradePreviousHeaderProjections(existing.api?.headers, mapped);
    if (upgradedHeaders != null) {
        document.setIn(["api", "headers"], document.createNode(upgradedHeaders));
        try {
            existing = validateSdkConfigV1(document.toJS());
        } catch (error) {
            throw configError(`Existing SDK Config at ${outputPath} is invalid: ${errorMessageOrString(error)}`);
        }
        onNotice?.(
            `Updated api.headers in ${outputPath}: an earlier CLI version wrote the SDK alias as the header name and dropped its client-default. api.headers is shared by every target in the file.`
        );
    }
    const migratedWebhookSignature = mapped.sdkConfig.api?.webhookSignature;
    if (existing.api?.webhookSignature == null && migratedWebhookSignature != null) {
        // An earlier CLI version dropped `webhook-signature`. Restoring it fills a gap rather than overriding a
        // value; a different scheme already in the file is still reported by the conflict check below.
        document.setIn(["api", "webhookSignature"], document.createNode(migratedWebhookSignature));
        try {
            existing = validateSdkConfigV1(document.toJS());
        } catch (error) {
            throw configError(`Existing SDK Config at ${outputPath} is invalid: ${errorMessageOrString(error)}`);
        }
        onNotice?.(
            `Added api.webhookSignature to ${outputPath}: an earlier CLI version dropped the legacy webhook-signature setting. api.webhookSignature is shared by every target in the file.`
        );
    }
    const existingRoot = withoutTargets(existing);
    const migratedRoot = withoutTargets(
        existing.sdkName === legacyPlaceholderSdkName
            ? { ...mapped.sdkConfig, sdkName: existing.sdkName }
            : mapped.sdkConfig
    );
    const rootConflicts = findRootConflicts(existingRoot, migratedRoot);
    if (rootConflicts.length > 0) {
        throw configError(
            `Cannot merge into ${outputPath}: the following shared settings differ from the selected legacy generators: ${rootConflicts.join(", ")}.`
        );
    }
    const migratedTargets = scopeMissingRootSettings(existingRoot, migratedRoot, mapped.sdkConfig.targets);

    const duplicatedExistingLanguages = duplicateValues(existing.targets.map((target) => target.language));
    if (duplicatedExistingLanguages.length > 0) {
        throw configError(
            `Cannot merge into ${outputPath}: it already contains multiple targets for ${duplicatedExistingLanguages.join(", ")}. Each language can have only one target per SDK Config file.`
        );
    }
    const existingLanguages = new Set(existing.targets.map((target) => target.language));
    const duplicateLanguages = mapped.sdkConfig.targets
        .map((target) => target.language)
        .filter((language) => existingLanguages.has(language));
    if (duplicateLanguages.length > 0) {
        throw configError(
            `Cannot migrate ${[...new Set(duplicateLanguages)].join(", ")} into ${outputPath}: each language can have only one target per SDK Config file. The selected target is already migrated or owned by another target.`
        );
    }

    const targets = document.get("targets", true);
    if (!isSeq(targets)) {
        throw configError(`Existing SDK Config at ${outputPath} must contain a targets list.`);
    }
    for (const target of migratedTargets) {
        targets.add(target);
    }
    try {
        validateSdkConfigV1(document.toJS());
    } catch (error) {
        throw configError(`Merged SDK Config at ${outputPath} is invalid: ${errorMessageOrString(error)}`);
    }
    return ensureTrailingNewline(document.toString({ lineWidth: 0 }));
}

type ApiHeaders = NonNullable<ReturnType<typeof validateSdkConfigV1>["api"]>["headers"];

/**
 * Earlier CLI versions wrote a Fern header's SDK alias as its name and dropped `client-default`.
 * Returns the migrated headers when the existing ones are exactly that projection of the same legacy headers,
 * so staged migrations can keep appending languages. Anything else is left for the conflict check.
 */
function upgradePreviousHeaderProjections(existing: ApiHeaders, mapped: MappingResult): ApiHeaders {
    const migrated = mapped.sdkConfig.api?.headers;
    const previousNames = mapped.previousHeaderNames;
    if (existing == null || migrated == null || previousNames == null || existing.length !== migrated.length) {
        return undefined;
    }
    let upgraded = false;
    for (const [index, header] of migrated.entries()) {
        const current = existing[index];
        if (isDeepStrictEqual(current, header)) {
            continue;
        }
        const previousName = previousNames[header.name];
        if (current == null || previousName == null || current.name !== previousName) {
            return undefined;
        }
        const { name: _name, ...currentRest } = current;
        const { name: _migratedName, value: _value, ...migratedRest } = header;
        if (current.value !== undefined || !isDeepStrictEqual(currentRest, migratedRest)) {
            return undefined;
        }
        upgraded = true;
    }
    return upgraded ? migrated : undefined;
}

function duplicateValues(values: string[]): string[] {
    const seen = new Set<string>();
    const duplicates = new Set<string>();
    for (const value of values) {
        if (seen.has(value)) {
            duplicates.add(value);
        }
        seen.add(value);
    }
    return [...duplicates];
}

function withoutTargets(config: ReturnType<typeof validateSdkConfigV1>): unknown {
    const { targets: _targets, ...root } = config;
    return root;
}

const STRICT_ROOT_KEYS = new Set(["api", "apiVersion", "replay", "schemaVersion", "sdkName", "sdkVersion", "source"]);
const TARGET_SCOPED_ROOT_KEYS = ["client", "docs", "generation", "output", "package"] as const;

function findRootConflicts(existing: unknown, migrated: unknown): string[] {
    if (!isRecord(existing) || !isRecord(migrated)) {
        return isDeepStrictEqual(existing, migrated) ? [] : ["SDK Config root"];
    }
    const conflicts: string[] = [];
    for (const key of new Set([...Object.keys(existing), ...Object.keys(migrated)])) {
        collectConflicts(existing[key], migrated[key], [key], STRICT_ROOT_KEYS.has(key), conflicts);
    }
    return conflicts;
}

function collectConflicts(
    existing: unknown,
    migrated: unknown,
    path: string[],
    missingIsConflict: boolean,
    conflicts: string[]
): void {
    if (isDeepStrictEqual(existing, migrated)) {
        return;
    }
    if (existing === undefined || migrated === undefined) {
        if (missingIsConflict) {
            conflicts.push(path.join("."));
        }
        return;
    }
    if (isRecord(existing) && isRecord(migrated)) {
        for (const key of new Set([...Object.keys(existing), ...Object.keys(migrated)])) {
            collectConflicts(existing[key], migrated[key], [...path, key], missingIsConflict, conflicts);
        }
        return;
    }
    conflicts.push(path.join("."));
}

function scopeMissingRootSettings<Target extends Record<string, unknown>>(
    existing: unknown,
    migrated: unknown,
    targets: Target[]
): Target[] {
    if (!isRecord(existing) || !isRecord(migrated)) {
        return targets;
    }
    return targets.map((target) => {
        const scopedTarget: Record<string, unknown> = { ...target };
        for (const key of TARGET_SCOPED_ROOT_KEYS) {
            const migratedValue = migrated[key];
            if (!hasMissingValue(existing[key], migratedValue)) {
                continue;
            }
            const effectiveRootValue = mergeValues(existing[key], migratedValue);
            scopedTarget[key] = mergeValues(effectiveRootValue, scopedTarget[key]);
        }
        return scopedTarget as Target;
    });
}

function hasMissingValue(existing: unknown, migrated: unknown): boolean {
    if (migrated === undefined) {
        return false;
    }
    if (existing === undefined) {
        return true;
    }
    if (!isRecord(existing) || !isRecord(migrated)) {
        return false;
    }
    return Object.entries(migrated).some(([key, value]) => hasMissingValue(existing[key], value));
}

function mergeValues(base: unknown, override: unknown): unknown {
    if (!isRecord(base) || !isRecord(override)) {
        return override ?? base;
    }
    const merged: Record<string, unknown> = { ...base };
    for (const [key, value] of Object.entries(override)) {
        merged[key] = mergeValues(base[key], value);
    }
    return merged;
}

function ensureTrailingNewline(value: string): string {
    return value.endsWith("\n") ? value : `${value}\n`;
}

function configError(message: string): CliError {
    return new CliError({ message, code: CliError.Code.ConfigError });
}
