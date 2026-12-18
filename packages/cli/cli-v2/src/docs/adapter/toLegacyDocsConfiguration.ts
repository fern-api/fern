import { docsYml } from "@fern-api/configuration-loader";
import { extractErrorMessage } from "@fern-api/core-utils";
import type { AbsoluteFilePath } from "@fern-api/fs-utils";
import { CliError } from "@fern-api/task-context";
import type { DocsConfig } from "../config/DocsConfig.js";

/**
 * Converts the docs configuration from the keys written in docs.yml (e.g. `display-name`) to the
 * camelCase shape (e.g. `displayName`) that the legacy docs pipeline reads.
 */
export function toLegacyDocsConfiguration({
    docsConfig,
    absoluteFilePath
}: {
    docsConfig: DocsConfig;
    absoluteFilePath: AbsoluteFilePath;
}): docsYml.RawSchemas.DocsConfiguration {
    try {
        return docsYml.RawSchemas.Serializer.DocsConfiguration.parseOrThrow(docsConfig.raw);
    } catch (error) {
        throw new CliError({
            message: `Failed to parse docs configuration in ${absoluteFilePath}: ${extractErrorMessage(error)}`,
            code: CliError.Code.ParseError
        });
    }
}
