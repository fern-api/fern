import { docsYml } from "@fern-api/configuration-loader";
import { AbsoluteFilePath } from "@fern-api/fs-utils";
import path from "path";

async function addIconToFilepaths({
    iconPath,
    filepaths
}: {
    iconPath: string | AbsoluteFilePath;
    filepaths: Set<AbsoluteFilePath>;
}): Promise<void> {
    if (iconPath == null) {
        return;
    }

    if (typeof iconPath === "string" && path.isAbsolute(iconPath)) {
        filepaths.add(iconPath as AbsoluteFilePath);
    }
}

export async function collectFilesFromDocsConfig({
    parsedDocsConfig
}: {
    parsedDocsConfig: docsYml.ParsedDocsConfiguration;
}): Promise<Set<AbsoluteFilePath>> {
    const filepaths = new Set<AbsoluteFilePath>();

    /* branding images */
    if (parsedDocsConfig.logo?.dark != null) {
        filepaths.add(parsedDocsConfig.logo.dark);
    }

    if (parsedDocsConfig.logo?.light != null) {
        filepaths.add(parsedDocsConfig.logo.light);
    }

    if (parsedDocsConfig.favicon != null) {
        filepaths.add(parsedDocsConfig.favicon);
    }

    if (parsedDocsConfig.backgroundImage?.dark != null) {
        filepaths.add(parsedDocsConfig.backgroundImage.dark);
    }

    if (parsedDocsConfig.backgroundImage?.light != null) {
        filepaths.add(parsedDocsConfig.backgroundImage.light);
    }

    /* opengraph images */
    if (parsedDocsConfig.metadata?.["og:image"] != null && parsedDocsConfig.metadata["og:image"].type === "filepath") {
        filepaths.add(parsedDocsConfig.metadata["og:image"].value);
    }

    if (parsedDocsConfig.metadata?.["og:logo"] != null && parsedDocsConfig.metadata["og:logo"].type === "filepath") {
        filepaths.add(parsedDocsConfig.metadata["og:logo"].value);
    }

    if (
        parsedDocsConfig.metadata?.["twitter:image"] != null &&
        parsedDocsConfig.metadata["twitter:image"].type === "filepath"
    ) {
        filepaths.add(parsedDocsConfig.metadata["twitter:image"].value);
    }

    if (
        parsedDocsConfig.metadata?.["og:dynamic:background-image"] != null &&
        parsedDocsConfig.metadata["og:dynamic:background-image"].type === "filepath"
    ) {
        filepaths.add(parsedDocsConfig.metadata["og:dynamic:background-image"].value);
    }

    /* typography */
    if (parsedDocsConfig.typography?.bodyFont != null) {
        parsedDocsConfig.typography.bodyFont.variants.forEach((variant) => {
            filepaths.add(variant.absolutePath);
        });
    }

    if (parsedDocsConfig.typography?.headingsFont != null) {
        parsedDocsConfig.typography.headingsFont.variants.forEach((variant) => {
            filepaths.add(variant.absolutePath);
        });
    }

    if (parsedDocsConfig.typography?.codeFont != null) {
        parsedDocsConfig.typography.codeFont.variants.forEach((variant) => {
            filepaths.add(variant.absolutePath);
        });
    }

    /* product image files */
    if (parsedDocsConfig.navigation.type === "productgroup") {
        parsedDocsConfig.navigation.products.forEach((product) => {
            if (product.image != null) {
                filepaths.add(product.image);
            }
            if (product.type === "internal" && product.ogBackgroundImage != null) {
                filepaths.add(product.ogBackgroundImage);
            }
        });
    }

    /* navigation icons */
    const navigationIcons = await collectIconsFromNavigation({
        navigation: parsedDocsConfig.navigation
    });
    navigationIcons.forEach((filepath) => {
        filepaths.add(filepath);
    });

    /* navbar links */
    if (parsedDocsConfig.navbarLinks) {
        await Promise.all(
            parsedDocsConfig.navbarLinks.map(async (link) => {
                if (link.type === "dropdown") {
                    link.links.map(async (nestedLink) => {
                        if (nestedLink.icon) {
                            await addIconToFilepaths({
                                iconPath: nestedLink.icon,
                                filepaths
                            });
                        }

                        if (nestedLink.rightIcon) {
                            await addIconToFilepaths({
                                iconPath: nestedLink.rightIcon,
                                filepaths
                            });
                        }
                    });
                }

                if (link.type !== "github") {
                    if (link.icon) {
                        await addIconToFilepaths({
                            iconPath: link.icon,
                            filepaths
                        });
                    }

                    if (link.rightIcon) {
                        await addIconToFilepaths({
                            iconPath: link.rightIcon,
                            filepaths
                        });
                    }
                }
            })
        );
    }

    /* javascript files */
    if (parsedDocsConfig.js != null) {
        parsedDocsConfig.js.files.forEach((file) => {
            filepaths.add(file.absolutePath);
        });
    }

    if (parsedDocsConfig.context7File != null) {
        filepaths.add(parsedDocsConfig.context7File);
    }

    if (parsedDocsConfig.llmsTxtFile != null) {
        filepaths.add(parsedDocsConfig.llmsTxtFile);
    }

    if (parsedDocsConfig.llmsFullTxtFile != null) {
        filepaths.add(parsedDocsConfig.llmsFullTxtFile);
    }

    if (parsedDocsConfig.robotsTxtFile != null) {
        filepaths.add(parsedDocsConfig.robotsTxtFile);
    }

    if (parsedDocsConfig.securityTxtFile != null) {
        filepaths.add(parsedDocsConfig.securityTxtFile);
    }

    /* custom page action icons */
    if (parsedDocsConfig.pageActions?.options?.custom != null) {
        await Promise.all(
            parsedDocsConfig.pageActions.options.custom.map(async (customAction) => {
                if (customAction.icon != null) {
                    await addIconToFilepaths({
                        iconPath: customAction.icon,
                        filepaths
                    });
                }
            })
        );
    }

    /* per-locale translation overlay navbar links */
    if (parsedDocsConfig.translationNavigationOverlays != null) {
        for (const overlay of Object.values(parsedDocsConfig.translationNavigationOverlays)) {
            await collectIconsFromNavbarLinks({
                navbarLinks: overlay.navbarLinks,
                filepaths
            });
        }
    }

    return filepaths;
}

async function collectIconsFromNavbarLinks({
    navbarLinks,
    filepaths
}: {
    navbarLinks: docsYml.TranslationNavigationOverlay["navbarLinks"];
    filepaths: Set<AbsoluteFilePath>;
}): Promise<void> {
    if (navbarLinks == null) {
        return;
    }
    await Promise.all(
        navbarLinks.map(async (link) => {
            if (link.type === "github") {
                return;
            }
            if (link.type === "dropdown") {
                await Promise.all(
                    link.links.map(async (nestedLink) => {
                        if (nestedLink.icon != null) {
                            await addIconToFilepaths({ iconPath: nestedLink.icon, filepaths });
                        }
                        if (nestedLink.rightIcon != null) {
                            await addIconToFilepaths({ iconPath: nestedLink.rightIcon, filepaths });
                        }
                    })
                );
                if (link.icon != null) {
                    await addIconToFilepaths({ iconPath: link.icon, filepaths });
                }
                if (link.rightIcon != null) {
                    await addIconToFilepaths({ iconPath: link.rightIcon, filepaths });
                }
                return;
            }
            if (link.icon != null) {
                await addIconToFilepaths({ iconPath: link.icon, filepaths });
            }
            if (link.rightIcon != null) {
                await addIconToFilepaths({ iconPath: link.rightIcon, filepaths });
            }
        })
    );
}

async function collectIconsFromNavigation({
    navigation
}: {
    navigation: docsYml.DocsNavigationConfiguration;
}): Promise<Set<AbsoluteFilePath>> {
    const filepaths = new Set<AbsoluteFilePath>();

    switch (navigation.type) {
        case "untabbed":
            await Promise.all(
                navigation.items.map((item) =>
                    collectIconsFromNavigationItem({
                        item,
                        filepaths
                    })
                )
            );
            break;
        case "tabbed":
            await Promise.all(
                navigation.items.map(async (tab) => {
                    if (tab.icon != null) {
                        await addIconToFilepaths({
                            iconPath: tab.icon,
                            filepaths
                        });
                    }
                    if (tab.child.type === "layout" && tab.child.layout != null) {
                        await Promise.all(
                            tab.child.layout.map((item) =>
                                collectIconsFromNavigationItem({
                                    item,
                                    filepaths
                                })
                            )
                        );
                    } else if (tab.child.type === "variants" && tab.child.variants != null) {
                        await Promise.all(
                            [
                                ...(tab.child.menu ?? []),
                                ...docsYml
                                    .flattenNestedTabVariants(tab.child.variants)
                                    .flatMap((variant) => variant.nestedVariants?.menu ?? [])
                            ]
                                .flatMap((entry) => (entry.type === "group" ? entry.children : [entry]))
                                .flatMap((entry) =>
                                    entry.type === "link" && entry.icon != null
                                        ? [addIconToFilepaths({ iconPath: entry.icon, filepaths })]
                                        : []
                                )
                        );
                        await Promise.all(
                            docsYml.flattenNestedTabVariants(tab.child.variants).flatMap((variant) => {
                                const promises: Promise<void>[] = [];
                                if (variant.icon != null) {
                                    promises.push(
                                        addIconToFilepaths({
                                            iconPath: variant.icon,
                                            filepaths
                                        })
                                    );
                                }
                                promises.push(
                                    ...variant.layout.map((item) =>
                                        collectIconsFromNavigationItem({
                                            item,
                                            filepaths
                                        })
                                    )
                                );
                                return promises;
                            })
                        );
                    }
                })
            );
            break;
        case "versioned":
            await Promise.all(
                navigation.versions.map(async (version) => {
                    if (version.landingPage != null) {
                        await collectIconsFromNavigationItem({
                            item: version.landingPage,
                            filepaths
                        });
                    }
                    const nestedIcons = await collectIconsFromNavigation({
                        navigation: version.navigation
                    });
                    nestedIcons.forEach((filepath) => filepaths.add(filepath));
                })
            );
            break;
        case "productgroup":
            await Promise.all(
                navigation.products.map(async (product) => {
                    if (product.icon != null) {
                        await addIconToFilepaths({
                            iconPath: product.icon,
                            filepaths
                        });
                    }
                    if (product.type === "internal") {
                        if (product.landingPage != null) {
                            await collectIconsFromNavigationItem({
                                item: product.landingPage,
                                filepaths
                            });
                        }

                        const nestedIcons = await collectIconsFromNavigation({
                            navigation: product.navigation
                        });
                        nestedIcons.forEach((filepath) => filepaths.add(filepath));
                    }
                })
            );
            if (navigation.changelog != null) {
                await collectIconsFromNavigationItem({ item: navigation.changelog, filepaths });
            }
            break;
    }

    return filepaths;
}

async function collectIconsFromNavigationItem({
    item,
    filepaths
}: {
    item: docsYml.DocsNavigationItem;
    filepaths: Set<AbsoluteFilePath>;
}): Promise<void> {
    switch (item.type) {
        case "page":
            if (item.icon != null) {
                await addIconToFilepaths({
                    iconPath: item.icon,
                    filepaths
                });
            }
            break;
        case "section":
            if (item.icon != null) {
                await addIconToFilepaths({
                    iconPath: item.icon,
                    filepaths
                });
            }
            await Promise.all(
                item.contents.map((contentItem) =>
                    collectIconsFromNavigationItem({
                        item: contentItem,
                        filepaths
                    })
                )
            );
            break;
        case "apiSection":
            if (item.icon != null) {
                await addIconToFilepaths({
                    iconPath: item.icon,
                    filepaths
                });
            }
            break;
        case "link":
            if (item.icon != null) {
                await addIconToFilepaths({
                    iconPath: item.icon,
                    filepaths
                });
            }
            break;
        case "changelog":
            if (item.icon != null) {
                await addIconToFilepaths({
                    iconPath: item.icon,
                    filepaths
                });
            }
            break;
    }
}
