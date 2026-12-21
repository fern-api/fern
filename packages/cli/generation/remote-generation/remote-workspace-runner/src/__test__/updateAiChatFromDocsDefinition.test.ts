import type { DocsV1Write } from "@fern-api/fdr-sdk";
import type { TaskContext } from "@fern-api/task-context";
import { describe, expect, it, vi } from "vitest";

import { updateAiChatFromDocsDefinition } from "../publishDocs.js";

function createContext() {
    const warn = vi.fn();
    return { context: { logger: { warn } } as unknown as TaskContext, warn };
}

function makeDocsDefinition(aiChatConfig: DocsV1Write.AIChatConfig | undefined): DocsV1Write.DocsDefinition {
    return {
        pages: {},
        config: {
            aiChatConfig
        }
    } as unknown as DocsV1Write.DocsDefinition;
}

describe("updateAiChatFromDocsDefinition", () => {
    it("does not warn when aiChatConfig is absent", async () => {
        const { context, warn } = createContext();
        await updateAiChatFromDocsDefinition({
            docsDefinition: makeDocsDefinition(undefined),
            isPreview: false,
            context
        });
        expect(warn).not.toHaveBeenCalled();
    });

    it("does not warn when aiChatConfig only configures datasources or other non-location settings", async () => {
        const { context, warn } = createContext();
        await updateAiChatFromDocsDefinition({
            docsDefinition: makeDocsDefinition({
                datasources: [{ url: "https://docs.example.com/plants", title: "Plant Guide" }]
            } as unknown as DocsV1Write.AIChatConfig),
            isPreview: false,
            context
        });
        expect(warn).not.toHaveBeenCalled();
    });

    it("does not warn when location is empty", async () => {
        const { context, warn } = createContext();
        await updateAiChatFromDocsDefinition({
            docsDefinition: makeDocsDefinition({ location: [] }),
            isPreview: false,
            context
        });
        expect(warn).not.toHaveBeenCalled();
    });

    it("warns on production publish when location is configured", async () => {
        const { context, warn } = createContext();
        await updateAiChatFromDocsDefinition({
            docsDefinition: makeDocsDefinition({ location: ["docs"] }),
            isPreview: false,
            context
        });
        expect(warn).toHaveBeenCalledTimes(1);
        expect(String(warn.mock.calls[0]?.[0])).toContain(
            "`ai-search.location` in docs.yml is deprecated and ignored. Enable Ask Fern from the Fern dashboard instead, and remove `location` from docs.yml."
        );
    });

    it("does not warn on preview publish even when location is configured", async () => {
        const { context, warn } = createContext();
        await updateAiChatFromDocsDefinition({
            docsDefinition: makeDocsDefinition({ location: ["docs"] }),
            isPreview: true,
            context
        });
        expect(warn).not.toHaveBeenCalled();
    });
});
