import {
    checkVersionDoesNotAlreadyExist,
    computeSemanticVersion,
    detectCiProvider,
    detectInvocationSource,
    getFilesystemPublishTarget,
    getIdempotencyKeyGenerationFromGeneratorConfig,
    getOriginGitCommit,
    getOriginGitCommitIsDirty,
    getPackageNameFromGeneratorConfig,
    getPublishedVersion,
    getUserAgentTemplateFromGeneratorConfig,
    getWebhookSignatureFromGeneratorConfig,
    resolveSnippetPackageName
} from "@fern-api/api-workspace-commons";
import { FernToken } from "@fern-api/auth";
import { SourceResolverImpl } from "@fern-api/cli-source-resolver";
import { Audiences, fernConfigJson, generatorsYml } from "@fern-api/configuration";
import { createFdrService, createVenusService } from "@fern-api/core";
import { assertNever, extractErrorMessage, replaceEnvVariables } from "@fern-api/core-utils";
import { FdrAPI, FdrClient } from "@fern-api/fdr-sdk";
import { AbsoluteFilePath } from "@fern-api/fs-utils";
import {
    extractLanguageFromGeneratorName,
    isAutoVersion,
    MAGIC_VERSION,
    mapMagicVersionForLanguage
} from "@fern-api/generator-cli/autoversion";
import { convertIrToDynamicSnippetsIr, generateIntermediateRepresentation } from "@fern-api/ir-generator";
import { dynamic, FernIr, IntermediateRepresentation } from "@fern-api/ir-sdk";
import { getOriginalName } from "@fern-api/ir-utils";
import { detectAirGappedMode } from "@fern-api/lazy-fern-workspace";
import { convertIrToFdrApi } from "@fern-api/register";
import { CliError, InteractiveTaskContext } from "@fern-api/task-context";
import { FernWorkspace, IdentifiableSource } from "@fern-api/workspace-loader";
import { FernFiddle } from "@fern-fern/fiddle-sdk";
import type { FernConfigMappingDiagnostic } from "@postman/sdk-config/sdk-config/v1";
import { collectMcpCustomCode, extractMcpCustomCodeFromSdkConfigBody } from "./collectMcpCustomCode.js";
import { createAndStartJob } from "./createAndStartJob.js";
import { discoverLatestSdkGenApiGeneratorVersions } from "./discoverSdkGenApiGeneratorVersions.js";
import {
    describeFernSdkGenApiIneligibility,
    type FernSdkConfigV1Payload,
    FernSdkGenApiBatch,
    type FernSdkGenApiBuildParameters,
    type FernSdkGenApiGithubOptions,
    type FernSdkGenApiGithubRequestedOutput,
    FernSdkGenApiPreparationBatch,
    type FernSdkGenApiRequestedOutput,
    formatGeneratorConfigCompatibilityError,
    getFernSdkGenApiLanguage,
    getFernSdkGenApiOrigin,
    getGeneratorConfigCompatibilityInstructionsTopic,
    isEligibleForFernSdkGenApi,
    mapFernSdkGenApiOutput,
    resolveSdkConfigRequestedOutput,
    runFernSdkGenApiBuild,
    synthesizesSdkConfig
} from "./fernSdkGenApi.js";
import type { FernSdkGenApiSourceArchive } from "./fernSdkGenApiSourceArchive.js";
import { getDynamicGeneratorConfig } from "./getDynamicGeneratorConfig.js";
import { pollJobAndReportStatus } from "./pollJobAndReportStatus.js";
import { prepareFernSdkGenApiRuntimeBundle } from "./prepareFernSdkGenApiRuntimeBundle.js";
import {
    formatSdkConfigMappingDiagnostic,
    type MapFernGroupToSdkConfig,
    prepareFernSdkGenApiSdkConfigPayload
} from "./prepareFernSdkGenApiSdkConfigPayload.js";
import { RemoteTaskHandler } from "./RemoteTaskHandler.js";
import { SourceUploader } from "./SourceUploader.js";
import {
    type GenerationConfigRoute,
    GeneratorConfigCompatibilityError,
    validateGeneratorConfigCompatibility
} from "./sdk-gen-client/index.js";
import { createSdkConfigTargetPayload, resolveSdkConfigTarget } from "./sdkConfigTarget.js";
import { detectSdkGenApiProvenance } from "./sdkGenApiProvenance";

export async function runRemoteGenerationForGenerator({
    projectConfig,
    organization,
    workspace,
    interactiveTaskContext,
    generatorInvocation,
    version,
    audiences,
    shouldLogS3Url,
    token,
    whitelabel,
    replay,
    irVersionOverride,
    absolutePathToPreview,
    isPreview: isPreviewOverride,
    fiddlePreview,
    pushPreviewBranch,
    readme,
    fernignorePath,
    skipFernignore,
    dynamicIrOnly,
    retryRateLimited,
    requireEnvVars,
    automationMode,
    autoMerge,
    skipIfNoDiff,
    changelogEntry,
    verify,
    noReplay,
    disableTelemetry,
    loginCommand,
    specsTarGzBuffer,
    sdkGenApiSourceArchive,
    sdkGenApiRoute,
    sdkConfigV1,
    sdkGenApiPreparationBatch,
    sdkGenApiBatch,
    sdkGenApiTargetIdSeed,
    generateFullProject,
    mapFernGroupToSdkConfig
}: {
    projectConfig: fernConfigJson.ProjectConfig;
    organization: string;
    workspace: FernWorkspace;
    interactiveTaskContext: InteractiveTaskContext;
    generatorInvocation: generatorsYml.GeneratorInvocation;
    version: string | undefined;
    audiences: Audiences;
    shouldLogS3Url: boolean;
    token: FernToken;
    whitelabel: FernFiddle.WhitelabelConfig | undefined;
    replay: generatorsYml.ReplayConfigSchema | undefined;
    irVersionOverride: string | undefined;
    absolutePathToPreview: AbsoluteFilePath | undefined;
    /** Controls preview-only behavior such as skipping version checks. */
    isPreview?: boolean;
    /** When provided, overrides the `preview` flag sent to Fiddle. When omitted, falls back to isPreview. */
    fiddlePreview?: boolean;
    /** When true, tells Fiddle to push a preview branch to the SDK repo. */
    pushPreviewBranch?: boolean;
    readme: generatorsYml.ReadmeSchema | undefined;
    fernignorePath: string | undefined;
    skipFernignore?: boolean;
    dynamicIrOnly: boolean;
    retryRateLimited: boolean;
    requireEnvVars: boolean;
    automationMode?: boolean;
    autoMerge?: boolean;
    skipIfNoDiff?: boolean;
    changelogEntry?: string;
    /**
     * Whether the user passed `--verify`. When true, Fiddle runs the generator-cli
     * pipeline's VerificationStep against the language-specific validator after the
     * generator emits SDK files. Forwarded to {@link createAndStartJob}. Default: false.
     */
    verify?: boolean;
    /**
     * Whether the user passed `--no-replay`. Currently a no-op on the cloud path
     * (Fiddle doesn't honor it yet — FER-10343 out-of-scope), but plumbed through
     * for telemetry so the `no_replay_flag` property reflects user intent.
     */
    noReplay?: boolean;
    /** Suppresses the `replay` PostHog event when true. Honors FERN_DISABLE_TELEMETRY. */
    disableTelemetry?: boolean;
    /**
     * CLI command to reference in auth-failure hints (e.g. 'fern login' for v1,
     * 'fern auth login' for CLI v2). Defaults to 'fern login'.
     */
    loginCommand?: string;
    specsTarGzBuffer?: Buffer;
    sdkGenApiSourceArchive?: FernSdkGenApiSourceArchive;
    sdkGenApiRoute: GenerationConfigRoute | undefined;
    sdkConfigV1?: FernSdkConfigV1Payload;
    sdkGenApiPreparationBatch?: FernSdkGenApiPreparationBatch;
    sdkGenApiBatch?: FernSdkGenApiBatch;
    sdkGenApiTargetIdSeed?: string;
    mapFernGroupToSdkConfig?: MapFernGroupToSdkConfig;
    /**
     * When true, filesystem (local-file-system / download) outputs are generated as full,
     * packageable projects (pyproject.toml, README.md, etc.) instead of source-only output.
     * Set by `fern generate --pack` so the emitted SDK can be built into a package artifact.
     */
    generateFullProject?: boolean;
}): Promise<RemoteTaskHandler.Response | undefined> {
    // Generated code is named after the organization the person configured, not a guest run's throwaway org.
    const sdkOrganization = projectConfig.sdkOrganization ?? organization;
    const requiresFdrRegistration = sdkGenApiRoute?.payloadKind !== "sdk-config-v1";
    const fdr = createFdrService({ token: token.value });

    const isAirGapped = await detectFdrAirGappedMode({
        requiresFdrRegistration,
        fdrOrigin: process.env.DEFAULT_FDR_ORIGIN ?? "https://registry.buildwithfern.com",
        logger: interactiveTaskContext.logger
    });

    // For local-file-system output, `generatorsYml.getPackageName` always returns
    // undefined, so fall back to the generator `config` (e.g. `package_name`,
    // `packageJson.name`) — the same resolution `--local` generation uses. The
    // fallback is scoped to downloadFiles so publish/github flows keep their
    // server-driven version resolution.
    const packageName =
        generatorsYml.getPackageName({ generatorInvocation }) ??
        (generatorInvocation.outputMode.type === "downloadFiles"
            ? getPackageNameFromGeneratorConfig(generatorInvocation)
            : undefined);
    // Resolved separately from `packageName` (which drives version resolution) so that
    // github-output-only SDKs still key their dynamic IR upload by package name.
    const snippetPackageName = resolveSnippetPackageName(generatorInvocation);

    const isPreview = isPreviewOverride ?? absolutePathToPreview != null;
    const resolvedWhitelabel =
        whitelabel == null
            ? undefined
            : replaceEnvVariables(
                  whitelabel,
                  {
                      onError: (error) => {
                          if (!isPreview && requireEnvVars) {
                              interactiveTaskContext.failAndThrow(undefined, error, {
                                  code: CliError.Code.EnvironmentError
                              });
                          }
                      }
                  },
                  { substituteAsEmpty: isPreview }
              );

    const dynamicGeneratorConfig = getDynamicGeneratorConfig({
        apiName: workspace.definition.rootApiFile.contents.name,
        organization,
        generatorInvocation
    });

    const sdkConfigTarget =
        sdkGenApiRoute?.payloadKind === "sdk-config-v1"
            ? resolveSdkConfigTarget(sdkConfigV1, sdkGenApiTargetIdSeed)
            : undefined;
    const configuredSdkVersion = sdkConfigTarget?.sdkVersion ?? sdkConfigV1?.sdkVersion;
    // sdk-gen-api owns omitted-version resolution. Legacy/local routes retain the client lookup
    // until they are retired, while explicit CLI and SDK Config versions remain authoritative.
    const resolvedVersion =
        version ??
        configuredSdkVersion ??
        (sdkGenApiRoute == null ? await computeSemanticVersion({ packageName, generatorInvocation }) : undefined);

    // Snippet-upload-only version candidate for generators whose package name is known
    // only from generator config (no publish target). Never sent to Fiddle or embedded in
    // the IR; it is used after generation only if the registry/GitHub confirms it was released.
    const snippetVersionCandidate =
        resolvedVersion == null && snippetPackageName != null && snippetPackageName !== packageName
            ? await computeSemanticVersion({ packageName: snippetPackageName, generatorInvocation })
            : undefined;

    // Fail fast if the target version already exists on the package registry.
    // Only check when the user explicitly provided a version (not auto-computed).
    if (version != null) {
        if (isPreview) {
            interactiveTaskContext.logger.warn(
                "Skipping version availability check in preview mode. " +
                    `Version ${version} may already exist on the package registry.`
            );
        } else {
            await checkVersionDoesNotAlreadyExist({
                version,
                packageName,
                generatorInvocation,
                context: interactiveTaskContext
            });
        }
    }

    // When the version is AUTO, pass the magic placeholder to the IR so that any
    // version strings embedded in generated code (e.g., User-Agent header,
    // X-Fern-SDK-Version) use the safe placeholder that Fiddle's AutoVersionStep
    // will correctly replace post-generation. The placeholder is mapped per language
    // (e.g. Python "0.0.0.dev0") to match the version in the publishing config, which is
    // the one AutoVersionStep replaces.
    const effectiveIrVersion =
        (resolvedVersion != null && isAutoVersion(resolvedVersion)) ||
        (resolvedVersion == null && sdkGenApiRoute != null)
            ? mapMagicVersionForLanguage(
                  MAGIC_VERSION,
                  generatorInvocation.language ?? extractLanguageFromGeneratorName(generatorInvocation.name)
              )
            : resolvedVersion;

    const userAgentTemplate = getUserAgentTemplateFromGeneratorConfig(generatorInvocation);
    const idempotencyKeyGeneration = getIdempotencyKeyGenerationFromGeneratorConfig(generatorInvocation);
    const ir = generateIntermediateRepresentation({
        workspace,
        generationLanguage: generatorInvocation.language,
        keywords: generatorInvocation.keywords,
        smartCasing: generatorInvocation.smartCasing,
        smartCasingDigitWordBoundary: generatorInvocation.smartCasingDigitWordBoundary,
        exampleGeneration: {
            disabled: generatorInvocation.disableExamples,
            skipAutogenerationIfManualExamplesExist: true,
            skipErrorAutogenerationIfManualErrorExamplesExist: false
        },
        audiences,
        readme,
        packageName,
        userAgentTemplate,
        idempotencyKeyGeneration,
        webhookSignature: getWebhookSignatureFromGeneratorConfig(generatorInvocation, interactiveTaskContext),
        organization: sdkOrganization,
        version: effectiveIrVersion,
        context: interactiveTaskContext,
        sourceResolver: new SourceResolverImpl(interactiveTaskContext, workspace),
        dynamicGeneratorConfig,
        generationMetadata: {
            cliVersion: workspace.cliVersion,
            generatorName: generatorInvocation.name,
            generatorVersion: generatorInvocation.version,
            generatorConfig: generatorInvocation.config,
            originGitCommit: getOriginGitCommit(),
            originGitCommitIsDirty: getOriginGitCommitIsDirty(),
            invokedBy: detectInvocationSource(),
            requestedVersion: version,
            ciProvider: detectCiProvider()
        }
    });

    let sdkGenApiCandidate:
        | {
              generatorInvocation: generatorsYml.GeneratorInvocation;
              sdkVersion: string | undefined;
              specsTarGzBuffer: Buffer;
          }
        | undefined;
    // `fern generate --preview` is a dry run: Fiddle gets `preview: true` and neither pushes nor
    // publishes. sdk-gen-api has no such flag, so the preview asks it for a download instead of
    // the generators.yml GitHub or registry output (whose `${ENV}` values preview blanks).
    const isDryRunPreview = (fiddlePreview ?? absolutePathToPreview != null) && pushPreviewBranch !== true;
    const previewRequestedOutput: FernSdkGenApiRequestedOutput | undefined = isDryRunPreview
        ? { type: "download" }
        : undefined;
    const githubOptions = getFernSdkGenApiGithubOptions({
        replay,
        verify,
        skipIfNoDiff,
        autoMerge,
        noReplay,
        changelogEntry
    });
    const legacyRequestedOutput =
        sdkGenApiRoute != null && sdkConfigTarget == null
            ? mapFernSdkGenApiOutput(generatorInvocation, githubOptions).requestedOutput
            : undefined;
    // Omitted versions intentionally keep download-only semantics: sdk-gen-api resolves them to the
    // deterministic initial version without consulting registry or GitHub state. Only explicit AUTO
    // previews need the configured GitHub destination for semantic version analysis.
    const configuredAutoVersionPreviewOutput =
        sdkGenApiRoute != null && isDryRunPreview && resolvedVersion != null && isAutoVersion(resolvedVersion)
            ? (sdkConfigTarget?.autoVersionPreviewOutput ?? sdkConfigTarget?.requestedOutput ?? legacyRequestedOutput)
            : undefined;
    const autoVersionPreviewOutput: FernSdkGenApiGithubRequestedOutput | undefined =
        configuredAutoVersionPreviewOutput?.type === "github" ? configuredAutoVersionPreviewOutput : undefined;
    let sdkConfigBuildParameters: FernSdkGenApiBuildParameters | undefined;
    if (sdkGenApiRoute != null) {
        // Preview must never retain a publishing destination from SDK Config.
        const sdkConfigRequestedOutput =
            sdkConfigTarget != null
                ? resolveSdkConfigRequestedOutput(sdkConfigTarget.requestedOutput, isPreview)
                : undefined;
        const candidate = {
            generatorInvocation,
            sdkVersion: resolvedVersion,
            specsTarGzBuffer,
            whitelabel,
            requestedOutput: autoVersionPreviewOutput ?? sdkConfigRequestedOutput ?? legacyRequestedOutput
        };
        if (!isEligibleForFernSdkGenApi(candidate)) {
            const reason = describeFernSdkGenApiIneligibility({
                candidate,
                isSdkConfigTarget: sdkConfigTarget != null,
                isPreview
            });
            return interactiveTaskContext.failAndThrow(
                `Cannot submit SDK generation to sdk-gen-api: ${reason}`,
                undefined,
                {
                    code: CliError.Code.ConfigError
                }
            );
        }
        sdkGenApiCandidate = candidate;
        if (sdkGenApiRoute.payloadKind === "sdk-config-v1") {
            if (sdkConfigV1 != null && sdkConfigTarget != null) {
                sdkConfigBuildParameters = {
                    apiName: getOriginalName(ir.apiName),
                    organization,
                    cliVersion: workspace.cliVersion,
                    generatorInvocation: candidate.generatorInvocation,
                    sdkGenApiRoute,
                    sdkName: sdkConfigTarget.sdkName ?? sdkConfigV1.sdkName,
                    sdkVersion: candidate.sdkVersion,
                    apiVersion: sdkConfigV1.apiVersion,
                    token,
                    specsTarGzBuffer: candidate.specsTarGzBuffer,
                    payload: createSdkConfigTargetPayload(sdkConfigTarget),
                    requestedOutput: sdkConfigRequestedOutput,
                    autoVersionPreviewOutput,
                    ...(!isPreview && sdkConfigTarget.publishCredential != null
                        ? { publishCredential: sdkConfigTarget.publishCredential }
                        : {}),
                    githubOptions,
                    absolutePathToLocalOutputArchive: sdkConfigTarget.absolutePathToLocalOutputArchive,
                    absolutePathToPreview,
                    context: interactiveTaskContext,
                    targetIdSeed: sdkGenApiTargetIdSeed,
                    sourceSpecIndexes: sdkGenApiSourceArchive?.specIndexes,
                    skipFernignore
                };
            } else if (synthesizesSdkConfig(candidate.generatorInvocation.name)) {
                // sdk-gen-api-only generators (hosted MCP servers) have no legacy route and no
                // SDK Config document of their own: generators.yml is their configuration, so
                // the SDK Config v1 payload is built from it in memory with the same mapping
                // `fern sdk migrate` uses. Every other generator keeps the explicit
                // `--sdk-config` flow below.
                if (sdkGenApiSourceArchive == null) {
                    return interactiveTaskContext.failAndThrow(
                        `Cannot submit ${candidate.generatorInvocation.name} ${sdkGenApiRoute.requestedVersion ?? "(unpinned)"} to sdk-gen-api: the source archive is unavailable`,
                        undefined,
                        { code: CliError.Code.ConfigError }
                    );
                }
                if (mapFernGroupToSdkConfig == null) {
                    return interactiveTaskContext.failAndThrow(
                        `Cannot submit ${candidate.generatorInvocation.name} ${sdkGenApiRoute.requestedVersion ?? "(unpinned)"} to sdk-gen-api: no SDK Config mapper was provided`,
                        undefined,
                        { code: CliError.Code.ConfigError }
                    );
                }
                const synthesized = prepareFernSdkGenApiSdkConfigPayload({
                    workspace,
                    generatorInvocation: candidate.generatorInvocation,
                    audiences,
                    replay,
                    sourceArchive: sdkGenApiSourceArchive,
                    mapFernGroupToSdkConfig
                });
                const mappingErrors: FernConfigMappingDiagnostic[] = [];
                for (const diagnostic of synthesized.diagnostics) {
                    switch (diagnostic.severity) {
                        case "error":
                            mappingErrors.push(diagnostic);
                            break;
                        case "warning":
                            interactiveTaskContext.logger.warn(
                                `SDK Config mapping: ${formatSdkConfigMappingDiagnostic(diagnostic)}`
                            );
                            break;
                        default:
                            assertNever(diagnostic.severity);
                    }
                }
                if (mappingErrors.length > 0) {
                    return interactiveTaskContext.failAndThrow(
                        "SDK Config mapping failed:\n" + mappingErrors.map(formatSdkConfigMappingDiagnostic).join("\n"),
                        undefined,
                        { code: CliError.Code.ConfigError }
                    );
                }
                sdkConfigBuildParameters = {
                    apiName: getOriginalName(ir.apiName),
                    organization,
                    cliVersion: workspace.cliVersion,
                    generatorInvocation: candidate.generatorInvocation,
                    sdkGenApiRoute,
                    sdkName: guestSdkName({
                        apiName: getOriginalName(ir.apiName),
                        workspaceName: workspace.workspaceName
                    }),
                    sdkVersion: candidate.sdkVersion,
                    apiVersion: ir.specVersion,
                    token,
                    specsTarGzBuffer: candidate.specsTarGzBuffer,
                    payload: { payloadKind: "sdk-config-v1", body: synthesized.body },
                    requestedOutput: previewRequestedOutput,
                    autoVersionPreviewOutput,
                    absolutePathToPreview,
                    context: interactiveTaskContext,
                    targetIdSeed: sdkGenApiTargetIdSeed,
                    sourceSpecIndexes: sdkGenApiSourceArchive.specIndexes,
                    audiences: audiences.type === "select" ? audiences.audiences : undefined,
                    githubOptions,
                    skipFernignore
                };
            } else {
                return interactiveTaskContext.failAndThrow(
                    `Cannot submit ${candidate.generatorInvocation.name} ${sdkGenApiRoute.requestedVersion ?? "(unpinned)"} without an SDK Config v1 document. Run \`fern sdk migrate\`, then pass the generated document with \`fern generate --sdk-config <path>\`.`,
                    undefined,
                    { code: CliError.Code.ConfigError }
                );
            }
        }
        if (sdkConfigBuildParameters != null) {
            // MCP targets: zip the customer-authored custom-tool/hook modules referenced by the SDK
            // Config and attach them, so the build uploads them as the `customCode` part (sdk-gen-api
            // routes it to the target's hooks source). Reading from the serialized SDK Config payload
            // covers both the explicit `sdk-config.yml` and synthesized `generators.yml` paths. No-op
            // when none are declared.
            const mcpCustomCode = await collectMcpCustomCode(
                extractMcpCustomCodeFromSdkConfigBody(sdkConfigBuildParameters.payload.body),
                workspace.absoluteFilePath
            );
            if (mcpCustomCode != null) {
                sdkConfigBuildParameters.mcpCustomCode = mcpCustomCode;
            }
        }
        if (sdkGenApiTargetIdSeed == null) {
            throw new Error("sdk-gen-api target is missing its preparation ID");
        }
        await sdkGenApiPreparationBatch?.ready(sdkGenApiTargetIdSeed, sdkConfigBuildParameters);
    }

    let generateOauthClients = true;
    let generatePaginatedClients = true;
    if (!isAirGapped && requiresFdrRegistration) {
        const venus = createVenusService({ token: token.value });
        const orgResponse = await venus.organization.get({ orgId: projectConfig.organization });

        if (orgResponse.ok) {
            if (orgResponse.body.isWhitelabled) {
                if (ir.readmeConfig == null) {
                    ir.readmeConfig = emptyReadmeConfig;
                }
                ir.readmeConfig.whiteLabel = true;
            }
            ir.selfHosted = orgResponse.body.selfHostedSdKs;
            generateOauthClients = orgResponse.body.oauthClientEnabled ?? true;
            generatePaginatedClients = orgResponse.body.paginationEnabled ?? true;
        } else {
            interactiveTaskContext.logger.warn(
                `Failed to load organization settings for ${projectConfig.organization}; assuming pagination and OAuth clients are enabled.`
            );
        }
    }

    let fdrApiDefinitionId: FdrAPI.ApiDefinitionId | undefined;
    if (requiresFdrRegistration) {
        const sources = workspace.getSources();
        let sourceUploads: Record<FdrAPI.api.v1.register.SourceId, FdrAPI.api.v1.register.SourceUpload> | undefined;
        const apiDefinition = convertIrToFdrApi({
            ir,
            snippetsConfig: {
                typescriptSdk: undefined,
                pythonSdk: undefined,
                javaSdk: undefined,
                rubySdk: undefined,
                goSdk: undefined,
                csharpSdk: undefined,
                phpSdk: undefined,
                swiftSdk: undefined,
                rustSdk: undefined
            },
            context: interactiveTaskContext
        });
        try {
            const response = await fdr.api.register.registerApiDefinition({
                orgId: FdrAPI.OrgId(organization),
                apiId: FdrAPI.ApiId(getOriginalName(ir.apiName)),
                definition: apiDefinition,
                sources: sources.length > 0 ? convertToFdrApiDefinitionSources(sources) : undefined
            });
            fdrApiDefinitionId = response.apiDefinitionId;
            sourceUploads = response.sources ?? undefined;
        } catch (error) {
            const sourceUploader = new SourceUploader(interactiveTaskContext, sources);
            if (sourceUploader.sourceTypes.has("protobuf")) {
                interactiveTaskContext.failAndThrow(`Failed to register API definition: ${JSON.stringify(error)}`);
            }
        }
        const sourceUploader = new SourceUploader(interactiveTaskContext, sources);
        if (sourceUploads == null && sourceUploader.sourceTypes.has("protobuf")) {
            interactiveTaskContext.failAndThrow("Did not successfully upload Protobuf source files.", undefined, {
                code: CliError.Code.NetworkError
            });
        }

        if (sourceUploads != null) {
            interactiveTaskContext.logger.debug("Uploading source files ...");
            const sourceConfig = await sourceUploader.uploadSources(sourceUploads);

            interactiveTaskContext.logger.debug("Setting IR source configuration ...");
            ir.sourceConfig = sourceConfig;
        }
    }

    // handle dynamic-ir-only mode: skip SDK generation and only upload dynamic IR
    if (dynamicIrOnly) {
        interactiveTaskContext.logger.info(
            "Dynamic IR only mode: skipping SDK generation and uploading dynamic IR only"
        );

        if (version == null) {
            interactiveTaskContext.failAndThrow("Version is required for dynamic IR only mode", undefined, {
                code: CliError.Code.ConfigError
            });
            return undefined;
        }

        if (generatorInvocation.language == null) {
            interactiveTaskContext.failAndThrow("Language is required for dynamic IR only mode", undefined, {
                code: CliError.Code.ConfigError
            });
            return undefined;
        }

        if (snippetPackageName == null) {
            interactiveTaskContext.failAndThrow("Package name is required for dynamic IR only mode", undefined, {
                code: CliError.Code.ConfigError
            });
            return undefined;
        }

        try {
            await uploadDynamicIRForSdkGeneration({
                fdr,
                organization,
                version,
                language: generatorInvocation.language,
                packageName: snippetPackageName,
                ir,
                smartCasing: generatorInvocation.smartCasing,
                smartCasingDigitWordBoundary: generatorInvocation.smartCasingDigitWordBoundary,
                dynamicGeneratorConfig,
                context: interactiveTaskContext
            });
        } catch (error) {
            interactiveTaskContext.failAndThrow(
                `Failed to upload dynamic IR: ${extractErrorMessage(error)}`,
                undefined,
                { code: CliError.Code.NetworkError }
            );
        }

        // Return a minimal response since no SDK generation occurred
        return {
            createdSnippets: false,
            snippetsS3PreSignedReadUrl: undefined,
            actualVersion: version,
            pullRequestUrl: undefined,
            noChangesDetected: undefined,
            publishTarget: undefined
        };
    }

    const enrichedIntermediateRepresentation: IntermediateRepresentation = {
        ...ir,
        fdrApiDefinitionId,
        publishConfig: getPublishConfig({
            generatorInvocation,
            version: resolvedVersion,
            userProvidedVersion: version,
            packageName,
            selfHosted: ir.selfHosted ?? false,
            generateFullProject,
            context: interactiveTaskContext
        })
    };

    let result: RemoteTaskHandler.Response | undefined;
    if (sdkGenApiRoute != null) {
        if (sdkGenApiCandidate == null) {
            throw new Error("sdk-gen-api target passed preflight without an eligible candidate");
        }
        let resolvedRuntimeGeneratorVersion: string | undefined;
        // Runtime bundles need an exact version before IR migration, even though generators.yml remains unpinned.
        if (
            sdkGenApiRoute.payloadKind === "fern-runtime-bundle" &&
            sdkGenApiRoute.requestedVersion == null &&
            sdkGenApiRoute.versionSource === "fern-latest"
        ) {
            resolvedRuntimeGeneratorVersion = await resolveLatestRuntimeGeneratorVersion({
                generatorInvocation: sdkGenApiCandidate.generatorInvocation,
                organization,
                token
            });
        }
        const runtimeGeneratorVersion = sdkGenApiRoute.requestedVersion ?? resolvedRuntimeGeneratorVersion;
        if (sdkGenApiRoute.payloadKind === "fern-runtime-bundle" && runtimeGeneratorVersion != null) {
            try {
                validateGeneratorConfigCompatibility({
                    generatorId: sdkGenApiRoute.generatorId,
                    language: sdkGenApiRoute.language,
                    requestedVersion: runtimeGeneratorVersion,
                    configKind: sdkGenApiRoute.configKind
                });
            } catch (error) {
                if (!(error instanceof GeneratorConfigCompatibilityError)) {
                    throw error;
                }
                interactiveTaskContext.failAndThrow(formatGeneratorConfigCompatibilityError(error), undefined, {
                    code: CliError.Code.ConfigError,
                    instructionsTopic: getGeneratorConfigCompatibilityInstructionsTopic(error)
                });
            }
        }
        const runtimeGeneratorInvocation =
            resolvedRuntimeGeneratorVersion == null
                ? sdkGenApiCandidate.generatorInvocation
                : { ...sdkGenApiCandidate.generatorInvocation, version: resolvedRuntimeGeneratorVersion };
        const runtimeIntermediateRepresentation =
            resolvedRuntimeGeneratorVersion == null
                ? enrichedIntermediateRepresentation
                : {
                      ...enrichedIntermediateRepresentation,
                      generationMetadata:
                          enrichedIntermediateRepresentation.generationMetadata == null
                              ? undefined
                              : {
                                    ...enrichedIntermediateRepresentation.generationMetadata,
                                    generatorVersion: resolvedRuntimeGeneratorVersion
                                }
                  };
        const parameters: FernSdkGenApiBuildParameters =
            sdkGenApiRoute.payloadKind === "sdk-config-v1"
                ? (sdkConfigBuildParameters ??
                  interactiveTaskContext.failAndThrow(
                      "SDK Config v1 target reached submission without prepared build parameters",
                      undefined,
                      { code: CliError.Code.ConfigError }
                  ))
                : {
                      apiName: getOriginalName(ir.apiName),
                      organization,
                      cliVersion: workspace.cliVersion,
                      generatorInvocation: sdkGenApiCandidate.generatorInvocation,
                      resolvedGeneratorVersion: resolvedRuntimeGeneratorVersion,
                      sdkGenApiRoute,
                      sdkName: guestSdkName({
                          apiName: getOriginalName(ir.apiName),
                          workspaceName: workspace.workspaceName
                      }),
                      sdkVersion: sdkGenApiCandidate.sdkVersion,
                      apiVersion: ir.specVersion,
                      token,
                      specsTarGzBuffer: sdkGenApiCandidate.specsTarGzBuffer,
                      payload: {
                          payloadKind: "fern-runtime-bundle",
                          body: await prepareFernSdkGenApiRuntimeBundle({
                              apiName: getOriginalName(ir.apiName),
                              organization: sdkOrganization,
                              generatorInvocation: runtimeGeneratorInvocation,
                              // Keep the runtime bundle self-consistent with the IR. The request
                              // retains AUTO so sdk-gen-api/Fiddle can compute the real version.
                              sdkVersion:
                                  effectiveIrVersion ??
                                  mapMagicVersionForLanguage(
                                      MAGIC_VERSION,
                                      runtimeGeneratorInvocation.language ??
                                          extractLanguageFromGeneratorName(runtimeGeneratorInvocation.name)
                                  ),
                              intermediateRepresentation: runtimeIntermediateRepresentation,
                              irVersionOverride,
                              generateOauthClients,
                              generatePaginatedClients,
                              context: interactiveTaskContext
                          })
                      },
                      requestedOutput: previewRequestedOutput,
                      autoVersionPreviewOutput,
                      absolutePathToPreview,
                      context: interactiveTaskContext,
                      targetIdSeed: sdkGenApiTargetIdSeed,
                      sourceSpecIndexes: sdkGenApiSourceArchive?.specIndexes,
                      audiences: audiences.type === "select" ? audiences.audiences : undefined,
                      githubOptions,
                      skipFernignore
                  };
        const provenance = detectSdkGenApiProvenance({
            absolutePathToFernDirectory: workspace.absoluteFilePath,
            absolutePathToGeneratorsYml: workspace.generatorsConfiguration?.absolutePathToConfiguration
        });
        const parametersWithProvenance: FernSdkGenApiBuildParameters =
            provenance != null ? { ...parameters, provenance } : parameters;
        result = await (sdkGenApiBatch?.run(parametersWithProvenance) ??
            runFernSdkGenApiBuild(parametersWithProvenance));
    } else {
        if (changelogEntry != null) {
            interactiveTaskContext.logger.warn(
                `--changelog-entry is not supported for ${generatorInvocation.name} on legacy Fiddle generation and will be ignored.`
            );
        }
        const job = await createAndStartJob({
            projectConfig,
            workspace,
            organization,
            generatorInvocation,
            context: interactiveTaskContext,
            version: resolvedVersion,
            intermediateRepresentation: enrichedIntermediateRepresentation,
            shouldLogS3Url,
            token,
            whitelabel: resolvedWhitelabel,
            replay,
            irVersionOverride,
            absolutePathToPreview,
            fiddlePreview,
            pushPreviewBranch,
            fernignorePath,
            skipFernignore,
            retryRateLimited,
            automationMode,
            autoMerge,
            skipIfNoDiff,
            verify,
            loginCommand,
            specsTarGzBuffer
        });
        interactiveTaskContext.logger.debug(`Job ID: ${job.jobId}`);

        const taskId = job.taskIds[0];
        if (taskId == null) {
            interactiveTaskContext.failAndThrow("Did not receive a task ID.", undefined, {
                code: CliError.Code.NetworkError
            });
            return undefined;
        }
        interactiveTaskContext.logger.debug(`Task ID: ${taskId}`);

        const taskHandler = new RemoteTaskHandler({
            job,
            taskId,
            generatorInvocation,
            interactiveTaskContext,
            absolutePathToPreview,
            telemetryContext: {
                cliVersion: workspace.cliVersion,
                orgId: projectConfig.organization,
                automationMode: automationMode === true,
                autoMerge: autoMerge === true,
                skipIfNoDiff: skipIfNoDiff === true,
                versionArg: version == null ? "none" : isAutoVersion(version) ? "auto" : "explicit",
                versionBump: undefined,
                replayConfigEnabled: replay?.enabled === true,
                noReplayFlag: noReplay === true,
                disableTelemetry: disableTelemetry === true
            }
        });

        result = await pollJobAndReportStatus({
            job,
            taskHandler,
            taskId,
            context: interactiveTaskContext
        });
    }

    // Fall back to the locally-resolved version when Fiddle doesn't echo it back
    // (e.g. GitHub push modes where no registry publish or release tag occurs).
    // Skip the fallback when the version is AUTO — Fiddle determines the real version
    // via AI-based semantic analysis, and resolvedVersion would be the literal "AUTO" string.
    if (result != null && result.actualVersion == null) {
        const fallback = resolveVersionFallback(resolvedVersion);
        if (fallback != null) {
            result = { ...result, actualVersion: fallback };
        }
    }

    // use the actual version from the generation result, fallback to pre-computed version
    let actualVersionForUpload = result?.actualVersion ?? resolveVersionFallback(resolvedVersion);
    let versionUnresolvedReason: string | undefined;
    if (actualVersionForUpload == null && result != null && snippetPackageName != null) {
        if (snippetVersionCandidate == null) {
            versionUnresolvedReason = `no SDK version was resolved and none could be computed for package ${snippetPackageName}`;
        } else {
            const publishedVersion = await getPublishedVersion({
                packageName: snippetPackageName,
                generatorInvocation
            });
            if (publishedVersion === snippetVersionCandidate) {
                actualVersionForUpload = publishedVersion;
            } else {
                versionUnresolvedReason =
                    `computed candidate ${snippetVersionCandidate} for package ${snippetPackageName} but the registry/GitHub ` +
                    `reports ${publishedVersion ?? "no release"}, so the generated SDK version is unconfirmed`;
            }
        }
    }

    const uploadDecision = decideDynamicIrUpload({
        hasResult: result != null,
        version: actualVersionForUpload,
        versionUnresolvedReason,
        language: generatorInvocation.language,
        packageName: snippetPackageName,
        isPreview
    });
    if (!uploadDecision.upload) {
        interactiveTaskContext.logger.debug(
            `Skipping dynamic IR upload for ${generatorInvocation.name}: ${uploadDecision.reason}`
        );
    } else {
        try {
            await uploadDynamicIRForSdkGeneration({
                fdr,
                organization,
                version: uploadDecision.version,
                language: uploadDecision.language,
                packageName: uploadDecision.packageName,
                ir,
                smartCasing: generatorInvocation.smartCasing,
                smartCasingDigitWordBoundary: generatorInvocation.smartCasingDigitWordBoundary,
                dynamicGeneratorConfig,
                context: interactiveTaskContext
            });
        } catch (error) {
            interactiveTaskContext.logger.warn(
                `Failed to upload dynamic IR for SDK generation: ${extractErrorMessage(error)}`
            );
        }
    }

    return result;
}

async function resolveLatestRuntimeGeneratorVersion({
    generatorInvocation,
    organization,
    token
}: {
    generatorInvocation: generatorsYml.GeneratorInvocation;
    organization: string;
    token: FernToken;
}): Promise<string> {
    const origin = getFernSdkGenApiOrigin();
    const language = generatorInvocation.language ?? getFernSdkGenApiLanguage(generatorInvocation.name);
    if (origin == null) {
        throw new Error("FERN_SDK_GEN_API_ORIGIN is required when sdk-gen-api generation is enabled");
    }
    if (language == null) {
        throw new Error(`Cannot discover a generator version for unsupported generator ${generatorInvocation.name}`);
    }
    const result = await discoverLatestSdkGenApiGeneratorVersions({
        origin,
        organization,
        token,
        generatorId: generatorInvocation.name,
        language
    });
    if (result.state === "UNAVAILABLE" || result.compatibleVersion == null) {
        throw new Error(
            `SDK Gen API cannot resolve a latest executable version for ${generatorInvocation.name}` +
                (result.state === "UNAVAILABLE" ? ` (${result.reason})` : "")
        );
    }
    return result.compatibleVersion;
}

export async function detectFdrAirGappedMode({
    requiresFdrRegistration,
    fdrOrigin,
    logger
}: {
    requiresFdrRegistration: boolean;
    fdrOrigin: string;
    logger: InteractiveTaskContext["logger"];
}): Promise<boolean> {
    return requiresFdrRegistration ? await detectAirGappedMode(`${fdrOrigin}/health`, logger) : false;
}

function getFernSdkGenApiGithubOptions({
    replay,
    verify,
    skipIfNoDiff,
    changelogEntry,
    autoMerge,
    noReplay
}: {
    replay: generatorsYml.ReplayConfigSchema | undefined;
    verify?: boolean;
    skipIfNoDiff?: boolean;
    changelogEntry?: string;
    autoMerge?: boolean;
    noReplay?: boolean;
}): FernSdkGenApiGithubOptions | undefined {
    const effectiveReplay =
        noReplay === true ? { enabled: false } : replay != null ? { enabled: replay.enabled === true } : undefined;
    const options: FernSdkGenApiGithubOptions = {
        ...(effectiveReplay != null ? { replay: effectiveReplay } : {}),
        ...(verify === true ? { verify: true } : {}),
        ...(skipIfNoDiff === true ? { skipIfNoDiff: true } : {}),
        ...(changelogEntry != null && changelogEntry.trim().length > 0 ? { changelogEntry } : {}),
        ...(autoMerge === true ? { autoMerge: true } : {})
    };
    return Object.keys(options).length > 0 ? options : undefined;
}

export function getPublishConfig({
    generatorInvocation,
    version,
    userProvidedVersion,
    packageName,
    selfHosted,
    generateFullProject,
    context
}: {
    generatorInvocation: generatorsYml.GeneratorInvocation;
    version: string | undefined;
    userProvidedVersion: string | undefined;
    packageName: string | undefined;
    selfHosted: boolean;
    generateFullProject?: boolean;
    context: InteractiveTaskContext;
}): FernIr.PublishingConfig | undefined {
    // When version is AUTO, substitute the language-mapped magic placeholder so the
    // version stamped into the generated SDK's publish target (and therefore
    // package.json, the User-Agent header, and X-Fern-SDK-Version) is a safe
    // placeholder that the post-generation step can cleanly replace.
    const publishLanguage = generatorInvocation.language ?? extractLanguageFromGeneratorName(generatorInvocation.name);
    const substituteAutoVersion = (candidate: string | undefined): string | undefined =>
        candidate != null && isAutoVersion(candidate)
            ? mapMagicVersionForLanguage(MAGIC_VERSION, publishLanguage)
            : candidate;

    return generatorInvocation.outputMode._visit<FernIr.PublishingConfig | undefined>({
        downloadFiles: () =>
            FernIr.PublishingConfig.filesystem({
                generateFullProject: selfHosted || (generateFullProject ?? false),
                publishTarget: getFilesystemPublishTarget({
                    generatorInvocation,
                    version: substituteAutoVersion(version),
                    userProvidedVersion: substituteAutoVersion(userProvidedVersion),
                    packageName,
                    context
                })
            }),
        github: () => undefined,
        githubV2: () => undefined,
        publish: () => undefined,
        publishV2: (value) =>
            value._visit({
                mavenOverride: () => undefined,
                pypiOverride: () => undefined,
                nugetOverride: () => undefined,
                npmOverride: () => undefined,
                rubyGemsOverride: () => undefined,
                cratesOverride: () => undefined,
                postman: (value) => {
                    let collectionId = undefined;
                    if (generatorInvocation.raw?.output?.location === "postman") {
                        collectionId = generatorInvocation.raw.output?.["collection-id"];
                    }
                    return FernIr.PublishingConfig.direct({
                        target: FernIr.PublishTarget.postman({
                            apiKey: value.apiKey,
                            workspaceId: value.workspaceId,
                            collectionId
                        })
                    });
                },
                _other: () => undefined
            }),
        _other: () => undefined
    });
}

function convertToFdrApiDefinitionSources(
    sources: IdentifiableSource[]
): Record<FdrAPI.api.v1.register.SourceId, FdrAPI.api.v1.register.Source> {
    return Object.fromEntries(
        Object.values(sources).map((source) => [
            source.id,
            {
                type: source.type === "protobuf" ? "proto" : source.type
            }
        ])
    );
}

const emptyReadmeConfig: FernIr.ReadmeConfig = {
    defaultEndpoint: undefined,
    bannerLink: undefined,
    introduction: undefined,
    apiReferenceLink: undefined,
    apiName: undefined,
    disabledFeatures: undefined,
    whiteLabel: undefined,
    customSections: undefined,
    features: undefined,
    exampleStyle: undefined
};

export type DynamicIrUploadDecision =
    | { upload: false; reason: string }
    | { upload: true; version: string; language: generatorsYml.GenerationLanguage; packageName: string };

export function decideDynamicIrUpload({
    hasResult,
    version,
    versionUnresolvedReason,
    language,
    packageName,
    isPreview
}: {
    hasResult: boolean;
    version: string | undefined;
    versionUnresolvedReason?: string;
    language: generatorsYml.GenerationLanguage | undefined;
    packageName: string | undefined;
    isPreview: boolean;
}): DynamicIrUploadDecision {
    if (isPreview) {
        return { upload: false, reason: "preview generation" };
    }
    if (!hasResult) {
        return { upload: false, reason: "generation did not produce a result" };
    }
    if (language == null) {
        return { upload: false, reason: "generator has no language" };
    }
    if (packageName == null) {
        return {
            upload: false,
            reason: "no package name could be resolved from publish target or generator config"
        };
    }
    if (version == null) {
        return { upload: false, reason: versionUnresolvedReason ?? "no SDK version was resolved" };
    }
    return { upload: true, version, language, packageName };
}

async function uploadDynamicIRForSdkGeneration({
    fdr,
    organization,
    version,
    language,
    packageName,
    ir,
    smartCasing,
    smartCasingDigitWordBoundary,
    dynamicGeneratorConfig,
    context
}: {
    fdr: FdrClient;
    organization: string;
    version: string;
    language: generatorsYml.GenerationLanguage;
    packageName: string;
    ir: IntermediateRepresentation;
    smartCasing: boolean | undefined;
    smartCasingDigitWordBoundary: boolean | undefined;
    dynamicGeneratorConfig: dynamic.GeneratorConfig | undefined;
    context: InteractiveTaskContext;
}): Promise<void> {
    context.logger.debug(`Uploading dynamic IR for ${language} SDK...`);

    // Get presigned upload URLs from FDR
    let uploadUrlsResponse;
    try {
        uploadUrlsResponse = await fdr.api.register.getSdkDynamicIrUploadUrls({
            orgId: FdrAPI.OrgId(organization),
            version,
            snippetConfiguration: { [language]: packageName }
        });
    } catch (error) {
        context.logger.warn(
            `Failed to get dynamic IR upload URLs (non-fatal, dynamic snippets may be stale): ${error}`
        );
        return;
    }

    const uploadUrl = uploadUrlsResponse.uploadUrls[language]?.uploadUrl;
    if (uploadUrl == null) {
        context.logger.warn(`No upload URL returned for ${language}`);
        return;
    }

    // Generate the dynamic IR
    const dynamicIR = convertIrToDynamicSnippetsIr({
        ir,
        disableExamples: true,
        smartCasing,
        smartCasingDigitWordBoundary,
        generationLanguage: language,
        generatorConfig: dynamicGeneratorConfig
    });

    // Upload the dynamic IR to S3
    const dynamicIRJson = JSON.stringify(dynamicIR);
    try {
        const uploadResponse = await fetch(uploadUrl, {
            method: "PUT",
            body: dynamicIRJson,
            headers: {
                "Content-Type": "application/octet-stream",
                "Content-Length": dynamicIRJson.length.toString()
            }
        });

        if (uploadResponse.ok) {
            context.logger.debug(`Uploaded dynamic IR for ${language}:${packageName} (${version})`);
        } else {
            context.logger.warn(`Failed to upload dynamic IR for ${language}: ${uploadResponse.status}`);
        }
    } catch (error) {
        context.logger.warn(`Network error uploading dynamic IR for ${language}: ${error}`);
    }
}

/**
 * Returns `resolvedVersion` when it is a concrete version string that should be
 * used as fallback. Returns `undefined` when the version is AUTO (Fiddle owns
 * the final version) or when no version was provided at all.
 */
export function resolveVersionFallback(resolvedVersion: string | undefined): string | undefined {
    if (resolvedVersion == null) {
        return undefined;
    }
    if (resolvedVersion.toUpperCase() === "AUTO") {
        return undefined;
    }
    return resolvedVersion;
}

/**
 * The name sdk-gen-api files a generators.yml build under. Every OpenAPI workspace's definition is
 * named "api", so without this each API of an organization would fold into one SDK; the workspace
 * name (`fern/apis/<name>`) tells them apart, and a single-API `fern/generators.yml` stays "api".
 */
export function guestSdkName({
    apiName,
    workspaceName
}: {
    apiName: string;
    workspaceName: string | undefined;
}): string {
    return apiName === "api" && workspaceName != null && workspaceName !== "" ? workspaceName : apiName;
}
