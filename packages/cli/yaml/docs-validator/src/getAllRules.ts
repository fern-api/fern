import { Rule } from "./Rule.js";
import { AccentColorContrastRule } from "./rules/accent-color-contrast/index.js";
import { AllRolesMustBeDeclaredRule } from "./rules/all-roles-must-be-declared/index.js";
import { ApiSectionHasDefinitionRule } from "./rules/api-section-has-definition/index.js";
import { DuplicateH1Rule } from "./rules/duplicate-h1/index.js";
import { FilepathsExistRule } from "./rules/filepaths-exist/index.js";
import { ForeignSyntaxRule } from "./rules/foreign-syntax/index.js";
import { KatexRule } from "./rules/katex/index.js";
import { LibraryFoldersInNavigationRule } from "./rules/library-folders-in-navigation/index.js";
import { MissingRedirectsRule } from "./rules/missing-redirects/index.js";
import { NavigationConflicts } from "./rules/navigation-conflicts/index.js";
import { NoCircularRedirectsRule } from "./rules/no-circular-redirects/index.js";
import { NoNonComponentRefsRule } from "./rules/no-non-component-refs/index.js";
import { NoOpenApiV2InDocsRule } from "./rules/no-openapi-v2-in-docs/index.js";
import { PackageImportRule } from "./rules/package-import/index.js";
import { RobotsTxtOnInstanceUrlRequiresRobotsTxtRule } from "./rules/robots-txt-on-instance-url-requires-robots-txt/index.js";
import { TranslationDirectoriesExistRule } from "./rules/translation-directories-exist/index.js";
import { UndefinedVariableRule } from "./rules/undefined-variable/index.js";
import { UnknownComponentRule } from "./rules/unknown-component/index.js";
import { ValidChangelogSlugRule } from "./rules/valid-changelog-slug/index.js";
import { ValidDocsEndpoints } from "./rules/valid-docs-endpoints/index.js";
import { ValidEmbeddingOriginsRule } from "./rules/valid-embedding-origins/index.js";
import { ValidFileTypes } from "./rules/valid-file-types/index.js";
import { ValidFrontmatter } from "./rules/valid-frontmatter/index.js";
import { ValidInstanceUrlRule } from "./rules/valid-instance-url/index.js";
import { ValidLocalReferencesRule } from "./rules/valid-local-references/index.js";
import { ValidMarkdownRule } from "./rules/valid-markdown/index.js";
import { ValidMarkdownLinks } from "./rules/valid-markdown-link/index.js";
import { ValidOpenApiExamples } from "./rules/valid-openapi-examples/index.js";
import { ValidProfilesRule } from "./rules/valid-profiles/index.js";
import { ValidRedirectsFilesRule } from "./rules/valid-redirects-files/index.js";
import { ValidRemotePathsRule } from "./rules/valid-remote-paths/index.js";
import { ValidSecurityTxtRule } from "./rules/valid-security-txt/index.js";
import { ValidSkillsPageActionRule } from "./rules/valid-skills-page-action/index.js";
import { ValidTabMenuRule } from "./rules/valid-tab-menu/index.js";
import { ValidTranslationsConfigRule } from "./rules/valid-translations-config/index.js";
import { ValidVersionRefRule } from "./rules/valid-version-ref/index.js";
import { ValidWellKnownSkillsRule } from "./rules/valid-well-known-skills/index.js";
import { ValidateProductFileRule } from "./rules/validate-product-file/index.js";
import { ValidateVersionFileRule } from "./rules/validate-version-file/index.js";
import { VoidTagsRule } from "./rules/void-tags/index.js";

const allRules = [
    ValidRedirectsFilesRule, // Report redirects files that could not be read
    FilepathsExistRule,
    ApiSectionHasDefinitionRule, // Every `api:` navigation item must resolve to a loadable API definition
    NoOpenApiV2InDocsRule, // Check OpenAPI v2 first (more fundamental issue)
    ValidOpenApiExamples, // Validate human examples in OpenAPI specs
    NoNonComponentRefsRule, // Check non-component references (will skip v2 files)
    ValidLocalReferencesRule, // Validate that local references actually exist
    ValidMarkdownRule, // Compile each page's MDX and surface syntax errors (e.g. unclosed components)
    DuplicateH1Rule, // Warn when a page's first heading is an H1 that repeats the frontmatter title
    VoidTagsRule, // Warn when an HTML void element (e.g. <br>) is not self-closed
    ForeignSyntaxRule, // Warn on other-framework syntax (::: admonitions, Liquid, Hugo, [[wiki]])
    UnknownComponentRule, // Warn on a capitalized JSX component that is not known or imported
    KatexRule, // Warn on inline/block math KaTeX cannot render
    UndefinedVariableRule, // Warn on `{{ ... }}` interpolation Fern does not substitute
    PackageImportRule, // Warn on a bare npm import (beta, does not resolve in published docs)
    NavigationConflicts,
    ValidateVersionFileRule,
    ValidVersionRefRule, // Reject a version entry that declares both 'ref' and 'path'
    ValidateProductFileRule,
    ValidInstanceUrlRule, // Validate instance URLs have valid subdomains
    ValidEmbeddingOriginsRule, // Validate settings.embedding.allowed-origins are well-formed CSP frame-ancestors sources
    ValidRemotePathsRule, // Validate remote-paths: safe path prefixes and public https destinations
    RobotsTxtOnInstanceUrlRequiresRobotsTxtRule, // Warn when experimental.robots-txt-on-instance-url is set without agents.robots-txt
    NoCircularRedirectsRule, // Detect circular redirect chains
    ValidTranslationsConfigRule,
    MissingRedirectsRule, // Check if any previously published URLs disappear without a redirect
    AccentColorContrastRule,
    ValidMarkdownLinks,
    LibraryFoldersInNavigationRule, // Warn when only some generated library folders are wired into navigation
    ValidFileTypes,
    ValidDocsEndpoints,
    AllRolesMustBeDeclaredRule,
    ValidProfilesRule, // Every `profile:` must name an entry in `profiles:`
    ValidFrontmatter,
    TranslationDirectoriesExistRule,
    ValidChangelogSlugRule,
    ValidTabMenuRule, // tab-menu members need exactly one navigation entry with a layout or variants
    ValidWellKnownSkillsRule, // Validate author-supplied Agent Skills bundles under .well-known/
    ValidSecurityTxtRule, // Validate the agents.security-txt file: Contact and an unexpired Expires
    ValidSkillsPageActionRule // Validate the "Install skills" page action display config
    // ValidMarkdownFileReferences
];

export function getAllRules(exclusions?: string[]): Rule[] {
    if (!exclusions) {
        return allRules;
    }
    const set = new Set(exclusions);
    return allRules.filter((r) => !set.has(r.name));
}
