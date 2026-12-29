import { FdrAPI as CjsFdrSdk } from "@fern-api/fdr-sdk";
import { AbsoluteFilePath, RelativeFilePath } from "@fern-api/path-utils";

import { Audiences } from "../commons/index.js";
import {
    AgentsConfig,
    AiChatConfig,
    AnnouncementConfig,
    ApiSpecImportSettings,
    Availability,
    DocsInstance,
    EmbeddingConfig,
    ExperimentalConfig,
    ExternalSitemap,
    LibraryLanguage,
    PlaygroundSettings,
    SortByAvailabilityValue,
    Target,
    ThemeConfig,
    TranslationConfig,
    VersionAvailability
} from "./schemas/index.js";

export interface ParsedCustomPageAction {
    title: string;
    subtitle: string | undefined;
    url: string;
    icon: string | AbsoluteFilePath | undefined;
    default: boolean | undefined;
}

export interface ParsedPageActionsConfig {
    default: CjsFdrSdk.docs.v1.commons.PageActionOption | undefined;
    options: {
        askAi: boolean;
        copyPage: boolean;
        viewAsMarkdown: boolean;
        openAi: boolean;
        claude: boolean;
        cursor: boolean;
        claudeCode: boolean;
        vscode: boolean;
        mcp: boolean;
        mcpAuth: boolean;
        custom: ParsedCustomPageAction[];
        skills: CjsFdrSdk.docs.v1.commons.PageActionOptions["skills"];
    };
}

// TODO(kafkas): Remove this when we upgrade the fdr-sdk to latest
interface ParsedDocsSettingsConfig extends Omit<CjsFdrSdk.docs.v1.commons.DocsSettingsConfig, "language" | "search"> {
    language: string | undefined;
    disableEnvironmentEditing: boolean | undefined;
    explorerProxyHosts: string[] | undefined;
    websocketOneofDisplay: "flat" | "grouped" | undefined;
    embedding: EmbeddingConfig | undefined;
    showHeadersInExamples: boolean | undefined;
    wrapApiReferenceCode: boolean | undefined;
    requireAnalyticsConsent: boolean | undefined;
    feedback: { requireEmail: boolean } | undefined;
    search:
        | {
              prioritizeCurrentProduct: boolean | undefined;
              defaultFilterByCurrentProduct: boolean | undefined;
              popularSearches: boolean | undefined;
              externalSitemaps: ExternalSitemap[] | undefined;
          }
        | undefined;
}

export interface ParsedProfile {
    vars: Record<string, string>;
}

export interface ParsedDocsConfiguration {
    instances: DocsInstance[];
    title: string | undefined;
    /** `profiles:` from docs.yml: name to values for `${NAME}`. */
    profiles?: Record<string, ParsedProfile> | undefined;
    /** Name from `profile:` in docs.yml. The innermost one wins for the pages below it. */
    profile?: string | undefined;

    /* filepath of page to contents */
    pages: Record<RelativeFilePath, string>;

    /* per-locale translated page content: locale → { relativeFilePath → markdown } */
    translationPages: Record<string, Record<RelativeFilePath, string>> | undefined;

    /* per-locale translated navigation overlays: locale → NavigationOverlay */
    translationNavigationOverlays: Record<string, TranslationNavigationOverlay> | undefined;

    /* RBAC declaration */
    roles: string[] | undefined;

    /* library documentation */
    libraries: Record<string, ParsedLibraryConfiguration> | undefined;

    /* navigation */
    landingPage: DocsNavigationItem.Page | undefined;
    navigation: DocsNavigationConfiguration;
    navbarLinks: CjsFdrSdk.docs.v1.commons.NavbarLink[] | undefined;
    footerLinks: CjsFdrSdk.docs.v1.commons.FooterLink[] | undefined;

    /* seo */
    metadata: ParsedMetadataConfig | undefined;
    redirects: CjsFdrSdk.docs.v1.commons.RedirectConfig[] | undefined;
    remotePaths: RemotePathConfig[] | undefined;

    /* branding */
    logo: Logo | undefined;
    favicon: AbsoluteFilePath | undefined;
    backgroundImage: BackgroundImage | undefined;
    colors: CjsFdrSdk.docs.v1.write.ColorsConfigV3 | undefined;
    typography: TypographyConfig | undefined;
    layout: CjsFdrSdk.docs.v1.commons.DocsLayoutConfig | undefined;
    /* layout.tab-menu defaults, resolved per tab by `resolveVariantsSettings` */
    variantsLayout?: VariantsLayout;
    settings: ParsedDocsSettingsConfig | undefined;
    context7File: AbsoluteFilePath | undefined;
    llmsTxtFile: AbsoluteFilePath | undefined;
    llmsFullTxtFile: AbsoluteFilePath | undefined;
    robotsTxtFile: AbsoluteFilePath | undefined;
    securityTxtFile: AbsoluteFilePath | undefined;
    languages: string[] | undefined;
    translations: TranslationConfig[] | undefined;
    defaultLanguage: CjsFdrSdk.docs.v1.commons.ProgrammingLanguage | undefined;
    analyticsConfig: CjsFdrSdk.docs.v1.commons.AnalyticsConfig | undefined;
    announcement: AnnouncementConfig | undefined;
    theme: ThemeConfig | undefined;
    globalTheme: string | undefined;

    /* integrations */
    integrations: CjsFdrSdk.docs.v1.commons.IntegrationsConfig | undefined;

    /* scripts */
    css: CjsFdrSdk.docs.v1.commons.CssConfig | undefined;
    js: JavascriptConfig | undefined;

    aiChatConfig: AiChatConfig | undefined;

    agents: AgentsConfig | undefined;

    experimental: ExperimentalConfig | undefined;

    pageActions: ParsedPageActionsConfig | undefined;

    /* custom components */
    header: AbsoluteFilePath | undefined;
    footer: AbsoluteFilePath | undefined;
}

export interface AbsoluteJsFileConfig {
    absolutePath: AbsoluteFilePath;
    strategy?: CjsFdrSdk.docs.v1.commons.JsScriptStrategy;
}

// Extends the published FDR remote-script shape with `disableSri` until the
// generated @fern-api/fdr-sdk type carries the field natively.
export type ParsedJsRemoteConfig = CjsFdrSdk.docs.v1.commons.JsRemoteConfig & {
    disableSri?: boolean;
};

export interface JavascriptConfig {
    remote?: ParsedJsRemoteConfig[];
    files: AbsoluteJsFileConfig[];
}

export interface DocsColorsConfiguration {
    accentPrimary: ColorConfiguration | undefined;
    background: ColorConfiguration | undefined;
}

export interface ParsedMetadataConfig
    extends Omit<
        CjsFdrSdk.docs.v1.commons.MetadataConfig,
        "og:image" | "og:logo" | "twitter:image" | "og:dynamic:background-image"
    > {
    "og:image": FilepathOrUrl | undefined;
    "og:logo": FilepathOrUrl | undefined;
    "twitter:image": FilepathOrUrl | undefined;
    "og:dynamic": boolean | undefined;
    "og:dynamic:background-image": FilepathOrUrl | undefined;
    "og:dynamic:text-color": string | undefined;
    "og:dynamic:background-color": string | undefined;
    "og:dynamic:logo-color": "dark" | "light" | undefined;
    "og:dynamic:show-logo": boolean | undefined;
    "og:dynamic:show-section": boolean | undefined;
    "og:dynamic:show-description": boolean | undefined;
    "og:dynamic:show-url": boolean | undefined;
    "og:dynamic:show-gradient": boolean | undefined;
}

export type ColorConfiguration =
    | {
          type: "themed";
          dark: CjsFdrSdk.docs.v1.commons.RgbaColor | undefined;
          light: CjsFdrSdk.docs.v1.commons.RgbaColor | undefined;
      }
    | {
          type: "unthemed";
          color: CjsFdrSdk.docs.v1.commons.RgbaColor | undefined;
      };

export interface Logo {
    dark: AbsoluteFilePath | undefined;
    light: AbsoluteFilePath | undefined;
    height: CjsFdrSdk.docs.v1.write.Height | undefined;
    href: CjsFdrSdk.Url | undefined;
    rightText: string | undefined;
}

export interface BackgroundImage {
    dark: AbsoluteFilePath | undefined;
    light: AbsoluteFilePath | undefined;
}

export interface FontConfig {
    name: string | undefined;
    variants: FontVariant[];
    display: CjsFdrSdk.docs.v1.commons.FontDisplay | undefined;
    fallback: string[] | undefined;
    fontVariationSettings: string | undefined;
}

export interface FontVariant {
    absolutePath: AbsoluteFilePath;
    weight: string[] | undefined;
    style: CjsFdrSdk.docs.v1.commons.FontStyle | undefined;
}

export interface TypographyConfig {
    /**
     * The font family applied to all headings in the docs.
     * If this is not supplied, it defaults to the body font family.
     */
    headingsFont: FontConfig | undefined;
    /**
     * The font family applied to all paragraph content in the docs.
     */
    bodyFont: FontConfig | undefined;
    /**
     * The font family applied to all code blocks and inline
     * code snippets in the documentation site.
     */
    codeFont: FontConfig | undefined;
}

export type FilepathOrUrl = { type: "filepath"; value: AbsoluteFilePath } | { type: "url"; value: string };

export interface UntabbedDocsNavigation {
    type: "untabbed";
    items: DocsNavigationItem[];
}

export interface TabbedDocsNavigation {
    type: "tabbed";
    items: TabbedNavigation[];
}

export interface VersionedDocsNavigation {
    type: "versioned";
    versions: VersionInfo[];
}

export interface ProductGroupDocsNavigation {
    type: "productgroup";
    products: ProductInfo[];
    /** Site-level changelog shared by all products, slugged off the root rather than any product. */
    changelog: DocsNavigationItem.Changelog | undefined;
}

export interface VersionInfo
    extends CjsFdrSdk.navigation.v1.WithPermissions,
        CjsFdrSdk.navigation.latest.WithFeatureFlags {
    landingPage: DocsNavigationItem.Page | undefined;
    navigation: UntabbedDocsNavigation | TabbedDocsNavigation;
    version: string;
    /** Name from `profile:` in docs.yml. The innermost one wins for the pages below it. */
    profile?: string | undefined;
    availability: VersionAvailability | undefined;
    slug: string | undefined;
    hidden: boolean | undefined;
    /**
     * Set from `default: true` in docs.yml. The default version owns the unversioned URLs.
     * When no version in a `versions` list sets it, the first version is the default.
     */
    default: boolean | undefined;
    announcement: AnnouncementConfig | undefined;
    /**
     * Present when this version's content is built from a git ref rather than the
     * working tree. API sections and libraries for this version resolve against
     * {@link VersionContentSource.absolutePathToFernFolder} instead of the current
     * branch's fern folder.
     */
    contentSource: VersionContentSource | undefined;
}

/**
 * Describes where a git-ref-backed version's content is materialized. The version
 * metadata (slug, availability, ordering) still comes from the current branch's
 * docs.yml; only the content (pages, navigation, api definitions, libraries) is
 * read from the ref.
 */
export interface VersionContentSource {
    /** The version's display name, used for actionable error messages. */
    displayVersion: string;
    /** The ref as declared in docs.yml (a git tag, branch, or commit SHA). */
    ref: string;
    /** The commit SHA that `ref` resolved to. */
    sha: string;
    /** Absolute path to the fern folder within the materialized checkout at `sha`. */
    absolutePathToFernFolder: AbsoluteFilePath;
    /** Libraries declared in the ref's docs.yml, used to resolve library sections at the ref. */
    libraries: Record<string, ParsedLibraryConfiguration> | undefined;
}

export type ProductInfo = InternalProduct | ExternalProduct;

export interface InternalProduct
    extends CjsFdrSdk.navigation.v1.WithPermissions,
        CjsFdrSdk.navigation.latest.WithFeatureFlags {
    type: "internal";
    landingPage: DocsNavigationItem.Page | undefined;
    /** Name from `profile:` in docs.yml. The innermost one wins for the pages below it. */
    profile?: string | undefined;
    subtitle: string | undefined;
    product: string;
    navigation: UnversionedNavigationConfiguration | VersionedDocsNavigation;
    slug: string | undefined;
    icon: string | AbsoluteFilePath;
    image: AbsoluteFilePath | undefined;
    announcement: AnnouncementConfig | undefined;
    /** Background for the generated OG card on every page in this product. */
    ogBackgroundImage?: AbsoluteFilePath;
}

export interface ExternalProduct
    extends CjsFdrSdk.navigation.v1.WithPermissions,
        CjsFdrSdk.navigation.latest.WithFeatureFlags {
    type: "external";
    subtitle: string | undefined;
    product: string;
    href: string | undefined;
    icon: string | AbsoluteFilePath;
    image: AbsoluteFilePath | undefined;
    target: Target | undefined;
}

export type DocsNavigationConfiguration =
    | UntabbedDocsNavigation
    | TabbedDocsNavigation
    | VersionedDocsNavigation
    | ProductGroupDocsNavigation;

export type UnversionedNavigationConfiguration = UntabbedDocsNavigation | TabbedDocsNavigation;

export interface TabbedNavigation
    extends CjsFdrSdk.navigation.v1.WithPermissions,
        CjsFdrSdk.navigation.latest.WithFeatureFlags {
    // tab: string;
    title: string;
    /** Name from `profile:` in docs.yml. The innermost one wins for the pages below it. */
    profile?: string | undefined;
    icon: string | AbsoluteFilePath | undefined;
    slug: string | undefined;
    skipUrlSlug: boolean | undefined;
    hidden: boolean | undefined;
    child: TabbedNavigationChild;
}

type TabbedNavigationChild =
    | TabbedNavigationChild.Layout
    | TabbedNavigationChild.Link
    | TabbedNavigationChild.Changelog
    | TabbedNavigationChild.Variants;

export declare namespace TabbedNavigationChild {
    export interface Layout {
        type: "layout";
        layout: DocsNavigationItem[];
    }

    export interface Link {
        type: "link";
        href: string;
        target: Target | undefined;
    }

    export interface Changelog {
        type: "changelog";
        changelog: AbsoluteFilePath[];
        subscribe: ChangelogSubscribe | undefined;
    }

    export interface Variants {
        type: "variants";
        /** Every variant in menu order, groups flattened. */
        variants: TabVariant[];
        /** `tab` when written as a `tab-menu` (header tab menu), `sidebar` when written as `variants`. */
        location: VariantsLocation;
        /** `tabs.<id>.tab-menu-column-height`. Sidebar selectors have no columns. */
        columnHeight: VariantsColumnHeight | undefined;
        /** Groups and links around the variants. Undefined when the list only holds variants. */
        menu: TabVariantMenuItem[] | undefined;
    }
}

export type VariantsLocation = "tab" | "sidebar";

/** `no-limit` keeps a single column; a number is the max items per column. */
export type VariantsColumnHeight = number | "no-limit";

export interface VariantsLayout {
    /** `layout.tab-menu.default-column-height` */
    tabMenuDefaultColumnHeight: VariantsColumnHeight | undefined;
    /** `layout.tab-menu.interact-on-click-only` */
    tabMenuInteractOnClickOnly: boolean | undefined;
}

export type TabVariantMenuEntry = TabVariantMenuEntry.Variant | TabVariantMenuEntry.Link;

export declare namespace TabVariantMenuEntry {
    export interface Variant {
        type: "variant";
        variant: TabVariant;
    }

    export interface Link {
        type: "link";
        title: string;
        href: string;
        icon: string | AbsoluteFilePath | undefined;
        target: Target | undefined;
    }
}

export interface TabVariantMenuGroup {
    type: "group";
    title: string;
    children: TabVariantMenuEntry[];
}

export type TabVariantMenuItem = TabVariantMenuEntry | TabVariantMenuGroup;

export interface ResolvedVariantsSettings {
    location: VariantsLocation;
    /** Max items per column; undefined means a single column. */
    columnHeight: number | undefined;
    /** True when `tab` was requested but the site has no header tabs, so it fell back to `sidebar`. */
    fellBackToSidebar: boolean;
    /** Header tab menus only: true opens on click with no animation instead of on hover. */
    interactOnClickOnly: true | undefined;
}

/**
 * Header tab menus: `tabs.<id>.tab-menu-column-height` > `layout.tab-menu.default-column-height` > single column.
 * Sidebar selectors (including a tab menu that fell back without header tabs) are always one list.
 */
export function resolveVariantsSettings({
    location,
    columnHeight,
    layout,
    hasHeaderTabs
}: {
    location: VariantsLocation;
    columnHeight: VariantsColumnHeight | undefined;
    layout: VariantsLayout | undefined;
    hasHeaderTabs: boolean;
}): ResolvedVariantsSettings {
    const fellBackToSidebar = location === "tab" && !hasHeaderTabs;
    const effectiveLocation: VariantsLocation = fellBackToSidebar ? "sidebar" : location;
    const height = effectiveLocation === "tab" ? (columnHeight ?? layout?.tabMenuDefaultColumnHeight) : undefined;
    return {
        location: effectiveLocation,
        columnHeight: typeof height === "number" && height > 0 ? Math.floor(height) : undefined,
        fellBackToSidebar,
        interactOnClickOnly:
            effectiveLocation === "tab" && layout?.tabMenuInteractOnClickOnly === true ? true : undefined
    };
}

export interface TabVariant
    extends CjsFdrSdk.navigation.v1.WithPermissions,
        CjsFdrSdk.navigation.latest.WithFeatureFlags {
    title: string;
    subtitle: string | undefined;
    icon: string | AbsoluteFilePath | undefined;
    layout: DocsNavigationItem[];
    slug: string | undefined;
    skipUrlSlug: boolean | undefined;
    hidden: boolean | undefined;
    default: boolean | undefined;
    /** Name from `profile:` in docs.yml. The innermost one wins for the pages below it. */
    profile?: string | undefined;
    /** A tab-menu member with its own `variants`; `layout` is then empty. */
    nestedVariants: NestedTabVariants | undefined;
    /** The docs.yml tab id of a tab-menu member, used for its node and variant ids instead of its title. */
    tabId: string | undefined;
}

export interface NestedTabVariants {
    variants: TabVariant[];
    columnHeight: VariantsColumnHeight | undefined;
    menu: TabVariantMenuItem[] | undefined;
}

/** Every layout under these variants, including variants nested under tab-menu members. */
export function flattenTabVariantLayouts(variants: TabVariant[]): DocsNavigationItem[][] {
    return variants.flatMap((variant) =>
        variant.nestedVariants != null ? flattenTabVariantLayouts(variant.nestedVariants.variants) : [variant.layout]
    );
}

/** These variants and every variant nested under them, outer first. */
export function flattenNestedTabVariants(variants: TabVariant[]): TabVariant[] {
    return variants.flatMap((variant) => [
        variant,
        ...(variant.nestedVariants != null ? flattenNestedTabVariants(variant.nestedVariants.variants) : [])
    ]);
}

export type DocsNavigationItem =
    | DocsNavigationItem.Page
    | DocsNavigationItem.Section
    | DocsNavigationItem.ApiSection
    | DocsNavigationItem.LibrarySection
    | DocsNavigationItem.Link
    | DocsNavigationItem.Changelog;

export declare namespace DocsNavigationItem {
    export interface Page
        extends CjsFdrSdk.navigation.v1.WithPermissions,
            CjsFdrSdk.navigation.latest.WithFeatureFlags {
        type: "page";
        title: string;
        /** Name from `profile:` in docs.yml. The innermost one wins for the pages below it. */
        profile?: string | undefined;
        icon: string | AbsoluteFilePath | undefined;
        absolutePath: AbsoluteFilePath;
        slug: string | undefined;
        hidden: boolean | undefined;
        noindex: boolean | undefined;
        availability: Availability | undefined;
    }

    export interface Section
        extends CjsFdrSdk.navigation.v1.WithPermissions,
            CjsFdrSdk.navigation.latest.WithFeatureFlags {
        type: "section";
        title: string;
        /** Name from `profile:` in docs.yml. The innermost one wins for the pages below it. */
        profile?: string | undefined;
        icon: string | AbsoluteFilePath | undefined;
        contents: DocsNavigationItem[];
        collapsed: boolean | "open-by-default" | undefined;
        collapsible: boolean | undefined;
        collapsedByDefault: boolean | undefined;
        slug: string | undefined;
        hidden: boolean | undefined;
        skipUrlSlug: boolean | undefined;
        overviewAbsolutePath: AbsoluteFilePath | undefined;
        availability: Availability | undefined;
    }

    export interface ApiSection
        extends CjsFdrSdk.navigation.v1.WithPermissions,
            CjsFdrSdk.navigation.latest.WithFeatureFlags {
        type: "apiSection";
        title: string;
        icon: string | AbsoluteFilePath | undefined;
        apiName: string | undefined;
        specs: ParsedApiSpecConfiguration[] | undefined;
        openrpc: string | undefined;
        audiences: Audiences;
        availability: Availability | undefined;
        showErrors: boolean;
        tagDescriptionPages: boolean;
        snippetsConfiguration: SnippetsConfiguration | undefined;
        postman: string | undefined;
        overviewAbsolutePath: AbsoluteFilePath | undefined;
        navigation: ParsedApiReferenceLayoutItem[];
        collapsed: boolean | "open-by-default" | undefined;
        hidden: boolean | undefined;
        slug: string | undefined;
        skipUrlSlug: boolean | undefined;
        alphabetized: boolean;
        sortByAvailability: SortByAvailabilityValue[] | undefined;
        flattened: boolean;
        paginated: boolean;
        showScopes: boolean;
        types: boolean;
        playground: PlaygroundSettings | undefined;
    }

    export interface Link {
        type: "link";
        text: string;
        url: string;
        icon: string | AbsoluteFilePath | undefined;
        target: Target | undefined;
    }

    export interface Changelog
        extends CjsFdrSdk.navigation.v1.WithPermissions,
            CjsFdrSdk.navigation.latest.WithFeatureFlags {
        type: "changelog";
        changelog: AbsoluteFilePath[];
        title: string;
        icon: string | AbsoluteFilePath | undefined;
        hidden: boolean | undefined;
        slug: string | undefined;
        subscribe: ChangelogSubscribe | undefined;
    }

    export interface LibrarySection
        extends CjsFdrSdk.navigation.v1.WithPermissions,
            CjsFdrSdk.navigation.latest.WithFeatureFlags {
        type: "librarySection";
        /** The name of the library (must match a key in the `libraries` section) */
        libraryName: string;
        /** Override display title for this library reference */
        title: string | undefined;
        /** Override URL slug for this library reference */
        slug: string | undefined;
    }

    export interface VersionedSnippetLanguageConfiguration {
        package: string;
        version: string;
    }

    export interface SnippetsConfiguration {
        python: string | VersionedSnippetLanguageConfiguration | undefined;
        typescript: string | VersionedSnippetLanguageConfiguration | undefined;
        go: string | VersionedSnippetLanguageConfiguration | undefined;
        java: string | VersionedSnippetLanguageConfiguration | undefined;
        ruby: string | VersionedSnippetLanguageConfiguration | undefined;
        csharp: string | VersionedSnippetLanguageConfiguration | undefined;
        php: string | VersionedSnippetLanguageConfiguration | undefined;
        swift: string | VersionedSnippetLanguageConfiguration | undefined;
        cli: string | VersionedSnippetLanguageConfiguration | undefined;
    }
}

export interface ParsedApiSpecConfiguration {
    type: ApiSpecType;
    absolutePath: AbsoluteFilePath;
    namespace: string | undefined;
    absoluteOverlayPaths: AbsoluteFilePath[];
    absoluteOverridePaths: AbsoluteFilePath[];
    settings: ApiSpecImportSettings | undefined;
}

export type ApiSpecType = "openapi" | "asyncapi" | "graphql";

export declare namespace ParsedApiReferenceLayoutItem {
    export interface Section
        extends CjsFdrSdk.navigation.v1.WithPermissions,
            CjsFdrSdk.navigation.latest.WithFeatureFlags {
        type: "section";
        title: string; // title
        referencedSubpackages: string[]; // subpackage IDs
        overviewAbsolutePath: AbsoluteFilePath | undefined;
        contents: ParsedApiReferenceLayoutItem[];
        slug: string | undefined;
        hidden: boolean | undefined;
        icon: string | AbsoluteFilePath | undefined;
        skipUrlSlug: boolean | undefined;
        collapsed: boolean | "open-by-default" | undefined;
        collapsible: boolean | undefined;
        collapsedByDefault: boolean | undefined;
        availability: Availability | undefined;
        playground: PlaygroundSettings | undefined;
    }
    export interface Package
        extends CjsFdrSdk.navigation.v1.WithPermissions,
            CjsFdrSdk.navigation.latest.WithFeatureFlags {
        type: "package";
        title: string | undefined; // defaults to subpackage title
        package: string; // subpackage ID
        overviewAbsolutePath: AbsoluteFilePath | undefined;
        contents: ParsedApiReferenceLayoutItem[];
        slug: string | undefined;
        hidden: boolean | undefined;
        icon: string | AbsoluteFilePath | undefined;
        skipUrlSlug: boolean | undefined;
        availability: Availability | undefined;
        playground: PlaygroundSettings | undefined;
    }

    export interface Endpoint
        extends CjsFdrSdk.navigation.v1.WithPermissions,
            CjsFdrSdk.navigation.latest.WithFeatureFlags {
        type: "endpoint";
        endpoint: string; // endpoint locator
        title: string | undefined;
        icon: string | AbsoluteFilePath | undefined;
        slug: string | undefined;
        hidden: boolean | undefined;
        availability: Availability | undefined;
        playground: PlaygroundSettings | undefined;
    }

    export interface Operation
        extends CjsFdrSdk.navigation.v1.WithPermissions,
            CjsFdrSdk.navigation.latest.WithFeatureFlags {
        type: "operation";
        operation: string; // GraphQL operation locator (e.g., "QUERY account" or "QUERY namespace.createUser")
        title: string | undefined;
        slug: string | undefined;
        hidden: boolean | undefined;
        availability: Availability | undefined;
    }

    export interface Item {
        type: "item";
        value: string; // this could be either an endpoint or subpackage.
    }
}

export type ParsedApiReferenceLayoutItem =
    | ParsedApiReferenceLayoutItem.Item
    | ParsedApiReferenceLayoutItem.Section
    | ParsedApiReferenceLayoutItem.Package
    | ParsedApiReferenceLayoutItem.Endpoint
    | ParsedApiReferenceLayoutItem.Operation
    | DocsNavigationItem.Page
    | DocsNavigationItem.Link;

/**
 * Parsed configuration for the source location of a library documentation source.
 * A `git` input can be generated remotely or resolved locally with `--local`;
 * a `path` input points at a local checkout and requires `--local`.
 */
export type ParsedLibraryInputConfiguration =
    | {
          type: "git";
          /** GitHub URL to the repository containing the library source code */
          git: string;
          /** Optional path within the repository to the library source */
          subpath: string | undefined;
          /** Optional git ref (branch, tag, or commit SHA) to check out */
          ref: string | undefined;
      }
    | {
          type: "path";
          /** Path (relative to docs.yml) to a local checkout of the library source */
          path: string;
      };

/**
 * Parsed configuration for a library documentation source.
 * Used by `fern docs md generate` to generate MDX files from library source code.
 */
export interface ParsedLibraryConfiguration {
    /** Configuration for the library source location */
    input: ParsedLibraryInputConfiguration;
    /** Configuration for the library documentation output */
    output: {
        /** The output directory where MDX files will be generated */
        path: string;
    };
    /** The programming language of the library source code */
    lang: LibraryLanguage;
}

/**
 * Represents a navigation overlay for a single locale, extracted from
 * `translations/<lang>/docs.yml` (or, for backwards compatibility,
 * `translations/<lang>/fern/docs.yml`) and any referenced product/version YAML files.
 *
 * These overlays contain only the translatable fields (display-name, title, subtitle,
 * announcement message) keyed by the identifiers used in the source YAML (tab IDs,
 * product slugs/display-names, etc.). They are applied to the resolved nav tree before
 * the translated DocsDefinition is sent to FDR.
 */
export interface TranslationNavigationOverlay {
    /** Translated tab display names, keyed by tab ID */
    tabs: Record<string, TabOverlay> | undefined;
    /** Translated product entries, matched by slug or display-name */
    products: ProductOverlay[] | undefined;
    /** Translated version entries, matched by slug or display-name */
    versions: VersionOverlay[] | undefined;
    /** Translated announcement message */
    announcement: AnnouncementOverlay | undefined;
    /** Translated navigation items (sections, pages), from the navigation YAML */
    navigation: NavigationItemOverlay[] | undefined;
    /**
     * Translated navbar links (CTAs). When present, these replace the docs-level
     * navbar links in the FDR upload for this locale.
     */
    navbarLinks: CjsFdrSdk.docs.v1.commons.NavbarLink[] | undefined;
    /** Translated `settings.search-text` (the search bar placeholder) for this locale. */
    searchText?: string;
}

export interface TabOverlay {
    displayName: string | undefined;
    slug: string | undefined;
}

export interface ProductOverlay {
    slug: string | undefined;
    displayName: string | undefined;
    subtitle: string | undefined;
    announcement: AnnouncementOverlay | undefined;
    /** Per-product tab overlays from the referenced nav file */
    tabs: Record<string, TabOverlay> | undefined;
    /** Per-product navigation overlays from the referenced nav file */
    navigation: NavigationItemOverlay[] | undefined;
    /** Per-product version overlays for products with multiple versions */
    versions: VersionOverlay[] | undefined;
}

export interface VersionOverlay {
    slug: string | undefined;
    displayName: string | undefined;
    /** Per-version tab overlays from the referenced nav file */
    tabs: Record<string, TabOverlay> | undefined;
    /** Per-version navigation overlays from the referenced nav file */
    navigation: NavigationItemOverlay[] | undefined;
}

export interface AnnouncementOverlay {
    message: string | undefined;
}

export type NavigationItemOverlay =
    | NavigationItemOverlay.Page
    | NavigationItemOverlay.Section
    | NavigationItemOverlay.Link
    | NavigationItemOverlay.ApiReference
    | NavigationItemOverlay.ApiPackage
    | NavigationItemOverlay.Endpoint
    | NavigationItemOverlay.Tab
    | NavigationItemOverlay.Variant;

export declare namespace NavigationItemOverlay {
    export interface Page {
        type: "page";
        title: string | undefined;
        slug: string | undefined;
    }
    export interface Section {
        type: "section";
        title: string | undefined;
        slug: string | undefined;
        contents: NavigationItemOverlay[] | undefined;
    }
    /** `{ link: "Translated label" }` — matched positionally among sibling links. */
    export interface Link {
        type: "link";
        title: string | undefined;
    }
    /** `{ api: "Translated title", slug?: ..., layout?: [...] }` */
    export interface ApiReference {
        type: "apiReference";
        title: string | undefined;
        slug: string | undefined;
        layout: NavigationItemOverlay[] | undefined;
    }
    /** `{ <package-name>: { title?: ..., slug?: ..., contents?: [...] } }` inside an `api` layout. */
    export interface ApiPackage {
        type: "apiPackage";
        packageName: string;
        title: string | undefined;
        slug: string | undefined;
        contents: NavigationItemOverlay[] | undefined;
    }
    /** `{ endpoint: "POST /path", title?: ..., slug?: ... }` inside an `api` layout. */
    export interface Endpoint {
        type: "endpoint";
        endpoint: string;
        title: string | undefined;
        slug: string | undefined;
    }
    export interface Tab {
        type: "tab";
        tabId: string;
        layout: NavigationItemOverlay[] | undefined;
        variants: VariantOverlay[] | undefined;
    }
    export interface Variant {
        type: "variant";
        title: string | undefined;
        subtitle: string | undefined;
        slug: string | undefined;
    }
}

export interface VariantOverlay {
    title: string | undefined;
    subtitle: string | undefined;
    slug: string | undefined;
}

/** A docs.yml `remote-paths` entry: a path prefix reverse-proxied to an HTTPS destination. */
export interface RemotePathConfig {
    path: string;
    destination: string;
}

/** docs.yml `subscribe` on a changelog: replaces the "Subscribe via RSS" button with a link. */
export interface ChangelogSubscribe {
    label: string | undefined;
    href: string;
}
