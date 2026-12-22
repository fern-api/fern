import { DocsConfigurationWithResolvedRedirects, docsYml } from "@fern-api/configuration-loader";
import { noop, visitObjectAsync } from "@fern-api/core-utils";
import { NodePath } from "@fern-api/fern-definition-schema";
import { AbsoluteFilePath, dirname, doesPathExist, resolve } from "@fern-api/fs-utils";
import { TaskContext } from "@fern-api/task-context";
import { AbstractAPIWorkspace } from "@fern-api/workspace-loader";
import { readFile } from "fs/promises";
import yaml from "js-yaml";
import { MarkdownFileReader } from "../utils/markdownFileReader.js";
import { DocsConfigFileAstVisitor } from "./DocsConfigFileAstVisitor.js";
import { validateProductConfigFileSchema } from "./validateProductConfig.js";
import { validateVersionConfigFileSchema } from "./validateVersionConfig.js";
import { visitFilepath } from "./visitFilepath.js";
import { visitNavigationAst } from "./visitNavigationAst.js";

export declare namespace visitDocsConfigFileYamlAst {
    interface Args {
        contents: DocsConfigurationWithResolvedRedirects;
        visitor: Partial<DocsConfigFileAstVisitor>;
        absoluteFilepathToConfiguration: AbsoluteFilePath;
        absolutePathToFernFolder: AbsoluteFilePath;
        context: TaskContext;
        apiWorkspaces: AbstractAPIWorkspace<unknown>[];
    }
}

/**
 * Traverses `docs.yml` and emits the AST node visits that `fern check` rules
 * know how to validate, such as filepaths, markdown pages, version/product
 * files, API sections, and permission-bearing nodes.
 *
 * Many top-level config fields intentionally use `noop` because they do not
 * produce any rule-relevant AST nodes in the docs validator. Those fields are
 * still parsed elsewhere, but there is nothing additional for validation rules
 * to visit here.
 */
export async function visitDocsConfigFileYamlAst({
    contents,
    visitor,
    absoluteFilepathToConfiguration,
    context,
    apiWorkspaces,
    absolutePathToFernFolder
}: visitDocsConfigFileYamlAst.Args): Promise<void> {
    const markdownReader = new MarkdownFileReader();
    await visitor.file?.(
        {
            config: contents
        },
        []
    );

    const visitVersion = async ({
        version,
        product,
        nodePath
    }: {
        version: docsYml.RawSchemas.VersionConfig;
        product?: docsYml.RawSchemas.InternalProduct;
        nodePath: NodePath;
    }): Promise<void> => {
        await visitor.version?.({ version }, nodePath);
        if (version.path == null) {
            // Git-ref-backed versions have their content validated at build time
            // against the materialized ref, not the current working tree.
            return;
        }
        const versionPath = version.path;
        await visitFilepath({
            absoluteFilepathToConfiguration,
            rawUnresolvedFilepath: versionPath,
            visitor,
            nodePath,
            willBeUploaded: false
        });
        const absoluteFilepath = resolve(dirname(absoluteFilepathToConfiguration), versionPath);
        if (!(await doesPathExist(absoluteFilepath))) {
            return;
        }
        const content = yaml.load((await readFile(absoluteFilepath)).toString());
        await visitor.versionFile?.(
            {
                path: versionPath,
                content,
                version,
                product
            },
            [versionPath]
        );
        const parsedVersionFile = await validateVersionConfigFileSchema({ value: content });
        if (parsedVersionFile.type === "success") {
            await visitNavigationAst({
                absolutePathToFernFolder,
                navigation: parsedVersionFile.contents.navigation,
                visitor,
                nodePath: ["navigation"],
                absoluteFilepathToConfiguration: absoluteFilepath,
                apiWorkspaces,
                context,
                markdownReader
            });
        }
    };

    await visitObjectAsync(contents, {
        instances: noop,
        analytics: noop,
        aiChat: noop,
        aiSearch: noop,
        aiExamples: async (aiExamples) => {
            // Handle nested structure (new format)
            if (aiExamples != null && typeof aiExamples === "object") {
                await visitObjectAsync(aiExamples, {
                    enabled: noop,
                    style: noop
                });
            }
            // If it's a boolean, it's the old format which is handled by noop
        },
        pageActions: noop,
        announcement: noop,
        backgroundImage: async (background) => {
            if (background == null) {
                return;
            } else if (typeof background === "string") {
                await visitFilepath({
                    absoluteFilepathToConfiguration,
                    rawUnresolvedFilepath: background,
                    visitor,
                    nodePath: ["background-image"]
                });
            } else {
                if (background.dark != null) {
                    await visitFilepath({
                        absoluteFilepathToConfiguration,
                        rawUnresolvedFilepath: background.dark,
                        visitor,
                        nodePath: ["background-image", "dark"]
                    });
                }
                if (background.light != null) {
                    await visitFilepath({
                        absoluteFilepathToConfiguration,
                        rawUnresolvedFilepath: background.light,
                        visitor,
                        nodePath: ["background-image", "light"]
                    });
                }
            }
        },
        colors: noop,
        css: async (css) => {
            if (css == null) {
                return;
            } else if (Array.isArray(css)) {
                // multiple CSS files
                await Promise.all(
                    css.map((stylesheet, idx) =>
                        visitFilepath({
                            absoluteFilepathToConfiguration,
                            rawUnresolvedFilepath: stylesheet,
                            visitor,
                            nodePath: ["css", `${idx}`],
                            willBeUploaded: false
                        })
                    )
                );
            } else {
                await visitFilepath({
                    absoluteFilepathToConfiguration,
                    rawUnresolvedFilepath: css,
                    visitor,
                    nodePath: ["css"],
                    willBeUploaded: false
                });
            }
        },
        defaultLanguage: noop,
        experimental: noop,
        favicon: async (favicon) => {
            if (favicon == null) {
                return;
            }

            await visitFilepath({
                absoluteFilepathToConfiguration,
                rawUnresolvedFilepath: favicon,
                visitor,
                nodePath: ["favicon"]
            });
        },
        footer: async (footer) => {
            if (footer == null) {
                return;
            }
            await visitFilepath({
                absoluteFilepathToConfiguration,
                rawUnresolvedFilepath: footer,
                visitor,
                nodePath: ["footer"],
                willBeUploaded: false
            });
        },
        footerLinks: noop,
        header: async (header) => {
            if (header == null) {
                return;
            }
            await visitFilepath({
                absoluteFilepathToConfiguration,
                rawUnresolvedFilepath: header,
                visitor,
                nodePath: ["header"],
                willBeUploaded: false
            });
        },
        integrations: async (integrations) => {
            if (integrations?.context7 == null) {
                return;
            }

            await visitFilepath({
                absoluteFilepathToConfiguration,
                rawUnresolvedFilepath: integrations.context7,
                visitor,
                nodePath: ["integrations", "context7"],
                willBeUploaded: true
            });
        },
        js: async (js) => {
            if (js == null) {
                return;
            } else if (Array.isArray(js)) {
                // multiple JS configs
                await Promise.all(
                    js.map((script, idx) =>
                        visitScript({
                            absoluteFilepathToConfiguration,
                            visitor,
                            script,
                            nodePath: ["js", `${idx}`]
                        })
                    )
                );
            } else {
                // single JS config
                await visitScript({
                    absoluteFilepathToConfiguration,
                    visitor,
                    script: js,
                    nodePath: ["js"]
                });
            }
        },
        landingPage: noop,
        layout: noop,
        agents: async (agents) => {
            if (agents?.llmsTxt != null) {
                await visitFilepath({
                    absoluteFilepathToConfiguration,
                    rawUnresolvedFilepath: agents.llmsTxt,
                    visitor,
                    nodePath: ["agents", "llms-txt"],
                    willBeUploaded: true
                });
            }
            if (agents?.robotsTxt != null) {
                await visitFilepath({
                    absoluteFilepathToConfiguration,
                    rawUnresolvedFilepath: agents.robotsTxt,
                    visitor,
                    nodePath: ["agents", "robots-txt"],
                    willBeUploaded: true
                });
            }
            if (agents?.securityTxt != null) {
                await visitFilepath({
                    absoluteFilepathToConfiguration,
                    rawUnresolvedFilepath: agents.securityTxt,
                    visitor,
                    nodePath: ["agents", "security-txt"],
                    willBeUploaded: true
                });
            }
            if (agents?.llmsFullTxt != null) {
                await visitFilepath({
                    absoluteFilepathToConfiguration,
                    rawUnresolvedFilepath: agents.llmsFullTxt,
                    visitor,
                    nodePath: ["agents", "llms-full-txt"],
                    willBeUploaded: true
                });
            }
        },
        settings: noop,
        logo: async () => {
            if (contents.logo?.dark != null) {
                await visitFilepath({
                    absoluteFilepathToConfiguration,
                    rawUnresolvedFilepath: contents.logo.dark,
                    visitor,
                    nodePath: ["logo", "dark"]
                });
            }
            if (contents.logo?.light != null) {
                await visitFilepath({
                    absoluteFilepathToConfiguration,
                    rawUnresolvedFilepath: contents.logo.light,
                    visitor,
                    nodePath: ["logo", "light"]
                });
            }
        },
        metadata: noop,
        navbarLinks: noop,
        navigation: async (navigation) => {
            if (navigation == null) {
                return;
            }

            const navStart = performance.now();
            context.logger.debug("[docs-ast] Starting main navigation traversal...");
            await visitNavigationAst({
                absolutePathToFernFolder,
                navigation,
                visitor,
                nodePath: ["navigation"],
                absoluteFilepathToConfiguration,
                apiWorkspaces,
                context,
                markdownReader
            });
            context.logger.debug(
                `[docs-ast] Main navigation traversal complete in ${(performance.now() - navStart).toFixed(0)}ms`
            );
        },
        changelog: async (changelog) => {
            if (changelog == null) {
                return;
            }
            await visitNavigationAst({
                absolutePathToFernFolder,
                navigation: [changelog],
                visitor,
                nodePath: ["changelog"],
                absoluteFilepathToConfiguration,
                apiWorkspaces,
                context,
                markdownReader
            });
        },
        products: async (products) => {
            if (products == null) {
                return;
            }

            const productsStart = performance.now();
            context.logger.debug(`[docs-ast] Processing ${products.length} products...`);
            await Promise.all(
                products.map(async (product, idx) => {
                    if ("path" in product) {
                        await visitFilepath({
                            absoluteFilepathToConfiguration,
                            rawUnresolvedFilepath: product.path,
                            visitor,
                            nodePath: ["products", `${idx}`],
                            willBeUploaded: false
                        });
                        const absoluteFilepath = resolve(dirname(absoluteFilepathToConfiguration), product.path);
                        const content = yaml.load((await readFile(absoluteFilepath)).toString());
                        if (await doesPathExist(absoluteFilepath)) {
                            await visitor.productFile?.(
                                {
                                    path: product.path,
                                    content,
                                    product
                                },
                                [product.path]
                            );
                        }
                        if (product.versions != null && product.versions.length > 0) {
                            await Promise.all(
                                product.versions.map((version, versionIdx) =>
                                    visitVersion({
                                        version,
                                        product,
                                        nodePath: ["products", `${idx}`, "versions", `${versionIdx}`]
                                    })
                                )
                            );
                            return;
                        }
                        const parsedProductFile = await validateProductConfigFileSchema({ value: content });
                        if (parsedProductFile.type === "success") {
                            await visitNavigationAst({
                                absolutePathToFernFolder,
                                navigation: parsedProductFile.contents.navigation,
                                visitor,
                                nodePath: ["navigation"],
                                absoluteFilepathToConfiguration: absoluteFilepath,
                                apiWorkspaces,
                                context,
                                markdownReader
                            });
                        }
                    }
                })
            );
            context.logger.debug(
                `[docs-ast] Products processing complete in ${(performance.now() - productsStart).toFixed(0)}ms`
            );
        },
        check: noop,
        redirects: noop,
        remotePaths: noop,
        _absoluteFilepathsToRedirectsFiles: noop,
        _redirectsFileErrors: noop,
        _absoluteFilepathsToProfileVarsFiles: noop,
        _profileVarsFileErrors: noop,
        tabs: noop,
        title: noop,
        typography: async (typography) => {
            if (typography == null) {
                return;
            }
            await visitObjectAsync(typography, {
                bodyFont: async (body) => {
                    if (body == null) {
                        return;
                    }
                    await visitFontConfig({
                        absoluteFilepathToConfiguration,
                        visitor,
                        font: body,
                        nodePath: ["typography", "bodyFont"]
                    });
                },
                codeFont: async (code) => {
                    if (code == null) {
                        return;
                    }
                    await visitFontConfig({
                        absoluteFilepathToConfiguration,
                        visitor,
                        font: code,
                        nodePath: ["typography", "codeFont"]
                    });
                },
                headingsFont: async (headings) => {
                    if (headings == null) {
                        return;
                    }
                    await visitFontConfig({
                        absoluteFilepathToConfiguration,
                        visitor,
                        font: headings,
                        nodePath: ["typography", "headingsFont"]
                    });
                }
            });
        },
        versions: async (versions) => {
            if (versions == null) {
                return;
            }

            const versionsStart = performance.now();
            context.logger.debug(`[docs-ast] Processing ${versions.length} versions...`);
            await Promise.all(
                versions.map((version, idx) => visitVersion({ version, nodePath: ["versions", `${idx}`] }))
            );
            context.logger.debug(
                `[docs-ast] Versions processing complete in ${(performance.now() - versionsStart).toFixed(0)}ms`
            );
        },
        roles: noop,
        profiles: noop,
        profile: noop,
        languages: noop,
        translations: noop,
        theme: noop,
        globalTheme: noop,
        libraries: noop
    });

    markdownReader.logSummary(context.logger, "markdown");
}

async function visitFontConfig({
    absoluteFilepathToConfiguration,
    visitor,
    font,
    nodePath
}: {
    absoluteFilepathToConfiguration: AbsoluteFilePath;
    visitor: Partial<DocsConfigFileAstVisitor>;
    font: docsYml.RawSchemas.FontConfig;
    nodePath: NodePath;
}): Promise<void> {
    if (font.path != null) {
        await visitFilepath({
            absoluteFilepathToConfiguration,
            rawUnresolvedFilepath: font.path,
            visitor,
            nodePath,
            willBeUploaded: true
        });
    }

    for (const path of font.paths ?? []) {
        if (typeof path === "string") {
            await visitFilepath({
                absoluteFilepathToConfiguration,
                rawUnresolvedFilepath: path,
                visitor,
                nodePath,
                willBeUploaded: true
            });
        } else {
            await visitFilepath({
                absoluteFilepathToConfiguration,
                rawUnresolvedFilepath: path.path,
                visitor,
                nodePath,
                willBeUploaded: true
            });
        }
    }
}

async function visitScript({
    absoluteFilepathToConfiguration,
    visitor,
    script,
    nodePath
}: {
    absoluteFilepathToConfiguration: AbsoluteFilePath;
    visitor: Partial<DocsConfigFileAstVisitor>;
    script: docsYml.RawSchemas.JsConfigOptions;
    nodePath: NodePath;
}) {
    const rawUnresolvedFilepath = typeof script === "string" ? script : "path" in script ? script.path : null;

    if (rawUnresolvedFilepath) {
        await visitFilepath({
            absoluteFilepathToConfiguration,
            rawUnresolvedFilepath,
            visitor,
            nodePath,
            willBeUploaded: true
        });
    }
}
