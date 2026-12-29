import { resolveProfiles, resolveRedirects } from "@fern-api/configuration-loader";
import { type AbsoluteFilePath, dirname } from "@fern-api/fs-utils";
import type { DocsWorkspace } from "@fern-api/workspace-loader";
import type { DocsConfig } from "../config/DocsConfig.js";
import { toLegacyDocsConfiguration } from "./toLegacyDocsConfiguration.js";

export class LegacyDocsWorkspaceAdapter {
    public async adapt({
        docsConfig,
        absoluteFilePath
    }: {
        docsConfig: DocsConfig;
        absoluteFilePath: AbsoluteFilePath;
    }): Promise<DocsWorkspace> {
        // absoluteFilePath is the path to the docs.yml file.
        // DocsWorkspace.absoluteFilePath must be the containing directory (the "fern folder").
        const docsFilePath = docsConfig.absoluteFilePath ?? absoluteFilePath;
        const config = toLegacyDocsConfiguration({ docsConfig, absoluteFilePath: docsFilePath });
        return {
            type: "docs",
            workspaceName: undefined,
            absoluteFilePath: dirname(docsFilePath),
            absoluteFilepathToDocsConfig: docsFilePath,
            config: {
                ...config,
                profiles: await resolveProfiles({
                    profiles: config.profiles,
                    absoluteFilepathToDocsConfig: docsFilePath
                }),
                redirects: await resolveRedirects({
                    redirects: config.redirects,
                    absoluteFilepathToDocsConfig: docsFilePath
                })
            }
        };
    }
}
