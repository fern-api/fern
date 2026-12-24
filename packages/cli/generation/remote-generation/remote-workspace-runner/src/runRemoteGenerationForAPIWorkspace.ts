import { VisibilityFilter } from "@fern-api/api-workspace-commons";
import { validateAPIWorkspaceAndLogIssues } from "@fern-api/api-workspace-validator";
import { FernToken } from "@fern-api/auth";
import { renderGithubAnnotation, shouldEmitGithubAnnotations } from "@fern-api/cli-logger";
import { fernConfigJson, generatorsYml } from "@fern-api/configuration";
import { extractErrorMessage } from "@fern-api/core-utils";
import { AbsoluteFilePath } from "@fern-api/fs-utils";
import { OSSWorkspace } from "@fern-api/lazy-fern-workspace";
import { CliError, resolveErrorCode, TaskAbortSignal, TaskContext } from "@fern-api/task-context";
import {
    AbstractAPIWorkspace,
    getBaseOpenAPIWorkspaceSettingsFromGeneratorInvocation
} from "@fern-api/workspace-loader";
import { FernFiddle } from "@fern-fern/fiddle-sdk";
import { appendFile } from "fs/promises";

import { findGeneratorLineNumber, GeneratorOccurrenceTracker, getOutputRepoUrl } from "./automationMetadata.js";
import { downloadSnippetsForTask } from "./downloadSnippetsForTask.js";
import {
    type FernSdkConfigV1Payload,
    FernSdkGenApiBatch,
    FernSdkGenApiPreparationBatch,
    type FernSdkGenApiRequestedOutput,
    formatGeneratorConfigCompatibilityError,
    getFernSdkGenApiEnvOverride,
    getFernSdkGenApiLanguage,
    getFlagIndependentSdkGenApiRouting,
    getGeneratorConfigCompatibilityInstructionsTopic,
    isSdkGenApiOnly,
    mapFernSdkGenApiOutput,
    resolveFernSdkGenApiEnabledByGenerator,
    selectFernSdkGenApiRoute,
    synthesizesSdkConfig,
    USE_SDK_GEN_API_ENV_VAR,
    validateFernSdkGenApiDirectPublishCredentials,
    validateFernSdkGenApiPublishTargets,
    validateFernSdkGenApiTargetCount,
    WHITELABEL_SDK_GEN_API_UNSUPPORTED_REASON
} from "./fernSdkGenApi.js";
import {
    type FernSdkGenApiSourceArchive,
    validateFernSdkGenApiSourceCompatibility
} from "./fernSdkGenApiSourceArchive.js";
import { replaceEnvVariablesPreservingWorkflowApiKey, substituteWorkflowApiKey } from "./githubWorkflowApiKey.js";
import type { MapFernGroupToSdkConfig } from "./prepareFernSdkGenApiSdkConfigPayload.js";
import type { PublishTarget } from "./publishTarget.js";
import type { AutomationRunOptions } from "./RemoteGeneratorRunRecorder.js";
import { resolveAutoDiscoveredFernignorePath } from "./resolveAutoDiscoveredFernignorePath.js";
import { runRemoteGenerationForGenerator } from "./runRemoteGenerationForGenerator.js";
import {
    type GenerationConfigKind,
    type GenerationConfigRoute,
    GeneratorConfigCompatibilityError,
    type GeneratorLanguage,
    selectGeneratorConfigRoute,
    selectUnpinnedGeneratorConfigRoute,
    selectUnpinnedSdkConfigRoute
} from "./sdk-gen-client/index.js";
import { FERN_GENERATOR_LATEST_VERSION, isSdkConfigUnpinnedGeneratorVersion } from "./sdkConfigGeneratorVersion.js";

export interface RemoteGenerationForAPIWorkspaceResponse {
    snippetsProducedBy: generatorsYml.GeneratorInvocation[];
}

export interface FernSourceArchiveRequest {
    generatorIndex: number;
    sdkConfigTargetIndex?: number;
    generatorInvocation: generatorsYml.GeneratorInvocation;
    sdkGenApiRoute: GenerationConfigRoute | undefined;
}

export interface FernSourceArchiveResolution {
    sourceArchives: Map<number, FernSdkGenApiSourceArchive>;
    errors: Map<number, unknown>;
}

const SDK_CONFIG_TARGET_DISPLAY_NAMES: Record<GeneratorLanguage, string> = {
    typescript: "TypeScript SDK",
    python: "Python SDK",
    java: "Java SDK",
    kotlin: "Kotlin SDK",
    go: "Go SDK",
    csharp: "C# SDK",
    php: "PHP SDK",
    ruby: "Ruby SDK",
    rust: "Rust SDK",
    swift: "Swift SDK",
    cli: "CLI",
    mcp: "MCP server"
};

/**
 * gRPC (proto) generation is only supported on legacy Fern Fiddle generation, not on sdk-gen-api, which
 * rejects raw `.proto` sources. A generators.yml generator that builds from a `proto` spec therefore stays on
 * Fiddle whatever the `use-sdk-gen-api` flag says, as if `FERN_USE_SDK_GEN_API=false` were set for it only.
 * `FERN_USE_SDK_GEN_API=true` still forces sdk-gen-api, for testing proto support there. Post-cutover
 * generator versions have no Fiddle route, so they still use sdk-gen-api. Remove this once sdk-gen-api
 * supports proto sources.
 */
export function shouldKeepProtobufGeneratorOnFiddle(
    workspace: AbstractAPIWorkspace<unknown>,
    generatorInvocation: generatorsYml.GeneratorInvocation
): boolean {
    if (getFernSdkGenApiEnvOverride() === true || !(workspace instanceof OSSWorkspace)) {
        return false;
    }
    const specsOverride = generatorInvocation.apiOverride?.specs;
    if (specsOverride != null) {
        return Array.isArray(specsOverride) && specsOverride.some(isProtobufSpecSchema);
    }
    return [...workspace.specs, ...workspace.allSpecs].some((spec) => spec.type === "protobuf");
}

function isProtobufSpecSchema(spec: generatorsYml.SpecSchema): spec is generatorsYml.ProtobufSpecSchema {
    return "proto" in spec;
}

export async function runRemoteGenerationForAPIWorkspace({
    projectConfig,
    organization,
    workspace,
    context,
    generatorGroup,
    version,
    shouldLogS3Url,
    token,
    whitelabel,
    replay,
    absolutePathToPreview,
    isPreview,
    fiddlePreview,
    pushPreviewBranch,
    mode,
    fernignorePath,
    skipFernignore,
    dynamicIrOnly,
    validateWorkspace,
    retryRateLimited,
    requireEnvVars,
    automationMode,
    autoMerge,
    skipIfNoDiff,
    changelogEntry,
    verify,
    noReplay,
    disableTelemetry,
    automation,
    occurrenceTracker,
    loginCommand,
    getSpecsTarGzBuffer,
    sdkConfigV1,
    generateFullProject,
    libraryVisibility,
    mapFernGroupToSdkConfig
}: {
    projectConfig: fernConfigJson.ProjectConfig;
    organization: string;
    workspace: AbstractAPIWorkspace<unknown>;
    context: TaskContext;
    generatorGroup: generatorsYml.GeneratorGroup;
    version: string | undefined;
    shouldLogS3Url: boolean;
    token: FernToken;
    whitelabel: FernFiddle.WhitelabelConfig | undefined;
    replay: generatorsYml.ReplayConfigSchema | undefined;
    absolutePathToPreview: AbsoluteFilePath | undefined;
    /** Controls CLI-side behavior (lenient env vars, skip version check). Falls back to absolutePathToPreview != null. */
    isPreview?: boolean;
    /** When provided, overrides the `preview` flag sent to Fiddle. When omitted, falls back to isPreview. */
    fiddlePreview?: boolean;
    /** When true, tells Fiddle to push a preview branch to the SDK repo. */
    pushPreviewBranch?: boolean;
    mode: "pull-request" | undefined;
    fernignorePath: string | undefined;
    skipFernignore?: boolean;
    dynamicIrOnly: boolean;
    validateWorkspace?: boolean;
    retryRateLimited: boolean;
    requireEnvVars: boolean;
    /**
     * Pre-existing Fiddle-API flag. Separate from {@link automation} because Fiddle consumes it
     * directly for server-side behaviors (no-diff detection, separate PRs, automerge). We set both
     * when running `fern automations generate`; one drives CLI fan-out, the other drives Fiddle.
     */
    automationMode?: boolean;
    autoMerge?: boolean;
    skipIfNoDiff?: boolean;
    changelogEntry?: string;
    /**
     * `--verify` CLI flag. When true, Fiddle runs the generator-cli pipeline's
     * VerificationStep against the language-specific validator after the generator
     * emits SDK files. Forwarded per-generator to {@link runRemoteGenerationForGenerator}.
     * Default: false.
     */
    verify?: boolean;
    /** `--no-replay` CLI flag. Cloud doesn't honor it yet (FER-10343), plumbed for telemetry parity. */
    noReplay?: boolean;
    /** Suppresses replay PostHog event when true. Honors FERN_DISABLE_TELEMETRY. */
    disableTelemetry?: boolean;
    /**
     * When provided, per-generator failures are captured via {@link AutomationRunOptions.recorder}
     * and siblings continue running instead of aborting the group. When absent, a single failure
     * throws.
     */
    automation?: AutomationRunOptions;
    /**
     * Shared tracker used to assign a unique occurrence index to each generator name, so the
     * recorder's `generators.yml` line-number lookup resolves duplicates correctly. Callers
     * that drive multiple invocations of this function against the same workspace pass one
     * tracker so skipped and run generators don't collide on indices.
     */
    occurrenceTracker?: GeneratorOccurrenceTracker;
    /**
     * CLI command to reference in auth-failure hints (e.g. 'fern login' for v1,
     * 'fern auth login' for CLI v2). Defaults to 'fern login'.
     */
    loginCommand?: string;
    getSpecsTarGzBuffer?: (requests: FernSourceArchiveRequest[]) => Promise<FernSourceArchiveResolution>;
    /** Validated SDK Config v1 supplied explicitly by the CLI for this API generation. */
    sdkConfigV1?: FernSdkConfigV1Payload;
    mapFernGroupToSdkConfig?: MapFernGroupToSdkConfig;
    /**
     * When true, filesystem (local-file-system / download) outputs are generated as full,
     * packageable projects (pyproject.toml, README.md, etc.) instead of source-only output.
     * Set by `fern generate --pack` so the emitted SDK can be built into a package artifact.
     */
    generateFullProject?: boolean;
    /**
     * Which `x-twilio.libraryVisibility` tiers of an OpenAPI spec to include in the generated SDK.
     * `public` (default for `fern generate`) or `private` (`fern generate --private`); `hidden` is always dropped.
     */
    libraryVisibility?: VisibilityFilter;
}): Promise<RemoteGenerationForAPIWorkspaceResponse | null> {
    if (generatorGroup.generators.length === 0) {
        context.logger.warn("No generators specified.");
        return null;
    }

    const snippetsProducedBy: generatorsYml.GeneratorInvocation[] = [];

    // Use the caller-supplied tracker when present so it already knows about skipped siblings
    // recorded upstream. When absent, seed a fresh one with this group's generators so `lookup`
    // still returns correct declaration-order indices — harmless for non-automation paths where
    // we never record anything, but correct for automation callers that don't bother pre-priming.
    const effectiveOccurrenceTracker = occurrenceTracker ?? new GeneratorOccurrenceTracker();
    if (occurrenceTracker == null) {
        effectiveOccurrenceTracker.recordOccurrences(generatorGroup.generators);
    }
    const generatorsYmlAbsolutePath = workspace.generatorsConfiguration?.absolutePathToConfiguration;
    const isSdkPreview = isPreview ?? absolutePathToPreview != null;
    // The flag is evaluated per generator, so an org, a language, or one generator in one org can be
    // routed (or kept off sdk-gen-api) independently. Values are memoized per process. Generators whose
    // routing the flag does not decide (SDK Config, post-cutover versions) make no flag request.
    const generatorNamesKeptOnFiddle = new Set(
        sdkConfigV1 == null
            ? generatorGroup.generators
                  .filter((generator) => shouldKeepProtobufGeneratorOnFiddle(workspace, generator))
                  .map((generator) => generator.name)
            : []
    );
    const sdkGenApiEnabledByGenerator = await resolveFernSdkGenApiEnabledByGenerator({
        organization,
        generatorNames: generatorGroup.generators
            .filter(
                (generator) =>
                    !generatorNamesKeptOnFiddle.has(generator.name) &&
                    getFlagIndependentSdkGenApiRouting({
                        generatorName: generator.name,
                        version: generator.version,
                        usesSdkConfig: sdkConfigV1 != null
                    }) == null
            )
            .map((generator) => generator.name)
    });
    // Select every target route before starting any per-target work. A bad target therefore cannot
    // race a sibling into remote registration or generation.
    const routePreparation = prepareFernSdkGenApiRoutes({
        generators: generatorGroup.generators,
        isSdkGenApiEnabled: (generatorName) =>
            !generatorNamesKeptOnFiddle.has(generatorName) && sdkGenApiEnabledByGenerator.get(generatorName) === true,
        sdkConfigV1,
        requireEnvVars,
        isPreview: isSdkPreview,
        verify,
        skipIfNoDiff,
        whitelabel
    });
    for (const result of routePreparation) {
        if (result.fallbackReason != null) {
            // Fallback reasons are built from static diagnostics (no credential values), so they are
            // safe to surface. Warn so users who opted into sdk-gen-api see that this target is not
            // using it.
            context.logger.warn(
                `${result.generatorInvocation.name} ${result.generatorInvocation.version} will use legacy Fiddle generation instead of sdk-gen-api: ${result.fallbackReason}`
            );
        }
    }
    const sdkGenApiRoutes = routePreparation.map((result) => result.route);
    const resolvedGenerators = routePreparation.map((result) => result.generatorInvocation);
    const routeErrors = routePreparation.map((result) => result.error);
    if (automation == null) {
        throwFirstPreflightError(routeErrors, generatorGroup.generators);
    }
    if (!isSdkPreview) {
        validateFernSdkGenApiPublishTargets(
            routePreparation.flatMap(({ sdkConfigTargetIndex }) => {
                const target = sdkConfigTargetIndex == null ? undefined : sdkConfigV1?.targets[sdkConfigTargetIndex];
                return target == null ? [] : [target];
            })
        );
    }
    const sourceRequests = resolvedGenerators.flatMap((generatorInvocation, generatorIndex) =>
        routePreparation[generatorIndex]?.error == null
            ? [
                  {
                      generatorIndex,
                      sdkConfigTargetIndex: routePreparation[generatorIndex]?.sdkConfigTargetIndex,
                      generatorInvocation,
                      sdkGenApiRoute: sdkGenApiRoutes[generatorIndex]
                  }
              ]
            : []
    );
    let sourceResolution: FernSourceArchiveResolution = { sourceArchives: new Map(), errors: new Map() };
    if (sourceRequests.length > 0) {
        try {
            sourceResolution = (await getSpecsTarGzBuffer?.(sourceRequests)) ?? sourceResolution;
        } catch (error) {
            sourceResolution = {
                sourceArchives: new Map(),
                errors: new Map(sourceRequests.map((request) => [request.generatorIndex, error]))
            };
        }
    }
    const sourcePreflight = preflightFernSdkGenApiSources({
        generators: resolvedGenerators,
        routes: sdkGenApiRoutes,
        routeErrors,
        sourceResolution
    });
    const sourceArchives = sourcePreflight.sourceArchives;
    const preflightErrors = routePreparation.map(
        (result, index) => result.error ?? sourcePreflight.preflightErrors[index]
    );
    if (automation == null) {
        throwFirstPreflightError(preflightErrors, generatorGroup.generators);
    }
    const sdkGenApiCandidateIndexes = getFernSdkGenApiCandidateIndexes(sdkGenApiRoutes, preflightErrors);
    validateFernSdkGenApiTargetCount(sdkGenApiCandidateIndexes.size);
    const sdkGenApiBatch =
        sdkGenApiCandidateIndexes.size > 1 ? new FernSdkGenApiBatch(sdkGenApiCandidateIndexes.size) : undefined;
    const sdkGenApiPreparationBatch =
        sdkGenApiCandidateIndexes.size > 0
            ? new FernSdkGenApiPreparationBatch(
                  [...sdkGenApiCandidateIndexes].map((index) =>
                      (routePreparation[index]?.sdkConfigTargetIndex ?? index).toString()
                  )
              )
            : undefined;

    const results = await Promise.all(
        generatorGroup.generators.map((generatorInvocation, generatorIndex) =>
            context.runInteractiveTask(
                {
                    name: getGenerationTaskName(generatorInvocation, sdkGenApiRoutes[generatorIndex])
                },
                (interactiveTaskContext) =>
                    generateOne({
                        generatorInvocation,
                        resolvedGeneratorInvocation: resolvedGenerators[generatorIndex] ?? generatorInvocation,
                        interactiveTaskContext,
                        // Closed-over state + params passed through to the per-generator worker.
                        projectConfig,
                        organization,
                        workspace,
                        context,
                        generatorGroup,
                        version,
                        shouldLogS3Url,
                        token,
                        whitelabel,
                        replay,
                        absolutePathToPreview,
                        isPreview,
                        fiddlePreview,
                        pushPreviewBranch,
                        mode,
                        fernignorePath,
                        skipFernignore,
                        dynamicIrOnly,
                        validateWorkspace,
                        retryRateLimited,
                        requireEnvVars,
                        automationMode,
                        autoMerge:
                            autoMerge === true ||
                            generatorsYml.isGithubAutoMergeEnabled(generatorInvocation.raw?.github),
                        skipIfNoDiff,
                        changelogEntry,
                        verify,
                        noReplay,
                        disableTelemetry,
                        automation,
                        generatorsYmlAbsolutePath,
                        occurrenceTracker: effectiveOccurrenceTracker,
                        loginCommand,
                        specsTarGzArchive: sourceArchives[generatorIndex],
                        sdkGenApiPreflightError: preflightErrors[generatorIndex],
                        sdkGenApiRoute: sdkGenApiRoutes[generatorIndex],
                        sdkConfigV1,
                        sdkGenApiPreparationBatch: sdkGenApiCandidateIndexes.has(generatorIndex)
                            ? sdkGenApiPreparationBatch
                            : undefined,
                        sdkGenApiBatch: sdkGenApiCandidateIndexes.has(generatorIndex) ? sdkGenApiBatch : undefined,
                        sdkGenApiTargetIdSeed: (
                            routePreparation[generatorIndex]?.sdkConfigTargetIndex ?? generatorIndex
                        ).toString(),
                        generateFullProject,
                        libraryVisibility,
                        mapFernGroupToSdkConfig,
                        onSnippetsProduced: (invocation) => snippetsProducedBy.push(invocation)
                    })
            )
        )
    );

    if (automation == null && results.some((didSucceed) => !didSucceed)) {
        // Subtasks have already logged and reported their failures via their own
        // `failAndThrow`. Carry the already-logged message for structured callers while
        // unwinding without firing redundant logging, PostHog, or Sentry events.
        throw new TaskAbortSignal(context.getLastFailureMessage());
    }

    return {
        snippetsProducedBy
    };
}

function getGenerationTaskName(
    generatorInvocation: generatorsYml.GeneratorInvocation,
    sdkGenApiRoute: GenerationConfigRoute | undefined
): string {
    if (sdkGenApiRoute?.payloadKind !== "sdk-config-v1") {
        return generatorInvocation.name;
    }
    return SDK_CONFIG_TARGET_DISPLAY_NAMES[sdkGenApiRoute.language];
}

/**
 * The configuration kind the caller can supply for a generator. An explicit `--sdk-config`
 * document is SDK Config v1. A generator that synthesizes its SDK Config from generators.yml
 * (hosted MCP servers; see synthesizesSdkConfig) can supply whichever kind its version
 * expects, so it is never asked to run `fern sdk migrate`. Everything else is legacy Fern
 * configuration, which a version at or past its cutover refuses with the migration hint.
 */
function resolveSuppliedConfigKind({
    resolved,
    sdkConfigV1,
    language
}: {
    resolved: generatorsYml.GeneratorInvocation;
    sdkConfigV1: FernSdkConfigV1Payload | undefined;
    language: ReturnType<typeof getFernSdkGenApiLanguage>;
}): GenerationConfigKind {
    if (sdkConfigV1 != null) {
        return "sdk-config-v1";
    }
    if (language != null && synthesizesSdkConfig(resolved.name)) {
        if (resolved.version === FERN_GENERATOR_LATEST_VERSION) {
            return "sdk-config-v1";
        }
        return selectGeneratorConfigRoute({
            generatorId: resolved.name,
            language: resolved.language ?? language,
            requestedVersion: resolved.version
        }).configKind;
    }
    return "legacy-fern";
}

export function prepareFernSdkGenApiRoutes({
    generators,
    isSdkGenApiEnabled,
    sdkConfigV1,
    requireEnvVars,
    isPreview,
    verify,
    skipIfNoDiff,
    whitelabel
}: {
    generators: generatorsYml.GeneratorInvocation[];
    /** Whether the `use-sdk-gen-api` flag routes this generator, keyed by its configured name. */
    isSdkGenApiEnabled: (generatorName: string) => boolean;
    sdkConfigV1?: FernSdkConfigV1Payload;
    requireEnvVars: boolean;
    isPreview: boolean;
    verify?: boolean;
    skipIfNoDiff?: boolean;
    whitelabel?: FernFiddle.WhitelabelConfig;
}): Array<{
    generatorInvocation: generatorsYml.GeneratorInvocation;
    route: GenerationConfigRoute | undefined;
    error: unknown;
    fallbackReason?: string;
    sdkConfigTargetIndex?: number;
}> {
    return generators.map((generatorInvocation, generatorIndex) => {
        let resolved = generatorInvocation;
        const substitution = {
            onError: (error?: string) => {
                if (!isPreview && requireEnvVars) {
                    throw error;
                }
            }
        };
        const substitutionOptions = { substituteAsEmpty: isPreview };
        // sdk-gen-api gets the NuGet/RubyGems `api-key` as a secret name. Every route that falls back
        // to Fiddle gets it substituted, as it always has.
        const forFiddle = (invocation: generatorsYml.GeneratorInvocation) =>
            substituteWorkflowApiKey(invocation, substitution, substitutionOptions);
        const sdkConfigTargetIndex = getSdkConfigTargetIndex(generatorInvocation, generatorIndex);
        try {
            resolved = replaceEnvVariablesPreservingWorkflowApiKey(
                generatorInvocation,
                substitution,
                substitutionOptions
            );
            // Previews download files instead of publishing, so only real publishes are rejected.
            if (!isPreview && sdkConfigV1 == null && isDirectRubyGemsOutputMode(resolved.outputMode)) {
                throw new CliError({
                    message: `${resolved.name}: ${generatorsYml.DIRECT_RUBYGEMS_PUBLISHING_UNSUPPORTED_MESSAGE}`,
                    code: CliError.Code.ConfigError
                });
            }
            const configuredLanguage = getFernSdkGenApiLanguage(resolved.name);
            const configuredTarget =
                configuredLanguage == null ? undefined : sdkConfigV1?.targets[sdkConfigTargetIndex];
            if (sdkConfigV1 != null && configuredLanguage == null) {
                throw new Error(
                    `SDK Config v1 generation only supports Fern SDK generators routed through sdk-gen-api; the selected group contains ${resolved.name}`
                );
            }
            if (sdkConfigV1 != null && configuredTarget == null) {
                throw new Error(`SDK Config v1 does not contain a target for ${configuredLanguage}`);
            }
            if (configuredTarget != null && configuredTarget.language !== configuredLanguage) {
                throw new Error(
                    `SDK Config v1 target ${sdkConfigTargetIndex} language ${configuredTarget.language} does not match ${configuredLanguage}`
                );
            }
            if (!isPreview && configuredTarget != null) {
                validateFernSdkGenApiPublishTargets([configuredTarget]);
            }
            if (sdkConfigV1 == null && isSdkConfigUnpinnedGeneratorVersion(resolved.version)) {
                throw new Error(
                    "The internal unpinned SDK Config generator marker cannot be used without SDK Config v1"
                );
            }
            if (configuredTarget?.generatorVersion != null) {
                resolved = { ...resolved, version: configuredTarget.generatorVersion };
            }
            // SDK Config runs and Postman-built (post-cutover) versions have no Fiddle route, so they use
            // sdk-gen-api whatever `use-sdk-gen-api` says; the flag only governs Fern-built versions. A
            // post-cutover version without SDK Config therefore always gets the `fern sdk migrate` error
            // from route selection below.
            const flagIndependentRouting = getFlagIndependentSdkGenApiRouting({
                generatorName: resolved.name,
                version: resolved.version,
                usesSdkConfig: sdkConfigV1 != null
            });
            if (!(flagIndependentRouting ?? isSdkGenApiEnabled(generatorInvocation.name))) {
                if (sdkConfigV1 != null) {
                    throw new Error("SDK Config v1 generation requires the sdk-gen-api generation backend");
                }
                if (flagIndependentRouting === false) {
                    throw new CliError({
                        message: `${resolved.name} ${resolved.version} requires sdk-gen-api generation, which ${USE_SDK_GEN_API_ENV_VAR}=false turns off. Unset ${USE_SDK_GEN_API_ENV_VAR} to generate it.`,
                        code: CliError.Code.ConfigError
                    });
                }
                // Generators without a Fiddle fallback must not fall through to legacy
                // generation, where they would fail opaquely.
                if (isSdkGenApiOnly(resolved.name)) {
                    throw new CliError({
                        message:
                            getFernSdkGenApiEnvOverride() === false
                                ? `${resolved.name} requires sdk-gen-api generation, which ${USE_SDK_GEN_API_ENV_VAR}=false turns off. Unset ${USE_SDK_GEN_API_ENV_VAR} to generate it.`
                                : `${resolved.name} requires sdk-gen-api generation, which is not enabled for this generator in this organization (or the feature flag service could not be reached). Retry, or contact Fern support to enable it.`,
                        code: CliError.Code.ConfigError
                    });
                }
                return { generatorInvocation: forFiddle(resolved), route: undefined, error: undefined };
            }
            let route: GenerationConfigRoute | undefined;
            if (configuredTarget != null && configuredTarget.generatorVersion == null) {
                if (!isSdkConfigUnpinnedGeneratorVersion(resolved.version)) {
                    throw new Error(
                        "An SDK Config target without generatorVersion must use the internal unpinned generator marker"
                    );
                }
                const language = resolved.language ?? configuredLanguage;
                if (language == null) {
                    throw new Error(`SDK Config v1 generation does not recognize generator ${resolved.name}`);
                }
                route = selectUnpinnedSdkConfigRoute({ generatorId: resolved.name, language });
            } else if (
                sdkConfigV1 == null &&
                resolved.version === FERN_GENERATOR_LATEST_VERSION &&
                synthesizesSdkConfig(resolved.name)
            ) {
                const language = resolved.language ?? configuredLanguage;
                if (language == null) {
                    throw new Error(`SDK Config synthesis does not recognize generator ${resolved.name}`);
                }
                route = selectUnpinnedGeneratorConfigRoute({
                    generatorId: resolved.name,
                    language,
                    configKind: "sdk-config-v1",
                    versionSource: "fern-latest"
                });
            } else {
                route = selectFernSdkGenApiRoute(
                    resolved,
                    resolveSuppliedConfigKind({ resolved, sdkConfigV1, language: configuredLanguage })
                );
            }
            if (route != null && whitelabel != null) {
                if (route.configKind === "legacy-fern") {
                    return {
                        generatorInvocation: forFiddle(resolved),
                        route: undefined,
                        error: undefined,
                        fallbackReason: WHITELABEL_SDK_GEN_API_UNSUPPORTED_REASON
                    };
                }
                throw new CliError({
                    message: `Cannot submit SDK generation to sdk-gen-api: ${WHITELABEL_SDK_GEN_API_UNSUPPORTED_REASON}`,
                    code: CliError.Code.ConfigError
                });
            }
            if (route != null && sdkConfigV1 == null) {
                try {
                    validateFernSdkGenApiDirectPublishCredentials(resolved);
                } catch (error) {
                    if (route.configKind === "legacy-fern") {
                        return {
                            generatorInvocation: forFiddle(resolved),
                            route: undefined,
                            error: undefined,
                            fallbackReason: extractErrorMessage(error)
                        };
                    }
                    throw error;
                }
            }
            const unsupportedOutput = getFernSdkGenApiUnsupportedOutput({
                generatorInvocation: resolved,
                requestedOutput: configuredTarget?.requestedOutput,
                verify,
                skipIfNoDiff
            });
            if (route != null && unsupportedOutput != null) {
                if (route.configKind === "legacy-fern") {
                    return {
                        generatorInvocation: forFiddle(resolved),
                        route: undefined,
                        error: undefined,
                        fallbackReason: unsupportedOutput
                    };
                }
                throw new Error(
                    `Cannot route ${resolved.name} ${route.requestedVersion ?? "(unpinned)"} through sdk-gen-api: ${unsupportedOutput}. This generator version requires SDK Config v1, so Fern cannot fall back to legacy Fiddle generation.`
                );
            }
            return {
                generatorInvocation: resolved,
                route,
                error: undefined,
                ...(sdkConfigV1 == null ? {} : { sdkConfigTargetIndex })
            };
        } catch (error) {
            const routeError =
                error instanceof GeneratorConfigCompatibilityError
                    ? new CliError({
                          message: formatGeneratorConfigCompatibilityError(error),
                          code: CliError.Code.ConfigError,
                          instructionsTopic: getGeneratorConfigCompatibilityInstructionsTopic(error)
                      })
                    : error;
            return {
                generatorInvocation: resolved,
                route: undefined,
                error: routeError,
                ...(sdkConfigV1 == null ? {} : { sdkConfigTargetIndex })
            };
        }
    });
}

/**
 * generators.yml `output.location: rubygems` without a `github` block converts to a direct RubyGems publish
 * (see `convertGeneratorsConfiguration`). Neither Fiddle (the Ruby generator's direct publish is not
 * implemented) nor sdk-gen-api can publish it, so it is rejected before any remote work starts.
 *
 * Keep in sync with `generatorsYml.isDirectRubyGemsPublishing` (configuration/src/generators-yml/
 * directRubyGemsPublishing.ts), which backs the `fern check` rule. That helper reads the raw schema; this check
 * reads the converted output mode on purpose, because `--lfs-override` rewrites the output mode to `downloadFiles`
 * without touching the raw schema, and that run must not be rejected. The configuration-loader test
 * "direct RubyGems detection agrees with the converted output mode" pins the two together.
 */
function isDirectRubyGemsOutputMode(outputMode: FernFiddle.OutputMode): boolean {
    return outputMode.type === "publishV2" && outputMode.publishV2.type === "rubyGemsOverride";
}

function getSdkConfigTargetIndex(generatorInvocation: generatorsYml.GeneratorInvocation, fallback: number): number {
    return generatorInvocation.sdkConfigTargetIndex ?? fallback;
}

function getFernSdkGenApiUnsupportedOutput({
    generatorInvocation,
    requestedOutput,
    verify,
    skipIfNoDiff
}: {
    generatorInvocation: generatorsYml.GeneratorInvocation;
    requestedOutput?: FernSdkGenApiRequestedOutput;
    verify?: boolean;
    skipIfNoDiff?: boolean;
}): string | undefined {
    const resolvedRequestedOutput = requestedOutput ?? mapFernSdkGenApiOutput(generatorInvocation).requestedOutput;
    const unsupported: string[] = [];
    if (verify === true && resolvedRequestedOutput.type !== "github") {
        unsupported.push("verify=true is not implemented by sdk-gen-api for non-GitHub output");
    }
    if (skipIfNoDiff === true && resolvedRequestedOutput.type !== "github") {
        unsupported.push("skipIfNoDiff=true is not implemented by sdk-gen-api for non-GitHub output");
    }
    return unsupported.length > 0 ? unsupported.join("; ") : undefined;
}

export function preflightFernSdkGenApiSources({
    generators,
    routes,
    routeErrors,
    sourceResolution
}: {
    generators: generatorsYml.GeneratorInvocation[];
    routes: Array<GenerationConfigRoute | undefined>;
    routeErrors?: unknown[];
    sourceResolution: FernSourceArchiveResolution;
}): {
    sourceArchives: Array<FernSdkGenApiSourceArchive | undefined>;
    preflightErrors: unknown[];
} {
    return {
        sourceArchives: generators.map((_, index) => sourceResolution.sourceArchives.get(index)),
        preflightErrors: generators.map((_, index) => {
            if (routeErrors?.[index] != null) {
                return undefined;
            }
            const route = routes[index];
            if (route == null) {
                return undefined;
            }
            const sourceError = sourceResolution.errors.get(index);
            if (sourceError != null) {
                return sourceError;
            }
            const sourceArchive = sourceResolution.sourceArchives.get(index);
            if (sourceArchive == null) {
                return new Error(`Resolved source archive is unavailable for ${route.generatorId}`);
            }
            try {
                validateFernSdkGenApiSourceCompatibility(route, sourceArchive);
                return undefined;
            } catch (error) {
                return error;
            }
        })
    };
}

export function getFernSdkGenApiCandidateIndexes(
    routes: Array<GenerationConfigRoute | undefined>,
    preflightErrors: unknown[]
): Set<number> {
    return new Set(routes.flatMap((route, index) => (route != null && preflightErrors[index] == null ? [index] : [])));
}

/**
 * Generates one SDK for a single generator invocation, recording the outcome to the recorder
 * when automation fan-out is active. Failures inside the try block are caught so sibling
 * generators can keep running; without automation, failures propagate as before.
 */
async function generateOne({
    generatorInvocation,
    resolvedGeneratorInvocation,
    interactiveTaskContext,
    projectConfig,
    organization,
    workspace,
    context,
    generatorGroup,
    version,
    shouldLogS3Url,
    token,
    whitelabel,
    replay,
    absolutePathToPreview,
    isPreview,
    fiddlePreview,
    pushPreviewBranch,
    mode,
    fernignorePath,
    skipFernignore,
    dynamicIrOnly,
    validateWorkspace,
    retryRateLimited,
    requireEnvVars,
    automationMode,
    autoMerge,
    skipIfNoDiff,
    changelogEntry,
    verify,
    noReplay,
    disableTelemetry,
    automation,
    generatorsYmlAbsolutePath,
    occurrenceTracker,
    loginCommand,
    specsTarGzArchive,
    sdkGenApiPreflightError,
    sdkGenApiRoute,
    sdkConfigV1,
    sdkGenApiPreparationBatch,
    sdkGenApiBatch,
    sdkGenApiTargetIdSeed,
    generateFullProject,
    libraryVisibility,
    mapFernGroupToSdkConfig,
    onSnippetsProduced
}: {
    generatorInvocation: generatorsYml.GeneratorInvocation;
    resolvedGeneratorInvocation: generatorsYml.GeneratorInvocation;
    interactiveTaskContext: Parameters<Parameters<TaskContext["runInteractiveTask"]>[1]>[0];
    projectConfig: fernConfigJson.ProjectConfig;
    organization: string;
    workspace: AbstractAPIWorkspace<unknown>;
    context: TaskContext;
    generatorGroup: generatorsYml.GeneratorGroup;
    version: string | undefined;
    shouldLogS3Url: boolean;
    token: FernToken;
    whitelabel: FernFiddle.WhitelabelConfig | undefined;
    replay: generatorsYml.ReplayConfigSchema | undefined;
    absolutePathToPreview: AbsoluteFilePath | undefined;
    isPreview: boolean | undefined;
    fiddlePreview: boolean | undefined;
    pushPreviewBranch: boolean | undefined;
    mode: "pull-request" | undefined;
    fernignorePath: string | undefined;
    skipFernignore: boolean | undefined;
    dynamicIrOnly: boolean;
    validateWorkspace: boolean | undefined;
    retryRateLimited: boolean;
    requireEnvVars: boolean;
    automationMode: boolean | undefined;
    autoMerge: boolean | undefined;
    skipIfNoDiff: boolean | undefined;
    changelogEntry: string | undefined;
    verify: boolean | undefined;
    noReplay: boolean | undefined;
    disableTelemetry: boolean | undefined;
    automation: AutomationRunOptions | undefined;
    generatorsYmlAbsolutePath: AbsoluteFilePath | undefined;
    occurrenceTracker: GeneratorOccurrenceTracker;
    loginCommand: string | undefined;
    specsTarGzArchive: FernSdkGenApiSourceArchive | undefined;
    sdkGenApiPreflightError: unknown;
    sdkGenApiRoute: GenerationConfigRoute | undefined;
    sdkConfigV1: FernSdkConfigV1Payload | undefined;
    sdkGenApiPreparationBatch: FernSdkGenApiPreparationBatch | undefined;
    sdkGenApiBatch: FernSdkGenApiBatch | undefined;
    sdkGenApiTargetIdSeed: string;
    generateFullProject: boolean | undefined;
    libraryVisibility: VisibilityFilter | undefined;
    mapFernGroupToSdkConfig: MapFernGroupToSdkConfig | undefined;
    /** Invoked post-success when the generator produced snippets. */
    onSnippetsProduced: (invocation: generatorsYml.GeneratorInvocation) => void;
}): Promise<void> {
    const startedAt = Date.now();
    try {
        if (sdkGenApiPreflightError != null) {
            throw sdkGenApiPreflightError;
        }
        const settings = {
            ...getBaseOpenAPIWorkspaceSettingsFromGeneratorInvocation(resolvedGeneratorInvocation),
            libraryVisibility
        };

        const fernWorkspace = await workspace.toFernWorkspace(
            { context },
            settings,
            resolvedGeneratorInvocation.apiOverride?.specs
        );

        if (validateWorkspace) {
            await validateAPIWorkspaceAndLogIssues({
                workspace: fernWorkspace,
                context,
                logWarnings: false,
                ossWorkspace: workspace instanceof OSSWorkspace ? workspace : undefined
            });
        }

        // When --skip-fernignore is set, skip auto-discovery and use no fernignore path.
        // The skipFernignore flag is passed downstream to upload an empty .fernignore.
        // Otherwise, auto-discover .fernignore from the generator's local output directory
        // if not explicitly provided via --fernignore.
        const effectiveFernignorePath = skipFernignore
            ? undefined
            : (fernignorePath ??
              (await resolveAutoDiscoveredFernignorePath({
                  generatorInvocation: resolvedGeneratorInvocation,
                  context: interactiveTaskContext
              })));

        const remoteTaskHandlerResponse = await runRemoteGenerationForGenerator({
            projectConfig,
            organization,
            workspace: fernWorkspace,
            interactiveTaskContext,
            generatorInvocation: {
                ...resolvedGeneratorInvocation,
                outputMode: resolvedGeneratorInvocation.outputMode._visit<FernFiddle.OutputMode>({
                    downloadFiles: () => resolvedGeneratorInvocation.outputMode,
                    github: (val) => {
                        return FernFiddle.OutputMode.github({
                            ...val,
                            makePr: mode === "pull-request"
                        });
                    },
                    githubV2: (val) => {
                        if (mode === "pull-request") {
                            return FernFiddle.OutputMode.githubV2(FernFiddle.GithubOutputModeV2.pullRequest(val));
                        }
                        return resolvedGeneratorInvocation.outputMode;
                    },
                    publish: () => resolvedGeneratorInvocation.outputMode,
                    publishV2: () => resolvedGeneratorInvocation.outputMode,
                    _other: () => resolvedGeneratorInvocation.outputMode
                })
            },
            version,
            audiences:
                sdkConfigV1 == null
                    ? generatorGroup.audiences
                    : sdkConfigV1.audiences == null
                      ? { type: "all" }
                      : { type: "select", audiences: sdkConfigV1.audiences },
            shouldLogS3Url,
            token,
            whitelabel,
            replay,
            readme: resolvedGeneratorInvocation.readme,
            irVersionOverride: resolvedGeneratorInvocation.irVersionOverride,
            absolutePathToPreview,
            isPreview,
            fiddlePreview,
            pushPreviewBranch,
            fernignorePath: effectiveFernignorePath,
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
            specsTarGzBuffer: specsTarGzArchive?.buffer,
            sdkGenApiSourceArchive: specsTarGzArchive,
            sdkGenApiRoute,
            sdkConfigV1,
            sdkGenApiPreparationBatch,
            sdkGenApiBatch,
            sdkGenApiTargetIdSeed,
            generateFullProject,
            mapFernGroupToSdkConfig
        });

        if (remoteTaskHandlerResponse?.createdSnippets) {
            onSnippetsProduced(generatorInvocation);

            if (
                generatorInvocation.absolutePathToLocalSnippets != null &&
                remoteTaskHandlerResponse.snippetsS3PreSignedReadUrl != null
            ) {
                await downloadSnippetsForTask({
                    snippetsS3PreSignedReadUrl: remoteTaskHandlerResponse.snippetsS3PreSignedReadUrl,
                    absolutePathToLocalSnippetJSON: generatorInvocation.absolutePathToLocalSnippets,
                    context: interactiveTaskContext
                });
            }
        }

        if (automation != null) {
            const lineNumber =
                generatorsYmlAbsolutePath != null
                    ? await findGeneratorLineNumber(
                          generatorsYmlAbsolutePath,
                          generatorInvocation.name,
                          occurrenceTracker.lookup(generatorInvocation)
                      )
                    : undefined;
            automation.recorder.recordSuccess({
                apiName: workspace.workspaceName,
                groupName: generatorGroup.groupName,
                generatorName: generatorInvocation.name,
                version: remoteTaskHandlerResponse?.actualVersion ?? null,
                durationMs: Date.now() - startedAt,
                pullRequestUrl: remoteTaskHandlerResponse?.pullRequestUrl,
                noChangesDetected: remoteTaskHandlerResponse?.noChangesDetected,
                publishTarget: remoteTaskHandlerResponse?.publishTarget,
                outputRepoUrl: getOutputRepoUrl(generatorInvocation),
                generatorsYmlAbsolutePath,
                generatorsYmlLineNumber: lineNumber
            });
        }

        await emitGenerationAnnotations({
            pullRequestUrl: remoteTaskHandlerResponse?.pullRequestUrl,
            publishTarget: remoteTaskHandlerResponse?.publishTarget,
            noChangesDetected: remoteTaskHandlerResponse?.noChangesDetected,
            version: remoteTaskHandlerResponse?.actualVersion,
            generatorName: generatorInvocation.name,
            groupName: generatorGroup.groupName,
            apiName: workspace.workspaceName,
            isAutomation: automation != null
        });
    } catch (error) {
        sdkGenApiPreparationBatch?.fail(sdkGenApiTargetIdSeed, error, automation != null);
        if (automation != null) {
            sdkGenApiBatch?.remove(sdkGenApiTargetIdSeed, error);
        } else {
            sdkGenApiBatch?.cancel(error);
        }
        if (automation == null) {
            throw error;
        }
        // A TaskAbortSignal means the task already logged its real error and marked
        // itself failed via `failAndThrow`. Pull the original message off the context
        // for the summary, then re-throw so it propagates up to `runInteractiveTask`,
        // which silently swallows it (see TaskContextImpl.failWithoutThrowing).
        // Re-logging here would produce `[object Object]` since `TaskAbortSignal`
        // isn't an `Error` and has no serializable message.
        if (error instanceof TaskAbortSignal) {
            const lineNumber =
                generatorsYmlAbsolutePath != null
                    ? await findGeneratorLineNumber(
                          generatorsYmlAbsolutePath,
                          generatorInvocation.name,
                          occurrenceTracker.lookup(generatorInvocation)
                      )
                    : undefined;
            automation.recorder.recordFailure({
                apiName: workspace.workspaceName,
                groupName: generatorGroup.groupName,
                generatorName: generatorInvocation.name,
                errorMessage: interactiveTaskContext.getLastFailureMessage() ?? "Generator failed",
                durationMs: Date.now() - startedAt,
                outputRepoUrl: getOutputRepoUrl(generatorInvocation),
                generatorsYmlAbsolutePath,
                generatorsYmlLineNumber: lineNumber
            });
            throw error;
        }
        const message = extractErrorMessage(error);
        const lineNumber =
            generatorsYmlAbsolutePath != null
                ? await findGeneratorLineNumber(
                      generatorsYmlAbsolutePath,
                      generatorInvocation.name,
                      occurrenceTracker.lookup(generatorInvocation)
                  )
                : undefined;
        automation.recorder.recordFailure({
            apiName: workspace.workspaceName,
            groupName: generatorGroup.groupName,
            generatorName: generatorInvocation.name,
            errorMessage: message,
            durationMs: Date.now() - startedAt,
            outputRepoUrl: getOutputRepoUrl(generatorInvocation),
            generatorsYmlAbsolutePath,
            generatorsYmlLineNumber: lineNumber
        });
        // Mark the task as failed but don't propagate — siblings continue running.
        // Pass the error object so resolveErrorCode can extract CliError codes,
        // errno codes, etc. instead of defaulting to InternalError.
        interactiveTaskContext.failWithoutThrowing(message, error, {
            code: resolveErrorCode(error)
        });
    }
}

function throwFirstPreflightError(errors: unknown[], generators: generatorsYml.GeneratorInvocation[]): void {
    const failedIndex = errors.findIndex((error) => error != null);
    if (failedIndex < 0) {
        return;
    }
    const error = errors[failedIndex];
    if (error instanceof CliError) {
        throw error;
    }
    throw new Error(
        `Cannot prepare sdk-gen-api target ${generators[failedIndex]?.name ?? failedIndex.toString()}: ${extractErrorMessage(error)}`,
        { cause: error }
    );
}

interface GenerationAnnotationContext {
    pullRequestUrl: string | undefined;
    publishTarget: PublishTarget | undefined;
    noChangesDetected: boolean | undefined;
    version: string | undefined;
    generatorName: string;
    groupName: string;
    apiName: string | undefined;
    isAutomation: boolean;
}

/**
 * Emits GitHub Actions `::notice::` annotations for notable generation events and (for
 * non-automation runs) appends corresponding lines to `$GITHUB_STEP_SUMMARY`. This makes
 * generation outcomes visible in the GitHub Actions run page — previously these details
 * were only visible in debug-level log output.
 *
 * Events annotated:
 * - PR created (with URL)
 * - Package published to a registry (npm, PyPI, Maven, etc.)
 * - No changes detected (SDK repo already up to date)
 * - Version tagged
 *
 * For automation runs (`fern automations generate`), only annotations are emitted; the step
 * summary table already includes these details via {@link reportGenerateResults}.
 *
 * Exported for testing.
 */
export async function emitGenerationAnnotations(ctx: GenerationAnnotationContext): Promise<void> {
    if (!shouldEmitGithubAnnotations()) {
        return;
    }

    const notices: Array<{ event: string; body: string; summaryLine: string }> = [];

    if (ctx.pullRequestUrl != null) {
        notices.push({
            event: "PR created",
            body: ctx.pullRequestUrl,
            summaryLine: `🔀 **${ctx.generatorName}** → [PR](${ctx.pullRequestUrl})`
        });
    }

    if (ctx.publishTarget != null) {
        const destination = ctx.publishTarget.url ?? ctx.publishTarget.identifier;
        notices.push({
            event: `Published to ${ctx.publishTarget.label}`,
            body: destination != null ? `${ctx.publishTarget.version} → ${destination}` : ctx.publishTarget.version,
            summaryLine:
                ctx.publishTarget.url != null
                    ? `📦 **${ctx.generatorName}** → [${ctx.publishTarget.label} ${ctx.publishTarget.version}](${ctx.publishTarget.url})`
                    : `📦 **${ctx.generatorName}** → ${ctx.publishTarget.label} ${ctx.publishTarget.version}${ctx.publishTarget.identifier != null ? ` (${ctx.publishTarget.identifier})` : ""}`
        });
    }

    if (ctx.noChangesDetected) {
        notices.push({
            event: "No changes detected",
            body: "SDK repo is already up to date",
            summaryLine: `✅ **${ctx.generatorName}** → No changes detected`
        });
    }

    if (ctx.version != null && ctx.publishTarget == null && ctx.pullRequestUrl == null) {
        notices.push({
            event: `Version ${ctx.version}`,
            body: `Generated version ${ctx.version}`,
            summaryLine: `🏷️ **${ctx.generatorName}** → Version ${ctx.version}`
        });
    }

    if (notices.length === 0) {
        return;
    }

    const qualifiers: string[] = [`group=${ctx.groupName}`];
    if (ctx.apiName != null && ctx.apiName.length > 0) {
        qualifiers.push(`api=${ctx.apiName}`);
    }
    const prefix = `${ctx.generatorName} (${qualifiers.join(", ")})`;

    for (const notice of notices) {
        const title = `${prefix} → ${notice.event}`;
        const annotation = renderGithubAnnotation("notice", notice.body, { title });
        if (annotation != null) {
            process.stdout.write(annotation);
        }
    }

    if (!ctx.isAutomation) {
        const stepSummaryPath = process.env.GITHUB_STEP_SUMMARY;
        if (stepSummaryPath != null && stepSummaryPath.length > 0) {
            const lines = notices.map((n) => `${n.summaryLine}\n`).join("");
            try {
                await appendFile(stepSummaryPath, lines, "utf8");
            } catch (error: unknown) {
                // Best-effort — don't fail generation for a step summary write error.
                process.stderr.write(`[warn] Failed to append to GITHUB_STEP_SUMMARY: ${error}\n`);
            }
        }
    }
}
