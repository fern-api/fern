import { mergeWithOverrides as coreMergeWithOverrides } from "@fern-api/core-utils";
import { AbsoluteFilePath } from "@fern-api/fs-utils";
import { CliError, TaskContext } from "@fern-api/task-context";
import { readFile } from "fs/promises";
import yaml from "js-yaml";

import { dropUnmatchedOverrideOperations } from "./dropUnmatchedOverrideOperations.js";

export async function mergeWithOverrides<T extends object>({
    absoluteFilePathToOverrides,
    data,
    context,
    allowNullKeys,
    dropUnmatchedOperations
}: {
    absoluteFilePathToOverrides: AbsoluteFilePath;
    data: T;
    context: TaskContext;
    allowNullKeys?: string[];
    /** OpenAPI only: ignore override operations the spec does not define (see dropUnmatchedOverrideOperations). */
    dropUnmatchedOperations?: boolean;
}): Promise<T> {
    let parsedOverrides = null;
    try {
        const contents = (await readFile(absoluteFilePathToOverrides, "utf8")).toString();
        try {
            parsedOverrides = JSON.parse(contents);
        } catch (err) {
            parsedOverrides = yaml.load(contents, { json: true });
        }
    } catch (err) {
        return context.failAndThrow(`Failed to read overrides from file ${absoluteFilePathToOverrides}`, undefined, {
            code: CliError.Code.ParseError
        });
    }
    if (dropUnmatchedOperations) {
        dropUnmatchedOverrideOperations({
            data,
            overrides: parsedOverrides,
            overridesFilePath: absoluteFilePathToOverrides,
            logger: context.logger
        });
    }
    return coreMergeWithOverrides({ data, overrides: parsedOverrides, allowNullKeys });
}
