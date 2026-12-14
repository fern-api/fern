import { describe, expect, it } from "vitest";

import { mapSdkConfigToGeneratorsYml } from "../../mapSdkConfigToGeneratorsYml.js";
import { cliIr, codes, errorCodes, facts, warningCodes } from "../helpers.js";

function map(overrides: Record<string, unknown> = {}, outDir = "/work", specFacts = [facts()]) {
    return mapSdkConfigToGeneratorsYml(cliIr(overrides), {
        configDir: "/work",
        outDir,
        generatorVersion: "0.49.0",
        specFacts
    });
}

const GITHUB_TARGET = {
    language: "cli",
    sourceOrigin: "postman",
    sdkName: "acme",
    sdkVersion: "0.0.0",
    apiName: "api",
    organizationName: "acme"
};

function generator(result: ReturnType<typeof map>): Record<string, unknown> {
    const groups = result.generatorsYml.groups;
    const cli = typeof groups === "object" && groups != null && "cli" in groups ? groups.cli : undefined;
    const generators = typeof cli === "object" && cli != null && "generators" in cli ? cli.generators : undefined;
    const first = Array.isArray(generators) ? generators[0] : undefined;
    return typeof first === "object" && first != null ? { ...first } : {};
}

describe("generator rule", () => {
    it("writes one cli group with fernapi/fern-cli-generator and no ir-version", () => {
        const result = map();
        expect(Object.keys(result.generatorsYml.groups ?? {})).toEqual(["cli"]);
        expect(generator(result)).toEqual({
            name: "fernapi/fern-cli-generator",
            version: "0.49.0",
            output: { location: "local-file-system", path: "./generated/cli" }
        });
    });

    it("maps packageName, description, repository, homepage and keywords into config.packageIdentity", () => {
        const result = map({
            package: {
                packageName: "acme-cli",
                description: "Acme CLI",
                repository: "https://github.com/acme/cli",
                homepage: "https://acme.test",
                keywords: ["acme"]
            }
        });
        expect(generator(result).config).toEqual({
            packageIdentity: {
                name: "acme-cli",
                description: "Acme CLI",
                repository: "https://github.com/acme/cli",
                homepage: "https://acme.test",
                keywords: ["acme"]
            }
        });
    });

    it('formats authors as "Name <email>", or the name alone', () => {
        const result = map({ package: { authors: [{ name: "Ada", email: "ada@acme.test" }, { name: "Bob" }] } });
        expect(generator(result).config).toEqual({ packageIdentity: { authors: ["Ada <ada@acme.test>", "Bob"] } });
    });

    it("maps an SPDX license to metadata.license and packageIdentity.license", () => {
        const result = map({ package: { license: { type: "MIT" } } });
        expect(generator(result).metadata).toEqual({ license: "MIT" });
        expect(generator(result).config).toEqual({ packageIdentity: { license: "MIT" } });
    });

    it.each([
        ["APACHE", "Apache-2.0", { license: "Apache-2.0" }],
        ["apache", "Apache-2.0", { license: "Apache-2.0" }],
        ["Apache-2.0", "Apache-2.0", { license: "Apache-2.0" }],
        ["apache-2.0", "Apache-2.0", { license: "Apache-2.0" }],
        ["mit", "MIT", { license: "MIT" }],
        ["gpl-3.0-only", "GPL-3.0-only", undefined],
        ["GPL3", "GPL-3.0-only", undefined],
        ["UNLICENSED", "UNLICENSED", undefined],
        ["BSD-3-Clause", "BSD-3-Clause", undefined]
    ])("maps license type %s to the SPDX id %s, and writes metadata.license only for MIT and Apache-2.0", (type, spdx, metadata) => {
        const result = map({ package: { license: { type } } });
        expect(errorCodes(result.diagnostics)).toEqual([]);
        expect(generator(result).config).toEqual({ packageIdentity: { license: spdx } });
        expect(generator(result).metadata).toEqual(metadata);
    });

    it("maps a custom license file to metadata.license.custom, relative to the output folder", () => {
        const result = map({ package: { license: { type: "custom", path: "./LICENSE" } } }, "/work/out");
        expect(generator(result).metadata).toEqual({ license: { custom: "../LICENSE" } });
    });

    it("maps extraDependencies and extraDevDependencies to Cargo tables, with a --locked hint", () => {
        const result = map({
            package: {
                extraDependencies: [
                    { name: "serde", version: "1" },
                    { name: "local", source: { type: "path", path: "../local" } }
                ],
                extraDevDependencies: [{ name: "insta", version: "1", features: ["yaml"] }]
            }
        });
        expect(generator(result).config).toEqual({
            extraDependencies: { serde: "1", local: { path: "../local" } },
            extraDevDependencies: { insta: { version: "1", features: ["yaml"] } }
        });
        expect(result.hints.some((hint) => hint.includes("--locked"))).toBe(true);
    });

    it("maps generation.wireTests.enabled to config.generateWireTests", () => {
        expect(generator(map({ generation: { wireTests: { enabled: true } } })).config).toEqual({
            generateWireTests: true
        });
    });

    it("copies the typed CLI generation settings into config under the generator's key names", () => {
        const cli = {
            binaryName: "Acme CLI",
            customCommands: false,
            rootGroup: "api",
            profiles: {
                enabled: true,
                commandName: "accounts",
                revokeOperation: "iam.keys.remove",
                provisionOperation: {
                    operation: "iam.keys.create",
                    credential: { username: "sid", password: "secret" },
                    revokeParameters: { Sid: "sid" },
                    flag: "generate-key",
                    parameters: { name: "{profile}" },
                    profileParameters: { account: "username" }
                },
                updateCommand: true,
                regions: { ie1: "dublin" },
                activateRemaining: true,
                requireCredential: true,
                listStyle: "detailed",
                accountParameter: "account"
            },
            listItemFields: true,
            pipedFormat: "table",
            errors: {
                credentialHints: {
                    accountEnvironmentVariable: "ACME_ACCOUNT_ID",
                    accountParameter: "account"
                }
            },
            bodyFlags: true,
            requiredFlags: { "iam.keys.create": ["name"] },
            missingRequiredStyle: "listed",
            nonInteractive: true,
            splitTypeCrates: true,
            userAgentSuffixFlag: "via"
        };
        const result = map({ generation: { language: { cli } } });
        expect(result.diagnostics).toEqual([]);
        expect(generator(result).config).toEqual(cli);
    });

    it("writes only the CLI generation settings that are set, and warns for the Go CLI options", () => {
        const result = map({ generation: { language: { cli: { binaryName: "acme", skills: true } } } });
        expect(generator(result).config).toEqual({ binaryName: "acme" });
        expect(codes(result.diagnostics)).toEqual(["warning CLI_TARGET_IGNORED_FIELD generation.language.cli.skills"]);
    });

    it("maps output.distribution to config.distribution with the generator's secret-name keys", () => {
        const result = map({
            target: GITHUB_TARGET,
            output: {
                delivery: "github",
                github: { repository: "acme/cli", mode: "release" },
                distribution: {
                    githubApp: { appIdSecretName: "PUBLISH_APP_ID", privateKeySecretName: "PUBLISH_APP_KEY" },
                    homebrew: { tap: "acme/homebrew-tap", formula: "acme", tokenSecretName: "TAP_PAT" },
                    scoop: { bucket: "acme/scoop-bucket" }
                }
            }
        });
        expect(errorCodes(result.diagnostics)).toEqual([]);
        expect(generator(result).config).toEqual({
            distribution: {
                githubApp: { appIdSecret: "PUBLISH_APP_ID", privateKeySecret: "PUBLISH_APP_KEY" },
                homebrew: { tap: "acme/homebrew-tap", formula: "acme", tokenEnvironmentVariable: "TAP_PAT" },
                scoop: { bucket: "acme/scoop-bucket" }
            }
        });
        expect(JSON.stringify(result.generatorsYml)).not.toMatch(/HOMEBREW_TAP_TOKEN|SCOOP_BUCKET_TOKEN/);
    });

    describe("output.distribution.githubAttestations", () => {
        function mapAttestations(githubAttestations: unknown, generatorVersion: string) {
            return mapSdkConfigToGeneratorsYml(
                cliIr({
                    target: GITHUB_TARGET,
                    output: {
                        delivery: "github",
                        github: { repository: "acme/cli", mode: "pull-request" },
                        distribution: { githubAttestations }
                    }
                }),
                { configDir: "/work", outDir: "/work", generatorVersion, specFacts: [facts()] }
            );
        }

        it.each([["auto"], [true], [false]])("writes %s to config.distribution as-is", (value) => {
            const result = mapAttestations(value, "0.54.3");
            expect(errorCodes(result.diagnostics)).toEqual([]);
            expect(codes(result.diagnostics)).not.toContain(
                "warning CLI_TARGET_IGNORED_FIELD output.distribution.githubAttestations"
            );
            expect(codes(result.diagnostics)).not.toContain(
                "warning CLI_TARGET_ATTESTATIONS_VERSION output.distribution.githubAttestations"
            );
            expect(generator(result).config).toEqual({ distribution: { githubAttestations: value } });
        });

        it.each([
            ["auto"],
            [false]
        ])("warns CLI_TARGET_ATTESTATIONS_VERSION for %s on a generator that always attests", (value) => {
            const result = mapAttestations(value, "0.54.2");
            expect(codes(result.diagnostics)).toContain(
                "warning CLI_TARGET_ATTESTATIONS_VERSION output.distribution.githubAttestations"
            );
            expect(generator(result).config).toEqual({ distribution: { githubAttestations: value } });
        });

        it("does not warn for true on an older generator, which always attests anyway", () => {
            expect(codes(mapAttestations(true, "0.49.0").diagnostics)).not.toContain(
                "warning CLI_TARGET_ATTESTATIONS_VERSION output.distribution.githubAttestations"
            );
        });
    });

    it("writes local-file-system output at output.path", () => {
        expect(generator(map({ output: { delivery: "files", path: "./sdks/cli" } })).output).toEqual({
            location: "local-file-system",
            path: "./sdks/cli"
        });
    });

    it("writes a github output block with a warning that fern generate will push", () => {
        const result = map({
            target: {
                language: "cli",
                sourceOrigin: "postman",
                sdkName: "acme",
                sdkVersion: "0.0.0",
                apiName: "api",
                organizationName: "acme"
            },
            output: { delivery: "github", github: { repository: "acme/cli", mode: "pull-request", branch: "main" } }
        });
        expect(generator(result).github).toEqual({
            repository: "acme/cli",
            mode: "pull-request",
            branch: "main"
        });
        expect(generator(result)).not.toHaveProperty("output");
        expect(codes(result.diagnostics)).toContain("warning CLI_TARGET_UNTESTED output.github");
    });

    it("warns that zip delivery becomes local files", () => {
        const result = map({ output: { delivery: "zip" } });
        expect(generator(result).output).toEqual({ location: "local-file-system", path: "./generated/cli" });
        expect(warningCodes(result.diagnostics)).toEqual(["CLI_TARGET_ZIP_AS_FILES"]);
    });

    it("produces no errors for a minimal target", () => {
        expect(errorCodes(map().diagnostics)).toEqual([]);
    });
});

describe("generator rule: npm publication", () => {
    const GITHUB = { repository: "acme/cli", mode: "release" };

    function publish(publishBlock: Record<string, unknown>, packageName = "@acme/cli") {
        return map({
            target: GITHUB_TARGET,
            package: { packageName },
            output: { delivery: "github", github: GITHUB, publish: { registry: "npm", ...publishBlock } }
        });
    }

    it("writes an npm output block next to github, with ${NPM_TOKEN} by default", () => {
        const result = publish({});
        expect(errorCodes(result.diagnostics)).toEqual([]);
        expect(generator(result)).toMatchObject({
            output: { location: "npm", "package-name": "@acme/cli", token: "${NPM_TOKEN}" },
            github: GITHUB
        });
    });

    it("writes the token environment variable as ${NAME}", () => {
        expect(generator(publish({ tokenEnvironmentVariable: "ACME_NPM_TOKEN" })).output).toEqual({
            location: "npm",
            "package-name": "@acme/cli",
            token: "${ACME_NPM_TOKEN}"
        });
    });

    it("writes token: OIDC for trusted publishing", () => {
        expect(generator(publish({ trustedPublishing: true })).output).toEqual({
            location: "npm",
            "package-name": "@acme/cli",
            token: "OIDC"
        });
    });

    it("writes a token, not OIDC, when trustedPublishing is false", () => {
        expect(generator(publish({ trustedPublishing: false })).output).toMatchObject({ token: "${NPM_TOKEN}" });
    });

    it("writes the registry url", () => {
        expect(generator(publish({ url: "https://npm.acme.test" })).output).toEqual({
            location: "npm",
            "package-name": "@acme/cli",
            url: "https://npm.acme.test",
            token: "${NPM_TOKEN}"
        });
    });

    function crateName(result: ReturnType<typeof map>): unknown {
        const config = generator(result).config;
        const identity =
            typeof config === "object" && config != null ? Reflect.get(config, "packageIdentity") : undefined;
        return typeof identity === "object" && identity != null ? Reflect.get(identity, "name") : undefined;
    }

    function scoped(generation: Record<string, unknown> = {}, specFacts = [facts()], specs?: unknown[]) {
        return map(
            {
                target: GITHUB_TARGET,
                package: { packageName: "@acme/cli", description: "Acme CLI" },
                output: { delivery: "github", github: GITHUB, publish: { registry: "npm" } },
                generation,
                ...(specs != null ? { source: { specs } } : {})
            },
            "/work",
            specFacts
        );
    }

    it("names the crate from binaryName for a scoped npm name, kebab-cased like the generator", () => {
        const result = scoped({ language: { cli: { binaryName: "Acme_CLI" } } }, [facts({ title: "Acme API" })]);
        expect(generator(result).config).toEqual({
            binaryName: "Acme_CLI",
            packageIdentity: { name: "acme-cli", description: "Acme CLI" }
        });
        expect(generator(result).output).toMatchObject({ "package-name": "@acme/cli" });
        expect(result.hints.join("\n")).toContain(
            '"@acme/cli" is the npm package name and not a valid crate name, so the crate is named "acme-cli" from generation.language.cli.binaryName'
        );
    });

    it("names the crate from the spec title, the generator's default binary name, without binaryName", () => {
        expect(crateName(scoped({}, [facts({ title: "Widgets API" })]))).toBe("widgets-api");
    });

    it("names the crate from the npm name when the binary name is not computable", () => {
        const specs = [
            { specType: "openapi", specUrl: "./a.yml", id: "a" },
            { specType: "openapi", specUrl: "./b.yml", id: "b" }
        ];
        expect(crateName(scoped({}, [facts({ title: "Widgets API" }), facts({ title: "Gadgets API" })], specs))).toBe(
            "acme-cli"
        );
        expect(crateName(scoped({}, [facts()]))).toBe("acme-cli");
        expect(crateName(scoped({}, [undefined] as unknown as ReturnType<typeof facts>[]))).toBe("acme-cli");
    });

    it("names the crate from the npm name when the binary name is not a valid crate name", () => {
        expect(crateName(scoped({ language: { cli: { binaryName: "3d-cli" } } }))).toBe("acme-cli");
        expect(crateName(scoped({}, [facts({ title: "3D API" })]))).toBe("acme-cli");
    });

    it("leaves the crate name to the generator when no valid crate name derives, with a note", () => {
        const result = map({
            target: GITHUB_TARGET,
            package: { packageName: "@1password/cli" },
            output: { delivery: "github", github: GITHUB, publish: { registry: "npm" } }
        });
        expect(generator(result).config).toBeUndefined();
        expect(result.hints.join("\n")).toContain(
            "no valid crate name derives from it, so the generator names the crate"
        );
    });

    it("uses a valid unscoped name for both the npm package and the crate", () => {
        const result = publish({}, "acme-cli");
        expect(generator(result)).toMatchObject({
            output: { "package-name": "acme-cli" },
            config: { packageIdentity: { name: "acme-cli" } }
        });
        expect(result.hints).toEqual([]);
    });

    it("omits a crate name longer than 64 characters that no shorter name replaces", () => {
        const name = `a${"b".repeat(64)}`;
        const result = publish({}, name);
        expect(generator(result)).toMatchObject({ output: { "package-name": name } });
        expect(generator(result).config).toBeUndefined();
    });

    it("keeps packageName as the crate name without npm publication, even when it is not a valid crate name", () => {
        expect(generator(map({ package: { packageName: "@acme/cli" } })).config).toEqual({
            packageIdentity: { name: "@acme/cli" }
        });
        const github = map({
            target: GITHUB_TARGET,
            package: { packageName: "@acme/cli" },
            output: { delivery: "github", github: GITHUB }
        });
        expect(generator(github).output).toBeUndefined();
        expect(generator(github).config).toEqual({ packageIdentity: { name: "@acme/cli" } });
    });

    it.each([
        "releaseBranch",
        "tolerateRepublish",
        "publishToJsr"
    ])("warns that output.publish.%s is not written, and still publishes", (field) => {
        const result = publish({ [field]: field === "releaseBranch" ? "main" : true });
        expect(codes(result.diagnostics)).toContain(`warning CLI_TARGET_IGNORED_FIELD output.publish.${field}`);
        expect(errorCodes(result.diagnostics)).toEqual([]);
        expect(generator(result).output).toMatchObject({ location: "npm" });
    });

    it.each([
        ["isPackagePrivate", true],
        ["version", "1.2.3"],
        ["shouldGeneratePublishWorkflow", false],
        ["credentialsRef", "npm-credentials"],
        ["credentials", { token: "literal" }]
    ])("rejects output.publish.%s", (field, value) => {
        const result = publish({ [field]: value });
        expect(errorCodes(result.diagnostics)).toEqual(["CLI_TARGET_UNSUPPORTED_FIELD"]);
        expect(codes(result.diagnostics)[0]).toContain(`output.publish.${field}`);
        expect(result.generatorsYml).toEqual({});
    });
});
