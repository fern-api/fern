import { docsYml } from "@fern-api/configuration";
import { assertNever, errorMessageOrString, isPlainObject, sanitizeNullValues } from "@fern-api/core-utils";
import { FdrAPI as CjsFdrSdk } from "@fern-api/fdr-sdk";
import { AbsoluteFilePath, dirname, doesPathExist, listFiles, RelativeFilePath, resolve } from "@fern-api/fs-utils";
import { CliError, TaskContext } from "@fern-api/task-context";
import { readFile } from "fs/promises";
import yaml from "js-yaml";
import path from "path";

import { WithoutQuestionMarks } from "../commons/WithoutQuestionMarks.js";
import { convertColorsConfiguration } from "./convertColorsConfiguration.js";
import { getAllPages, loadAllPages } from "./getAllPages.js";
import { getVersionContentRef } from "./git-versions/getVersionContentRef.js";
import { materializeGitRef } from "./git-versions/materializeGitRef.js";
import { type RefVersionScope, resolveRefContentRoot } from "./git-versions/resolveRefContentRoot.js";
import { buildNavigationForDirectory, getFrontmatterMetadata, nameToSlug, nameToTitle } from "./navigationUtils.js";
import { type ProfileConfigWithResolvedVars, resolveProfiles } from "./resolveProfileVars.js";
import { resolveRedirects } from "./resolveRedirects.js";
import { tabbedNavigationItemHasLayout } from "./tabbedNavigationItemGuards.js";

function shouldProcessIconPath(iconPath?: string): boolean {
    if (!iconPath || iconPath.startsWith("<")) {
        return false;
    }

    return (
        iconPath.startsWith(".") || // check for mac + linux relative paths
        iconPath.includes("/") ||
        iconPath.includes("\\") || // check for windows relative paths
        iconPath.includes(":")
    );
}

function resolveIconPath(
    iconPath: string | undefined,
    absoluteFilepathToDocsConfig: AbsoluteFilePath
): AbsoluteFilePath | string | undefined {
    if (!iconPath) {
        return undefined;
    }
    if (shouldProcessIconPath(iconPath)) {
        return resolveFilepath(iconPath, absoluteFilepathToDocsConfig);
    }
    return iconPath;
}

export async function parseDocsConfiguration({
    rawDocsConfiguration,
    absolutePathToFernFolder,
    absoluteFilepathToDocsConfig,
    context,
    buildRefVersions = true
}: {
    rawDocsConfiguration: docsYml.RawSchemas.DocsConfiguration;
    absolutePathToFernFolder: AbsoluteFilePath;
    absoluteFilepathToDocsConfig: AbsoluteFilePath;
    context: TaskContext;
    /**
     * When false, git-ref-backed versions are skipped rather than materialized.
     * Set by `fern docs dev`, which previews only the working-tree version.
     */
    buildRefVersions?: boolean;
}): Promise<WithoutQuestionMarks<docsYml.ParsedDocsConfiguration>> {
    const {
        instances,
        title,

        /* navigation */
        tabs,
        products,
        versions,
        navigation: rawNavigation,
        navbarLinks,
        footerLinks,
        defaultLanguage,

        /* seo */
        metadata: rawMetadata,
        redirects,
        remotePaths,

        /* branding */
        logo: rawLogo,
        favicon: faviconRef,
        backgroundImage: rawBackgroundImage,
        colors,
        typography: rawTypography,
        layout,
        /* integrations */
        integrations,

        /* scripts */
        css: rawCssConfig,
        js: rawJsConfig,

        aiChat,
        aiSearch,

        agents,

        pageActions,

        experimental
    } = rawDocsConfiguration;

    const landingPage = parsePageConfig(rawDocsConfiguration.landingPage, absoluteFilepathToDocsConfig);

    const folderTitleSource = rawDocsConfiguration.settings?.folderTitleSource;

    const convertedNavigationPromise = getNavigationConfiguration({
        tabs,
        products,
        rootChangelog: rawDocsConfiguration.changelog,
        versions,
        navigation: rawNavigation,
        absolutePathToFernFolder,
        absolutePathToConfig: absoluteFilepathToDocsConfig,
        context,
        folderTitleSource,
        buildRefVersions
    });

    const pagesPromise = convertedNavigationPromise.then((convertedNavigation) =>
        loadAllPages({
            files: getAllPages({ navigation: convertedNavigation, landingPage }),
            absolutePathToFernFolder
        })
    );

    const logo = convertLogoReference(rawLogo, absoluteFilepathToDocsConfig);

    const favicon = resolveFilepath(faviconRef, absoluteFilepathToDocsConfig);

    const backgroundImage = convertBackgroundImage(rawBackgroundImage, absoluteFilepathToDocsConfig);

    const typographyPromise =
        rawTypography != null
            ? convertTypographyConfiguration({
                  rawTypography,
                  absoluteFilepathToDocsConfig
              })
            : undefined;

    const redirectsPromise = resolveRedirects({ redirects, absoluteFilepathToDocsConfig });
    const profilesPromise = resolveProfiles({ profiles: rawDocsConfiguration.profiles, absoluteFilepathToDocsConfig });

    const cssPromise = convertCssConfig(rawCssConfig, absoluteFilepathToDocsConfig);
    const jsPromise = convertJsConfig(rawJsConfig, absoluteFilepathToDocsConfig);

    const metadataPromise = convertMetadata(rawMetadata, absoluteFilepathToDocsConfig, context);

    const context7FilePromise = parseContext7File({
        rawPath: rawDocsConfiguration.integrations?.context7,
        absoluteFilepathToDocsConfig,
        context
    });

    const llmsTxtFilePromise = parseTextFile({
        rawPath: agents?.llmsTxt,
        absoluteFilepathToDocsConfig
    });

    const llmsFullTxtFilePromise = parseTextFile({
        rawPath: agents?.llmsFullTxt,
        absoluteFilepathToDocsConfig
    });

    const robotsTxtFilePromise = parseTextFile({
        rawPath: agents?.robotsTxt,
        absoluteFilepathToDocsConfig
    });

    const securityTxtFilePromise = parseTextFile({
        rawPath: agents?.securityTxt,
        absoluteFilepathToDocsConfig
    });

    const defaultLocale =
        rawDocsConfiguration.translations
            ?.map((t) => docsYml.DocsYmlSchemas.normalizeTranslationConfig(t))
            .find((t) => t.default === true)?.lang ??
        (rawDocsConfiguration.translations?.[0] != null
            ? docsYml.DocsYmlSchemas.normalizeTranslationConfig(rawDocsConfiguration.translations[0]).lang
            : undefined);
    const translationPagesPromise = pagesPromise.then((resolvedPages) =>
        loadTranslationPages({
            translations: rawDocsConfiguration.translations,
            defaultLocale,
            pages: resolvedPages,
            absolutePathToFernFolder,
            context
        })
    );

    const translationNavigationOverlaysPromise = loadTranslationNavigationOverlays({
        translations: rawDocsConfiguration.translations,
        defaultLocale,
        absolutePathToFernFolder,
        context
    });

    const [
        navigation,
        pages,
        typography,
        css,
        js,
        metadata,
        resolvedRedirects,
        context7File,
        llmsTxtFile,
        llmsFullTxtFile,
        robotsTxtFile,
        securityTxtFile,
        translationPages,
        translationNavigationOverlays
    ] = await Promise.all([
        convertedNavigationPromise,
        pagesPromise,
        typographyPromise,
        cssPromise,
        jsPromise,
        metadataPromise,
        redirectsPromise,
        context7FilePromise,
        llmsTxtFilePromise,
        llmsFullTxtFilePromise,
        robotsTxtFilePromise,
        securityTxtFilePromise,
        translationPagesPromise,
        translationNavigationOverlaysPromise
    ]);

    // Validate incompatible tabs configuration: sidebar placement + center alignment
    const resolvedTheme = convertThemeConfig(rawDocsConfiguration.theme);
    const tabsObj =
        resolvedTheme?.tabs != null && typeof resolvedTheme.tabs === "object" ? resolvedTheme.tabs : undefined;
    const effectivePlacement = tabsObj?.placement ?? layout?.tabsPlacement ?? "sidebar";
    const effectiveAlignment = tabsObj?.alignment ?? "left";
    if (effectivePlacement === "sidebar" && effectiveAlignment === "center") {
        context.logger.warn(
            "Tabs alignment 'center' is not supported when tabs placement is 'sidebar'. The alignment will be ignored."
        );
    }

    warnOnUnconfiguredExternalSitemapLocales({
        externalSitemaps: experimental?.externalSitemaps,
        siteLocales: rawDocsConfiguration.translations?.map(
            (t) => docsYml.DocsYmlSchemas.normalizeTranslationConfig(t).lang
        ) ?? [rawDocsConfiguration.settings?.language ?? "en"],
        context
    });

    return {
        title,
        // absoluteFilepath: absoluteFilepathToDocsConfig,
        instances,
        profiles: parseProfiles(await profilesPromise),
        profile: rawDocsConfiguration.profile,
        roles: rawDocsConfiguration.roles,

        /* library documentation */
        libraries: parseLibrariesConfiguration(rawDocsConfiguration.libraries),

        /* filepath of page to contents */
        pages,

        /* per-locale translated page content */
        translationPages,

        /* per-locale translated navigation overlays */
        translationNavigationOverlays,

        /* navigation */
        landingPage,
        navigation,
        navbarLinks: convertNavbarLinks(navbarLinks, absoluteFilepathToDocsConfig),
        footerLinks: convertFooterLinks(footerLinks),
        defaultLanguage,
        languages: rawDocsConfiguration.languages,
        translations: rawDocsConfiguration.translations,
        announcement: rawDocsConfiguration.announcement,

        /* seo */
        metadata,
        redirects: resolvedRedirects,
        remotePaths,

        /* branding */
        logo,
        favicon,
        backgroundImage,
        colors: convertColorsConfiguration(colors, context),
        typography,
        layout: convertLayoutConfig(layout, tabsObj?.alignment, tabsObj?.placement),
        variantsLayout: convertVariantsLayout(layout),
        settings: convertSettingsConfig(rawDocsConfiguration.settings, context),
        context7File,
        llmsTxtFile,
        llmsFullTxtFile,
        robotsTxtFile,
        securityTxtFile,
        theme: resolvedTheme,
        globalTheme: rawDocsConfiguration.globalTheme,
        analyticsConfig: {
            ...rawDocsConfiguration.analytics,
            intercom: rawDocsConfiguration.analytics?.intercom
                ? {
                      ...rawDocsConfiguration.analytics.intercom,
                      appId: rawDocsConfiguration.analytics.intercom.appId,
                      apiBase: rawDocsConfiguration.analytics.intercom.apiBase
                  }
                : undefined,
            fullstory: rawDocsConfiguration.analytics?.fullstory,
            posthog: rawDocsConfiguration.analytics?.posthog
                ? {
                      ...rawDocsConfiguration.analytics.posthog,
                      apiKey: rawDocsConfiguration.analytics.posthog.apiKey,
                      endpoint: rawDocsConfiguration.analytics.posthog.endpoint
                  }
                : undefined,
            segment: rawDocsConfiguration.analytics?.segment,
            gtm: rawDocsConfiguration.analytics?.gtm,
            ga4: rawDocsConfiguration.analytics?.ga4,
            amplitude: undefined,
            mixpanel: undefined,
            hotjar: undefined,
            koala: undefined,
            logrocket: undefined,
            pirsch: undefined,
            plausible: undefined,
            fathom: undefined,
            clearbit: undefined,
            heap: undefined
        },

        /* integrations */
        integrations: integrations != null ? { intercom: integrations.intercom ?? undefined } : undefined,

        /* scripts */
        css,
        js,

        aiChatConfig: aiSearch ?? aiChat,

        agents,

        pageActions: convertPageActions(pageActions, absoluteFilepathToDocsConfig),

        /* custom components */
        header: resolveFilepath(rawDocsConfiguration.header, absoluteFilepathToDocsConfig),
        footer: resolveFilepath(rawDocsConfiguration.footer, absoluteFilepathToDocsConfig),

        experimental
    };
}

function warnOnUnconfiguredExternalSitemapLocales({
    externalSitemaps,
    siteLocales,
    context
}: {
    externalSitemaps: docsYml.RawSchemas.ExternalSitemap[] | undefined;
    siteLocales: string[];
    context: TaskContext;
}): void {
    if (externalSitemaps == null) {
        return;
    }
    const normalizedSiteLocales = siteLocales.map((l) => l.trim().toLowerCase());
    for (const sitemap of externalSitemaps) {
        if (typeof sitemap === "string" || sitemap.locale == null) {
            continue;
        }
        const locale = sitemap.locale.trim().toLowerCase();
        const language = locale.split(/[-_]/)[0];
        const matches = normalizedSiteLocales.some(
            (siteLocale) => siteLocale === locale || siteLocale.split(/[-_]/)[0] === language
        );
        if (!matches) {
            context.logger.warn(
                `external-sitemaps: locale '${sitemap.locale}' for ${sitemap.url} does not match any site locale (${siteLocales.join(", ")}); this sitemap will not be indexed.`
            );
        }
    }
}

function convertLogoReference(
    rawLogo: docsYml.RawSchemas.LogoConfiguration | undefined,
    absoluteFilepathToDocsConfig: AbsoluteFilePath
): docsYml.ParsedDocsConfiguration["logo"] {
    return rawLogo != null
        ? {
              dark: resolveFilepath(rawLogo.dark, absoluteFilepathToDocsConfig),
              light: resolveFilepath(rawLogo.light, absoluteFilepathToDocsConfig),
              height: rawLogo.height,
              href: rawLogo.href != null ? CjsFdrSdk.Url(rawLogo.href) : undefined,
              rightText: rawLogo.rightText
          }
        : undefined;
}

function convertBackgroundImage(
    rawBackgroundImage: docsYml.RawSchemas.BackgroundImageConfiguration | undefined,
    absoluteFilepathToDocsConfig: AbsoluteFilePath
): docsYml.ParsedDocsConfiguration["backgroundImage"] {
    if (rawBackgroundImage == null) {
        return undefined;
    } else if (typeof rawBackgroundImage === "string") {
        const image = resolveFilepath(rawBackgroundImage, absoluteFilepathToDocsConfig);

        return { dark: image, light: image };
    } else {
        const dark = resolveFilepath(rawBackgroundImage.dark, absoluteFilepathToDocsConfig);
        const light = resolveFilepath(rawBackgroundImage.light, absoluteFilepathToDocsConfig);

        return { dark, light };
    }
}

async function convertCssConfig(
    css: docsYml.RawSchemas.CssConfig | undefined,
    absoluteFilepathToDocsConfig: AbsoluteFilePath
): Promise<docsYml.ParsedDocsConfiguration["css"]> {
    if (css == null) {
        return undefined;
    }
    const cssFilePaths = typeof css === "string" ? [css] : css;
    return {
        inline: await Promise.all(
            cssFilePaths.map(async (cssFilePath) => {
                const content = await readFile(resolveFilepath(cssFilePath, absoluteFilepathToDocsConfig));
                return content.toString();
            })
        )
    };
}

function isRemoteJsConfig(
    config: docsYml.RawSchemas.JsRemoteConfig | docsYml.RawSchemas.JsFileConfigSettings
): config is docsYml.RawSchemas.JsRemoteConfig {
    return Object.hasOwn(config, "url");
}

function isFileJsConfig(
    config: docsYml.RawSchemas.JsRemoteConfig | docsYml.RawSchemas.JsFileConfigSettings
): config is docsYml.RawSchemas.JsFileConfigSettings {
    return Object.hasOwn(config, "path");
}

async function convertJsConfig(
    js: docsYml.RawSchemas.JsConfig | undefined,
    absoluteFilepathToDocsConfig: AbsoluteFilePath
): Promise<docsYml.JavascriptConfig> {
    const remote: docsYml.ParsedJsRemoteConfig[] = [];
    const files: docsYml.AbsoluteJsFileConfig[] = [];
    if (js == null) {
        return { files: [] };
    }

    const configs = Array.isArray(js) ? js : [js];

    for (const config of configs) {
        if (typeof config === "string") {
            files.push({
                absolutePath: resolveFilepath(config, absoluteFilepathToDocsConfig)
            });
        } else if (isRemoteJsConfig(config)) {
            remote.push({
                strategy: config.strategy,
                url: CjsFdrSdk.Url(config.url),
                disableSri: config.disableSri
            });
        } else if (isFileJsConfig(config)) {
            files.push({
                absolutePath: resolveFilepath(config.path, absoluteFilepathToDocsConfig),
                strategy: config.strategy
            });
        }
    }

    return { remote, files };
}

function convertPageActions(
    pageActions: docsYml.RawSchemas.PageActionsConfig | undefined,
    absoluteFilepathToDocsConfig: AbsoluteFilePath
): docsYml.ParsedDocsConfiguration["pageActions"] {
    if (pageActions == null) {
        return undefined;
    }

    const convertedDefault = pageActions.default != null ? convertPageActionOption(pageActions.default) : undefined;

    return {
        default: convertedDefault,
        options: {
            askAi: pageActions.options?.askAi ?? true,
            copyPage: pageActions.options?.copyPage ?? true,
            viewAsMarkdown: pageActions.options?.viewAsMarkdown ?? true,
            openAi: pageActions.options?.chatgpt ?? true,
            claude: pageActions.options?.claude ?? true,
            cursor: pageActions.options?.cursor ?? true,
            claudeCode: pageActions.options?.claudeCode ?? true,
            mcp: pageActions.options?.mcp ?? true,
            mcpAuth: pageActions.options?.mcpAuth ?? false,
            vscode: pageActions.options?.vscode ?? false,
            custom: (pageActions.options?.custom ?? []).map((action) =>
                convertCustomPageAction(action, absoluteFilepathToDocsConfig)
            ),
            skills: convertSkillsPageAction(pageActions.options?.skills)
        }
    };
}

function convertSkillsPageAction(
    skills: docsYml.RawSchemas.SkillsPageActionConfig | undefined
): CjsFdrSdk.docs.v1.commons.PageActionOptions["skills"] {
    // presence of the key (even as an empty object) enables the "Install skills" page action
    if (skills == null) {
        return undefined;
    }
    return {
        title: skills.title,
        description: skills.description,
        learnMoreUrl: skills.learnMoreUrl,
        repository: skills.repository,
        installCommand: skills.installCommand,
        skills: skills.skills?.map((skill) => ({
            name: skill.name,
            description: skill.description,
            url: skill.url
        }))
    };
}

function convertPageActionOption(
    option: docsYml.RawSchemas.PageActionOption
): CjsFdrSdk.docs.v1.commons.PageActionOption {
    switch (option) {
        case "copy-page":
            return "copyPage";
        case "view-as-markdown":
            return "viewAsMarkdown";
        case "ask-ai":
            return "askAi";
        case "chatgpt":
            return "openAi";
        case "claude":
            return "claude";
        case "cursor":
            return "cursor";
        case "claude-code":
            return "claudeCode";
        case "vscode":
            return "vscode";
        default:
            assertNever(option);
    }
}

function convertCustomPageAction(
    customAction: docsYml.RawSchemas.CustomPageAction,
    absoluteFilepathToDocsConfig: AbsoluteFilePath
): docsYml.ParsedCustomPageAction {
    return {
        title: customAction.title,
        subtitle: customAction.subtitle,
        url: customAction.url,
        icon: resolveIconPath(customAction.icon, absoluteFilepathToDocsConfig),
        default: customAction.default
    };
}

function convertThemeConfig(
    theme: docsYml.RawSchemas.ThemeConfig | undefined
): docsYml.ParsedDocsConfiguration["theme"] {
    if (theme == null) {
        return undefined;
    }

    // theme.tabs can be a string ("default"|"bubble") or an object { style?, alignment?, placement? }
    let resolvedTabs: docsYml.RawSchemas.TabsThemeConfig | undefined;
    if (theme.tabs != null && typeof theme.tabs === "object") {
        const tabsObj = theme.tabs as docsYml.RawSchemas.TabsThemeObjectConfig;
        resolvedTabs = {
            style: tabsObj.style ?? "default",
            alignment: tabsObj.alignment,
            placement: tabsObj.placement
        };
    } else {
        resolvedTabs = (theme.tabs as docsYml.RawSchemas.TabsThemeStyle | undefined) ?? "default";
    }

    return {
        sidebar: theme.sidebar ?? "default",
        tabs: resolvedTabs,
        body: theme.body ?? "default",
        pageActions: theme.pageActions ?? "default",
        footerNav: theme.footerNav ?? "default",
        languageSwitcher: theme.languageSwitcher ?? "default",
        productSwitcher: theme.productSwitcher ?? "default",
        siteSwitcher: theme.siteSwitcher,
        codeBlocks: theme.codeBlocks
    };
}

function convertSettingsConfig(
    settings: docsYml.RawSchemas.DocsSettingsConfig | undefined,
    context: TaskContext
): docsYml.ParsedDocsConfiguration["settings"] {
    if (settings == null) {
        return undefined;
    }

    if (settings.embedding != null) {
        const embeddingErrors = docsYml.getEmbeddingOriginErrors(settings.embedding.allowedOrigins);
        if (embeddingErrors.length > 0) {
            context.failAndThrow(embeddingErrors.join("\n"));
        }
    }

    // The legacy `default-search-filters` setting is preserved as an alias for
    // `search.default-filter-by-current-product`. Either one enables the behavior.
    const defaultFilterByCurrentProduct =
        (settings.search?.defaultFilterByCurrentProduct ?? false) || (settings.defaultSearchFilters ?? false);

    return {
        darkModeCode: settings.darkModeCode ?? false,
        defaultSearchFilters: defaultFilterByCurrentProduct,
        search: {
            // Left undefined when unset so the docs renderer applies its default.
            prioritizeCurrentProduct: settings.search?.prioritizeCurrentProduct,
            defaultFilterByCurrentProduct,
            popularSearches: settings.search?.popularSearches,
            externalSitemaps: undefined
        },
        language: settings.language ?? "en",
        disableSearch: settings.disableSearch ?? false,
        hide404Page: settings.hide404Page ?? false,
        httpSnippets: settings.httpSnippets ?? true,
        searchText: settings.searchText ?? undefined,
        useJavascriptAsTypescript: settings.useJavascriptAsTypescript ?? false,
        disableExplorerProxy: settings.disableExplorerProxy ?? false,
        explorerProxyHosts: settings.explorerProxyHosts,
        disableEnvironmentEditing: settings.disableEnvironmentEditing ?? false,
        disableAnalytics: settings.disableAnalytics ?? false,
        websocketOneofDisplay: settings.websocketOneofDisplay ?? undefined,
        embedding: settings.embedding,
        showHeadersInExamples: settings.showHeadersInExamples ?? false,
        wrapApiReferenceCode: settings.wrapApiReferenceCode ?? false,
        requireAnalyticsConsent: settings.requireAnalyticsConsent ?? false,
        feedback: settings.feedback != null ? { requireEmail: settings.feedback.requireEmail ?? false } : undefined
    };
}

async function parseTextFile({
    rawPath,
    absoluteFilepathToDocsConfig
}: {
    rawPath: string | undefined;
    absoluteFilepathToDocsConfig: AbsoluteFilePath;
}): Promise<AbsoluteFilePath | undefined> {
    if (rawPath == null) {
        return undefined;
    }

    const absolutePath = resolveFilepath(rawPath, absoluteFilepathToDocsConfig);
    await readFile(absolutePath, "utf8");

    return absolutePath;
}

async function parseContext7File({
    rawPath,
    absoluteFilepathToDocsConfig,
    context
}: {
    rawPath: string | undefined;
    absoluteFilepathToDocsConfig: AbsoluteFilePath;
    context: TaskContext;
}): Promise<AbsoluteFilePath | undefined> {
    if (rawPath == null) {
        return undefined;
    }

    const absolutePath = resolveFilepath(rawPath, absoluteFilepathToDocsConfig);
    const contents = await readFile(absolutePath, "utf8");

    try {
        JSON.parse(contents);
    } catch (error) {
        context.failAndThrow(`Invalid JSON in Context7 config file: ${rawPath}`, errorMessageOrString(error), {
            code: CliError.Code.ConfigError
        });
    }

    return absolutePath;
}

function convertVariantsLayout(
    layout: docsYml.RawSchemas.LayoutConfig | undefined
): docsYml.VariantsLayout | undefined {
    if (layout?.tabMenu == null) {
        return undefined;
    }

    return {
        tabMenuDefaultColumnHeight: layout.tabMenu?.defaultColumnHeight ?? undefined,
        tabMenuInteractOnClickOnly: layout.tabMenu?.interactOnClickOnly ?? undefined
    };
}

function convertDevPortalPlacement(
    placement: docsYml.RawSchemas.DevPortalPlacement | undefined
): "HEADER" | "SIDEBAR" | "TABS" | "HIDDEN" | undefined {
    switch (placement) {
        case "header":
            return "HEADER";
        case "sidebar":
            return "SIDEBAR";
        case "tabs":
            return "TABS";
        case "hidden":
            return "HIDDEN";
        case undefined:
            return undefined;
        default:
            assertNever(placement);
    }
}

function convertLayoutConfig(
    layout: docsYml.RawSchemas.LayoutConfig | undefined,
    themeTabsAlignment: string | undefined,
    themeTabsPlacement: string | undefined
): docsYml.ParsedDocsConfiguration["layout"] {
    if (layout == null && themeTabsAlignment == null && themeTabsPlacement == null) {
        return undefined;
    }

    // tabsAlignment is resolved from theme.tabs.alignment, not layout.
    // Cast needed until the fern-platform companion PR merges and the SDK is updated.
    const resolvedTabsAlignment = themeTabsAlignment === "center" ? "CENTER" : "LEFT";

    // tabsPlacement: theme.tabs.placement overrides layout.tabs-placement.
    const resolvedTabsPlacement =
        themeTabsPlacement === "header" ? "HEADER" : themeTabsPlacement === "sidebar" ? "SIDEBAR" : undefined;

    if (layout == null) {
        // No layout section, but theme.tabs properties are set — return minimal layout.
        return {
            ...(resolvedTabsPlacement != null ? { tabsPlacement: resolvedTabsPlacement } : {}),
            tabsAlignment: resolvedTabsAlignment
        } as unknown as docsYml.ParsedDocsConfiguration["layout"];
    }

    return {
        pageWidth:
            layout.pageWidth?.trim().toLowerCase() === "full" ? { type: "full" } : parseSizeConfig(layout.pageWidth),
        contentWidth: parseSizeConfig(layout.contentWidth),
        sidebarWidth: parseSizeConfig(layout.sidebarWidth),
        headerHeight: parseSizeConfig(layout.headerHeight),

        searchbarPlacement:
            layout.searchbarPlacement === "header"
                ? "HEADER"
                : layout.searchbarPlacement === "header-tabs"
                  ? "HEADER_TABS"
                  : "SIDEBAR",
        switcherPlacement:
            layout.switcherPlacement === "sidebar"
                ? "SIDEBAR"
                : layout.switcherPlacement === "header-tabs"
                  ? "HEADER_TABS"
                  : "HEADER",
        tabsPlacement: resolvedTabsPlacement ?? (layout.tabsPlacement === "header" ? "HEADER" : "SIDEBAR"),
        contentAlignment: layout.contentAlignment === "left" ? "LEFT" : "CENTER",
        headerPosition: layout.headerPosition === "static" ? "ABSOLUTE" : "FIXED",
        disableHeader: layout.disableHeader ?? false,
        hideNavLinks: layout.hideNavLinks ?? false,
        hideFeedback: layout.hideFeedback ?? false,
        mobileToc: layout.mobileToc ?? false,
        // Passed through as-is (no default): omitted renders the searchable
        // timeline, "classic" renders the legacy stacked layout. Resolved by the
        // fern-platform companion PR. Part of the `as unknown as` cast below
        // until the published FDR SDK adds `changelogLayout`.
        changelogLayout: layout.changelogLayout,
        // Passed through as-is (no default): omitted renders the indented
        // connector-line tree, "cards" renders the legacy nested cards. Resolved
        // by the fern-platform companion PR. Part of the `as unknown as` cast
        // below until the published FDR SDK adds `apiReferenceLayout`.
        apiReferenceLayout: layout.apiReferenceLayout,
        // Opt-in (default off, resolved by the fern-platform companion PR): when
        // true the first level of nested API reference fields renders expanded.
        // Part of the `as unknown as` cast below until the published FDR SDK adds the field.
        apiReferenceExpandProperties: layout.apiReferenceExpandProperties,
        // Opt-in (default off, resolved by the fern-platform companion PR):
        // when true the sidebar renders inline availability badges. Part of the
        // `as unknown as` cast below until the published FDR SDK adds the field.
        showNavAvailabilityBadges: layout.showNavAvailabilityBadges,
        // Opt-in (default off, resolved by the fern-platform companion PR):
        // when true webhook sidebar entries render without a method badge. Part
        // of the `as unknown as` cast below until the published FDR SDK adds the field.
        hideWebhookMethodBadges: layout.hideWebhookMethodBadges,
        // Opt-in (default off, resolved by the fern-platform companion PR):
        // `breadcrumbs.current-page` appends the current page to the breadcrumb trail
        // as a non-clickable item; `breadcrumbs.sticky` pins the breadcrumb row below
        // the header on scroll; `breadcrumbs.disable-non-page-ancestors` renders
        // ancestors that aren't pages as disabled, non-clickable items. Part of the
        // `as unknown as` cast below until the published FDR SDK adds the field.
        breadcrumbs:
            layout.breadcrumbs != null
                ? {
                      currentPage: layout.breadcrumbs.currentPage ?? false,
                      sticky: layout.breadcrumbs.sticky ?? false,
                      disableNonPageAncestors: layout.breadcrumbs.disableNonPageAncestors ?? false
                  }
                : undefined,
        // Opt-in (default off, resolved by the fern-platform companion PR):
        // `steps.show-trailing-line` runs the steps connector line down the full
        // height of the final step. Part of the `as unknown as` cast below until
        // the published FDR SDK adds the field.
        steps: layout.steps != null ? { showTrailingLine: layout.steps.showTrailingLine ?? false } : undefined,
        // Passed through (no default; fern-platform shows the link in the header and serves
        // the portal at /developer-portal when omitted). Part of the `as unknown as` cast
        // below until the published FDR SDK adds the fields.
        devPortalPlacement: convertDevPortalPlacement(layout.devPortalPlacement),
        devPortalPath: layout.devPortalPath,
        tabsAlignment: resolvedTabsAlignment
    } as unknown as docsYml.ParsedDocsConfiguration["layout"];
}

function parseSizeConfig(sizeAsString: string | undefined): CjsFdrSdk.docs.v1.commons.SizeConfig | undefined {
    if (sizeAsString == null) {
        return undefined;
    }

    const sizeAsStringClean = sizeAsString.trim().toLowerCase();

    const pxMatch = sizeAsStringClean.match(/^(\d+)px$/);
    if (pxMatch != null && pxMatch[1] != null) {
        return {
            type: "px",
            value: parseFloat(pxMatch[1])
        };
    }

    const remMatch = sizeAsStringClean.match(/^(\d+)rem$/);
    if (remMatch != null && remMatch[1] != null) {
        return {
            type: "rem",
            value: parseFloat(remMatch[1])
        };
    }

    return undefined;
}

async function loadWorkingTreeVersion({
    version,
    absolutePathToFernFolder,
    context,
    folderTitleSource
}: {
    version: docsYml.RawSchemas.VersionConfig;
    absolutePathToFernFolder: AbsoluteFilePath;
    context: TaskContext;
    folderTitleSource?: docsYml.RawSchemas.TitleSource;
}): Promise<docsYml.VersionInfo> {
    if (version.path == null) {
        throw new CliError({
            message: `Version '${version.displayName}' must specify a 'path' or 'ref'.`,
            code: CliError.Code.ConfigError
        });
    }
    const absoluteFilepathToVersionFile = resolve(absolutePathToFernFolder, RelativeFilePath.of(version.path));
    let versionContent: unknown;
    try {
        versionContent = yaml.load((await readFile(absoluteFilepathToVersionFile)).toString());
    } catch (error) {
        if (error instanceof yaml.YAMLException) {
            throw new CliError({
                message: `Failed to parse version file ${version.path}: ${error.message}`,
                code: CliError.Code.ParseError
            });
        }
        throw error;
    }

    // Sanitize null/undefined values before parsing
    const removedPaths: string[][] = [];
    const sanitizedVersionContent = sanitizeNullValues(versionContent, [], removedPaths);
    if (removedPaths.length > 0) {
        context.logger.warn(
            `Version file ${version.path} contained null/undefined sections that were ignored: ${removedPaths.map((p) => p.join(".")).join(", ")}`
        );
    }

    const versionResult = docsYml.RawSchemas.Serializer.VersionFileConfig.parseOrThrow(sanitizedVersionContent);
    const versionNavigation = await convertNavigationConfiguration({
        tabs: versionResult.tabs,
        rawNavigationConfig: versionResult.navigation,
        absolutePathToFernFolder,
        absolutePathToConfig: absoluteFilepathToVersionFile,
        context,
        folderTitleSource
    });
    return {
        landingPage: parsePageConfig(versionResult.landingPage, absoluteFilepathToVersionFile),
        version: version.displayName,
        profile: version.profile,
        navigation: versionNavigation,
        availability: version.availability,
        slug: version.slug,
        hidden: version.hidden,
        default: version.default,
        viewers: parseRoles(version.viewers),
        orphaned: version.orphaned,
        featureFlags: convertFeatureFlag(version.featureFlag),
        announcement: version.announcement,
        contentSource: undefined
    };
}

async function loadRefVersion({
    version,
    ref,
    scope,
    absolutePathToFernFolder,
    context,
    folderTitleSource
}: {
    version: docsYml.RawSchemas.VersionConfig;
    ref: string;
    scope: RefVersionScope;
    absolutePathToFernFolder: AbsoluteFilePath;
    context: TaskContext;
    folderTitleSource?: docsYml.RawSchemas.TitleSource;
}): Promise<docsYml.VersionInfo> {
    const materialized = await materializeGitRef({ ref, absolutePathToFernFolder, context });
    const contentRoot = await resolveRefContentRoot({ materialized, scope, context });
    const versionNavigation = await convertNavigationConfiguration({
        tabs: contentRoot.tabs,
        rawNavigationConfig: contentRoot.navigation,
        absolutePathToFernFolder: materialized.absolutePathToFernFolder,
        absolutePathToConfig: contentRoot.absoluteFilepathToConfig,
        context,
        folderTitleSource
    });

    return {
        landingPage: parsePageConfig(contentRoot.landingPage, contentRoot.absoluteFilepathToConfig),
        version: version.displayName,
        profile: version.profile,
        navigation: versionNavigation,
        availability: version.availability,
        slug: version.slug,
        hidden: version.hidden,
        default: version.default,
        viewers: parseRoles(version.viewers),
        orphaned: version.orphaned,
        featureFlags: convertFeatureFlag(version.featureFlag),
        announcement: version.announcement,
        contentSource: {
            displayVersion: version.displayName,
            ref: materialized.ref,
            sha: materialized.sha,
            absolutePathToFernFolder: materialized.absolutePathToFernFolder,
            libraries: parseLibrariesConfiguration(contentRoot.rawLibraries)
        }
    };
}

/**
 * Validated against the raw `versions` list, before git-ref-backed versions are skipped, so
 * `fern check` and `fern docs dev` enforce the same default as a full publish.
 */
function assertValidDefaultVersion(versions: docsYml.RawSchemas.VersionConfig[]): void {
    const defaults = versions.filter((version) => version.default === true);
    // Covered end to end by fern-platform's fern-dev-tests/tests/version-default-flag.spec.ts.
    if (defaults.length > 1) {
        throw new CliError({
            message:
                `Only one version can set 'default: true', but ${defaults.length} do: ` +
                `${defaults.map((version) => `'${version.displayName}'`).join(", ")}. ` +
                "Remove 'default: true' from all but one version.",
            code: CliError.Code.ConfigError
        });
    }
    // Without an explicit default, the first version is the default.
    const defaultVersion = defaults[0] ?? versions[0];
    if (defaultVersion?.hidden === true) {
        throw new CliError({
            message:
                `The default version '${defaultVersion.displayName}' cannot be hidden. ` +
                "Remove 'hidden: true' from it, or set 'default: true' on a version that is not hidden.",
            code: CliError.Code.ConfigError
        });
    }
}

async function getVersionedNavigationConfiguration({
    versions,
    refScope,
    absolutePathToFernFolder,
    context,
    folderTitleSource,
    buildRefVersions = true
}: {
    versions: docsYml.RawSchemas.VersionConfig[];
    refScope: RefVersionScope;
    absolutePathToFernFolder: AbsoluteFilePath;
    context: TaskContext;
    parentSlug?: string;
    folderTitleSource?: docsYml.RawSchemas.TitleSource;
    buildRefVersions?: boolean;
}): Promise<docsYml.VersionedDocsNavigation> {
    assertValidDefaultVersion(versions);
    const versionedNavbars: docsYml.VersionInfo[] = [];
    for (const version of versions) {
        const ref = getVersionContentRef(version);
        if (ref == null) {
            versionedNavbars.push(
                await loadWorkingTreeVersion({ version, absolutePathToFernFolder, context, folderTitleSource })
            );
            continue;
        }

        // A ref-backed version derives its content root from the ref itself
        // (the ref's own working-tree version or `navigation:`), so a
        // current-branch `path:` alongside `ref:` has no effect. Reject the
        // combination instead of silently ignoring `path:`. Runs regardless of
        // `buildRefVersions` so `fern check` surfaces it too.
        if (version.path != null) {
            throw new CliError({
                message:
                    `Version '${version.displayName}' declares both 'ref' and 'path'. ` +
                    "A git-ref-backed version builds its content from the ref, so 'path' is not used. " +
                    "Remove 'path' to build from the ref, or remove 'ref' to build from the working tree.",
                code: CliError.Code.ConfigError
            });
        }

        if (!buildRefVersions) {
            context.logger.debug(`Skipping git-ref-backed version '${version.displayName}' (ref '${ref}').`);
            continue;
        }

        versionedNavbars.push(
            await loadRefVersion({
                version,
                ref,
                scope: refScope,
                absolutePathToFernFolder,
                context,
                folderTitleSource
            })
        );
    }
    return {
        type: "versioned",
        versions: versionedNavbars
    };
}

async function getNavigationConfiguration({
    tabs,
    products,
    rootChangelog,
    versions,
    navigation,
    absolutePathToFernFolder,
    absolutePathToConfig,
    context,
    folderTitleSource,
    buildRefVersions = true
}: {
    tabs?: Record<string, docsYml.RawSchemas.TabConfig>;
    products?: docsYml.RawSchemas.ProductConfig[];
    rootChangelog?: docsYml.RawSchemas.ChangelogConfiguration;
    versions?: docsYml.RawSchemas.VersionConfig[];
    navigation?: docsYml.RawSchemas.NavigationConfig;
    absolutePathToFernFolder: AbsoluteFilePath;
    absolutePathToConfig: AbsoluteFilePath;
    context: TaskContext;
    folderTitleSource?: docsYml.RawSchemas.TitleSource;
    buildRefVersions?: boolean;
}): Promise<docsYml.DocsNavigationConfiguration> {
    if (rootChangelog != null && products == null) {
        throw new CliError({
            message:
                "A top-level `changelog` in docs.yml is only supported alongside `products`. " +
                "For a site using `versions`, add the changelog to each version's `navigation`; " +
                "otherwise add it to the top-level `navigation`.",
            code: CliError.Code.ConfigError
        });
    }
    if (navigation != null) {
        return await convertNavigationConfiguration({
            tabs,
            rawNavigationConfig: navigation,
            absolutePathToFernFolder,
            absolutePathToConfig,
            context,
            folderTitleSource
        });
    } else if (products != null) {
        const productNavbars: docsYml.ProductInfo[] = [];
        for (const product of products) {
            const productImageFile =
                product.image != null ? resolve(absolutePathToFernFolder, product.image) : undefined;

            if ("path" in product) {
                let navigation: docsYml.DocsNavigationConfiguration;
                const absoluteFilepathToProductFile = resolve(absolutePathToFernFolder, product.path);

                let content: unknown;
                try {
                    content = yaml.load((await readFile(absoluteFilepathToProductFile)).toString());
                } catch (error) {
                    if (error instanceof yaml.YAMLException) {
                        throw new CliError({
                            message: `Failed to parse product file ${product.path}: ${error.message}`,
                            code: CliError.Code.ParseError
                        });
                    }
                    throw error;
                }

                // Sanitize null/undefined values before parsing
                const removedPaths: string[][] = [];
                const sanitizedContent = sanitizeNullValues(content, [], removedPaths);
                if (removedPaths.length > 0) {
                    context.logger.warn(
                        `Product file ${product.path} contained null/undefined sections that were ignored: ${removedPaths.map((p) => p.join(".")).join(", ")}`
                    );
                }

                const result = docsYml.RawSchemas.Serializer.ProductFileConfig.parseOrThrow(sanitizedContent);

                // If the product has versions defined, process them
                if (product.versions != null && product.versions.length > 0) {
                    navigation = await getVersionedNavigationConfiguration({
                        versions: product.versions,
                        refScope: { type: "product", displayName: product.displayName, slug: product.slug },
                        absolutePathToFernFolder,
                        context,
                        folderTitleSource,
                        buildRefVersions
                    });
                } else {
                    // Process as a regular navigation if no versions
                    navigation = await convertNavigationConfiguration({
                        tabs: result.tabs,
                        rawNavigationConfig: result.navigation,
                        absolutePathToFernFolder,
                        absolutePathToConfig: absoluteFilepathToProductFile,
                        context,
                        folderTitleSource
                    });
                }

                productNavbars.push({
                    type: "internal",
                    profile: product.profile,
                    landingPage: parsePageConfig(result.landingPage, absoluteFilepathToProductFile),
                    product: product.displayName,
                    navigation,
                    slug: product.slug,
                    subtitle: product.subtitle,
                    icon: resolveIconPath(product.icon, absolutePathToConfig) || "fa-solid fa-code",
                    image: productImageFile,
                    viewers: parseRoles(product.viewers),
                    orphaned: product.orphaned,
                    featureFlags: convertFeatureFlag(product.featureFlag),
                    announcement: product.announcement,
                    ogBackgroundImage:
                        product.ogBackgroundImage != null
                            ? resolve(absolutePathToFernFolder, product.ogBackgroundImage)
                            : undefined
                });
            } else if ("href" in product && product.href != null) {
                productNavbars.push({
                    type: "external",
                    product: product.displayName,
                    href: product.href,
                    target: product.target,
                    subtitle: product.subtitle,
                    icon: resolveIconPath(product.icon, absolutePathToConfig) || "fa-solid fa-code",
                    image: productImageFile,
                    viewers: parseRoles(product.viewers),
                    orphaned: product.orphaned,
                    featureFlags: convertFeatureFlag(product.featureFlag)
                });
            } else {
                throw new CliError({
                    message: `Invalid product configuration: product must have either 'path' or valid 'href' property`,
                    code: CliError.Code.ConfigError
                });
            }
        }

        return {
            type: "productgroup",
            products: productNavbars,
            changelog:
                rootChangelog != null
                    ? await convertChangelogConfiguration({ rawConfig: rootChangelog, absolutePathToConfig })
                    : undefined
        };
    } else if (versions != null) {
        return await getVersionedNavigationConfiguration({
            versions,
            refScope: { type: "site" },
            absolutePathToFernFolder,
            context,
            folderTitleSource,
            buildRefVersions
        });
    }
    throw new CliError({
        message: "Unexpected. Docs have neither navigation or versions defined.",
        code: CliError.Code.ConfigError
    });
}

function convertFeatureFlag(
    flag: docsYml.RawSchemas.FeatureFlagConfiguration | undefined
): CjsFdrSdk.navigation.latest.FeatureFlagOptions[] | undefined {
    if (flag == null) {
        return undefined;
    }
    if (typeof flag === "string") {
        return [
            {
                flag,
                match: true,
                fallbackValue: undefined
            }
        ];
    } else if (Array.isArray(flag)) {
        return flag.map((flagItem) => ({
            flag: flagItem.flag,
            match: flagItem.match,
            fallbackValue: flagItem.fallbackValue
        }));
    } else {
        return [
            {
                flag: flag.flag,
                match: flag.match ?? true,
                fallbackValue: flag.fallbackValue
            }
        ];
    }
}

async function convertTypographyConfiguration({
    rawTypography,
    absoluteFilepathToDocsConfig
}: {
    rawTypography: docsYml.RawSchemas.DocsTypographyConfig;
    absoluteFilepathToDocsConfig: AbsoluteFilePath;
}): Promise<docsYml.TypographyConfig> {
    return {
        headingsFont:
            rawTypography.headingsFont != null
                ? await convertFontConfig({
                      rawFontConfig: rawTypography.headingsFont,
                      absoluteFilepathToDocsConfig
                  })
                : undefined,
        bodyFont:
            rawTypography.bodyFont != null
                ? await convertFontConfig({
                      rawFontConfig: rawTypography.bodyFont,
                      absoluteFilepathToDocsConfig
                  })
                : undefined,
        codeFont:
            rawTypography.codeFont != null
                ? await convertFontConfig({
                      rawFontConfig: rawTypography.codeFont,
                      absoluteFilepathToDocsConfig
                  })
                : undefined
    };
}

async function convertFontConfig({
    rawFontConfig,
    absoluteFilepathToDocsConfig
}: {
    rawFontConfig: docsYml.RawSchemas.FontConfig;
    absoluteFilepathToDocsConfig: AbsoluteFilePath;
}): Promise<docsYml.FontConfig> {
    return {
        name: rawFontConfig.name,
        variants: await constructVariants(rawFontConfig, absoluteFilepathToDocsConfig),
        display: rawFontConfig.display,
        fallback: rawFontConfig.fallback,
        fontVariationSettings: rawFontConfig.fontVariationSettings
    };
}

function constructVariants(
    rawFontConfig: docsYml.RawSchemas.FontConfig,
    absoluteFilepathToDocsConfig: AbsoluteFilePath
): Promise<docsYml.FontConfig["variants"]> {
    const variants: docsYml.RawSchemas.FontConfigVariant[] = [];

    if (rawFontConfig.path != null) {
        variants.push({
            path: rawFontConfig.path,
            weight: rawFontConfig.weight,
            style: rawFontConfig.style
        });
    }

    rawFontConfig.paths?.forEach((rawVariant) => {
        if (typeof rawVariant === "string") {
            variants.push({
                path: rawVariant,
                weight: rawFontConfig.weight,
                style: rawFontConfig.style
            });
        } else {
            variants.push({
                path: rawVariant.path,
                weight: rawVariant.weight ?? rawFontConfig.weight,
                style: rawVariant.style ?? rawFontConfig.style
            });
        }
    });

    return Promise.all(
        variants.map(async (rawVariant) => ({
            absolutePath: resolveFilepath(rawVariant.path, absoluteFilepathToDocsConfig),
            weight: parseWeight(rawVariant.weight),
            style: rawVariant.style
        }))
    );
}

function parseWeight(weight: string | number | undefined): string[] | undefined {
    if (weight == null) {
        return undefined;
    }

    if (typeof weight === "number") {
        return [weight.toString()];
    }

    const weights = weight
        .split(/\D+/)
        .filter(
            (item) => item !== "" && ["100", "200", "300", "400", "500", "600", "700", "800", "900"].includes(item)
        );

    return weights;
}

async function convertNavigationTabConfiguration({
    tabs,
    item,
    tabMenuMemberItems,
    absolutePathToFernFolder,
    absolutePathToConfig,
    context,
    folderTitleSource
}: {
    tabs: Record<string, docsYml.RawSchemas.TabConfig>;
    item: docsYml.RawSchemas.TabbedNavigationItem;
    /** `navigation` entries of tab-menu members, by tab id. */
    tabMenuMemberItems: Map<string, docsYml.RawSchemas.TabbedNavigationItem>;
    absolutePathToFernFolder: AbsoluteFilePath;
    absolutePathToConfig: AbsoluteFilePath;
    context: TaskContext;
    folderTitleSource?: docsYml.RawSchemas.TitleSource;
}): Promise<docsYml.TabbedNavigation> {
    const tab = tabs[item.tab];
    if (tab == null) {
        throw new CliError({
            message: `Tab ${item.tab} is not defined in the tabs config.`,
            code: CliError.Code.ConfigError
        });
    }

    const convertLayout = (layout: docsYml.RawSchemas.NavigationItem[]) =>
        Promise.all(
            layout.map((layoutItem) =>
                convertNavigationItem({
                    rawConfig: layoutItem,
                    absolutePathToFernFolder,
                    absolutePathToConfig,
                    context,
                    folderTitleSource
                })
            )
        );
    const convertLink = (link: docsYml.RawSchemas.LinkConfiguration): docsYml.TabVariantMenuEntry.Link => ({
        type: "link",
        title: link.link,
        href: link.href,
        icon: resolveIconPath(link.icon, absolutePathToConfig),
        target: link.target
    });
    const convertVariant = async (
        variant: Omit<docsYml.RawSchemas.TabVariant, "layout">,
        layout: docsYml.RawSchemas.NavigationItem[],
        nestedVariants: docsYml.NestedTabVariants | undefined,
        tabId?: string
    ): Promise<docsYml.TabVariant> => ({
        title: variant.title,
        subtitle: variant.subtitle,
        icon: resolveIconPath(variant.icon, absolutePathToConfig),
        layout: await convertLayout(layout),
        slug: variant.slug,
        skipUrlSlug: variant.skipSlug,
        profile: variant.profile,
        hidden: variant.hidden,
        default: variant.default,
        viewers: parseRoles(variant.viewers),
        orphaned: variant.orphaned,
        featureFlags: convertFeatureFlag(variant.featureFlag),
        nestedVariants,
        tabId
    });
    // `variants` is built from the same TabVariant objects as `menu`, so the resolver can match them by identity.
    const variantsInMenu = (menu: docsYml.TabVariantMenuItem[]): docsYml.TabVariant[] =>
        menu
            .flatMap((entry) => (entry.type === "group" ? entry.children : [entry]))
            .flatMap((entry) => (entry.type === "variant" ? [entry.variant] : []));
    const menuOrUndefined = (menu: docsYml.TabVariantMenuItem[]) =>
        menu.some((entry) => entry.type !== "variant") ? menu : undefined;
    const convertVariantsList = async (
        items: docsYml.RawSchemas.TabVariantItem[]
    ): Promise<docsYml.NestedTabVariants> => {
        const convertEntry = async (entry: docsYml.RawTabVariantListItem): Promise<docsYml.TabVariantMenuEntry> => {
            if (docsYml.isRawTabVariantLink(entry)) {
                return convertLink(entry);
            }
            // A group can't nest inside a group; the schema only allows variants and links there.
            if ("group" in entry) {
                throw new CliError({
                    message: `Tab ${item.tab}: variant groups can't be nested inside other groups.`,
                    code: CliError.Code.ConfigError
                });
            }
            return { type: "variant", variant: await convertVariant(entry, entry.layout, undefined) };
        };
        const menu: docsYml.TabVariantMenuItem[] = await Promise.all(
            items.map(async (entry): Promise<docsYml.TabVariantMenuItem> => {
                if (docsYml.isRawTabVariantGroup(entry)) {
                    return {
                        type: "group",
                        title: entry.group,
                        children: await Promise.all(entry.items.map(convertEntry))
                    };
                }
                return convertEntry(entry);
            })
        );
        return { variants: variantsInMenu(menu), columnHeight: undefined, menu: menuOrUndefined(menu) };
    };
    const convertTabMenuMember = async (
        member: docsYml.RawSchemas.TabMenuTab
    ): Promise<docsYml.TabVariantMenuEntry.Variant> => {
        const memberItem = tabMenuMemberItems.get(member.tab);
        if (memberItem == null) {
            throw new CliError({
                message: `Tab ${member.tab} in the tab-menu of ${item.tab} has no entry in navigation.`,
                code: CliError.Code.ConfigError
            });
        }
        const variant = { ...member, title: member.displayName };
        if (docsYml.isRawTabWithVariantLayouts(memberItem)) {
            const nested = await convertVariantsList(memberItem.variants);
            return { type: "variant", variant: await convertVariant(variant, [], nested, member.tab) };
        }
        if (tabbedNavigationItemHasLayout(memberItem)) {
            return {
                type: "variant",
                variant: await convertVariant(variant, memberItem.layout, undefined, member.tab)
            };
        }
        throw new CliError({
            message: `Tab ${member.tab} in the tab-menu of ${item.tab} needs a layout or variants in navigation.`,
            code: CliError.Code.ConfigError
        });
    };
    const convertTabMenu = (entries: docsYml.RawSchemas.TabMenuEntry[]): Promise<docsYml.TabVariantMenuItem[]> =>
        Promise.all(
            entries.map(async (entry): Promise<docsYml.TabVariantMenuItem> => {
                if (docsYml.isRawTabMenuGroup(entry)) {
                    return {
                        type: "group",
                        title: entry.group,
                        children: await Promise.all(
                            entry.tabs.map((child) =>
                                docsYml.isRawTabMenuLink(child)
                                    ? Promise.resolve(convertLink(child))
                                    : convertTabMenuMember(child)
                            )
                        )
                    };
                }
                return docsYml.isRawTabMenuLink(entry) ? convertLink(entry) : convertTabMenuMember(entry);
            })
        );

    if (tab.tabMenu != null || docsYml.isRawTabWithVariantLayouts(item)) {
        let child: docsYml.TabbedNavigationChild.Variants;
        if (tab.tabMenu != null) {
            if (docsYml.isRawTabWithVariantLayouts(item) || tabbedNavigationItemHasLayout(item)) {
                throw new CliError({
                    message: `Tab ${item.tab} has a tab-menu, so its navigation entry can't also have a layout or variants.`,
                    code: CliError.Code.ConfigError
                });
            }
            const menu = await convertTabMenu(tab.tabMenu);
            child = {
                type: "variants",
                variants: variantsInMenu(menu),
                location: "tab",
                columnHeight: tab.tabMenuColumnHeight ?? undefined,
                menu: menuOrUndefined(menu)
            };
        } else if (docsYml.isRawTabWithVariantLayouts(item)) {
            const { variants, columnHeight, menu } = await convertVariantsList(item.variants);
            child = { type: "variants", variants, location: "sidebar", columnHeight, menu };
        } else {
            throw new CliError({ message: `Tab ${item.tab} has no variants.`, code: CliError.Code.InternalError });
        }
        return {
            title: tab.displayName,
            icon: resolveIconPath(tab.icon, absolutePathToConfig),
            slug: tab.slug,
            skipUrlSlug: tab.skipSlug,
            profile: tab.profile,
            hidden: tab.hidden,
            child,
            viewers: parseRoles(tab.viewers),
            orphaned: tab.orphaned,
            featureFlags: convertFeatureFlag(tab.featureFlag)
        };
    }

    if (tabbedNavigationItemHasLayout(item)) {
        const layout = await Promise.all(
            item.layout.map((item) =>
                convertNavigationItem({
                    rawConfig: item,
                    absolutePathToFernFolder,
                    absolutePathToConfig,
                    context,
                    folderTitleSource
                })
            )
        );
        return {
            title: tab.displayName,
            icon: resolveIconPath(tab.icon, absolutePathToConfig),
            slug: tab.slug,
            skipUrlSlug: tab.skipSlug,
            profile: tab.profile,
            hidden: tab.hidden,
            child: {
                type: "layout",
                layout
            },
            viewers: parseRoles(tab.viewers),
            orphaned: tab.orphaned,
            featureFlags: convertFeatureFlag(tab.featureFlag)
        };
    }

    if (tab.href != null) {
        return {
            title: tab.displayName,
            icon: resolveIconPath(tab.icon, absolutePathToConfig),
            slug: tab.slug,
            skipUrlSlug: tab.skipSlug,
            profile: tab.profile,
            hidden: tab.hidden,
            child: {
                type: "link",
                href: tab.href,
                target: tab.target
            },
            viewers: parseRoles(tab.viewers),
            orphaned: tab.orphaned,
            featureFlags: convertFeatureFlag(tab.featureFlag)
        };
    }

    const changelogPath = docsYml.getChangelogFolderFromTabConfig(tab);
    if (changelogPath != null) {
        return {
            title: tab.displayName,
            icon: resolveIconPath(tab.icon, absolutePathToConfig),
            slug: tab.slug,
            skipUrlSlug: tab.skipSlug,
            profile: tab.profile,
            hidden: tab.hidden,
            child: {
                type: "changelog",
                changelog: await listFiles(resolveFilepath(changelogPath, absolutePathToConfig), "{md,mdx}"),
                subscribe: convertChangelogSubscribe(tab.subscribe)
            },
            viewers: parseRoles(tab.viewers),
            orphaned: tab.orphaned,
            featureFlags: convertFeatureFlag(tab.featureFlag)
        };
    }

    assertNever(tab as never);
}

async function convertNavigationConfiguration({
    tabs = {},
    rawNavigationConfig,
    absolutePathToFernFolder,
    absolutePathToConfig,
    context,
    folderTitleSource
}: {
    tabs?: Record<string, docsYml.RawSchemas.TabConfig>;
    rawNavigationConfig: docsYml.RawSchemas.NavigationConfig;
    absolutePathToFernFolder: AbsoluteFilePath;
    absolutePathToConfig: AbsoluteFilePath;
    context: TaskContext;
    folderTitleSource?: docsYml.RawSchemas.TitleSource;
}): Promise<docsYml.UntabbedDocsNavigation | docsYml.TabbedDocsNavigation> {
    if (isTabbedNavigationConfig(rawNavigationConfig)) {
        const tabMenuMemberships = docsYml.getRawTabMenuMemberships(tabs);
        const isTabMenuMember = (item: docsYml.RawSchemas.TabbedNavigationItem) =>
            tabs?.[item.tab] == null && tabMenuMemberships.has(item.tab);
        const tabMenuMemberItems = new Map(
            rawNavigationConfig.filter(isTabMenuMember).map((item) => [item.tab, item] as const)
        );
        const tabbedNavigationItems = await Promise.all(
            rawNavigationConfig
                .filter((item) => !isTabMenuMember(item))
                .map((item) =>
                    convertNavigationTabConfiguration({
                        tabs,
                        item,
                        tabMenuMemberItems,
                        absolutePathToFernFolder,
                        absolutePathToConfig,
                        context,
                        folderTitleSource
                    })
                )
        );
        return {
            type: "tabbed",
            items: tabbedNavigationItems
        };
    } else {
        return {
            type: "untabbed",
            items: await Promise.all(
                rawNavigationConfig.map((item) =>
                    convertNavigationItem({
                        rawConfig: item,
                        absolutePathToFernFolder,
                        absolutePathToConfig,
                        context,
                        folderTitleSource
                    })
                )
            )
        };
    }
}

const DEFAULT_CHANGELOG_TITLE = "Changelog";

async function expandFolderConfiguration({
    rawConfig,
    absolutePathToFernFolder,
    absolutePathToConfig,
    context,
    folderTitleSource
}: {
    rawConfig: docsYml.RawSchemas.FolderConfiguration;
    absolutePathToFernFolder: AbsoluteFilePath;
    absolutePathToConfig: AbsoluteFilePath;
    context: TaskContext;
    folderTitleSource?: docsYml.RawSchemas.TitleSource;
}): Promise<docsYml.DocsNavigationItem> {
    const folderPath = resolveFilepath(rawConfig.folder, absolutePathToConfig);

    if (!(await doesPathExist(folderPath))) {
        context.failAndThrow(`Folder not found: ${rawConfig.folder}`, undefined, {
            code: CliError.Code.ConfigError
        });
    }

    validateCollapsibleConfig({
        context,
        sectionTitle: rawConfig.folder,
        collapsed: rawConfig.collapsed ?? undefined,
        collapsible: rawConfig.collapsible ?? undefined,
        collapsedByDefault: rawConfig.collapsedByDefault ?? undefined
    });

    const effectiveTitleSource = rawConfig.titleSource ?? folderTitleSource;

    const contents = await buildNavigationForDirectory({
        directoryPath: folderPath,
        titleSource: effectiveTitleSource
    });

    const indexPage = contents.find(
        (item) =>
            item.type === "page" &&
            (item.slug === "index" ||
                item.absolutePath.toLowerCase().endsWith("/index.mdx") ||
                item.absolutePath.toLowerCase().endsWith("/index.md"))
    );

    const filteredContents = indexPage ? contents.filter((item) => item !== indexPage) : contents;

    const folderName = path.basename(folderPath);
    const indexFrontmatterTitle =
        effectiveTitleSource === "frontmatter" && indexPage?.type === "page"
            ? (await getFrontmatterMetadata({ absolutePath: indexPage.absolutePath })).title
            : undefined;
    const title = rawConfig.title ?? indexFrontmatterTitle ?? nameToTitle({ name: folderName });
    const slug = rawConfig.slug ?? nameToSlug({ name: folderName });

    return {
        type: "section",
        title,
        icon: resolveIconPath(rawConfig.icon, absolutePathToConfig),
        contents: filteredContents,
        slug,
        collapsed: rawConfig.collapsed ?? undefined,
        collapsible: rawConfig.collapsible ?? undefined,
        collapsedByDefault: rawConfig.collapsedByDefault ?? undefined,
        hidden: rawConfig.hidden ?? undefined,
        skipUrlSlug: rawConfig.skipSlug ?? false,
        overviewAbsolutePath: indexPage?.type === "page" ? indexPage.absolutePath : undefined,
        viewers: parseRoles(rawConfig.viewers),
        orphaned: rawConfig.orphaned,
        featureFlags: convertFeatureFlag(rawConfig.featureFlag),
        availability: rawConfig.availability
    };
}

async function convertNavigationItem({
    rawConfig: rawConfigInput,
    absolutePathToFernFolder,
    absolutePathToConfig,
    context,
    folderTitleSource
}: {
    rawConfig: docsYml.RawSchemas.NavigationItem;
    absolutePathToFernFolder: AbsoluteFilePath;
    absolutePathToConfig: AbsoluteFilePath;
    context: TaskContext;
    folderTitleSource?: docsYml.RawSchemas.TitleSource;
}): Promise<docsYml.DocsNavigationItem> {
    const rawConfig = normalizeNavigationItem(rawConfigInput);

    if (isRawPageConfig(rawConfig)) {
        return parsePageConfig(rawConfig, absolutePathToConfig);
    }
    if (isRawSectionConfig(rawConfig)) {
        validateCollapsibleConfig({
            context,
            sectionTitle: rawConfig.section,
            collapsed: rawConfig.collapsed ?? undefined,
            collapsible: rawConfig.collapsible ?? undefined,
            collapsedByDefault: rawConfig.collapsedByDefault ?? undefined
        });
        return {
            type: "section",
            title: rawConfig.section,
            icon: resolveIconPath(rawConfig.icon, absolutePathToConfig),
            contents: await Promise.all(
                rawConfig.contents.map((item) =>
                    convertNavigationItem({
                        rawConfig: item,
                        absolutePathToFernFolder,
                        absolutePathToConfig,
                        context,
                        folderTitleSource
                    })
                )
            ),
            slug: rawConfig.slug ?? undefined,
            collapsed: rawConfig.collapsed ?? undefined,
            collapsible: rawConfig.collapsible ?? undefined,
            collapsedByDefault: rawConfig.collapsedByDefault ?? undefined,
            hidden: rawConfig.hidden ?? undefined,
            profile: rawConfig.profile,
            skipUrlSlug: rawConfig.skipSlug ?? false,
            overviewAbsolutePath: resolveFilepath(rawConfig.path, absolutePathToConfig),
            viewers: parseRoles(rawConfig.viewers),
            orphaned: rawConfig.orphaned,
            featureFlags: convertFeatureFlag(rawConfig.featureFlag),
            availability: rawConfig.availability
        };
    }
    if (isRawApiSectionConfig(rawConfig)) {
        return {
            type: "apiSection",
            openrpc: rawConfig.openrpc,
            title: rawConfig.api,
            icon: resolveIconPath(rawConfig.icon, absolutePathToConfig),
            apiName: rawConfig.apiName ?? undefined,
            specs: rawConfig.specs?.map((spec) => ({
                type: spec.type,
                absolutePath: resolveFilepath(spec.path, absolutePathToConfig),
                namespace: spec.namespace ?? undefined,
                absoluteOverlayPaths:
                    spec.overlays == null ? [] : [resolveFilepath(spec.overlays, absolutePathToConfig)],
                absoluteOverridePaths:
                    spec.overrides?.map((override) => resolveFilepath(override, absolutePathToConfig)) ?? [],
                settings:
                    spec.settings == null
                        ? undefined
                        : {
                              ...spec.settings,
                              ...(spec.settings.errorResponses == null
                                  ? {}
                                  : {
                                        errorResponses: {
                                            ...spec.settings.errorResponses,
                                            schema:
                                                typeof spec.settings.errorResponses.schema === "string"
                                                    ? resolveFilepath(
                                                          spec.settings.errorResponses.schema,
                                                          absolutePathToConfig
                                                      )
                                                    : spec.settings.errorResponses.schema
                                        }
                                    })
                          }
            })),
            audiences:
                rawConfig.audiences != null
                    ? { type: "select", audiences: parseAudiences(rawConfig.audiences) ?? [] }
                    : { type: "all" },
            availability: rawConfig.availability,
            showErrors: rawConfig.displayErrors ?? true,
            tagDescriptionPages: rawConfig.tagDescriptionPages ?? false,
            snippetsConfiguration:
                rawConfig.snippets != null
                    ? convertSnippetsConfiguration({ rawConfig: rawConfig.snippets })
                    : undefined,
            postman: rawConfig.postman,
            navigation:
                rawConfig.layout?.flatMap((item) => parseApiReferenceLayoutItem(item, absolutePathToConfig, context)) ??
                [],
            overviewAbsolutePath: resolveFilepath(rawConfig.summary, absolutePathToConfig),
            collapsed: rawConfig.collapsed ?? undefined,
            hidden: rawConfig.hidden ?? undefined,
            slug: rawConfig.slug,
            skipUrlSlug: rawConfig.skipSlug ?? false,
            flattened: rawConfig.flattened ?? false,
            alphabetized: rawConfig.alphabetized ?? false,
            sortByAvailability: rawConfig.sortByAvailability,
            paginated: rawConfig.paginated ?? false,
            showScopes: rawConfig.showScopes ?? false,
            types: rawConfig.types ?? false,
            playground: rawConfig.playground,
            viewers: parseRoles(rawConfig.viewers),
            orphaned: rawConfig.orphaned,
            featureFlags: convertFeatureFlag(rawConfig.featureFlag)
        };
    }
    if (isRawLinkConfig(rawConfig)) {
        return {
            type: "link",
            text: rawConfig.link,
            url: rawConfig.href,
            icon: resolveIconPath(rawConfig.icon, absolutePathToConfig),
            target: rawConfig.target
        };
    }
    if (isRawChangelogConfig(rawConfig)) {
        return await convertChangelogConfiguration({ rawConfig, absolutePathToConfig });
    }
    if (isRawFolderConfig(rawConfig)) {
        return await expandFolderConfiguration({
            rawConfig,
            absolutePathToFernFolder,
            absolutePathToConfig,
            context,
            folderTitleSource
        });
    }
    if (isRawLibraryReferenceConfig(rawConfig)) {
        return {
            type: "librarySection",
            libraryName: rawConfig.library,
            title: rawConfig.title ?? undefined,
            slug: rawConfig.slug ?? undefined,
            viewers: parseRoles(rawConfig.viewers),
            orphaned: rawConfig.orphaned,
            featureFlags: convertFeatureFlag(rawConfig.featureFlag)
        };
    }
    assertNever(rawConfig);
}

function parsePageConfig(
    item: docsYml.RawSchemas.PageConfiguration,
    absolutePathToConfig: AbsoluteFilePath
): docsYml.DocsNavigationItem.Page;
function parsePageConfig(
    item: docsYml.RawSchemas.PageConfiguration | undefined,
    absolutePathToConfig: AbsoluteFilePath
): docsYml.DocsNavigationItem.Page | undefined;
function parsePageConfig(
    item: docsYml.RawSchemas.PageConfiguration | undefined,
    absolutePathToConfig: AbsoluteFilePath
): docsYml.DocsNavigationItem.Page | undefined {
    if (item == null) {
        return undefined;
    }
    return {
        type: "page",
        title: item.page,
        absolutePath: resolveFilepath(item.path, absolutePathToConfig),
        slug: item.slug,
        icon: resolveIconPath(item.icon, absolutePathToConfig),
        hidden: item.hidden,
        noindex: item.noindex,
        profile: item.profile,
        viewers: parseRoles(item.viewers),
        orphaned: item.orphaned,
        featureFlags: convertFeatureFlag(item.featureFlag),
        availability: item.availability
    };
}

function parseApiReferenceLayoutItem(
    item: docsYml.RawSchemas.ApiReferenceLayoutItem,
    absolutePathToConfig: AbsoluteFilePath,
    context?: TaskContext
): docsYml.ParsedApiReferenceLayoutItem[] {
    if (typeof item === "string") {
        return [{ type: "item", value: item }];
    }

    if (isRawPageConfig(item)) {
        return [parsePageConfig(item, absolutePathToConfig)];
    } else if (isRawLinkConfig(item)) {
        return [
            {
                type: "link",
                text: item.link,
                url: item.href,
                icon: resolveIconPath(item.icon, absolutePathToConfig),
                target: item.target
            }
        ];
    } else if (isRawApiRefSectionConfiguration(item)) {
        if (context != null) {
            validateCollapsibleConfig({
                context,
                sectionTitle: item.section,
                collapsed: item.collapsed ?? undefined,
                collapsible: item.collapsible ?? undefined,
                collapsedByDefault: item.collapsedByDefault ?? undefined
            });
        }
        return [
            {
                type: "section",
                title: item.section,
                referencedSubpackages: item.referencedPackages ?? [],
                overviewAbsolutePath: resolveFilepath(item.summary, absolutePathToConfig),
                contents:
                    item.contents?.flatMap((value) =>
                        parseApiReferenceLayoutItem(value, absolutePathToConfig, context)
                    ) ?? [],
                slug: item.slug,
                hidden: item.hidden,
                skipUrlSlug: item.skipSlug,
                collapsed: item.collapsed ?? undefined,
                collapsible: item.collapsible ?? undefined,
                collapsedByDefault: item.collapsedByDefault ?? undefined,
                availability: item.availability,
                icon: resolveIconPath(item.icon, absolutePathToConfig),
                playground: item.playground,
                viewers: parseRoles(item.viewers),
                orphaned: item.orphaned,
                featureFlags: convertFeatureFlag(item.featureFlag)
            }
        ];
    } else if (isRawApiRefEndpointConfiguration(item)) {
        return [
            {
                type: "endpoint",
                endpoint: item.endpoint,
                title: item.title,
                icon: resolveIconPath(item.icon, absolutePathToConfig),
                slug: item.slug,
                hidden: item.hidden,
                availability: item.availability,
                playground: item.playground,
                viewers: parseRoles(item.viewers),
                orphaned: item.orphaned,
                featureFlags: convertFeatureFlag(item.featureFlag)
            }
        ];
    } else if (isRawApiRefOperationConfiguration(item)) {
        return [
            {
                type: "operation",
                operation: item.operation,
                title: item.title,
                slug: item.slug,
                hidden: item.hidden,
                availability: item.availability,
                viewers: parseRoles(item.viewers),
                orphaned: item.orphaned,
                featureFlags: convertFeatureFlag(item.featureFlag)
            }
        ];
    }
    return Object.entries(item).map(([key, value]): docsYml.ParsedApiReferenceLayoutItem.Package => {
        if (isRawApiRefPackageConfiguration(value)) {
            return {
                type: "package",
                title: value.title,
                package: key,
                overviewAbsolutePath: resolveFilepath(value.summary, absolutePathToConfig),
                contents:
                    value.contents?.flatMap((value) =>
                        parseApiReferenceLayoutItem(value, absolutePathToConfig, context)
                    ) ?? [],
                slug: value.slug,
                hidden: value.hidden,
                skipUrlSlug: value.skipSlug,
                icon: resolveIconPath(value.icon, absolutePathToConfig),
                playground: value.playground,
                availability: value.availability,
                viewers: parseRoles(value.viewers),
                orphaned: value.orphaned,
                featureFlags: convertFeatureFlag(value.featureFlag)
            };
        }
        return {
            type: "package",
            title: undefined,
            package: key,
            overviewAbsolutePath: undefined,
            contents: value.flatMap((value) => parseApiReferenceLayoutItem(value, absolutePathToConfig, context)),
            hidden: false,
            slug: undefined,
            skipUrlSlug: false,
            icon: undefined,
            playground: undefined,
            availability: undefined,
            viewers: undefined,
            orphaned: undefined,
            featureFlags: undefined
        };
    });
}

function convertSnippetsConfiguration({
    rawConfig
}: {
    rawConfig: docsYml.RawSchemas.SnippetsConfiguration;
}): docsYml.DocsNavigationItem.SnippetsConfiguration {
    return {
        python: rawConfig.python,
        typescript: rawConfig.typescript,
        go: rawConfig.go,
        java: rawConfig.java,
        ruby: rawConfig.ruby,
        csharp: rawConfig.csharp,
        php: rawConfig.php,
        swift: rawConfig.swift,
        cli: rawConfig.cli
    };
}

function isRawPageConfig(item: unknown): item is docsYml.RawSchemas.PageConfiguration {
    return isPlainObject(item) && typeof item.page === "string" && typeof item.path === "string";
}

function isRawSectionConfig(item: docsYml.RawSchemas.NavigationItem): item is docsYml.RawSchemas.SectionConfiguration {
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
    return (item as docsYml.RawSchemas.SectionConfiguration).section != null;
}

function isRawApiSectionConfig(
    item: docsYml.RawSchemas.NavigationItem
): item is docsYml.RawSchemas.ApiReferenceConfiguration {
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
    return (item as docsYml.RawSchemas.ApiReferenceConfiguration).api != null;
}

function isRawLinkConfig(item: unknown): item is docsYml.RawSchemas.LinkConfiguration {
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
    docsYml.RawSchemas;
    return isPlainObject(item) && typeof item.link === "string" && typeof item.href === "string";
}

function isRawChangelogConfig(item: unknown): item is docsYml.RawSchemas.ChangelogConfiguration {
    return isPlainObject(item) && typeof item.changelog === "string";
}

async function convertChangelogConfiguration({
    rawConfig,
    absolutePathToConfig
}: {
    rawConfig: docsYml.RawSchemas.ChangelogConfiguration;
    absolutePathToConfig: AbsoluteFilePath;
}): Promise<docsYml.DocsNavigationItem.Changelog> {
    return {
        type: "changelog",
        changelog: await listFiles(resolveFilepath(rawConfig.changelog, absolutePathToConfig), "{md,mdx}"),
        hidden: rawConfig.hidden ?? false,
        icon: resolveIconPath(rawConfig.icon, absolutePathToConfig),
        title: rawConfig.title ?? DEFAULT_CHANGELOG_TITLE,
        slug: rawConfig.slug,
        viewers: parseRoles(rawConfig.viewers),
        orphaned: rawConfig.orphaned,
        featureFlags: convertFeatureFlag(rawConfig.featureFlag),
        subscribe: convertChangelogSubscribe(rawConfig.subscribe)
    };
}

function convertChangelogSubscribe(
    raw: docsYml.RawSchemas.ChangelogSubscribeConfig | undefined
): docsYml.ChangelogSubscribe | undefined {
    const href = raw?.href.trim();
    if (raw == null || href == null || href.length === 0) {
        return undefined;
    }
    return { label: raw.label?.trim() || undefined, href };
}

function isRawBlogConfig(item: unknown): item is docsYml.RawSchemas.BlogConfiguration {
    return isPlainObject(item) && typeof item.blog === "string";
}

function normalizeNavigationItem(
    rawConfig: docsYml.RawSchemas.NavigationItem
): Exclude<docsYml.RawSchemas.NavigationItem, docsYml.RawSchemas.BlogConfiguration> {
    if (!isRawBlogConfig(rawConfig)) {
        return rawConfig;
    }

    const { blog, ...rest } = rawConfig;
    return {
        ...rest,
        changelog: blog,
        title: rawConfig.title ?? docsYml.DEFAULT_BLOG_TITLE
    };
}

function isRawFolderConfig(item: unknown): item is docsYml.RawSchemas.FolderConfiguration {
    return isPlainObject(item) && typeof item.folder === "string";
}

function isRawLibraryReferenceConfig(item: unknown): item is docsYml.RawSchemas.LibraryReferenceConfiguration {
    return isPlainObject(item) && typeof item.library === "string";
}

function isGitLibraryInput(
    input: docsYml.RawSchemas.LibraryInputConfiguration
): input is docsYml.RawSchemas.GitLibraryInputSchema {
    return "git" in input;
}

function parseLibrariesConfiguration(
    libraries: Record<string, docsYml.RawSchemas.LibraryConfiguration> | undefined
): Record<string, docsYml.ParsedLibraryConfiguration> | undefined {
    if (libraries == null) {
        return undefined;
    }
    const result: Record<string, docsYml.ParsedLibraryConfiguration> = {};
    for (const [name, config] of Object.entries(libraries)) {
        const input: docsYml.ParsedLibraryInputConfiguration = isGitLibraryInput(config.input)
            ? { type: "git", git: config.input.git, subpath: config.input.subpath, ref: config.input.ref }
            : { type: "path", path: config.input.path };
        result[name] = {
            input,
            output: {
                path: config.output.path
            },
            lang: config.lang
        };
    }
    return result;
}

function isRawApiRefSectionConfiguration(item: unknown): item is docsYml.RawSchemas.ApiReferenceSectionConfiguration {
    return isPlainObject(item) && typeof item.section === "string" && Array.isArray(item.contents);
}

function isRawApiRefEndpointConfiguration(item: unknown): item is docsYml.RawSchemas.ApiReferenceEndpointConfiguration {
    return isPlainObject(item) && typeof item.endpoint === "string";
}

function isRawApiRefOperationConfiguration(
    item: unknown
): item is docsYml.RawSchemas.ApiReferenceOperationConfiguration {
    return isPlainObject(item) && typeof item.operation === "string";
}

function isRawApiRefPackageConfiguration(
    item: docsYml.RawSchemas.ApiReferencePackageConfiguration
): item is docsYml.RawSchemas.ApiReferencePackageConfigurationWithOptions {
    return !Array.isArray(item);
}

export function resolveFilepath(unresolvedFilepath: string, absolutePath: AbsoluteFilePath): AbsoluteFilePath;
export function resolveFilepath(
    unresolvedFilepath: string | undefined,
    absolutePath: AbsoluteFilePath
): AbsoluteFilePath | undefined;
export function resolveFilepath(
    unresolvedFilepath: string | undefined,
    absoluteFilepathToDocsConfig: AbsoluteFilePath
): AbsoluteFilePath | undefined {
    if (unresolvedFilepath == null) {
        return undefined;
    }
    return resolve(dirname(absoluteFilepathToDocsConfig), unresolvedFilepath);
}

function isTabbedNavigationConfig(
    navigationConfig: docsYml.RawSchemas.NavigationConfig
): navigationConfig is docsYml.RawSchemas.TabbedNavigationConfig {
    return (
        Array.isArray(navigationConfig) &&
        navigationConfig.length > 0 &&
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
        (navigationConfig[0] as docsYml.RawSchemas.TabbedNavigationItem).tab != null
    );
}

function convertNavbarLinks(
    navbarLinks: docsYml.RawSchemas.NavbarLink[] | undefined,
    absoluteFilepathToDocsConfig: AbsoluteFilePath
): CjsFdrSdk.docs.v1.commons.NavbarLink[] | undefined {
    return navbarLinks?.map((navbarLink): WithoutQuestionMarks<CjsFdrSdk.docs.v1.commons.NavbarLink> => {
        if (navbarLink.type === "github") {
            // Handle GitHub navbar links specially as they have a different structure
            const githubValue = navbarLink.value;
            if (typeof githubValue === "string") {
                return {
                    type: "github",
                    url: CjsFdrSdk.Url(githubValue),
                    viewers: undefined,
                    target: undefined
                };
            } else {
                return {
                    type: "github",
                    url: CjsFdrSdk.Url(githubValue.url),
                    viewers: convertRoleToRoleIds(githubValue.viewers),
                    target: githubValue.target
                };
            }
        }

        const viewers = convertRoleToRoleIds(navbarLink.viewers);

        if (navbarLink.type === "dropdown") {
            return {
                type: "dropdown",
                text: navbarLink.text,
                icon: resolveIconPath(navbarLink.icon, absoluteFilepathToDocsConfig),
                rightIcon: resolveIconPath(navbarLink.rightIcon, absoluteFilepathToDocsConfig),
                rounded: navbarLink.rounded,
                viewers,
                links:
                    navbarLink.links?.map((link) => ({
                        href: link.href,
                        target: link.target,
                        url: CjsFdrSdk.Url(link.url ?? link.href ?? "/"),
                        text: link.text,
                        icon: resolveIconPath(link.icon, absoluteFilepathToDocsConfig),
                        rightIcon: resolveIconPath(link.rightIcon, absoluteFilepathToDocsConfig),
                        rounded: link.rounded,
                        viewers: convertRoleToRoleIds(link.viewers)
                    })) ?? []
            };
        }

        return {
            type: navbarLink.type,
            text: navbarLink.text,
            url: CjsFdrSdk.Url(navbarLink.href ?? navbarLink.url ?? "/"),
            target: navbarLink.target,
            icon: resolveIconPath(navbarLink.icon, absoluteFilepathToDocsConfig),
            rightIcon: resolveIconPath(navbarLink.rightIcon, absoluteFilepathToDocsConfig),
            rounded: navbarLink.rounded,
            viewers
        };
    });
}

function convertRoleToRoleIds(
    role: docsYml.RawSchemas.Role | undefined
): CjsFdrSdk.docs.v1.commons.RoleId[] | undefined {
    if (role == null) {
        return undefined;
    }
    if (Array.isArray(role)) {
        return role.map((r) => CjsFdrSdk.docs.v1.commons.RoleId(r));
    }
    return [CjsFdrSdk.docs.v1.commons.RoleId(role)];
}

function convertFooterLinks(
    footerLinks: docsYml.RawSchemas.FooterLinksConfig | undefined
): CjsFdrSdk.docs.v1.commons.FooterLink[] | undefined {
    if (footerLinks == null) {
        return undefined;
    }

    const links: CjsFdrSdk.docs.v1.commons.FooterLink[] = [];

    (Object.keys(footerLinks) as (keyof docsYml.RawSchemas.FooterLinksConfig)[]).forEach((key) => {
        const link = footerLinks[key];
        if (link == null) {
            return;
        }
        links.push({ type: key, value: CjsFdrSdk.Url(link) });
    });

    if (links.length === 0) {
        return undefined;
    }

    return links;
}

async function convertMetadata(
    metadata: docsYml.RawSchemas.MetadataConfig | undefined,
    absoluteFilepathToDocsConfig: AbsoluteFilePath,
    context: TaskContext
): Promise<docsYml.ParsedMetadataConfig | undefined> {
    if (metadata == null) {
        return undefined;
    }

    warnOnMetadataConflicts(metadata, context);

    return {
        "og:site_name": metadata.ogSiteName,
        "og:title": metadata.ogTitle,
        "og:description": metadata.ogDescription,
        "og:url": metadata.ogUrl,
        "og:image": await convertFilepathOrUrl(metadata.ogImage, absoluteFilepathToDocsConfig),
        "og:image:width": metadata.ogImageWidth,
        "og:image:height": metadata.ogImageHeight,
        "og:locale": metadata.ogLocale,
        "og:logo": await convertFilepathOrUrl(metadata.ogLogo, absoluteFilepathToDocsConfig),
        "twitter:title": metadata.twitterTitle,
        "twitter:description": metadata.twitterDescription,
        "twitter:image": await convertFilepathOrUrl(metadata.twitterImage, absoluteFilepathToDocsConfig),
        "twitter:handle": metadata.twitterHandle,
        "twitter:site": metadata.twitterSite,
        "twitter:url": metadata.twitterUrl,
        "twitter:card": metadata.twitterCard,
        "og:dynamic": metadata.ogDynamic,
        "og:dynamic:background-image": await convertFilepathOrUrl(
            metadata.ogDynamicBackgroundImage,
            absoluteFilepathToDocsConfig
        ),
        "og:dynamic:text-color": metadata.ogDynamicTextColor,
        "og:dynamic:background-color": metadata.ogDynamicBackgroundColor,
        "og:dynamic:logo-color": metadata.ogDynamicLogoColor,
        "og:dynamic:show-logo": metadata.ogDynamicShowLogo,
        "og:dynamic:show-section": metadata.ogDynamicShowSection,
        "og:dynamic:show-description": metadata.ogDynamicShowDescription,
        "og:dynamic:show-url": metadata.ogDynamicShowUrl,
        "og:dynamic:show-gradient": metadata.ogDynamicShowGradient,
        nofollow: undefined,
        noindex: undefined,
        canonicalHost: metadata.canonicalHost
    };
}

/**
 * Emits non-fatal warnings when metadata settings in docs.yml interact in
 * ways that silently discard user intent (e.g. `og:image` being ignored on
 * non-homepage routes when `og:dynamic` is enabled).
 *
 * See seo.ts and og/route.tsx in fern-platform for the runtime behavior
 * these warnings describe.
 */
function warnOnMetadataConflicts(metadata: docsYml.RawSchemas.MetadataConfig, context: TaskContext): void {
    const dynamicEnabled = metadata.ogDynamic === true;

    const dynamicSettings: Array<[string, unknown]> = [
        ["og:dynamic:background-image", metadata.ogDynamicBackgroundImage],
        ["og:dynamic:text-color", metadata.ogDynamicTextColor],
        ["og:dynamic:background-color", metadata.ogDynamicBackgroundColor],
        ["og:dynamic:logo-color", metadata.ogDynamicLogoColor],
        ["og:dynamic:show-logo", metadata.ogDynamicShowLogo],
        ["og:dynamic:show-section", metadata.ogDynamicShowSection],
        ["og:dynamic:show-description", metadata.ogDynamicShowDescription],
        ["og:dynamic:show-url", metadata.ogDynamicShowUrl],
        ["og:dynamic:show-gradient", metadata.ogDynamicShowGradient]
    ];

    // 1 + 2: og:dynamic overrides og:image / twitter:image on non-home pages
    if (dynamicEnabled && metadata.ogImage != null) {
        context.logger.warn(
            "[metadata] `og:image` is only applied to the homepage when `og:dynamic: true`. All other pages show the dynamically generated image. Remove `og:image` to rely entirely on dynamic generation, or set `og:dynamic: false` to use `og:image` site-wide."
        );
    }
    if (dynamicEnabled && metadata.twitterImage != null) {
        context.logger.warn(
            "[metadata] `twitter:image` is only applied to the homepage when `og:dynamic: true`. All other pages show the dynamically generated image."
        );
    }

    // 3: og:dynamic sub-settings require og:dynamic: true
    if (!dynamicEnabled) {
        const ignored = dynamicSettings.filter(([, value]) => value != null).map(([key]) => key);
        if (ignored.length > 0) {
            context.logger.warn(
                `[metadata] The following settings require \`og:dynamic: true\` and will be ignored: ${ignored
                    .map((k) => `\`${k}\``)
                    .join(", ")}.`
            );
        }
    }

    // 4: logo-color is meaningless when logo is hidden
    if (dynamicEnabled && metadata.ogDynamicShowLogo === false && metadata.ogDynamicLogoColor != null) {
        context.logger.warn(
            "[metadata] `og:dynamic:logo-color` has no effect because `og:dynamic:show-logo: false`. Remove one or the other."
        );
    }

    // 5: orphan og:image dimensions
    if (metadata.ogImage == null && (metadata.ogImageWidth != null || metadata.ogImageHeight != null)) {
        context.logger.warn("[metadata] `og:image:width` / `og:image:height` have no effect without `og:image`.");
    }

    // 6: text-color and background-color identical would make text invisible
    if (
        dynamicEnabled &&
        typeof metadata.ogDynamicTextColor === "string" &&
        typeof metadata.ogDynamicBackgroundColor === "string" &&
        metadata.ogDynamicTextColor.trim().toLowerCase() === metadata.ogDynamicBackgroundColor.trim().toLowerCase()
    ) {
        context.logger.warn(
            `[metadata] \`og:dynamic:text-color\` and \`og:dynamic:background-color\` are both set to \`${metadata.ogDynamicTextColor}\`, which will make text invisible in generated OG images.`
        );
    }
}

async function convertFilepathOrUrl(
    value: string | undefined,
    absoluteFilepathToDocsConfig: AbsoluteFilePath
): Promise<docsYml.FilepathOrUrl | undefined> {
    if (value == null) {
        return undefined;
    }

    if (value.startsWith("http")) {
        return { type: "url", value };
    }

    const filepath = resolveFilepath(value, absoluteFilepathToDocsConfig);

    if (await doesPathExist(filepath)) {
        return { type: "filepath", value: filepath };
    }

    // If the file does not exist, fallback to a URL
    return { type: "url", value };
}

function parseRoles(raw: string | string[] | undefined): CjsFdrSdk.docs.v1.commons.RoleId[] | undefined {
    if (raw == null) {
        return undefined;
    }

    if (typeof raw === "string") {
        return [CjsFdrSdk.docs.v1.commons.RoleId(raw)];
    }

    if (raw.length === 0) {
        return undefined;
    }

    return raw.map(CjsFdrSdk.docs.v1.commons.RoleId);
}

export function parseAudiences(raw: string | string[] | undefined): string[] | undefined {
    if (raw == null) {
        return undefined;
    }

    if (typeof raw === "string") {
        return [raw];
    }

    if (raw.length === 0) {
        return undefined;
    }

    return raw;
}

function validateCollapsibleConfig({
    context,
    sectionTitle,
    collapsed,
    collapsible,
    collapsedByDefault
}: {
    context: TaskContext;
    sectionTitle: string;
    collapsed: boolean | "open-by-default" | undefined;
    collapsible: boolean | undefined;
    collapsedByDefault: boolean | undefined;
}): void {
    if (collapsible != null && collapsed != null) {
        context.failAndThrow(
            `Section "${sectionTitle}": cannot use both "collapsible" and the deprecated "collapsed" property. ` +
                `Please use "collapsible" and "collapsed-by-default" instead.`,
            undefined,
            { code: CliError.Code.ConfigError }
        );
    }

    if (collapsedByDefault != null && collapsible !== true) {
        context.failAndThrow(
            `Section "${sectionTitle}": "collapsed-by-default" requires "collapsible: true". ` +
                `"collapsed-by-default" has no effect on a non-collapsible section.`,
            undefined,
            { code: CliError.Code.ConfigError }
        );
    }
}

/**
 * Loads translated page content from `translations/<lang>/` directories.
 *
 * For each locale declared in `translations`, this function:
 * 1. Checks that `translations/<lang>/` exists (errors if missing).
 * 2. For each page referenced in the primary navigation, looks for the same
 *    relative path under `translations/<lang>/`. Missing individual files are
 *    reported as warnings (partial translations are allowed).
 * 3. Returns a map of locale → { relativeFilePath → markdown content }.
 */
async function loadTranslationPages({
    translations,
    defaultLocale,
    pages,
    absolutePathToFernFolder,
    context
}: {
    translations: docsYml.RawSchemas.TranslationConfig[] | undefined;
    defaultLocale: string | undefined;
    pages: Record<RelativeFilePath, string>;
    absolutePathToFernFolder: AbsoluteFilePath;
    context: TaskContext;
}): Promise<Record<string, Record<RelativeFilePath, string>> | undefined> {
    if (translations == null || translations.length === 0) {
        return undefined;
    }

    const translationsRootDir = path.join(absolutePathToFernFolder, "translations") as AbsoluteFilePath;

    const result: Record<string, Record<RelativeFilePath, string>> = {};

    const normalizedTranslations = translations.map((t) => docsYml.DocsYmlSchemas.normalizeTranslationConfig(t));

    await Promise.all(
        normalizedTranslations.map(async ({ lang }) => {
            // The default locale's pages live in the top-level `pages/` directory,
            // not in `translations/<lang>/`. Always skip it, even if the directory exists.
            if (lang === defaultLocale) {
                return;
            }

            const langDir = path.join(translationsRootDir, lang) as AbsoluteFilePath;

            if (!(await doesPathExist(langDir))) {
                context.failAndThrow(
                    `Translation directory for locale "${lang}" not found.\n` +
                        `Expected a directory at: ${langDir}\n` +
                        `Create the directory and add translated versions of your documentation pages.\n` +
                        `The directory should mirror the same relative paths referenced in your docs.yml navigation.\n` +
                        `Example: if your docs.yml references "pages/getting-started.mdx", add a translated\n` +
                        `version at "translations/${lang}/pages/getting-started.mdx".`,
                    undefined,
                    { code: CliError.Code.ValidationError }
                );
                return;
            }

            const localePages: Record<RelativeFilePath, string> = {} as Record<RelativeFilePath, string>;
            const missingFiles: RelativeFilePath[] = [];

            await Promise.all(
                (Object.keys(pages) as RelativeFilePath[]).map(async (relativeFilePath) => {
                    const translatedFilePath = path.join(langDir, relativeFilePath) as AbsoluteFilePath;
                    if (await doesPathExist(translatedFilePath)) {
                        localePages[relativeFilePath] = await readFile(translatedFilePath, "utf-8");
                    } else {
                        missingFiles.push(relativeFilePath);
                    }
                })
            );

            if (missingFiles.length > 0) {
                context.logger.warn(
                    `Translation for locale "${lang}" is missing ${missingFiles.length} page(s):\n` +
                        missingFiles.map((f) => `  - translations/${lang}/${f}`).join("\n") +
                        `\nThese pages will fall back to the default language content.`
                );
            }

            result[lang] = localePages;
        })
    );

    return result;
}

/**
 * Loads translated navigation overlay YAML files from `translations/<lang>/` directories.
 *
 * For each locale declared in `translations`, this function:
 * 1. Checks for `translations/<lang>/docs.yml` (the top-level overlay). For backwards
 *    compatibility, falls back to `translations/<lang>/fern/docs.yml` if not present.
 * 2. If found, parses it and extracts translatable fields (title, products, versions,
 *    announcement, tabs).
 * 3. For products with a `path:` field, also loads the referenced nav YAML file
 *    from the same directory as the overlay `docs.yml` to extract tab and navigation
 *    overrides.
 * 4. Returns a map of locale → TranslationNavigationOverlay.
 */
async function loadTranslationNavigationOverlays({
    translations,
    defaultLocale,
    absolutePathToFernFolder,
    context
}: {
    translations: docsYml.RawSchemas.TranslationConfig[] | undefined;
    defaultLocale: string | undefined;
    absolutePathToFernFolder: AbsoluteFilePath;
    context: TaskContext;
}): Promise<Record<string, docsYml.TranslationNavigationOverlay> | undefined> {
    if (translations == null || translations.length === 0) {
        return undefined;
    }

    const translationsRootDir = path.join(absolutePathToFernFolder, "translations") as AbsoluteFilePath;
    const result: Record<string, docsYml.TranslationNavigationOverlay> = {};

    const normalizedTranslations = translations.map((t) => docsYml.DocsYmlSchemas.normalizeTranslationConfig(t));

    await Promise.all(
        normalizedTranslations.map(async ({ lang }) => {
            if (lang === defaultLocale) {
                return;
            }

            const overlayLookup = await resolveTranslationOverlayDocsYml({
                translationsRootDir,
                lang
            });
            if (overlayLookup == null) {
                return;
            }

            const { overlayDocsYmlPath, overlayDir } = overlayLookup;

            try {
                const overlayContent = yaml.load(await readFile(overlayDocsYmlPath, "utf-8"));
                if (!isPlainObject(overlayContent)) {
                    context.logger.warn(
                        `Translation overlay at "${overlayDocsYmlPath}" is not a valid YAML object. Skipping.`
                    );
                    return;
                }

                const overlay = await parseNavigationOverlayFromDocsYml({
                    docsYmlContent: overlayContent as Record<string, unknown>,
                    langFernDir: overlayDir,
                    overlayDocsYmlPath,
                    context
                });

                result[lang] = overlay;
            } catch (error) {
                context.logger.warn(
                    `Failed to load translation overlay for locale "${lang}": ${String(error)}. Navigation labels will not be translated for this locale.`
                );
            }
        })
    );

    if (Object.keys(result).length === 0) {
        return undefined;
    }

    return result;
}

/**
 * Resolves the translation overlay `docs.yml` for a locale.
 *
 * Prefers `translations/<lang>/docs.yml` (the canonical location) and falls
 * back to `translations/<lang>/fern/docs.yml` for backwards compatibility with
 * translation directories produced by older versions of Fern's translation tooling.
 *
 * Returns `undefined` if neither path exists.
 */
async function resolveTranslationOverlayDocsYml({
    translationsRootDir,
    lang
}: {
    translationsRootDir: AbsoluteFilePath;
    lang: string;
}): Promise<{ overlayDocsYmlPath: AbsoluteFilePath; overlayDir: AbsoluteFilePath } | undefined> {
    const langDir = path.join(translationsRootDir, lang) as AbsoluteFilePath;
    const directDocsYmlPath = path.join(langDir, "docs.yml") as AbsoluteFilePath;
    if (await doesPathExist(directDocsYmlPath)) {
        return { overlayDocsYmlPath: directDocsYmlPath, overlayDir: langDir };
    }

    const legacyFernDir = path.join(langDir, "fern") as AbsoluteFilePath;
    const legacyDocsYmlPath = path.join(legacyFernDir, "docs.yml") as AbsoluteFilePath;
    if (await doesPathExist(legacyDocsYmlPath)) {
        return { overlayDocsYmlPath: legacyDocsYmlPath, overlayDir: legacyFernDir };
    }

    return undefined;
}

function extractString(obj: unknown, key: string): string | undefined {
    if (isPlainObject(obj)) {
        const value = (obj as Record<string, unknown>)[key];
        if (typeof value === "string") {
            return value;
        }
    }
    return undefined;
}

/**
 * Validates each entry of a translation overlay's `navbar-links` array against the
 * docs.yml NavbarLink schema. Invalid entries are dropped with a warning so a single
 * malformed link does not discard the whole list. The presence of the field — even
 * when it parses to an empty list — is preserved so the caller can distinguish an
 * intentional override (including the empty `navbar-links: []` opt-out) from an
 * absent field.
 */
async function validateOverlayNavbarLinks({
    rawNavbarLinks,
    overlayDocsYmlPath,
    context
}: {
    rawNavbarLinks: unknown[];
    overlayDocsYmlPath: AbsoluteFilePath;
    context: TaskContext;
}): Promise<docsYml.RawSchemas.NavbarLink[]> {
    const result: docsYml.RawSchemas.NavbarLink[] = [];
    for (const [index, raw] of rawNavbarLinks.entries()) {
        try {
            const parsed = await docsYml.RawSchemas.Serializer.NavbarLink.parseOrThrow(raw);
            result.push(parsed);
        } catch (error) {
            context.logger.warn(
                `Invalid navbar-link at index ${index} in "${overlayDocsYmlPath}": ${String(error)}. Skipping this entry.`
            );
        }
    }
    return result;
}

/**
 * Parses a translated `docs.yml` overlay and any referenced nav YAML files
 * to produce a `TranslationNavigationOverlay`.
 */
async function parseNavigationOverlayFromDocsYml({
    docsYmlContent,
    langFernDir: overlayDir,
    overlayDocsYmlPath,
    context
}: {
    docsYmlContent: Record<string, unknown>;
    langFernDir: AbsoluteFilePath;
    overlayDocsYmlPath: AbsoluteFilePath;
    context: TaskContext;
}): Promise<docsYml.TranslationNavigationOverlay> {
    const overlay: docsYml.TranslationNavigationOverlay = {
        tabs: undefined,
        products: undefined,
        versions: undefined,
        announcement: undefined,
        navigation: undefined,
        navbarLinks: undefined,
        searchText: undefined
    };

    // Parse announcement
    if (isPlainObject(docsYmlContent.announcement)) {
        const message = extractString(docsYmlContent.announcement, "message");
        if (message != null) {
            overlay.announcement = { message };
        }
    }

    // Parse navbar-links (CTAs). When present, these replace the docs-level
    // navbar-links in the FDR upload for this locale — including the empty
    // case (`navbar-links: []`), which is a per-locale opt-out of CTAs.
    const rawNavbarLinks = docsYmlContent["navbar-links"];
    if (Array.isArray(rawNavbarLinks)) {
        const validatedNavbarLinks = await validateOverlayNavbarLinks({
            rawNavbarLinks,
            overlayDocsYmlPath,
            context
        });
        overlay.navbarLinks = convertNavbarLinks(validatedNavbarLinks, overlayDocsYmlPath) ?? [];
    }
    // If `navbar-links` is absent, leave `overlay.navbarLinks` undefined so the
    // docs-level CTAs are inherited.

    // Parse settings.search-text (search bar placeholder). Absent ⇒ inherit the docs-level value.
    if (isPlainObject(docsYmlContent.settings)) {
        const searchText = extractString(docsYmlContent.settings, "search-text");
        if (searchText != null) {
            overlay.searchText = searchText;
        }
    }

    // Parse top-level tabs
    if (isPlainObject(docsYmlContent.tabs)) {
        overlay.tabs = parseTabOverlays(docsYmlContent.tabs as Record<string, unknown>);
    }

    // Parse products
    if (Array.isArray(docsYmlContent.products)) {
        overlay.products = [];
        for (const product of docsYmlContent.products) {
            if (!isPlainObject(product)) {
                continue;
            }
            const productObj = product as Record<string, unknown>;
            const productOverlay: docsYml.ProductOverlay = {
                slug: typeof productObj.slug === "string" ? productObj.slug : undefined,
                displayName: typeof productObj["display-name"] === "string" ? productObj["display-name"] : undefined,
                subtitle: typeof productObj.subtitle === "string" ? productObj.subtitle : undefined,
                announcement: undefined,
                tabs: undefined,
                navigation: undefined,
                versions: undefined
            };

            if (isPlainObject(productObj.announcement)) {
                const message = extractString(productObj.announcement, "message");
                if (message != null) {
                    productOverlay.announcement = { message };
                }
            }

            // If this product references a nav file, load its tab/navigation overrides
            // These are stored per-product to avoid collision when multiple products share tab IDs
            if (typeof productObj.path === "string") {
                const navFile = await loadNavOverlayFile({
                    relativeNavPath: productObj.path,
                    overlayDir,
                    overlayKind: "product",
                    context
                });
                if (navFile != null) {
                    productOverlay.tabs = navFile.tabs;
                    productOverlay.navigation = navFile.navigation;
                }
            }

            // Parse versions nested inside the product
            if (Array.isArray(productObj.versions)) {
                productOverlay.versions = [];
                for (const version of productObj.versions) {
                    if (!isPlainObject(version)) {
                        continue;
                    }
                    productOverlay.versions.push(
                        await parseVersionOverlay({
                            versionObj: version as Record<string, unknown>,
                            overlayDir,
                            context
                        })
                    );
                }
            }

            overlay.products.push(productOverlay);
        }
    }

    // Parse top-level versions (for docs configs without products)
    if (Array.isArray(docsYmlContent.versions)) {
        overlay.versions = [];
        for (const version of docsYmlContent.versions) {
            if (!isPlainObject(version)) {
                continue;
            }
            overlay.versions.push(
                await parseVersionOverlay({
                    versionObj: version as Record<string, unknown>,
                    overlayDir,
                    context
                })
            );
        }
    }

    // Parse top-level navigation (for non-product configs that have navigation directly in docs.yml)
    if (Array.isArray(docsYmlContent.navigation)) {
        overlay.navigation = [...(overlay.navigation ?? []), ...parseNavigationItemOverlays(docsYmlContent.navigation)];
    }

    return overlay;
}

/**
 * Parses a single version entry from a translation overlay, including any
 * `tabs` and `navigation` defined in a referenced nav YAML file via `path:`.
 */
async function parseVersionOverlay({
    versionObj,
    overlayDir,
    context
}: {
    versionObj: Record<string, unknown>;
    overlayDir: AbsoluteFilePath;
    context: TaskContext;
}): Promise<docsYml.VersionOverlay> {
    const versionOverlay: docsYml.VersionOverlay = {
        slug: typeof versionObj.slug === "string" ? versionObj.slug : undefined,
        displayName: typeof versionObj["display-name"] === "string" ? versionObj["display-name"] : undefined,
        tabs: undefined,
        navigation: undefined
    };

    if (typeof versionObj.path === "string") {
        const navFile = await loadNavOverlayFile({
            relativeNavPath: versionObj.path,
            overlayDir,
            overlayKind: "version",
            context
        });
        if (navFile != null) {
            versionOverlay.tabs = navFile.tabs;
            versionOverlay.navigation = navFile.navigation;
        }
    }

    return versionOverlay;
}

/**
 * Loads `tabs` and `navigation` from a nav YAML file referenced by a translation
 * overlay (product or version). Returns `undefined` when the path is invalid,
 * does not exist, or fails to parse — callers fall back to no per-scope overrides.
 */
async function loadNavOverlayFile({
    relativeNavPath,
    overlayDir,
    overlayKind,
    context
}: {
    relativeNavPath: string;
    overlayDir: AbsoluteFilePath;
    overlayKind: "product" | "version";
    context: TaskContext;
}): Promise<
    | {
          tabs: Record<string, docsYml.TabOverlay> | undefined;
          navigation: docsYml.NavigationItemOverlay[] | undefined;
      }
    | undefined
> {
    // Validate path to prevent path traversal attacks
    const resolvedNavFilePath = path.resolve(overlayDir, relativeNavPath) as AbsoluteFilePath;
    if (!resolvedNavFilePath.startsWith(overlayDir)) {
        context.logger.warn(
            `Invalid path in ${overlayKind} overlay: "${relativeNavPath}" escapes the translations directory. Skipping.`
        );
        return undefined;
    }
    if (!(await doesPathExist(resolvedNavFilePath))) {
        return undefined;
    }
    try {
        const navContent = yaml.load(await readFile(resolvedNavFilePath, "utf-8"));
        if (!isPlainObject(navContent)) {
            return undefined;
        }
        const navObj = navContent as Record<string, unknown>;
        return {
            tabs: isPlainObject(navObj.tabs) ? parseTabOverlays(navObj.tabs as Record<string, unknown>) : undefined,
            navigation: Array.isArray(navObj.navigation) ? parseNavigationItemOverlays(navObj.navigation) : undefined
        };
    } catch (error) {
        context.logger.warn(`Failed to load translation nav file "${resolvedNavFilePath}": ${String(error)}`);
        return undefined;
    }
}

function parseTabOverlays(tabsObj: Record<string, unknown>): Record<string, docsYml.TabOverlay> {
    const result: Record<string, docsYml.TabOverlay> = {};
    for (const [tabId, tabConfig] of Object.entries(tabsObj)) {
        if (isPlainObject(tabConfig)) {
            const tabConfigObj = tabConfig as Record<string, unknown>;
            result[tabId] = {
                displayName:
                    typeof tabConfigObj["display-name"] === "string" ? tabConfigObj["display-name"] : undefined,
                slug: typeof tabConfigObj.slug === "string" ? tabConfigObj.slug : undefined
            };
        }
    }
    return result;
}

function parseNavigationItemOverlays(items: unknown[]): docsYml.NavigationItemOverlay[] {
    const result: docsYml.NavigationItemOverlay[] = [];
    for (const item of items) {
        if (!isPlainObject(item)) {
            continue;
        }
        const obj = item as Record<string, unknown>;

        // A tabbed navigation item: { tab: <tabId>, layout: [...] }
        if (typeof obj.tab === "string") {
            const tabOverlay: docsYml.NavigationItemOverlay.Tab = {
                type: "tab",
                tabId: obj.tab,
                layout: Array.isArray(obj.layout) ? parseNavigationItemOverlays(obj.layout) : undefined,
                variants: Array.isArray(obj.variants) ? parseVariantOverlays(obj.variants) : undefined
            };
            result.push(tabOverlay);
            continue;
        }

        // A section item: { section: "Title", contents: [...] }
        if (typeof obj.section === "string") {
            const sectionOverlay: docsYml.NavigationItemOverlay.Section = {
                type: "section",
                title: obj.section,
                slug: typeof obj.slug === "string" ? obj.slug : undefined,
                contents: Array.isArray(obj.contents) ? parseNavigationItemOverlays(obj.contents) : undefined
            };
            result.push(sectionOverlay);
            continue;
        }

        // A page item: { page: "Title", path: "..." }
        if (typeof obj.page === "string") {
            const pageOverlay: docsYml.NavigationItemOverlay.Page = {
                type: "page",
                title: obj.page,
                slug: typeof obj.slug === "string" ? obj.slug : undefined
            };
            result.push(pageOverlay);
            continue;
        }

        // A link item: { link: "Label", href: "..." }
        if (typeof obj.link === "string") {
            const linkOverlay: docsYml.NavigationItemOverlay.Link = {
                type: "link",
                title: obj.link
            };
            result.push(linkOverlay);
            continue;
        }

        // An API reference item: { api: "Title", layout: [...] }
        if (typeof obj.api === "string") {
            const apiOverlay: docsYml.NavigationItemOverlay.ApiReference = {
                type: "apiReference",
                title: obj.api,
                slug: typeof obj.slug === "string" ? obj.slug : undefined,
                layout: Array.isArray(obj.layout) ? parseNavigationItemOverlays(obj.layout) : undefined
            };
            result.push(apiOverlay);
            continue;
        }

        // An endpoint item inside an api layout: { endpoint: "POST /path", title: "..." }
        if (typeof obj.endpoint === "string") {
            const endpointOverlay: docsYml.NavigationItemOverlay.Endpoint = {
                type: "endpoint",
                endpoint: obj.endpoint,
                title: typeof obj.title === "string" ? obj.title : undefined,
                slug: typeof obj.slug === "string" ? obj.slug : undefined
            };
            result.push(endpointOverlay);
            continue;
        }

        // A package item inside an api layout: { <package-name>: { title: "...", contents: [...] } }
        const entries = Object.entries(obj);
        if (entries.length === 1 && entries[0] != null) {
            const [packageName, value] = entries[0];
            if (isPlainObject(value) && ("title" in value || "slug" in value || "contents" in value)) {
                const pkg = value as Record<string, unknown>;
                const packageOverlay: docsYml.NavigationItemOverlay.ApiPackage = {
                    type: "apiPackage",
                    packageName,
                    title: typeof pkg.title === "string" ? pkg.title : undefined,
                    slug: typeof pkg.slug === "string" ? pkg.slug : undefined,
                    contents: Array.isArray(pkg.contents) ? parseNavigationItemOverlays(pkg.contents) : undefined
                };
                result.push(packageOverlay);
            } else if (Array.isArray(value)) {
                const packageOverlay: docsYml.NavigationItemOverlay.ApiPackage = {
                    type: "apiPackage",
                    packageName,
                    title: undefined,
                    slug: undefined,
                    contents: parseNavigationItemOverlays(value)
                };
                result.push(packageOverlay);
            }
        }
    }
    return result;
}

function parseVariantOverlays(variants: unknown[]): docsYml.VariantOverlay[] {
    const result: docsYml.VariantOverlay[] = [];
    for (const variant of variants) {
        if (!isPlainObject(variant)) {
            continue;
        }
        const obj = variant as Record<string, unknown>;
        result.push({
            title: typeof obj.title === "string" ? obj.title : undefined,
            subtitle: typeof obj.subtitle === "string" ? obj.subtitle : undefined,
            slug: typeof obj.slug === "string" ? obj.slug : undefined
        });
    }
    return result;
}

function parseProfiles(
    raw: Record<string, ProfileConfigWithResolvedVars> | undefined
): Record<string, docsYml.ParsedProfile> | undefined {
    if (raw == null) {
        return undefined;
    }
    return Object.fromEntries(Object.entries(raw).map(([name, profile]) => [name, { vars: profile.vars ?? {} }]));
}
