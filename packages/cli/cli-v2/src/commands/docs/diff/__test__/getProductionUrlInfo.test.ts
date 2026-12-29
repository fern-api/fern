import { describe, expect, it } from "vitest";
import { getProductionUrlInfo } from "../command.js";

const url = "https://acme.docs.buildwithfern.com";

describe("getProductionUrlInfo", () => {
    it("prefers the custom domain", () => {
        expect(getProductionUrlInfo({ instances: [{ url, customDomain: "docs.acme.com" }] })).toEqual({
            baseUrl: "https://docs.acme.com"
        });
    });

    it("uses the first of several custom domains", () => {
        expect(
            getProductionUrlInfo({ instances: [{ url, customDomain: ["docs.acme.com", "docs.acme.dev"] }] })
        ).toEqual({ baseUrl: "https://docs.acme.com" });
    });

    it("falls back to the instance url", () => {
        expect(getProductionUrlInfo({ instances: [{ url }] })).toEqual({ baseUrl: url });
    });
});
