import { describe, expect, it } from "vitest";
import { AbstractConverterContext } from "../AbstractConverterContext.js";
import { FernDeprecationExtension } from "../extensions/x-fern-deprecation.js";

function convert(value: unknown) {
    return new FernDeprecationExtension({
        breadcrumbs: [],
        node: { "x-fern-deprecation": value },
        context: {} as AbstractConverterContext<object>
    }).convert();
}

describe("FernDeprecationExtension", () => {
    it("converts announced, sunset and successor", () => {
        expect(
            convert({
                announced: "2026-10-29",
                sunset: "2027-01-15T00:00:00Z",
                successor: { method: "get", path: "/v3.2/revenue", docsUrl: "https://docs.example.com/v32" }
            })
        ).toEqual({
            announced: "2026-10-29",
            sunset: "2027-01-15T00:00:00Z",
            successor: { method: "GET", path: "/v3.2/revenue", url: "https://docs.example.com/v32" }
        });
    });

    it("accepts unquoted YAML dates", () => {
        expect(convert({ announced: new Date("2026-10-29"), sunset: new Date("2027-01-15T12:30:00Z") })).toEqual({
            announced: "2026-10-29",
            sunset: "2027-01-15T12:30:00Z",
            successor: undefined
        });
    });

    it("accepts a successor given only as a URL", () => {
        expect(convert({ successor: { url: "https://docs.example.com/v32" } })?.successor).toEqual({
            method: undefined,
            path: undefined,
            url: "https://docs.example.com/v32"
        });
    });

    it.each([undefined, "deprecated", true, {}, { successor: {} }])("ignores %j", (value) => {
        expect(convert(value)).toBeUndefined();
    });
});
