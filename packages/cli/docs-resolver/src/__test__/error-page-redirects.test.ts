import { FernNavigation } from "@fern-api/fdr-sdk";
import { vi } from "vitest";

import { DocsDefinitionResolver } from "../DocsDefinitionResolver.js";

function withErrorPageRedirects(
    errorPageRedirects: { source: string; destination: string; permanent: boolean }[],
    authored: { source: string; destination: string }[] | undefined,
    root: object,
    warn = vi.fn()
): unknown {
    const resolver = Object.create(DocsDefinitionResolver.prototype) as DocsDefinitionResolver;
    Reflect.set(resolver, "errorPageRedirects", errorPageRedirects);
    Reflect.set(resolver, "taskContext", { logger: { warn } });
    const fn = Reflect.get(resolver, "withErrorPageRedirects") as (redirects: unknown, root: unknown) => unknown;
    return fn.call(resolver, authored, root);
}

function root(versions: { slug: string; default: boolean; pageSlugs?: string[] }[]): FernNavigation.V1.RootNode {
    return {
        type: "root",
        slug: "docs",
        child: {
            type: "versioned",
            children: versions.map(({ slug, default: isDefault, pageSlugs = [] }) => ({
                type: "version",
                slug,
                default: isDefault,
                child: {
                    type: "unversioned",
                    child: {
                        type: "sidebarRoot",
                        children: pageSlugs.map((slug) => ({ type: "page", slug, title: "Authored page" }))
                    }
                }
            }))
        }
    } as unknown as FernNavigation.V1.RootNode;
}

const redirect = (source: string, destination: string) => ({ source, destination, permanent: false });

describe("error page redirects in the docs config", () => {
    it("keeps authored redirects as they are when there are no error page redirects", () => {
        const authored = [{ source: "/old", destination: "/new" }];
        expect(withErrorPageRedirects([], authored, root([]))).toBe(authored);
    });

    it("puts authored redirects first", () => {
        expect(
            withErrorPageRedirects(
                [redirect("/docs/api/errors/not-found-error", "/docs/api/get")],
                [{ source: "/old", destination: "/new" }],
                root([])
            )
        ).toEqual([
            { source: "/old", destination: "/new" },
            redirect("/docs/api/errors/not-found-error", "/docs/api/get")
        ]);
    });

    it("adds the unversioned URL for error pages under the default version only", () => {
        expect(
            withErrorPageRedirects(
                [
                    redirect("/docs/v2/api/errors/not-found-error", "/docs/v2/api/get"),
                    redirect("/docs/v1/api/errors/not-found-error", "/docs/v1/api/get")
                ],
                undefined,
                root([
                    { slug: "docs/v2", default: true },
                    { slug: "docs/v1", default: false }
                ])
            )
        ).toEqual([
            redirect("/docs/v2/api/errors/not-found-error", "/docs/v2/api/get"),
            redirect("/docs/v1/api/errors/not-found-error", "/docs/v1/api/get"),
            redirect("/docs/api/errors/not-found-error", "/docs/v2/api/get")
        ]);
    });

    it("keeps the product prefix on the unversioned URL in a versioned product", () => {
        const productRoot = {
            type: "root",
            slug: "docs",
            child: {
                type: "productgroup",
                children: [
                    {
                        type: "product",
                        slug: "docs/plants",
                        child: {
                            type: "versioned",
                            children: [
                                {
                                    type: "version",
                                    slug: "docs/plants/v2",
                                    default: true,
                                    child: { type: "unversioned", child: { type: "sidebarRoot", children: [] } }
                                }
                            ]
                        }
                    }
                ]
            }
        };
        expect(
            withErrorPageRedirects(
                [redirect("/docs/plants/v2/api/errors/not-found-error", "/docs/plants/v2/api/get")],
                undefined,
                productRoot
            )
        ).toEqual([
            redirect("/docs/plants/v2/api/errors/not-found-error", "/docs/plants/v2/api/get"),
            redirect("/docs/plants/api/errors/not-found-error", "/docs/plants/v2/api/get")
        ]);
    });

    it("does not redirect a default-version alias occupied by a page outside the API reference", () => {
        const source = "/docs/v2/api/errors/not-found-error";
        const alias = "docs/api/errors/not-found-error";
        const versioned = root([{ slug: "docs/v2", default: true, pageSlugs: [alias] }]);
        const warn = vi.fn();
        expect(withErrorPageRedirects([redirect(source, "/docs/v2/api/get")], undefined, versioned, warn)).toEqual([
            redirect(source, "/docs/v2/api/get")
        ]);
        expect(warn).toHaveBeenCalledWith(expect.stringContaining(alias));
    });
});
