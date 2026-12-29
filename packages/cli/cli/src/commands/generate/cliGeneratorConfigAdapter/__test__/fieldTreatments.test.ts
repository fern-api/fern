import { describe, expect, it } from "vitest";

import { FIELD_TREATMENT_OVERRIDES, LOCAL_FIELD_ADDITIONS } from "../fieldTreatmentOverrides.js";
import { classifyFields, FIELD_TREATMENTS } from "../fieldTreatments.js";
import { HOSTED_FIELD_TREATMENTS } from "../hostedFieldTreatments.js";
import { mapSdkConfigToGeneratorsYml, RULES } from "../mapSdkConfigToGeneratorsYml.js";
import { cliTargetLeafPaths, irLeaves, isCliTargetPath, nonDefaultLeaves, schemaLeafPaths } from "../walkIr.js";
import { cliIr, codes, facts } from "./helpers.js";

const INPUT = { configDir: "/work", outDir: "/work", generatorVersion: "0.49.0", specFacts: [facts()] };
const RULE_PATHS = new Set(RULES.flatMap((rule) => rule.paths));

describe("treatment table coverage", () => {
    const schemaPaths = cliTargetLeafPaths();

    it("lists every leaf path a cli target can carry", () => {
        const missing = [...schemaPaths].filter((path) => FIELD_TREATMENTS[path] == null);
        expect(missing).toEqual([]);
    });

    it("lists no path that a cli target cannot carry", () => {
        const extra = Object.keys(FIELD_TREATMENTS).filter((path) => !schemaPaths.has(path));
        expect(extra).toEqual([]);
    });

    it("leaves out other languages' settings and keeps the cli ones", () => {
        expect(isCliTargetPath("generation.language.typescript.outputEsm")).toBe(false);
        expect(isCliTargetPath("generation.language.mcp.browser.*")).toBe(false);
        expect(isCliTargetPath("generation.language.cli.binaryName")).toBe(true);
        expect(isCliTargetPath("generation.includeWatermark")).toBe(true);
        expect(isCliTargetPath("package.bugs.url")).toBe(true);
        expect([...schemaPaths].some((path) => path.startsWith("generation.language.cli."))).toBe(true);
        expect([...schemaLeafPaths()].some((path) => path.startsWith("generation.language.typescript."))).toBe(true);
    });

    it("uses only Map, Warn, Reject and Ignore", () => {
        const treatments = new Set(Object.values(FIELD_TREATMENTS).map((entry) => entry.treatment));
        expect([...treatments].filter((treatment) => !["Map", "Warn", "Reject", "Ignore"].includes(treatment))).toEqual(
            []
        );
    });

    it("has an override only for a path the hosted table lists", () => {
        const unknown = Object.keys(FIELD_TREATMENT_OVERRIDES).filter((path) => HOSTED_FIELD_TREATMENTS[path] == null);
        expect(unknown).toEqual([]);
    });

    it("has an addition only for a path the hosted table does not list", () => {
        const hosted = Object.keys(LOCAL_FIELD_ADDITIONS).filter((path) => HOSTED_FIELD_TREATMENTS[path] != null);
        expect(hosted).toEqual([]);
    });

    it("has a rule for every Map path, and every path a rule claims is Map", () => {
        const unowned = Object.entries(FIELD_TREATMENTS)
            .filter(([path, entry]) => entry.treatment === "Map" && !RULE_PATHS.has(path))
            .map(([path]) => path);
        const notMap = [...RULE_PATHS].filter((path) => FIELD_TREATMENTS[path]?.treatment !== "Map");
        expect({ unowned, notMap }).toEqual({ unowned: [], notMap: [] });
    });
});

describe("local overrides", () => {
    it.each([
        ["source.specs[].specUrl", "Map"],
        ["output.delivery", "Map"],
        ["output.path", "Map"],
        ["output.github.repository", "Map"],
        ["output.github.mode", "Map"],
        ["output.github.branch", "Map"],
        ["output.github.host", "Warn"],
        ["output.github.workflows", "Warn"],
        ["output.fileName", "Warn"],
        ["api.auth.schemes[].tokenHeader", "Map"],
        ["api.auth.schemes[].tokenPrefix", "Map"],
        ["api.auth.schemes[].flows[].refreshUrl", "Map"],
        ["api.auth.endpointSecurity", "Map"],
        ["target.generatorVersion", "Map"],
        ["target.sdkVersion", "Ignore"],
        ["target.apiName", "Ignore"],
        ["output.distribution.docker.image", "Reject"],
        ["output.distribution.winget.identifier", "Reject"],
        ["output.distribution.rpm.gpgKeySecretName", "Reject"],
        ["output.distribution.apt.repository", "Reject"],
        ["source.apiImportSettings.errorResponses.name", "Map"],
        ["client.preferExplicitAuth", "Reject"],
        ["generation.language.cli.bodyFlags", "Reject"],
        ["generation.language.cli.profiles.listStyle", "Reject"],
        ["api.webhookSignature.algorithmHeader.header", "Warn"],
        ["generation.naming.versionTypeName", "Warn"],
        ["source.apiImportSettings.namespacedErrors", "Map"],
        ["source.specs[].apiImportSettings.namespacedErrors", "Map"],
        ["api.auth.schemes[].tokenPresentation", "Reject"],
        ["docs.includeAgentsMd", "Warn"],
        ["generation.language.cli.profiles.revokeHint", "Reject"],
        ["generation.language.cli.flags.*.name", "Reject"],
        ["generation.language.cli.flags.*.short", "Reject"],
        ["generation.language.cli.flags.*.values.*", "Reject"],
        ["generation.language.cli.flags.*.only", "Reject"],
        ["output.publish.registry", "Map"],
        ["output.publish.trustedPublishing", "Map"],
        ["output.publish.tokenEnvironmentVariable", "Map"],
        ["output.publish.url", "Map"],
        ["output.publish.releaseBranch", "Warn"],
        ["output.publish.tolerateRepublish", "Warn"],
        ["output.publish.publishToJsr", "Warn"],
        ["output.publish.isPackagePrivate", "Reject"],
        ["output.publish.version", "Reject"],
        ["output.publish.shouldGeneratePublishWorkflow", "Reject"],
        ["output.publish.credentialsRef", "Reject"],
        ["output.publish.credentials.token", "Reject"]
    ])("treats %s as %s", (path, treatment) => {
        expect(FIELD_TREATMENTS[path]?.treatment).toBe(treatment);
    });

    it("rejects every publish field of the other registries", () => {
        const npmFields = new Set([
            "registry",
            "trustedPublishing",
            "tokenEnvironmentVariable",
            "url",
            "releaseBranch",
            "tolerateRepublish",
            "publishToJsr",
            "isPackagePrivate",
            "version",
            "shouldGeneratePublishWorkflow",
            "credentialsRef"
        ]);
        const others = Object.entries(FIELD_TREATMENTS).filter(
            ([path]) =>
                path.startsWith("output.publish.") &&
                !path.startsWith("output.publish.credentials.") &&
                !npmFields.has(path.slice("output.publish.".length))
        );
        expect(others.length).toBeGreaterThan(0);
        expect(others.filter(([, entry]) => entry.treatment !== "Reject")).toEqual([]);
    });
});

describe("walker", () => {
    it("drops defaulted fields with serializeSdkConfigIrV1 before walking", () => {
        const paths = nonDefaultLeaves(cliIr()).map((leaf) => leaf.schemaPath);
        expect(paths).not.toContain("api.baseUrl");
        expect(paths).not.toContain("client.timeoutMs");
    });

    it("produces no diagnostics for a minimal cli target", () => {
        expect(classifyFields(cliIr(), RULE_PATHS)).toEqual([]);
    });

    it("adds a warning for a Warn field, an error for a Reject field, nothing for Ignore", () => {
        const warned = classifyFields(cliIr({ client: { timeoutMs: 5000 } }), RULE_PATHS);
        expect(codes(warned)).toEqual(["warning CLI_TARGET_IGNORED_FIELD client.timeoutMs"]);
        const rejected = classifyFields(
            cliIr({ package: { extraDependencies: [{ name: "serde", version: "1", extras: ["x"] }] } }),
            RULE_PATHS
        );
        expect(rejected.some((diagnostic) => diagnostic.code === "CLI_TARGET_UNSUPPORTED_FIELD")).toBe(true);
        expect(
            classifyFields(
                cliIr({ source: { specs: [{ specType: "openapi", specUrl: "./o.yml", name: "N" }] } }),
                RULE_PATHS
            )
        ).toEqual([]);
    });

    it("warns for api.baseUrl and for a header value", () => {
        const diagnostics = classifyFields(
            cliIr({ api: { baseUrl: "https://x.test", headers: [{ name: "X-A", value: "v" }] } }),
            RULE_PATHS
        );
        expect(codes(diagnostics)).toEqual([
            "warning CLI_TARGET_IGNORED_FIELD api.baseUrl",
            "warning CLI_TARGET_IGNORED_FIELD api.headers[0].value"
        ]);
    });

    it("hands a Map field to its rule, and errors if no rule claims that path", () => {
        expect(classifyFields(cliIr({ api: { defaultEnvironment: "prod" } }), RULE_PATHS)).toEqual([]);
        const unclaimed = classifyFields(cliIr({ api: { defaultEnvironment: "prod" } }), new Set());
        expect(codes(unclaimed)).toContain("error CLI_TARGET_UNOWNED_FIELD api.defaultEnvironment");
    });

    it("treats a record as one .* path and a union as the paths of all members", () => {
        const paths = schemaLeafPaths();
        expect([...paths].some((path) => path.includes(".*"))).toBe(true);
        expect(paths.has("api.auth.schemes[].tokenHeader")).toBe(true);
        expect(paths.has("api.auth.schemes[].location")).toBe(true);
    });

    it("uses the source.specs[].namespace form for array members, and [i] in display paths", () => {
        const leaves = irLeaves({ source: { specs: [{ namespace: "a" }, { namespace: "b" }] } });
        expect(leaves.map((leaf) => [leaf.schemaPath, leaf.displayPath])).toEqual([
            ["source.specs[].namespace", "source.specs[0].namespace"],
            ["source.specs[].namespace", "source.specs[1].namespace"]
        ]);
    });

    it.each([
        [
            "an empty credentialHints block",
            { generation: { language: { cli: { errors: { credentialHints: {} } } } } },
            "error CLI_TARGET_UNSUPPORTED_FIELD generation.language.cli.errors.credentialHints"
        ]
    ])("rejects %s, although it has no field of its own", (_name, overrides, expected) => {
        expect(codes(classifyFields(cliIr(overrides), RULE_PATHS))).toEqual([expected]);
    });

    it("maps empty inline error response schemas at root and spec scope", () => {
        expect(
            classifyFields(
                cliIr({
                    source: {
                        specs: [
                            {
                                specType: "openapi",
                                specUrl: "./openapi.yml",
                                id: "main",
                                apiImportSettings: { errorResponses: { schema: {} } }
                            }
                        ],
                        apiImportSettings: { errorResponses: { schema: {} } }
                    }
                }),
                RULE_PATHS
            )
        ).toEqual([]);
    });

    it("returns an error for an unknown non-default field", () => {
        const diagnostics = classifyFields(cliIr(), RULE_PATHS, () => [
            { schemaPath: "api.brandNew", displayPath: "api.brandNew", value: true }
        ]);
        expect(codes(diagnostics)).toEqual(["error CLI_TARGET_UNKNOWN_FIELD api.brandNew"]);
    });
});

describe("mapper with classification", () => {
    it("stops before the rules when a field is rejected", () => {
        const result = mapSdkConfigToGeneratorsYml(
            cliIr({ package: { extraDependencies: [{ name: "serde", version: "1", extras: ["x"] }] } }),
            INPUT
        );
        expect(result.diagnostics.some((diagnostic) => diagnostic.code === "CLI_TARGET_UNSUPPORTED_FIELD")).toBe(true);
        expect(result.generatorsYml).toEqual({});
    });

    it("rejects generation.language.cli.specUrls, which the Fern CLI generator cannot honor", () => {
        const result = mapSdkConfigToGeneratorsYml(
            cliIr({
                generation: { language: { cli: { specUrls: { main: "https://api.example.com/openapi.json" } } } }
            }),
            INPUT
        );
        expect(codes(result.diagnostics)).toEqual([
            "error CLI_TARGET_UNSUPPORTED_FIELD generation.language.cli.specUrls.main"
        ]);
        expect(result.generatorsYml).toEqual({});
    });

    it("reports warnings from the table and still maps", () => {
        const result = mapSdkConfigToGeneratorsYml(cliIr({ client: { timeoutMs: 5000 } }), INPUT);
        expect(codes(result.diagnostics)).toEqual(["warning CLI_TARGET_IGNORED_FIELD client.timeoutMs"]);
        expect(result.generatorsYml.groups).toBeDefined();
    });
});
