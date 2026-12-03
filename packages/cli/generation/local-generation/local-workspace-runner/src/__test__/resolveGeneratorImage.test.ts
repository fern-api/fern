import { describe, expect, it } from "vitest";
import { resolveGeneratorImage } from "../constants";

describe("resolveGeneratorImage", () => {
    it("tags a bare generator name with its version", () => {
        expect(
            resolveGeneratorImage({
                containerImage: undefined,
                name: "fernapi/fern-python-sdk",
                version: "4.0.0"
            })
        ).toBe("fernapi/fern-python-sdk:4.0.0");
    });

    it("prefers an explicit container image over the generator name", () => {
        expect(
            resolveGeneratorImage({
                containerImage: "ghcr.io/acme/fern-python-sdk",
                name: "fernapi/fern-python-sdk",
                version: "4.0.0"
            })
        ).toBe("ghcr.io/acme/fern-python-sdk:4.0.0");
    });

    it("returns a pinned digest unchanged rather than appending a tag", () => {
        const digest = `ghcr.io/acme/fern-python-sdk@sha256:${"a".repeat(64)}`;

        expect(
            resolveGeneratorImage({
                containerImage: digest,
                name: "fernapi/fern-python-sdk",
                version: "4.0.0"
            })
        ).toBe(digest);
    });

    /**
     * The adapter selects by Fern generator name and version, but is published under its own
     * namespace, so an adapter invocation pulls that exact release from there.
     */
    describe("on-prem adapter", () => {
        const ON_PREM_ADAPTER = {
            containerImage: undefined,
            name: "fernapi/fern-python-sdk",
            version: "6.8.0"
        };

        it("pulls the exact version the invocation asks for from the adapter namespace", () => {
            expect(resolveGeneratorImage(ON_PREM_ADAPTER, {})).toBe("fernenterprise/fern-python-sdk:6.8.0");
        });

        it("pulls the same exact version regardless of the retired USE_FERN_RC switch", () => {
            expect(resolveGeneratorImage(ON_PREM_ADAPTER, { USE_FERN_RC: "true" })).toBe(
                "fernenterprise/fern-python-sdk:6.8.0"
            );
        });

        it("pulls a pre-release only when the invocation pins it", () => {
            expect(resolveGeneratorImage({ ...ON_PREM_ADAPTER, version: "6.8.0-rc.4" }, {})).toBe(
                "fernenterprise/fern-python-sdk:6.8.0-rc.4"
            );
        });

        it("leaves a generator below the cutover alone", () => {
            expect(
                resolveGeneratorImage(
                    { containerImage: undefined, name: "fernapi/fern-python-sdk", version: "5.9.0" },
                    {}
                )
            ).toBe("fernapi/fern-python-sdk:5.9.0");
        });

        it("leaves a generator the adapter does not replace alone", () => {
            expect(
                resolveGeneratorImage({ containerImage: undefined, name: "fernapi/fern-postman", version: "9.9.9" }, {})
            ).toBe("fernapi/fern-postman:9.9.9");
        });

        it("prefers an explicit container image, such as a customer mirror", () => {
            expect(
                resolveGeneratorImage({ ...ON_PREM_ADAPTER, containerImage: "ghcr.io/acme/fern-python-sdk" }, {})
            ).toBe("ghcr.io/acme/fern-python-sdk:6.8.0");
        });

        it("does not override a pinned digest", () => {
            const digest = `fernenterprise/fern-python-sdk@sha256:${"b".repeat(64)}`;

            expect(resolveGeneratorImage({ ...ON_PREM_ADAPTER, containerImage: digest }, {})).toBe(digest);
        });

        it("pulls from an overridden namespace when one is set", () => {
            expect(resolveGeneratorImage(ON_PREM_ADAPTER, { FERN_RC_NAMESPACE: "acme-staging" })).toBe(
                "acme-staging/fern-python-sdk:6.8.0"
            );
        });

        it("falls back to the default namespace when the override is blank", () => {
            expect(resolveGeneratorImage(ON_PREM_ADAPTER, { FERN_RC_NAMESPACE: "  " })).toBe(
                "fernenterprise/fern-python-sdk:6.8.0"
            );
        });

        it("substitutes the language's own reference, not python's, for every adapter name", () => {
            expect(
                resolveGeneratorImage(
                    { containerImage: undefined, name: "fernapi/fern-typescript-node-sdk", version: "4.8.0" },
                    {}
                )
            ).toBe("fernenterprise/fern-typescript-sdk:4.8.0");
        });
    });
});
