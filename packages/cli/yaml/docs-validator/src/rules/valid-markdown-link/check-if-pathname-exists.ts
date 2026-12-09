import { isHttpUrl } from "@fern-api/core-utils";
import { wrapWithHttps } from "@fern-api/docs-resolver";
import { AbsoluteFilePath, dirname, doesPathExist, join, RelativeFilePath } from "@fern-api/fs-utils";
import { isDynamicSpecialDocPage } from "./dynamic-special-doc-page.js";
import { getRedirectForPath } from "./redirect-for-path.js";
import { addLeadingSlash, removeLeadingSlash, removeTrailingSlash } from "./url-utils.js";
import { withBasePathPrepended } from "./with-base-path-prepended.js";

/**
 * Checks if the given path exists in the docs.
 *
 * For a given pathname, there's two scenarios:
 * 1. the pathname is a slug to a page in the docs (e.g. `/docs/my-page`)
 * 2. the pathname is a path to a file in the docs (e.g. `/docs/my-file.md`)
 *
 * Crucially, the current file may referenced by two slugs, so if the target pathname contains a relativized path,
 * we will need to check that if the relativized paths can be found on all of the slugs for the current file.
 */
export async function checkIfPathnameExists({
    pathname,
    markdown,
    absoluteFilepath,
    workspaceAbsoluteFilePath,
    pageSlugs,
    absoluteFilePathsToSlugs,
    redirects = [],
    baseUrl,
    versionSlugs = [],
    productSlugs = [],
    isSlugVisible = () => true
}: {
    pathname: string;
    markdown: boolean;
    absoluteFilepath?: AbsoluteFilePath;
    workspaceAbsoluteFilePath: AbsoluteFilePath;
    pageSlugs: Set<string>;
    absoluteFilePathsToSlugs: Map<AbsoluteFilePath, string[]>;
    redirects?: {
        source: string;
        destination: string;
        permanent?: boolean;
    }[];
    baseUrl: {
        domain: string;
        basePath?: string;
    };
    versionSlugs?: string[];
    productSlugs?: string[];
    /**
     * Whether the link is rendered on the given slug of the current file. Links inside `<If versions>` or
     * `<If products>` blocks are hidden on some versions/products, so they should not be checked there.
     */
    isSlugVisible?: (slug: string) => boolean;
}): Promise<true | string[]> {
    pathname = removeTrailingSlash(pathname);
    const allSlugs = absoluteFilepath != null ? (absoluteFilePathsToSlugs.get(absoluteFilepath) ?? []) : [];
    const slugs = allSlugs.filter(isSlugVisible);

    // the link is hidden by `<If>` on every slug of the current file, so it never renders
    if (allSlugs.length > 0 && slugs.length === 0) {
        return true;
    }

    // base case: empty pathname is valid
    if (pathname.trim() === "") {
        return true;
    }

    pathname = withoutAnchors(pathname);

    // if the pathname starts with `/`, it must either be a slug or a file in the current workspace
    if (pathname.startsWith("/")) {
        // only check slugs if the file is expected to be a markdown file
        let redirectedPath = withoutAnchors(withRedirects(pathname, baseUrl, redirects));
        for (let redirectCount = 0; redirectCount < 5; ++redirectCount) {
            const nextRedirectPath = withoutAnchors(withRedirects(redirectedPath, baseUrl, redirects));
            if (redirectedPath === nextRedirectPath) {
                break;
            }
            redirectedPath = nextRedirectPath;
        }

        // If the redirect destination is an external URL, consider it valid
        // This handles cases where internal paths redirect to external services
        // (e.g., /ui -> https://auth-platform.example.com)
        if (isExternalUrl(redirectedPath)) {
            return true;
        }

        if (isDynamicSpecialDocPage(redirectedPath, baseUrl.basePath)) {
            return true;
        }

        if (markdown && hasPageSlug(pageSlugs, removeLeadingSlash(redirectedPath))) {
            return true;
        }

        // Page slugs always include the site's basePath (e.g. `docs/about`), but authors
        // commonly write absolute links as site-relative paths without the basePath
        // (e.g. `/about` or `/v2/guide`). Try matching with the basePath prepended so
        // both forms resolve.
        if (markdown) {
            const basePathPrefixed = withBasePathPrepended(redirectedPath, baseUrl.basePath);
            if (basePathPrefixed != null && hasPageSlug(pageSlugs, basePathPrefixed)) {
                return true;
            }
        }

        // For versioned/product pages, absolute links like `/about` resolve within the current context.
        // Check if the pathname exists under any version or product prefix that the current file belongs to.
        const contextSlugs = [...versionSlugs, ...productSlugs];
        if (markdown && contextSlugs.length > 0) {
            for (const slug of slugs) {
                for (const contextSlug of contextSlugs) {
                    if (slug.startsWith(contextSlug + "/") || slug === contextSlug) {
                        const prefixedPath = `${contextSlug}/${removeLeadingSlash(redirectedPath)}`;
                        if (hasPageSlug(pageSlugs, prefixedPath)) {
                            return true;
                        }
                        break;
                    }
                }
            }
        }

        const absolutePath = join(workspaceAbsoluteFilePath, RelativeFilePath.of(removeLeadingSlash(pathname)));

        if (await doesPathExist(absolutePath, "file")) {
            return true;
        }

        return slugs.map((slug) => addLeadingSlash(slug));
    }

    if (absoluteFilepath != null) {
        // if the pathname does not start with a `/`, it is a relative path.

        // If pathname is `.` we'll check if the current directory exists.
        if (pathname === ".") {
            const currentDirPath = dirname(absoluteFilepath);
            if (await doesPathExist(currentDirPath, "directory")) {
                return true;
            }
        }

        // We'll check if the pathname is a relativized path
        const relativizedPathname = join(dirname(absoluteFilepath), RelativeFilePath.of(pathname));

        if (await doesPathExist(relativizedPathname, "file")) {
            return true;
        }
    }

    // if this file isn't expected to be a markdown file, we don't have to check the slugs
    if (!markdown) {
        return slugs.map((slug) => addLeadingSlash(slug));
    }

    // if that fails, we need to check if the path exists against all of the slugs for the current file
    const brokenSlugs: string[] = [];
    for (const slug of slugs) {
        const url = new URL(`/${slug}`, wrapWithHttps(baseUrl.domain));
        const targetSlug = withRedirects(new URL(pathname, url).pathname, baseUrl, redirects);
        // If the redirect destination is an external URL, consider it valid
        if (isExternalUrl(targetSlug)) {
            continue;
        }
        if (!hasPageSlug(pageSlugs, removeLeadingSlash(targetSlug))) {
            brokenSlugs.push(slug);
        }
    }

    return brokenSlugs.length > 0 ? brokenSlugs : true;
}

const MARKDOWN_EXTENSION_PATTERN = /\.(md|mdx)$/;
const SCOPED_LLMS_TXT_SUFFIX = "/llms.txt";
const SPECIAL_DOC_PAGE_FILENAMES = new Set([
    "llms.txt",
    "llms-full.txt",
    "openapi.json",
    "openapi.yaml",
    "openapi.yml",
    "asyncapi.json",
    "asyncapi.yaml",
    "asyncapi.yml"
]);

function isSpecialDocPageFilename(slug: string): boolean {
    const lastSegment = slug.split("/").pop() ?? "";
    return SPECIAL_DOC_PAGE_FILENAMES.has(lastSegment);
}

/**
 * Checks whether a normalized slug (without a leading slash) matches a visitable docs route,
 * including Fern's per-page `.md`/`.mdx` twins and section-scoped `<slug>/llms.txt` indexes.
 */
export function hasPageSlug(pageSlugs: Set<string>, candidateSlug: string): boolean {
    if (pageSlugs.has(candidateSlug)) {
        return true;
    }

    if (MARKDOWN_EXTENSION_PATTERN.test(candidateSlug)) {
        const withoutExt = candidateSlug.replace(MARKDOWN_EXTENSION_PATTERN, "");
        if (withoutExt.length > 0 && !isSpecialDocPageFilename(withoutExt) && pageSlugs.has(withoutExt)) {
            return true;
        }
    }

    if (candidateSlug.endsWith(SCOPED_LLMS_TXT_SUFFIX)) {
        const parentSlug = candidateSlug.slice(0, -SCOPED_LLMS_TXT_SUFFIX.length);
        if (parentSlug.length > 0 && !isSpecialDocPageFilename(parentSlug) && pageSlugs.has(parentSlug)) {
            return true;
        }
    }

    return false;
}

function withRedirects(
    pathname: string,
    baseUrl: { domain: string; basePath?: string },
    redirects: { source: string; destination: string; permanent?: boolean }[]
) {
    const result = getRedirectForPath(pathname, baseUrl, redirects);
    if (result == null) {
        return pathname;
    }
    return result.redirect.destination;
}

function withoutAnchors(slug: string): string {
    const hashIndex = slug.indexOf("#");
    if (hashIndex === -1) {
        return slug;
    }
    return slug.substring(0, hashIndex);
}

/**
 * Checks if a path is an external URL (starts with http:// or https://).
 * This is used to identify when a redirect destination points to an external service,
 * which should be considered valid without checking if it exists in the docs navigation.
 */
function isExternalUrl(path: string): boolean {
    return isHttpUrl(path);
}
