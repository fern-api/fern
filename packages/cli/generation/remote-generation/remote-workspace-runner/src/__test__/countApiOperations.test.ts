import { IntermediateRepresentation } from "@fern-api/ir-sdk";
import { describe, expect, it } from "vitest";

import { countApiOperations, emptyDocsSiteMessage } from "../countApiOperations.js";

type ApiShape = Pick<IntermediateRepresentation, "services" | "webhookGroups" | "websocketChannels">;

function ir(shape: { endpoints?: number[]; webhooks?: number[]; channels?: number }): ApiShape {
    return {
        services: Object.fromEntries(
            (shape.endpoints ?? []).map((n, i) => [`service_${i}`, { endpoints: Array<unknown>(n).fill({}) }])
        ),
        webhookGroups: Object.fromEntries(
            (shape.webhooks ?? []).map((n, i) => [`group_${i}`, Array<unknown>(n).fill({})])
        ),
        websocketChannels:
            shape.channels == null
                ? undefined
                : Object.fromEntries(Array.from({ length: shape.channels }, (_, i) => [`channel_${i}`, {}]))
    } as unknown as ApiShape;
}

describe("countApiOperations", () => {
    it("adds up endpoints across services, webhooks across groups, and channels", () => {
        expect(countApiOperations(ir({ endpoints: [2, 3], webhooks: [1], channels: 2 }))).toBe(8);
    });

    it("is zero for a spec with services but no endpoints, and no channels at all", () => {
        expect(countApiOperations(ir({ endpoints: [0, 0] }))).toBe(0);
        expect(countApiOperations(ir({}))).toBe(0);
    });
});

describe("emptyDocsSiteMessage", () => {
    it("blames the spec when there is an API, and the navigation when there is none", () => {
        expect(emptyDocsSiteMessage({ apiWorkspaceCount: 1 })).toContain("its API definition has no endpoints, webhooks or channels");
        expect(emptyDocsSiteMessage({ apiWorkspaceCount: 2 })).toContain("none of its API definitions has any endpoints");
        expect(emptyDocsSiteMessage({ apiWorkspaceCount: 0 })).toContain("no pages and no API");
    });
});
