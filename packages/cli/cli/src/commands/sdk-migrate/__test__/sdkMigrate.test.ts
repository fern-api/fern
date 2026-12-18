import {
    type AbstractAPIWorkspace,
    type FernDefinition,
    type FernWorkspace,
    getOpenAPISettings,
    type Spec
} from "@fern-api/api-workspace-commons";
import { type generatorsYml, parseOpenApiDefinitionSettingsSchema } from "@fern-api/configuration-loader";
import { AbsoluteFilePath } from "@fern-api/fs-utils";
import type { Project } from "@fern-api/project-loader";
import { CliError } from "@fern-api/task-context";
import { FernFiddle } from "@fern-fern/fiddle-sdk";
import { FernConfigMappingError } from "@postman/sdk-config/sdk-config/v1";
import { describe, expect, it, vi } from "vitest";

import type { CliContext } from "../../../cli-context/CliContext.js";
import { loadCompatibleMigrationGroups } from "../loadCompatibleMigrationGroups.js";
import {
    enableLegacyTestGeneration,
    existingSdkConfigConfiguresTests,
    mapFernDefinitionToSdkConfigApi,
    mapFernGroupToSdkConfig
} from "../mapFernGroupToSdkConfig.js";
import {
    identifySourceDerivedApiFields,
    isResolvedMigrationFileSpec,
    type ResolvedMigrationFileSpec,
    resolveMigrationPathParameterStyle,
    resolveMigrationSourceSpecs,
    resolveWorkspaceSourceSpecs,
    serializeMigrationSource
} from "../projectMigrationSource.js";
import { selectMigrationTarget } from "../selectMigrationTarget.js";

/** Hosted MCP output has no registry publication, so read `publish` only where the output has one. */
function publishOf(output: object | undefined): unknown {
    return output != null && "publish" in output ? output.publish : undefined;
}

describe("SDK Config migration", () => {
    it("maps a resolved generator group without reparsing Fern configuration", () => {
        const result = mapFernGroupToSdkConfig({
            fernWorkspace: { definition: createDefinition() },
            group: createGroup([createGenerator("fernapi/fern-typescript-sdk", "typescript", "3.63.3")]),
            source: createSource()
        });

        expect(result.sdkConfig).toMatchObject({
            schemaVersion: "sdk-config/v1",
            sdkName: "migration-api",
            api: {
                audiences: [],
                baseUrl: "https://api.example.com",
                defaultEnvironment: "Production",
                environments: [
                    {
                        name: "Production",
                        urls: [{ name: "default", url: "https://api.example.com" }]
                    }
                ],
                headers: [{ name: "X-API-Version", environmentVariable: "API_VERSION" }]
            },
            targets: [
                {
                    language: "typescript",
                    output: { delivery: "zip" }
                }
            ]
        });
        expect(result.sdkConfig.targets[0]).not.toHaveProperty("generatorVersion");
        expect(result.sdkConfig.sdkVersion).toBeUndefined();
        expect(result.sdkConfig.apiVersion).toBeUndefined();
        expect(result.sdkConfig.client).toBeUndefined();
        expect(result.sdkConfig.package).toBeUndefined();
        expect(result.sdkConfig.docs).toBeUndefined();
        expect(result.sdkConfig.generation).toBeUndefined();
    });

    it("enables unit tests for migrated configs that do not configure tests", () => {
        const result = mapFernGroupToSdkConfig({
            fernWorkspace: { definition: createDefinition() },
            group: createGroup([createGenerator("fernapi/fern-typescript-sdk", "typescript", "3.63.3")]),
            source: createSource()
        });

        expect(enableLegacyTestGeneration(result.sdkConfig).generation).toEqual({ unitTests: { enabled: true } });
    });

    it("keeps configured test settings when enabling legacy test generation", () => {
        const result = mapFernGroupToSdkConfig({
            fernWorkspace: { definition: createDefinition() },
            group: createGroup([createGenerator("fernapi/fern-typescript-sdk", "typescript", "3.63.3")]),
            source: createSource()
        });
        const configured = { ...result.sdkConfig, generation: { wireTests: { enabled: false } } };

        expect(enableLegacyTestGeneration(configured)).toBe(configured);
    });

    it("detects test settings in an existing SDK Config so a merge keeps them", () => {
        expect(existingSdkConfigConfiguresTests(undefined)).toBe(false);
        expect(existingSdkConfigConfiguresTests("schemaVersion: sdk-config/v1\ntargets: []\n")).toBe(false);
        expect(existingSdkConfigConfiguresTests("generation:\n  unitTests:\n    enabled: false\ntargets: []\n")).toBe(
            true
        );
        expect(existingSdkConfigConfiguresTests("generation:\n  wireTests:\n    enabled: true\n")).toBe(true);
    });

    it("uses an explicitly resolved SDK name", () => {
        const result = mapFernGroupToSdkConfig({
            fernWorkspace: { definition: createDefinition() },
            group: createGroup([createGenerator("fernapi/fern-typescript-sdk", "typescript", "3.63.3")]),
            source: createSource(),
            sdkName: "acme"
        });

        expect(result.sdkConfig.sdkName).toBe("acme");
    });

    it("omits downloadSnippets synthesized for local output", () => {
        const generator = createGenerator("fernapi/fern-php-sdk", "php", "2.16.0");
        generator.raw = {
            name: "fernapi/fern-php-sdk",
            version: "2.16.0",
            output: { location: "local-file-system", path: "./generated" }
        };
        generator.outputMode = FernFiddle.OutputMode.downloadFiles({ downloadSnippets: true });

        const result = mapFernGroupToSdkConfig({
            fernWorkspace: { definition: createDefinition() },
            group: createGroup([generator]),
            source: createSource()
        });

        expect(result.sdkConfig.targets[0]?.output).toEqual({ delivery: "files", path: "./generated" });
        expect(result.sdkConfig.docs).toBeUndefined();
        expect(result.diagnostics).not.toEqual(
            expect.arrayContaining([
                expect.objectContaining({ path: ["group", "generators", 0, "outputMode", "downloadSnippets"] })
            ])
        );
    });

    it("preserves explicitly configured snippets for migration", () => {
        const generator = createGenerator("fernapi/fern-php-sdk", "php", "2.16.0");
        generator.raw = {
            name: "fernapi/fern-php-sdk",
            version: "2.16.0",
            output: { location: "local-file-system", path: "./generated" },
            snippets: { path: "./snippets.json" }
        };
        generator.outputMode = FernFiddle.OutputMode.downloadFiles({ downloadSnippets: true });

        const result = mapFernGroupToSdkConfig({
            fernWorkspace: { definition: createDefinition() },
            group: createGroup([generator]),
            source: createSource()
        });

        expect(result.sdkConfig.docs).toEqual({ snippets: { enabled: true } });
        expect(result.diagnostics).not.toEqual(
            expect.arrayContaining([
                expect.objectContaining({ path: ["group", "generators", 0, "outputMode", "downloadSnippets"] })
            ])
        );
    });

    it("preserves exact publish credential environment expressions and omits literal secrets", () => {
        const safe = createGenerator("fernapi/fern-typescript-sdk", "typescript", "3.63.3");
        safe.outputMode = FernFiddle.OutputMode.publishV2(
            FernFiddle.PublishOutputModeV2.npmOverride({
                registryUrl: "https://registry.npmjs.org",
                packageName: "@acme/sdk",
                token: "${NPM_TOKEN}"
            })
        );
        const unsafe = createGenerator("fernapi/fern-python-sdk", "python", "4.0.0");
        unsafe.outputMode = FernFiddle.OutputMode.publishV2(
            FernFiddle.PublishOutputModeV2.pypiOverride({
                registryUrl: "https://upload.pypi.org/legacy/",
                coordinate: "acme-sdk",
                username: "__token__",
                password: "literal-secret"
            })
        );

        const result = mapFernGroupToSdkConfig({
            fernWorkspace: { definition: createDefinition() },
            group: createGroup([safe, unsafe]),
            source: createSource()
        });

        expect(publishOf(result.sdkConfig.targets[0]?.output)).toMatchObject({ token: "${NPM_TOKEN}" });
        expect(publishOf(result.sdkConfig.targets[1]?.output)).toMatchObject({ username: "__token__" });
        expect(publishOf(result.sdkConfig.targets[1]?.output)).not.toHaveProperty("password");
        expect(JSON.stringify(result.sdkConfig)).not.toContain("literal-secret");
        expect(result.diagnostics).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    code: "FERN_PUBLISH_CREDENTIAL_REQUIRES_ENVIRONMENT_VARIABLE",
                    path: ["targets", "1", "output", "publish", "password"]
                })
            ])
        );
        expect(result.diagnostics).not.toEqual(
            expect.arrayContaining([
                expect.objectContaining({ path: ["targets", "1", "output", "publish", "username"] })
            ])
        );
    });

    it("omits literal Maven usernames because they can be tokens", () => {
        const generator = createGenerator("fernapi/fern-java-sdk", "java", "3.0.0");
        generator.outputMode = FernFiddle.OutputMode.publishV2(
            FernFiddle.PublishOutputModeV2.mavenOverride({
                registryUrl: "https://central.sonatype.com",
                coordinate: "com.acme:sdk",
                username: "literal-user-token",
                password: "${MAVEN_PASSWORD}"
            })
        );

        const result = mapFernGroupToSdkConfig({
            fernWorkspace: { definition: createDefinition() },
            group: createGroup([generator]),
            source: createSource()
        });

        expect(publishOf(result.sdkConfig.targets[0]?.output)).not.toHaveProperty("username");
        expect(JSON.stringify(result.sdkConfig)).not.toContain("literal-user-token");
        expect(result.diagnostics).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    code: "FERN_PUBLISH_CREDENTIAL_REQUIRES_ENVIRONMENT_VARIABLE",
                    path: ["targets", "0", "output", "publish", "username"],
                    reason: expect.stringContaining("Sonatype user tokens")
                })
            ])
        );
    });

    it("preserves Maven signing expressions only when the complete signature is safe", () => {
        const generator = createGenerator("fernapi/fern-java-sdk", "java", "3.0.0");
        generator.outputMode = FernFiddle.OutputMode.publishV2(
            FernFiddle.PublishOutputModeV2.mavenOverride({
                registryUrl: "https://central.sonatype.com",
                coordinate: "com.acme:sdk",
                username: "${MAVEN_USERNAME}",
                password: "${MAVEN_PASSWORD}",
                signature: {
                    keyId: "${MAVEN_KEY_ID}",
                    password: "literal-signing-secret",
                    secretKey: "${MAVEN_SECRET_KEY}"
                }
            })
        );

        const result = mapFernGroupToSdkConfig({
            fernWorkspace: { definition: createDefinition() },
            group: createGroup([generator]),
            source: createSource()
        });

        expect(publishOf(result.sdkConfig.targets[0]?.output)).toMatchObject({
            username: "${MAVEN_USERNAME}",
            password: "${MAVEN_PASSWORD}"
        });
        expect(publishOf(result.sdkConfig.targets[0]?.output)).not.toHaveProperty("signature");
        expect(JSON.stringify(result.sdkConfig)).not.toContain("literal-signing-secret");
    });

    it("maps top-level replay configuration into SDK Config", () => {
        const result = mapFernGroupToSdkConfig({
            fernWorkspace: { definition: createDefinition() },
            group: createGroup([createGenerator("fernapi/fern-typescript-sdk", "typescript", "4.0.0")]),
            source: createSource(),
            replay: { enabled: true }
        });

        expect(result.sdkConfig.replay).toEqual({ enabled: true });
    });

    it("preserves API-level path parameter behavior in the customer SDK Config", () => {
        const result = mapFernGroupToSdkConfig({
            fernWorkspace: { definition: createDefinition() },
            group: createGroup([createGenerator("fernapi/fern-typescript-sdk", "typescript", "4.0.0")]),
            source: createSource(),
            clientPathParameterStyle: "wrapped"
        });

        expect(result.sdkConfig.client?.pathParameterStyle).toBe("wrapped");
    });

    it("maps supported Python generator settings into SDK Config", () => {
        const generator = createGenerator("fernapi/fern-python-sdk", "python", "5.0.0");
        generator.config = {
            client: {
                class_name: "BaseSdkClient",
                filename: "base_client.py",
                exported_class_name: "SdkClient",
                exported_filename: "client.py"
            },
            pydantic_config: { skip_validation: true },
            follow_redirects_by_default: true,
            default_bytes_stream_chunk_size: 1024,
            recursion_limit: 10_000,
            extras: { pyaudio: ["audio-runtime"] },
            additional_init_exports: [{ from: "types", imports: ["ApiError"] }],
            stream_abstraction: true
        };

        const result = mapFernGroupToSdkConfig({
            fernWorkspace: { definition: createDefinition() },
            group: createGroup([generator]),
            source: createSource()
        });

        expect(result.sdkConfig.client).toMatchObject({ responseValidation: false });
        expect(result.sdkConfig.generation).toMatchObject({
            naming: { clientName: "BaseSdkClient", exportedClientName: "SdkClient" }
        });
        expect(result.sdkConfig.targets[0]?.generation).toMatchObject({
            packageManager: "poetry",
            client: { fileName: "base_client.py", exportedFileName: "client.py" },
            followRedirectsByDefault: true,
            defaultBytesStreamChunkSize: 1024,
            recursionLimit: 10_000,
            extras: { pyaudio: ["audio-runtime"] },
            additionalInitExports: [{ from: "types", imports: ["ApiError"] }],
            streamAbstraction: true
        });
        expect(result.diagnostics).toEqual([]);
    });

    it("does not diagnose a floating legacy version when the migrated target is intentionally unpinned", () => {
        const result = mapFernGroupToSdkConfig({
            fernWorkspace: { definition: createDefinition() },
            group: createGroup([createGenerator("fernapi/fern-python-sdk", "python", "latest")]),
            source: createSource()
        });

        expect(result.sdkConfig.targets[0]).not.toHaveProperty("generatorVersion");
        expect(result.diagnostics).not.toEqual(
            expect.arrayContaining([expect.objectContaining({ code: "FERN_GENERATOR_VERSION_NOT_EXACT" })])
        );
    });

    it("maps the Go generator packageLayout setting into SDK Config", () => {
        const generator = createGenerator("fernapi/fern-go-sdk", "go", "1.0.0");
        generator.config = { packageLayout: "types" };

        const result = mapFernGroupToSdkConfig({
            fernWorkspace: { definition: createDefinition() },
            group: createGroup([generator]),
            source: createSource()
        });

        expect(result.sdkConfig.targets[0]?.generation).toMatchObject({ packageLayout: "types" });
        expect(result.diagnostics).toEqual([]);
    });

    it("preserves package metadata and language-specific README sections across SDK targets", () => {
        const typescript = createGenerator("fernapi/fern-typescript-sdk", "typescript", "4.0.0");
        typescript.config = {
            fetchSupport: "native",
            packageJson: {
                description: "TypeScript SDK for the Example API.",
                author: {
                    name: "Example SDK Team",
                    url: "https://sdk.example.com",
                    email: "support@example.com"
                }
            }
        };
        const php = createGenerator("fernapi/fern-php-sdk", "php", "3.0.0");
        php.config = {
            composerJson: {
                description: "PHP SDK for the Example API.",
                author: {
                    name: "Example SDK Team",
                    url: "https://sdk.example.com",
                    email: "support@example.com"
                },
                license: "MIT"
            }
        };
        const python = createGenerator("fernapi/fern-python-sdk", "python", "6.0.0");
        python.config = {
            pydantic_config: { skip_validation: true },
            additional_init_exports: [{ from: "types", imports: ["SdkError"] }]
        };
        const readme: generatorsYml.ReadmeSchema = {
            apiName: "Example API",
            customSections: [
                { title: "TypeScript usage", language: "typescript", content: "TypeScript example." },
                { title: "PHP usage", language: "php", content: "PHP example." },
                { title: "Python usage", language: "python", content: "Python example." }
            ]
        };
        typescript.readme = readme;
        php.readme = readme;
        python.readme = readme;

        const result = mapFernGroupToSdkConfig({
            fernWorkspace: { definition: createDefinition() },
            group: createGroup([typescript, php, python]),
            source: createSource()
        });

        expect(result.sdkConfig.docs).toEqual({ readme: { apiName: "Example API" } });
        expect(result.sdkConfig.targets).toMatchObject([
            {
                language: "typescript",
                docs: { readme: { customSections: [{ title: "TypeScript usage", content: "TypeScript example." }] } },
                package: {
                    description: "TypeScript SDK for the Example API.",
                    authors: [
                        {
                            name: "Example SDK Team",
                            email: "support@example.com",
                            url: "https://sdk.example.com"
                        }
                    ]
                },
                generation: { httpClient: { name: "fetch" } }
            },
            {
                language: "php",
                docs: { readme: { customSections: [{ title: "PHP usage", content: "PHP example." }] } },
                package: {
                    description: "PHP SDK for the Example API.",
                    authors: [
                        {
                            name: "Example SDK Team",
                            email: "support@example.com",
                            url: "https://sdk.example.com"
                        }
                    ],
                    license: { type: "MIT" }
                }
            },
            {
                language: "python",
                client: { responseValidation: false },
                docs: { readme: { customSections: [{ title: "Python usage", content: "Python example." }] } },
                generation: {
                    additionalInitExports: [{ from: "types", imports: ["SdkError"] }]
                }
            }
        ]);
        expect(result.diagnostics).toEqual([]);
    });

    it("maps endpoint-specific header authentication", () => {
        const definition = createDefinition();
        definition.rootApiFile.contents.auth = { "endpoint-security": {} };
        definition.rootApiFile.contents["auth-schemes"] = {
            ApiKeyAuth: {
                header: "x-api-key",
                name: "apiKey",
                env: "AIRWEAVE_API_KEY",
                docs: "API key authentication"
            }
        };

        const result = mapFernDefinitionToSdkConfigApi(definition);

        expect(result.diagnostics).toEqual([]);
        expect(result.api.auth).toEqual({
            endpointSecurity: true,
            schemes: [
                {
                    id: "ApiKeyAuth",
                    type: "api-key",
                    location: "header",
                    name: "x-api-key",
                    environmentVariable: "AIRWEAVE_API_KEY",
                    description: "API key authentication"
                }
            ]
        });
    });

    it("omits environments and auth that are already represented by the source specification", () => {
        const definition = createDefinition();
        definition.rootApiFile.contents.auth = "ApiKeyAuth";
        definition.rootApiFile.contents["auth-schemes"] = {
            ApiKeyAuth: { header: "x-api-key" }
        };

        const result = mapFernGroupToSdkConfig({
            fernWorkspace: { definition },
            group: createGroup([createGenerator("fernapi/fern-typescript-sdk", "typescript", "4.0.0")]),
            source: createSource(),
            sourceDerivedApiFields: { auth: true, environments: true, headerNames: [] }
        });

        expect(result.sdkConfig.api).toEqual({
            audiences: [],
            headers: [{ name: "X-API-Version", environmentVariable: "API_VERSION" }]
        });
        expect(result.diagnostics).toEqual([]);
    });

    it("keeps the wire header name and client-default, and warns that the name alias is dropped", () => {
        const definition = createDefinition();
        definition.rootApiFile.contents.headers = {
            "X-Twilio-Version": {
                type: "optional<string>",
                name: "twilioVersion",
                env: "TWILIO_VERSION",
                "client-default": "2026-11-01.preview"
            }
        };

        const result = mapFernGroupToSdkConfig({
            fernWorkspace: { definition },
            group: createGroup([createGenerator("fernapi/fern-typescript-sdk", "typescript", "4.0.0")]),
            source: createSource()
        });

        expect(result.sdkConfig.api?.headers).toEqual([
            { name: "X-Twilio-Version", value: "2026-11-01.preview", environmentVariable: "TWILIO_VERSION" }
        ]);
        expect(result.diagnostics).toEqual([
            expect.objectContaining({
                code: "FERN_HEADER_ALIAS_NOT_SUPPORTED",
                severity: "warning",
                path: ["api", "headers", "X-Twilio-Version", "name"]
            })
        ]);
    });

    it("warns when a header client-default cannot be written as a string value", () => {
        const definition = createDefinition();
        definition.rootApiFile.contents.headers = {
            "X-Complex": { type: "optional<string>", "client-default": { nested: true } }
        };

        const result = mapFernGroupToSdkConfig({
            fernWorkspace: { definition },
            group: createGroup([createGenerator("fernapi/fern-typescript-sdk", "typescript", "4.0.0")]),
            source: createSource()
        });

        expect(result.sdkConfig.api?.headers).toEqual([{ name: "X-Complex" }]);
        expect(result.diagnostics).toEqual([
            expect.objectContaining({
                code: "FERN_HEADER_CLIENT_DEFAULT_NOT_SUPPORTED",
                path: ["api", "headers", "X-Complex", "client-default"]
            })
        ]);
    });

    it("omits only global headers that are already represented by the source specification", () => {
        const definition = createDefinition();
        definition.rootApiFile.contents.headers = {
            "X-API-Version": {
                name: "apiVersion",
                type: "optional<string>",
                env: "API_VERSION"
            },
            "X-Request-ID": {
                name: "requestId",
                type: "optional<string>"
            }
        };

        const result = mapFernGroupToSdkConfig({
            fernWorkspace: { definition },
            group: createGroup([createGenerator("fernapi/fern-typescript-sdk", "typescript", "4.0.0")]),
            source: createSource(),
            sourceDerivedApiFields: {
                auth: false,
                environments: false,
                headerNames: ["x-api-version"]
            }
        });

        expect(result.sdkConfig.api?.headers).toEqual([{ name: "X-Request-ID" }]);
    });

    it("only identifies API fields as source-derived for OSS workspaces without Fern overrides", () => {
        const group = createGroup([createGenerator("fernapi/fern-typescript-sdk", "typescript", "4.0.0")]);
        const sourceOnly = createWorkspace("payments", [group]);
        const definition = createDefinition(["X-API-Version"]);
        Object.assign(sourceOnly, { type: "oss" });

        expect(identifySourceDerivedApiFields({ workspace: sourceOnly, groups: [group], definition })).toEqual({
            auth: true,
            environments: true,
            headerNames: ["X-API-Version"]
        });

        const generatorsConfiguration = sourceOnly.generatorsConfiguration;
        if (generatorsConfiguration == null) {
            throw new Error("Expected generators configuration");
        }
        sourceOnly.generatorsConfiguration = {
            ...generatorsConfiguration,
            api: {
                type: "singleNamespace",
                definitions: [],
                auth: "ApiKeyAuth",
                "auth-schemes": { ApiKeyAuth: { header: "x-api-key" } },
                environments: { Production: "https://api.example.com" },
                "default-environment": "Production",
                headers: { "X-Configured": "string" }
            }
        };
        expect(identifySourceDerivedApiFields({ workspace: sourceOnly, groups: [group], definition })).toEqual({
            auth: false,
            environments: false,
            headerNames: []
        });

        Object.assign(sourceOnly, { type: "fern" });
        expect(identifySourceDerivedApiFields({ workspace: sourceOnly, groups: [group], definition })).toEqual({
            auth: false,
            environments: false,
            headerNames: []
        });
    });

    it("fails explicitly when a clone loses global header provenance", () => {
        const group = createGroup([createGenerator("fernapi/fern-typescript-sdk", "typescript", "4.0.0")]);
        const workspace = createWorkspace("payments", [group]);
        Object.assign(workspace, { type: "oss" });
        const definitionWithoutProvenance = structuredClone(createDefinition(["X-API-Version"]));

        expect(() =>
            identifySourceDerivedApiFields({ workspace, groups: [group], definition: definitionWithoutProvenance })
        ).toThrowError(/Could not determine global-header provenance/);
    });

    it("keeps generator-level authentication overrides in SDK Config", () => {
        const generator = createGenerator("fernapi/fern-typescript-sdk", "typescript", "4.0.0");
        generator.apiOverride = {
            auth: "ApiKeyAuth",
            "auth-schemes": { ApiKeyAuth: { header: "x-api-key" } }
        };
        const group = createGroup([generator]);
        const workspace = createWorkspace("payments", [group]);
        Object.assign(workspace, { type: "oss" });

        expect(
            identifySourceDerivedApiFields({ workspace, groups: [group], definition: createDefinition() }).auth
        ).toBe(false);
    });

    it("keeps generator-level header overrides in SDK Config", () => {
        const generator = createGenerator("fernapi/fern-typescript-sdk", "typescript", "4.0.0");
        generator.apiOverride = {
            headers: { "X-API-Version": { name: "apiVersion", type: "optional<string>" } }
        };
        const group = createGroup([generator]);
        const workspace = createWorkspace("payments", [group]);
        const definition = createDefinition(["X-API-Version"]);
        Object.assign(workspace, { type: "oss" });

        expect(identifySourceDerivedApiFields({ workspace, groups: [group], definition }).headerNames).toEqual([]);
    });

    it("hoists API import settings shared by every source spec", () => {
        const settings = {
            titleAsSchemaName: true,
            objectQueryParameters: false,
            typeDatesAsStrings: true
        };

        const source = serializeMigrationSource({
            specs: [createResolvedSourceSpec("accounting", settings), createResolvedSourceSpec("ats", settings)],
            workingDirectory: "/tmp"
        });

        expect(source.apiImportSettings).toEqual(settings);
        expect(source.specs.map((spec) => spec.apiImportSettings)).toEqual([undefined, undefined]);
    });

    it("relativizes and hoists equivalent shared error response settings", () => {
        const errorResponses = {
            schema: "/repo/fern/errors/problem.yml",
            name: "ProblemDetails",
            applyTo: "all",
            ensure: [{ statusCode: 422, methods: ["post", "put", "patch"] }]
        } satisfies NonNullable<ResolvedMigrationFileSpec["apiImportSettings"]>["errorResponses"];

        const source = serializeMigrationSource({
            specs: [
                createResolvedSourceSpec("accounting", { errorResponses: structuredClone(errorResponses) }),
                createResolvedSourceSpec("ats", { errorResponses: structuredClone(errorResponses) })
            ],
            workingDirectory: "/repo/fern"
        });

        expect(source.apiImportSettings).toEqual({
            errorResponses: {
                ...errorResponses,
                schema: "./errors/problem.yml"
            }
        });
        expect(source.specs.map((spec) => spec.apiImportSettings)).toEqual([undefined, undefined]);
    });

    it("keeps differing and omitted API import settings on their source specs", () => {
        const source = serializeMigrationSource({
            specs: [
                createResolvedSourceSpec("accounting", {
                    titleAsSchemaName: true,
                    objectQueryParameters: false,
                    coerceEnumsToLiterals: true
                }),
                createResolvedSourceSpec("ats", {
                    titleAsSchemaName: true,
                    objectQueryParameters: true
                })
            ],
            workingDirectory: "/tmp"
        });

        expect(source.apiImportSettings).toEqual({ titleAsSchemaName: true });
        expect(source.specs[0]?.apiImportSettings).toEqual({
            objectQueryParameters: false,
            coerceEnumsToLiterals: true
        });
        expect(source.specs[1]?.apiImportSettings).toEqual({ objectQueryParameters: true });
    });

    it("matches API import settings to source specs by namespace and path", () => {
        const firstPath = AbsoluteFilePath.of("/tmp/specs/first.yml");
        const secondPath = AbsoluteFilePath.of("/tmp/specs/second.yml");
        const workspace = {
            absoluteFilePath: AbsoluteFilePath.of("/tmp/fern"),
            allSpecs: [
                createWorkspaceOpenApiSpec("Second", secondPath),
                createWorkspaceOpenApiSpec("First", firstPath)
            ],
            generatorsConfiguration: {
                api: {
                    type: "multiNamespace",
                    definitions: {
                        First: [createConfiguredOpenApiDefinition("../specs/first.yml", true, false)],
                        Second: [createConfiguredOpenApiDefinition("../specs/second.yml", false, false)]
                    },
                    rootDefinitions: undefined
                }
            }
        } as unknown as AbstractAPIWorkspace<unknown>;

        const specs = resolveMigrationSourceSpecs({
            workspace,
            fernWorkspace: {} as FernWorkspace,
            generator: createGenerator("fernapi/fern-typescript-sdk", "typescript", "3.63.3")
        }).filter(isResolvedMigrationFileSpec);

        expect(specs.map(({ namespace, apiImportSettings }) => ({ namespace, apiImportSettings }))).toEqual([
            { namespace: "Second", apiImportSettings: { titleAsSchemaName: false } },
            { namespace: "First", apiImportSettings: { titleAsSchemaName: true } }
        ]);
        expect(resolveMigrationPathParameterStyle(specs)).toBe("wrapped");
    });

    it("projects supported Fern API import settings into SDK Config", () => {
        const absoluteFilepath = AbsoluteFilePath.of("/tmp/specs/sample.yml");
        const configuredDefinition = createConfiguredOpenApiDefinition("../specs/sample.yml", false, false);
        configuredDefinition.settings = {
            ...configuredDefinition.settings,
            respectReadonlySchemas: true,
            shouldUseUndiscriminatedUnionsWithLiterals: true,
            inlineAllOfSchemas: true,
            resolveSchemaCollisions: true,
            asyncApiMessageNaming: "v2",
            typeDatesAsStrings: true,
            respectPerSpecBasePath: true,
            useBytesForBinaryResponse: true,
            respectParameterContent: true,
            respectOperationIdWordBoundaries: true,
            inferForwardCompatible: true,
            preserveOneOfInAllOf: true,
            anyOfSiblingPropertiesAsObject: true,
            filter: { endpoints: ["Sample::GET /payments", "Sample::POST /payments"] },
            errorResponses: {
                schema: "./problem.yml",
                name: "ProblemDetails",
                "apply-to": "all",
                ensure: [{ "status-code": 422, methods: ["post", "put", "patch"] }]
            }
        } as generatorsYml.APIDefinitionSettings;
        const loadedSpec = createWorkspaceOpenApiSpec("Sample", absoluteFilepath);
        if (loadedSpec.type !== "openapi") {
            throw new Error("Expected an OpenAPI spec");
        }
        loadedSpec.settings = getOpenAPISettings({
            overrides: {
                errorResponses: {
                    schema: "/tmp/fern/problem.yml",
                    name: "ProblemDetails",
                    "apply-to": "all",
                    ensure: [{ "status-code": 422, methods: ["post", "put", "patch"] }]
                }
            }
        });
        const workspace = {
            absoluteFilePath: AbsoluteFilePath.of("/tmp/fern"),
            allSpecs: [loadedSpec],
            generatorsConfiguration: {
                api: {
                    type: "multiNamespace",
                    definitions: { Sample: [configuredDefinition] },
                    rootDefinitions: undefined
                }
            }
        } as unknown as AbstractAPIWorkspace<unknown>;

        const [spec] = resolveMigrationSourceSpecs({
            workspace,
            fernWorkspace: {} as FernWorkspace,
            generator: createGenerator("fernapi/fern-python-sdk", "python", "4.3.10")
        }).filter(isResolvedMigrationFileSpec);

        expect(spec?.apiImportSettings).toEqual({
            filter: { endpoints: ["Sample::GET /payments", "Sample::POST /payments"] },
            titleAsSchemaName: false,
            respectReadonlySchemas: true,
            discriminatedUnionV2: true,
            undiscriminatedUnionsWithLiterals: true,
            inlineAllOfSchemas: true,
            resolveSchemaCollisions: true,
            asyncApiMessageNaming: "v2",
            typeDatesAsStrings: true,
            respectPerSpecBasePath: true,
            errorResponses: {
                schema: "/tmp/fern/problem.yml",
                name: "ProblemDetails",
                applyTo: "all",
                ensure: [{ statusCode: 422, methods: ["post", "put", "patch"] }]
            }
        });
        expect(spec?.docsImportSettings).toEqual({
            typeDatesAsStrings: true,
            useBytesForBinaryResponse: true,
            respectParameterContent: true,
            respectOperationIdWordBoundaries: true,
            inferForwardCompatible: true,
            preserveOneOfInAllOf: true,
            anyOfSiblingPropertiesAsObject: true,
            errorResponses: {
                schema: "/tmp/fern/problem.yml",
                name: "ProblemDetails",
                applyTo: "all",
                ensure: [{ statusCode: 422, methods: ["post", "put", "patch"] }]
            }
        });
        expect(spec?.hasLegacyOnlyDocsImportSettings).toBe(true);
    });

    it("projects generator-level source import settings into SDK Config", () => {
        const generator = createGenerator("fernapi/fern-python-sdk", "python", "4.3.10");
        generator.apiOverride = {
            specs: [
                {
                    openapi: "../specs/sample.yml",
                    namespace: "Sample",
                    settings: {
                        "respect-readonly-schemas": true,
                        "prefer-undiscriminated-unions-with-literals": true,
                        "inline-all-of-schemas": true,
                        "resolve-schema-collisions": true,
                        "type-dates-as-strings": true,
                        "respect-per-spec-base-path": false,
                        filter: { endpoints: ["Sample::GET /payments"] },
                        "error-responses": {
                            schema: "./problem.yml",
                            name: "ProblemDetails",
                            "apply-to": "all",
                            ensure: [{ "status-code": 422, methods: ["post", "put", "patch"] }]
                        }
                    }
                }
            ]
        };
        const workspace = createWorkspace("sample", [createGroup([generator])]);
        workspace.absoluteFilePath = AbsoluteFilePath.of("/tmp/fern");

        const [spec] = resolveMigrationSourceSpecs({
            workspace,
            fernWorkspace: {} as FernWorkspace,
            generator
        }).filter(isResolvedMigrationFileSpec);

        expect(spec?.apiImportSettings).toEqual({
            filter: { endpoints: ["Sample::GET /payments"] },
            respectReadonlySchemas: true,
            discriminatedUnionV2: true,
            undiscriminatedUnionsWithLiterals: true,
            inlineAllOfSchemas: true,
            resolveSchemaCollisions: true,
            typeDatesAsStrings: true,
            respectPerSpecBasePath: false,
            errorResponses: {
                schema: "/tmp/fern/problem.yml",
                name: "ProblemDetails",
                applyTo: "all",
                ensure: [{ statusCode: 422, methods: ["post", "put", "patch"] }]
            }
        });
        expect(spec?.docsImportSettings).toEqual({
            typeDatesAsStrings: true,
            errorResponses: {
                schema: "/tmp/fern/problem.yml",
                name: "ProblemDetails",
                applyTo: "all",
                ensure: [{ statusCode: 422, methods: ["post", "put", "patch"] }]
            }
        });
        expect(spec?.hasLegacyOnlyDocsImportSettings).toBe(true);
    });

    it("inherits API-wide error responses for generator spec overrides unless the spec replaces them", () => {
        const inheritedErrorResponses = {
            schema: "./shared-problem.yml",
            name: "SharedProblem",
            "apply-to": "all",
            ensure: [{ "status-code": 422, methods: ["post", "put", "patch"] }]
        } satisfies generatorsYml.OpenApiErrorResponsesSchema;
        const replacementErrorResponses = {
            schema: "./private-problem.yml",
            name: "PrivateProblem",
            "apply-to": "untyped"
        } satisfies generatorsYml.OpenApiErrorResponsesSchema;
        const generator = createGenerator("fernapi/fern-python-sdk", "python", "4.3.10");
        generator.apiOverride = {
            specs: [
                { openapi: "./public.yml", namespace: "Public" },
                {
                    openapi: "./private.yml",
                    namespace: "Private",
                    settings: { "error-responses": replacementErrorResponses }
                }
            ]
        };
        const workspace = createWorkspace("sample", [createGroup([generator])]);
        workspace.absoluteFilePath = AbsoluteFilePath.of("/tmp/fern");
        const generatorsConfiguration = workspace.generatorsConfiguration;
        if (generatorsConfiguration == null) {
            throw new Error("Expected generators configuration");
        }
        generatorsConfiguration.api = {
            type: "singleNamespace",
            definitions: [],
            settings: parseOpenApiDefinitionSettingsSchema({ "error-responses": inheritedErrorResponses })
        };

        const specs = resolveMigrationSourceSpecs({
            workspace,
            fernWorkspace: {} as FernWorkspace,
            generator
        }).filter(isResolvedMigrationFileSpec);

        expect(specs.map((spec) => spec.apiImportSettings?.errorResponses)).toEqual([
            {
                schema: "/tmp/fern/shared-problem.yml",
                name: "SharedProblem",
                applyTo: "all",
                ensure: [{ statusCode: 422, methods: ["post", "put", "patch"] }]
            },
            {
                schema: "/tmp/fern/private-problem.yml",
                name: "PrivateProblem",
                applyTo: "untyped"
            }
        ]);
        expect(specs.map((spec) => spec.docsImportSettings?.errorResponses)).toEqual(
            specs.map((spec) => spec.apiImportSettings?.errorResponses)
        );
    });

    it("resolves the API's own specs for docs, ignoring a generator's spec override", () => {
        const generator = createGenerator("fernapi/fern-typescript-sdk", "typescript", "3.63.3");
        generator.apiOverride = { specs: [{ openapi: "./internal.yml" }] };
        const workspace = {
            absoluteFilePath: AbsoluteFilePath.of("/tmp/fern"),
            allSpecs: [createWorkspaceOpenApiSpec("Public", AbsoluteFilePath.of("/tmp/fern/public.yml"))],
            generatorsConfiguration: {
                api: {
                    type: "multiNamespace",
                    definitions: {
                        Public: [createConfiguredOpenApiDefinition("public.yml", false)]
                    },
                    rootDefinitions: undefined
                }
            }
        } as unknown as AbstractAPIWorkspace<unknown>;

        expect(
            resolveWorkspaceSourceSpecs(workspace)
                ?.filter(isResolvedMigrationFileSpec)
                .map((spec) => spec.absolutePath)
        ).toEqual(["/tmp/fern/public.yml"]);
        expect(
            resolveMigrationSourceSpecs({ workspace, fernWorkspace: {} as FernWorkspace, generator })
                .filter(isResolvedMigrationFileSpec)
                .map((spec) => spec.absolutePath)
        ).toEqual(["/tmp/fern/internal.yml"]);
    });

    it("has no workspace specs for docs when the API lists none of its own", () => {
        expect(
            resolveWorkspaceSourceSpecs({ absoluteFilePath: AbsoluteFilePath.of("/tmp/fern") } as never)
        ).toBeUndefined();
    });

    it("rejects git-backed API specifications instead of serializing temporary clone paths", () => {
        const absoluteFilepath = AbsoluteFilePath.of("/tmp/mock-clone/openapi/service.yml");
        const configuredDefinition = createConfiguredOpenApiDefinition("openapi/service.yml", false, false);
        configuredDefinition.gitSource = {
            repo: "https://github.com/acme/api-specs.git",
            ref: "main",
            path: "openapi/service.yml"
        };
        const workspace = {
            absoluteFilePath: AbsoluteFilePath.of("/tmp/fern"),
            allSpecs: [createWorkspaceOpenApiSpec("Payments", absoluteFilepath)],
            generatorsConfiguration: {
                api: {
                    type: "multiNamespace",
                    definitions: { Payments: [configuredDefinition] },
                    rootDefinitions: undefined
                }
            }
        } as unknown as AbstractAPIWorkspace<unknown>;

        expect(() =>
            resolveMigrationSourceSpecs({
                workspace,
                fernWorkspace: {} as FernWorkspace,
                generator: createGenerator("fernapi/fern-typescript-sdk", "typescript", "3.63.3")
            })
        ).toThrow("cannot create durable local paths for git-backed API specification");
    });

    it("rejects conflicting API-level path parameter behavior across source specs", () => {
        const inline = {
            ...createResolvedSourceSpec("inline", undefined),
            clientPathParameterStyle: "inline" as const,
            clientPathParameterStyleExplicit: true
        };
        const wrapped = {
            ...createResolvedSourceSpec("wrapped", undefined),
            clientPathParameterStyle: "wrapped" as const,
            clientPathParameterStyleExplicit: true
        };

        expect(() => resolveMigrationPathParameterStyle([inline, wrapped])).toThrow(
            "conflicting inline-path-parameters settings across API specifications: inline=inline, wrapped=wrapped"
        );
    });

    it("treats omitted path parameter behavior as neutral", () => {
        const inline = {
            ...createResolvedSourceSpec("inline", undefined),
            clientPathParameterStyle: "inline" as const,
            clientPathParameterStyleExplicit: true
        };
        const omitted = createResolvedSourceSpec("omitted", undefined);

        expect(resolveMigrationPathParameterStyle([inline, omitted])).toBe("inline");
    });

    it("uses a common project root when source files live outside the Fern configuration directory", () => {
        const source = serializeMigrationSource({
            specs: [
                {
                    ...createResolvedSourceSpec("airweave", undefined),
                    absolutePath: "/repo/specs/airweave/openapi.json",
                    absoluteOverridePaths: ["/repo/build_configs/fern/airweave/fern/definition/overrides.yml"]
                }
            ],
            workingDirectory: "/repo/build_configs/fern/airweave"
        });

        expect(source.specs[0]).toMatchObject({
            path: "./specs/airweave/openapi.json",
            overrides: ["./build_configs/fern/airweave/fern/definition/overrides.yml"]
        });
    });

    it("reports unsupported authentication for manual review without partially mapping it", () => {
        const definition = createDefinition();
        definition.rootApiFile.contents.auth = "oauth";

        const result = mapFernDefinitionToSdkConfigApi(definition);

        expect(result.api.auth).toBeUndefined();
        expect(result.diagnostics).toEqual([
            expect.objectContaining({
                code: "FERN_API_AUTH_REQUIRES_REVIEW",
                path: ["api", "auth"],
                reason: expect.stringContaining("oauth")
            })
        ]);
    });

    it("sorts named environment URLs deterministically", () => {
        const definition = createDefinition();
        definition.rootApiFile.contents.environments = {
            Secondary: {
                urls: {
                    secondary: "https://secondary.example.com",
                    primary: "https://primary.example.com"
                }
            },
            Primary: "https://default.example.com"
        };

        const result = mapFernDefinitionToSdkConfigApi(definition);

        expect(result.api.environments).toEqual([
            {
                name: "Primary",
                urls: [{ name: "default", url: "https://default.example.com" }]
            },
            {
                name: "Secondary",
                urls: [
                    { name: "primary", url: "https://primary.example.com" },
                    { name: "secondary", url: "https://secondary.example.com" }
                ]
            }
        ]);
    });

    it("rejects duplicate target languages", () => {
        const group = createGroup([
            createGenerator("fernapi/fern-typescript-sdk", "typescript", "3.63.3"),
            createGenerator("fernapi/fern-typescript-node-sdk", "typescript", "2.8.0")
        ]);

        expect(() =>
            mapFernGroupToSdkConfig({
                fernWorkspace: { definition: createDefinition() },
                group,
                source: createSource()
            })
        ).toThrow(FernConfigMappingError);
    });
});

describe("SDK Config migration target selection", () => {
    it("selects one requested language from a multi-language group", async () => {
        const group = createGroup([
            createGenerator("fernapi/fern-typescript-sdk", "typescript", "3.63.3"),
            createGenerator("fernapi/fern-python-sdk", "python", "4.3.10")
        ]);

        const result = await selectMigrationTarget({
            project: createProject([createWorkspace("payments", [group])]),
            cliContext: createCliContext(false),
            args: { language: ["typescript"] }
        });

        expect(result.groups[0]?.generators.map((generator) => generator.language)).toEqual(["typescript"]);
        expect(result.selections).toEqual([{ generatorIndexes: [0], groupName: "production", isEntireGroup: false }]);
    });

    it("rejects a requested language that is absent from the selected groups", async () => {
        const group = createGroup([createGenerator("fernapi/fern-python-sdk", "python", "4.3.10")]);

        await expect(
            selectMigrationTarget({
                project: createProject([createWorkspace("payments", [group])]),
                cliContext: createCliContext(false),
                args: { language: ["typescript"] }
            })
        ).rejects.toThrow("'typescript' not found in the selected groups");
    });

    it("uses the configured default group in a non-interactive terminal", async () => {
        const first = createGroup([createGenerator("fernapi/fern-typescript-sdk", "typescript", "3.63.3")]);
        first.groupName = "first";
        const selected = createGroup([createGenerator("fernapi/fern-python-sdk", "python", "4.3.10")]);
        selected.groupName = "selected";

        const result = await selectMigrationTarget({
            project: createProject([createWorkspace("payments", [first, selected], "selected")]),
            cliContext: createCliContext(false),
            args: {}
        });

        expect(result.groups).toEqual([selected]);
    });

    it("preselects the configured default group without hiding other interactive choices", async () => {
        const selected = createGroup([createGenerator("fernapi/fern-typescript-sdk", "typescript", "3.63.3")]);
        selected.groupName = "selected";
        const additional = createGroup([createGenerator("fernapi/fern-python-sdk", "python", "4.3.10")]);
        additional.groupName = "additional";
        const cliContext = createCliContext(true);
        vi.mocked(cliContext.checkboxPrompt).mockResolvedValue([selected, additional]);

        const result = await selectMigrationTarget({
            project: createProject([createWorkspace("payments", [selected, additional], "selected")]),
            cliContext,
            args: {}
        });

        expect(result.groups).toEqual([selected, additional]);
        expect(cliContext.checkboxPrompt).toHaveBeenCalledWith(
            expect.objectContaining({
                choices: expect.arrayContaining([
                    expect.objectContaining({ checked: true, short: "selected" }),
                    expect.objectContaining({ checked: false, short: "additional" })
                ])
            })
        );
    });

    it("explains how to select multiple groups in a non-interactive terminal", async () => {
        const first = createGroup([createGenerator("fernapi/fern-typescript-sdk", "typescript", "3.63.3")]);
        first.groupName = "first";
        const second = createGroup([createGenerator("fernapi/fern-python-sdk", "python", "4.3.10")]);
        second.groupName = "second";

        await expect(
            selectMigrationTarget({
                project: createProject([createWorkspace("payments", [first, second])]),
                cliContext: createCliContext(false),
                args: {}
            })
        ).rejects.toSatisfy(
            (error) =>
                error instanceof CliError &&
                error.message.includes(
                    "Repeat --group for groups that resolve to the same API and use distinct target languages"
                )
        );
    });

    it("allows one group to be selected interactively", async () => {
        const first = createGroup([createGenerator("fernapi/fern-typescript-sdk", "typescript", "3.63.3")]);
        first.groupName = "first";
        const second = createGroup([createGenerator("fernapi/fern-python-sdk", "python", "4.3.10")]);
        second.groupName = "second";
        const cliContext = createCliContext(true);
        vi.mocked(cliContext.checkboxPrompt).mockResolvedValue([second]);

        const result = await selectMigrationTarget({
            project: createProject([createWorkspace("payments", [first, second])]),
            cliContext,
            args: {}
        });

        expect(result.groups).toEqual([second]);
        expect(cliContext.checkboxPrompt).toHaveBeenCalledWith(
            expect.objectContaining({
                message: "Select SDK groups to migrate (same API; one target per language):",
                required: true,
                choices: expect.arrayContaining([
                    expect.objectContaining({
                        name: expect.stringContaining("[typescript]"),
                        short: "first"
                    })
                ])
            })
        );
    });

    it("allows multiple groups to be selected interactively", async () => {
        const typescript = createGroup([createGenerator("fernapi/fern-typescript-sdk", "typescript", "3.63.3")]);
        typescript.groupName = "typescript";
        const python = createGroup([createGenerator("fernapi/fern-python-sdk", "python", "4.3.10")]);
        python.groupName = "python";
        const cliContext = createCliContext(true);
        vi.mocked(cliContext.checkboxPrompt).mockResolvedValue([typescript, python]);

        const result = await selectMigrationTarget({
            project: createProject([createWorkspace("payments", [typescript, python])]),
            cliContext,
            args: {}
        });

        expect(result.groups).toEqual([typescript, python]);
        expect(cliContext.checkboxPrompt).toHaveBeenCalledOnce();
    });

    it("explains same-language conflicts in the interactive selector", async () => {
        const localPython = createGroup([createGenerator("fernapi/fern-python-sdk", "python", "4.3.10")]);
        localPython.groupName = "python-local";
        const publishedPython = createGroup([createGenerator("fernapi/fern-python-sdk", "python", "4.3.10")]);
        publishedPython.groupName = "python-published";
        const cliContext = createCliContext(true);
        vi.mocked(cliContext.checkboxPrompt).mockResolvedValue([localPython]);

        await selectMigrationTarget({
            project: createProject([createWorkspace("payments", [localPython, publishedPython])]),
            cliContext,
            args: {}
        });

        const prompt = vi.mocked(cliContext.checkboxPrompt).mock.calls[0]?.[0];
        const validation = await prompt?.validate?.([localPython, publishedPython]);
        expect(validation).toContain("One SDK Config allows one target per language");
        expect(validation).toContain("python (python-local, python-published)");
        expect(validation).toContain("sdk-config.<group>.yml");
    });

    it("rejects repeated flags that select the same target language", async () => {
        const first = createGroup([createGenerator("fernapi/fern-python-sdk", "python", "4.3.10")]);
        first.groupName = "first";
        const second = createGroup([createGenerator("fernapi/fern-python-sdk", "python", "4.3.10")]);
        second.groupName = "second";

        await expect(
            selectMigrationTarget({
                project: createProject([createWorkspace("payments", [first, second])]),
                cliContext: createCliContext(false),
                args: { group: ["first", "second"] }
            })
        ).rejects.toSatisfy(
            (error) =>
                error instanceof CliError &&
                error.message.includes("python (first, second)") &&
                error.message.includes("sdk-config.<group>.yml")
        );
    });

    it("explains how to migrate a group containing duplicate target languages", async () => {
        const combined = createGroup([
            createGenerator("fernapi/fern-python-sdk", "python", "4.3.10"),
            createGenerator("fernapi/fern-python-sdk", "python", "4.3.10")
        ]);
        combined.groupName = "combined";

        await expect(
            selectMigrationTarget({
                project: createProject([createWorkspace("payments", [combined])]),
                cliContext: createCliContext(false),
                args: {}
            })
        ).rejects.toSatisfy(
            (error) =>
                error instanceof CliError &&
                error.message.includes("python (combined ×2)") &&
                error.message.includes("Split same-language generators into separate Fern groups") &&
                error.message.includes("sdk-config.<group>.yml")
        );
    });

    it("selects repeated groups and expands multi-group aliases in deterministic order", async () => {
        const typescript = createGroup([createGenerator("fernapi/fern-typescript-sdk", "typescript", "3.63.3")]);
        typescript.groupName = "typescript";
        const python = createGroup([createGenerator("fernapi/fern-python-sdk", "python", "4.3.10")]);
        python.groupName = "python";
        const workspace = createWorkspace("payments", [typescript, python], undefined, {
            all: ["typescript", "python"]
        });

        const repeated = await selectMigrationTarget({
            project: createProject([workspace]),
            cliContext: createCliContext(false),
            args: { group: ["python", "typescript", "python"] }
        });
        const alias = await selectMigrationTarget({
            project: createProject([workspace]),
            cliContext: createCliContext(false),
            args: { group: ["all"] }
        });

        expect(repeated.groups).toEqual([python, typescript]);
        expect(alias.groups).toEqual([typescript, python]);
    });

    it("selects an explicitly named API and rejects invalid API names", async () => {
        const group = createGroup([createGenerator("fernapi/fern-typescript-sdk", "typescript", "3.63.3")]);
        const payments = createWorkspace("payments", [group]);
        const users = createWorkspace("users", [group]);
        const defaultApi = createWorkspace(undefined, [group]);
        const cliContext = createCliContext(false);

        const result = await selectMigrationTarget({
            project: createProject([payments, users]),
            cliContext,
            args: { api: "users" }
        });
        expect(result.workspace).toBe(users);

        const selectedDefault = await selectMigrationTarget({
            project: createProject([payments, defaultApi]),
            cliContext,
            args: { api: "default" }
        });
        expect(selectedDefault.workspace).toBe(defaultApi);

        await expect(
            selectMigrationTarget({
                project: createProject([createWorkspace(undefined, [group])]),
                cliContext,
                args: { api: "missing" }
            })
        ).rejects.toSatisfy(
            (error) => error instanceof CliError && error.message === "API 'missing' not found. Available APIs: default"
        );
    });
});

describe("SDK Config migration group consolidation", () => {
    it("combines generators when every selected group resolves to the same API schema", async () => {
        const typescript = createGroup([createGenerator("fernapi/fern-typescript-sdk", "typescript", "3.63.3")]);
        typescript.groupName = "typescript";
        const python = createGroup([createGenerator("fernapi/fern-python-sdk", "python", "4.3.10")]);
        python.groupName = "python";
        const definition = createDefinition();
        const workspace = createLoadableWorkspace([typescript, python], [definition, cloneDefinition(definition)]);

        const result = await loadCompatibleMigrationGroups({
            workspace,
            groups: [typescript, python],
            cliContext: createTaskCliContext()
        });

        expect(result.group.groupName).toBe("typescript+python");
        expect(result.group.generators.map(({ language }) => language)).toEqual(["typescript", "python"]);
        expect(workspace.toFernWorkspace).toHaveBeenCalledOnce();
        expect(
            mapFernGroupToSdkConfig({
                fernWorkspace: result.fernWorkspace,
                group: result.group,
                source: createSource()
            }).sdkConfig.targets.map(({ language }) => language)
        ).toEqual(["typescript", "python"]);
    });

    it("treats selected audiences as an unordered set", async () => {
        const typescript = createGroup([createGenerator("fernapi/fern-typescript-sdk", "typescript", "3.63.3")]);
        typescript.groupName = "typescript";
        typescript.audiences = { type: "select", audiences: ["partner", "public"] };
        const python = createGroup([createGenerator("fernapi/fern-python-sdk", "python", "4.3.10")]);
        python.groupName = "python";
        python.audiences = { type: "select", audiences: ["public", "partner", "public"] };
        const definition = createDefinition();

        const result = await loadCompatibleMigrationGroups({
            workspace: createLoadableWorkspace([typescript, python], [definition, cloneDefinition(definition)]),
            groups: [typescript, python],
            cliContext: createTaskCliContext()
        });

        expect(result.group.generators).toHaveLength(2);
    });

    it("rejects groups whose resolved API definitions differ", async () => {
        const typescript = createGroup([createGenerator("fernapi/fern-typescript-sdk", "typescript", "3.63.3")]);
        typescript.groupName = "typescript";
        const python = createGroup([createGenerator("fernapi/fern-python-sdk", "python", "4.3.10")]);
        python.groupName = "python";
        const pythonGenerator = python.generators[0];
        if (pythonGenerator == null) {
            throw new Error("Expected the Python group to contain a generator");
        }
        pythonGenerator.apiOverride = { specs: [] };
        const first = createDefinition();
        const second = createDefinition();
        second.rootApiFile.contents.name = "different-api";

        await expect(
            loadCompatibleMigrationGroups({
                workspace: createLoadableWorkspace([typescript, python], [first, second]),
                groups: [typescript, python],
                cliContext: createTaskCliContext()
            })
        ).rejects.toSatisfy(
            (error) =>
                error instanceof CliError &&
                error.message.includes("resolve to different API sources, schemas, import settings, or audiences")
        );
    });

    it("treats different audience selections as different API schemas", async () => {
        const publicGroup = createGroup([createGenerator("fernapi/fern-typescript-sdk", "typescript", "3.63.3")]);
        publicGroup.groupName = "public";
        publicGroup.audiences = { type: "select", audiences: ["public"] };
        const internalGroup = createGroup([createGenerator("fernapi/fern-python-sdk", "python", "4.3.10")]);
        internalGroup.groupName = "internal";
        internalGroup.audiences = { type: "select", audiences: ["internal"] };
        const definition = createDefinition();

        await expect(
            loadCompatibleMigrationGroups({
                workspace: createLoadableWorkspace(
                    [publicGroup, internalGroup],
                    [definition, cloneDefinition(definition)]
                ),
                groups: [publicGroup, internalGroup],
                cliContext: createTaskCliContext()
            })
        ).rejects.toBeInstanceOf(CliError);
    });
});

function createDefinition(sourceDerivedGlobalHeaderNames: string[] = []): FernDefinition {
    const definition: FernDefinition = {
        absoluteFilePath: AbsoluteFilePath.of("/tmp/fern/definition"),
        importedDefinitions: {},
        namedDefinitionFiles: {},
        packageMarkers: {},
        rootApiFile: {
            defaultUrl: "https://api.example.com",
            rawContents: "",
            contents: {
                name: "migration-api",
                "default-environment": "Production",
                environments: { Production: "https://api.example.com" },
                headers: {
                    "X-API-Version": {
                        type: "optional<string>",
                        env: "API_VERSION"
                    }
                }
            }
        },
        specVersion: "2026-08-31"
    };
    Object.defineProperty(definition, "sourceDerivedGlobalHeaderNames", {
        configurable: true,
        enumerable: false,
        value: sourceDerivedGlobalHeaderNames,
        writable: true
    });
    return definition;
}

function cloneDefinition(definition: FernDefinition): FernDefinition {
    const clone = structuredClone(definition);
    Object.defineProperty(clone, "sourceDerivedGlobalHeaderNames", {
        configurable: true,
        enumerable: false,
        value: [...(definition.sourceDerivedGlobalHeaderNames ?? [])],
        writable: true
    });
    return clone;
}

function createSource() {
    return {
        specs: [{ id: "migration-api", type: "openapi" as const, path: "./openapi.yml" }]
    };
}

function createResolvedSourceSpec(
    name: string,
    apiImportSettings: ResolvedMigrationFileSpec["apiImportSettings"]
): ResolvedMigrationFileSpec {
    return {
        absolutePath: `/tmp/${name}.yml`,
        absoluteOverlayPaths: [],
        absoluteOverridePaths: [],
        apiImportSettings,
        idHint: name,
        namespace: name,
        type: "openapi"
    };
}

function createWorkspaceOpenApiSpec(namespace: string, absoluteFilepath: AbsoluteFilePath): Spec {
    return {
        type: "openapi",
        absoluteFilepath,
        absoluteFilepathToOverrides: undefined,
        absoluteFilepathToOverlays: undefined,
        namespace,
        source: { type: "openapi", file: absoluteFilepath }
    };
}

function createConfiguredOpenApiDefinition(
    configuredPath: string,
    shouldUseTitleAsName: boolean,
    inlinePathParameters?: boolean
): generatorsYml.APIDefinitionLocation {
    return {
        schema: { type: "oss", path: configuredPath },
        origin: undefined,
        overrides: undefined,
        overlays: undefined,
        audiences: undefined,
        settings: { shouldUseTitleAsName, inlinePathParameters } as generatorsYml.APIDefinitionSettings
    };
}

function createGroup(generators: generatorsYml.GeneratorInvocation[]): generatorsYml.GeneratorGroup {
    return {
        audiences: { type: "select", audiences: [] },
        generators,
        groupName: "production",
        reviewers: undefined
    };
}

function createGenerator(
    name: string,
    language: generatorsYml.GenerationLanguage,
    version: string
): generatorsYml.GeneratorInvocation {
    return {
        absolutePathToLocalOutput: undefined,
        absolutePathToLocalSnippets: undefined,
        automation: { generate: true, preview: true, upgrade: true, verify: true },
        config: {},
        containerImage: undefined,
        disableExamples: false,
        idempotencyKeyGenerationConfig: undefined,
        irVersionOverride: undefined,
        keywords: undefined,
        language,
        name,
        outputMode: FernFiddle.remoteGen.OutputMode.downloadFiles({}),
        publishMetadata: undefined,
        readme: undefined,
        settings: undefined,
        smartCasing: true,
        smartCasingDigitWordBoundary: false,
        version
    };
}

function createWorkspace(
    workspaceName: string | undefined,
    groups: generatorsYml.GeneratorGroup[],
    defaultGroup?: string,
    groupAliases: Record<string, string[]> = {}
): AbstractAPIWorkspace<unknown> {
    return {
        workspaceName,
        generatorsConfiguration: {
            defaultGroup,
            groupAliases,
            groups
        }
    } as unknown as AbstractAPIWorkspace<unknown>;
}

function createProject(apiWorkspaces: AbstractAPIWorkspace<unknown>[]): Project {
    return { apiWorkspaces } as unknown as Project;
}

function createLoadableWorkspace(
    groups: generatorsYml.GeneratorGroup[],
    definitions: FernDefinition[]
): AbstractAPIWorkspace<unknown> {
    let index = 0;
    return {
        absoluteFilePath: AbsoluteFilePath.of("/tmp/fern"),
        generatorsConfiguration: { defaultGroup: undefined, groupAliases: {}, groups },
        toFernWorkspace: vi.fn(async () => ({
            definition: definitions[index++],
            sources: [
                {
                    id: "migration-api",
                    type: "openapi",
                    absoluteFilePath: AbsoluteFilePath.of("/tmp/fern/openapi.yml")
                }
            ]
        }))
    } as unknown as AbstractAPIWorkspace<unknown>;
}

function createTaskCliContext(): CliContext {
    return {
        runTask: vi.fn(async (task: (context: never) => unknown) => task({} as never))
    } as unknown as CliContext;
}

function createCliContext(isTTY: boolean): CliContext {
    return {
        checkboxPrompt: vi.fn(),
        isTTY,
        selectPrompt: vi.fn()
    } as unknown as CliContext;
}
