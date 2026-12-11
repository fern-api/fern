import { describe, expect, it } from "vitest";

import { DocsDefinitionResolver } from "../DocsDefinitionResolver.js";

function convertDocsSettingsFor(parsedDocsConfig: {
    settings?: Record<string, unknown>;
    experimental?: {
        loginOverride?: string;
        externalSitemaps?: string[];
    };
}): Record<string, unknown> | undefined {
    const resolver = Object.create(DocsDefinitionResolver.prototype) as DocsDefinitionResolver;
    Reflect.set(resolver, "_parsedDocsConfig", parsedDocsConfig);

    const convertDocsSettings = Reflect.get(resolver, "convertDocsSettings") as () =>
        | Record<string, unknown>
        | undefined;
    return convertDocsSettings.call(resolver);
}

describe("DocsDefinitionResolver.convertDocsSettings", () => {
    it("returns undefined when settings and experimental fields are unset", () => {
        expect(convertDocsSettingsFor({})).toBeUndefined();
    });

    it("merges experimental.loginOverride when settings is undefined", () => {
        expect(
            convertDocsSettingsFor({
                experimental: { loginOverride: "https://auth.example.com/login" }
            })
        ).toEqual({
            search: undefined,
            loginOverride: "https://auth.example.com/login"
        });
    });

    it("preserves existing settings fields when merging experimental.loginOverride", () => {
        expect(
            convertDocsSettingsFor({
                settings: { hide404Page: true },
                experimental: { loginOverride: "https://auth.example.com/login?client=docs" }
            })
        ).toEqual({
            hide404Page: true,
            search: undefined,
            loginOverride: "https://auth.example.com/login?client=docs"
        });
    });

    it("omits loginOverride when experimental.loginOverride is unset", () => {
        const result = convertDocsSettingsFor({
            settings: { hide404Page: true }
        });
        expect(result).toEqual({
            hide404Page: true,
            search: undefined
        });
        expect(result).not.toHaveProperty("loginOverride");
    });
});
