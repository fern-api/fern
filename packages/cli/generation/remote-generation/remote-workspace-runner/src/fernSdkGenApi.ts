// cspell:ignore kotlin
import { stripCliConfigKeys } from "@fern-api/api-workspace-commons";
import { FernToken } from "@fern-api/auth";
import { generatorsYml } from "@fern-api/configuration";
import { assertNever, delay } from "@fern-api/core-utils";
import { AbsoluteFilePath, join, RelativeFilePath } from "@fern-api/fs-utils";
import { isAutoVersion } from "@fern-api/generator-cli/autoversion";
import { type FeatureFlagContext, getFeatureFlagClient } from "@fern-api/posthog-manager";
import { CliError, InstructionsTopic, InteractiveTaskContext } from "@fern-api/task-context";
import { FernFiddle } from "@fern-fern/fiddle-sdk";
import axios, { AxiosError } from "axios";
import { createHash, randomUUID } from "crypto";
import FormData from "form-data";
import { createGunzip } from "zlib";
import {
    type FernSdkGenApiPublishCredentialSource,
    MAX_PUBLISH_CREDENTIALS_BYTES,
    parseSecretNameExpression,
    resolveFernSdkGenApiPublishCredentialSource,
    validateFernSdkGenApiPublishUrl,
    validateFernSdkGenApiPublishTargets as validatePublishTargets
} from "./directPublishCredentials.js";
import { getGuestSdkBuildUrl } from "./guestSdkBuildLink.js";
import { getSdkGenApiPreviewOutputDirectoryName } from "./previewOutputDirectory.js";
import { type PublishTarget } from "./publishTarget.js";
import { downloadArchiveForTask, downloadFilesForTask } from "./RemoteTaskHandler.js";
import {
    normalizeSensitiveValues,
    redactPublicationIdentifier,
    redactSensitiveValues
} from "./redactSensitiveValues.js";
import { parseExactSemver } from "./sdk-gen-client/exactSemver.js";
import {
    type GenerationConfigKind,
    type GenerationConfigRoute,
    type GenerationPayloadKind,
    GeneratorConfigCompatibilityError,
    type GeneratorLanguage,
    getGeneratorLanguage,
    selectGeneratorConfigRoute,
    selectUnpinnedGeneratorConfigRoute,
    validateGeneratorConfigCompatibility
} from "./sdk-gen-client/index.js";
import { FERN_GENERATOR_LATEST_VERSION, isGeneratorVersionForUnpinnedRoute } from "./sdkConfigGeneratorVersion.js";
import type { FernSdkGenApiProvenance } from "./sdkGenApiProvenance";

const POLL_INTERVAL_MS = 2_000;
const POLL_TIMEOUT_MS = 18 * 60 * 1_000;
const REQUEST_TIMEOUT_MS = 180_000;
const POLL_REQUEST_TIMEOUT_MS = 60_000;
const RATE_LIMIT_MAX_ATTEMPTS = 20;
const RATE_LIMIT_MAX_TOTAL_WAIT_MS = 10 * 60 * 1_000;
const RATE_LIMIT_BASE_DELAY_MS = 2_000;
const RATE_LIMIT_MAX_BACKOFF_MS = 60_000;
const RATE_LIMIT_JITTER_MS = 1_000;
const MAX_PAYLOADS = 64;
const MAX_SOURCE_COMPRESSED_BYTES = 25 * 1024 * 1024;
const MAX_SOURCE_DECOMPRESSED_BYTES = 25 * 1024 * 1024;
const MAX_RUNTIME_BUNDLE_COMPRESSED_BYTES = 64 * 1024 * 1024;
const MAX_PAYLOAD_BYTES = 25 * 1024 * 1024;
const MAX_TOTAL_RUNTIME_BUNDLE_COMPRESSED_BYTES = 128 * 1024 * 1024;
const MAX_TOTAL_PAYLOAD_BYTES = 2 * 1024 * 1024 * 1024;
// Node generators read the IR as one string, and V8 caps strings at about 512 MiB.
const MAX_RUNTIME_BUNDLE_DECOMPRESSED_BYTES = 512 * 1024 * 1024;
const MAX_TOTAL_UPLOAD_FILE_BYTES = 160 * 1024 * 1024;
const MAX_REQUEST_FIELD_BYTES = 1024 * 1024;
const MAX_MULTIPART_BODY_BYTES = 170 * 1024 * 1024;
const GUNZIP_COUNT_CHUNK_BYTES = 256 * 1024;
const MAX_DEBUG_LOG_BYTES = 20 * 1024;
const UNPINNED_FERN_GENERATOR_VERSION_KEY = "unpinned";
const LOOPBACK_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);
const TARGET_ID_SEED_COLLATOR = new Intl.Collator("en", { numeric: true });

export type FernSdkGenApiLanguage = GeneratorLanguage;

export type FernSdkGenApiPublishRegistry =
    | "npm"
    | "pypi"
    | "maven"
    | "nuget"
    | "rubygems"
    | "crates"
    | "go"
    | "composer"
    | "postman";

export interface FernSdkGenApiPublishConfig {
    registry: FernSdkGenApiPublishRegistry;
    url?: string;
    /** Name of the repository secret the generated release workflow reads the API key from. */
    apiKeyEnvironmentVariable?: string;
    /** Names of the repository secrets the generated Maven release workflow reads its credentials from. */
    usernameEnvironmentVariable?: string;
    passwordEnvironmentVariable?: string;
    signatureEnvironmentVariables?: {
        keyIdEnvironmentVariable?: string;
        passwordEnvironmentVariable?: string;
        secretKeyEnvironmentVariable?: string;
    };
    /** Name of the repository secret the generated crates.io release workflow reads its token from. */
    tokenEnvironmentVariable?: string;
    /** Authenticate the generated release workflow with an OIDC token instead of an API key secret. */
    trustedPublishing?: boolean;
}

export interface FernSdkGenApiPackageConfig {
    packageName?: string;
    moduleName?: string;
    modulePath?: string;
    namespace?: string;
    groupId?: string;
    artifactId?: string;
}

export interface FernSdkGenApiReplayConfig {
    enabled: boolean;
}

export interface FernSdkGenApiGithubOptions {
    replay?: FernSdkGenApiReplayConfig;
    verify?: boolean;
    skipIfNoDiff?: boolean;
    /** Applied only to GitHub pull-request output. */
    autoMerge?: boolean;
}

export type FernSdkGenApiRequestedOutput =
    | { type: "download" }
    | ({
          type: "github";
          repository: string;
          host?: string;
          branch?: string;
          mode?: "release" | "pull-request" | "push";
          reviewers?: { teams?: string[]; users?: string[] };
          license?: FernFiddle.GithubLicense;
          publish?: FernSdkGenApiPublishConfig;
          /**
           * `false` keeps generated `.github/workflows/*` files out of the commit and leaves existing
           * ones untouched. Omitted means the default, committing them.
           */
          workflows?: boolean;
      } & FernSdkGenApiGithubOptions)
    | { type: "publish"; publish: FernSdkGenApiPublishConfig };

export type FernSdkGenApiGithubRequestedOutput = Extract<FernSdkGenApiRequestedOutput, { type: "github" }>;

export function resolveSdkConfigRequestedOutput(
    requestedOutput: FernSdkGenApiRequestedOutput | undefined,
    isPreview: boolean
): FernSdkGenApiRequestedOutput | undefined {
    return isPreview ? { type: "download" } : requestedOutput;
}

interface FernBuildStatus {
    buildId: string;
    status: "queued" | "running" | "succeeded" | "failed" | "partial_failure";
    targets: Array<{
        targetId: string;
        status: "queued" | "running" | "publishing" | "succeeded" | "failed";
        logs: Array<{ level: string; message: string }>;
        result?: { artifactUrl?: string; actualVersion?: string };
        error?: { code?: string; message: string };
        publication?:
            | {
                  status: "success";
                  publishTarget: {
                      type: "github" | "npm" | "maven" | "pypi" | "crates" | "unsupported";
                      identifier: string;
                  };
                  output: {
                      packageName?: string;
                      pullRequestUrl?: string;
                      branchUrl?: string;
                      commitSha?: string;
                      noChangesDetected?: boolean;
                      actualVersion?: string;
                  };
              }
            | {
                  status: "failure";
                  publishTarget: {
                      type: "github" | "npm" | "maven" | "pypi" | "crates" | "unsupported";
                      identifier: string;
                  };
                  error: FernPublicationError;
              };
    }>;
}

interface FernPublicationError {
    code: string;
    message: string;
    /**
     * Optional machine-readable failure category (e.g. `package_name_mismatch`). Older sdk-gen-api
     * servers omit it; values that don't match {@link PUBLICATION_ERROR_REASON_PATTERN} are dropped.
     */
    reason?: string;
    /** Optional human-readable explanation (<= 512 chars). Older sdk-gen-api servers omit it. */
    detail?: string;
}

const PUBLICATION_ERROR_REASON_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;

class FernSdkGenApiSubmissionError extends Error {
    public readonly status: number | undefined;
    public readonly code: string | undefined;

    public constructor(message: string, status: number | undefined, code: string | undefined) {
        super(message);
        this.name = "FernSdkGenApiSubmissionError";
        this.status = status;
        this.code = code;
    }
}

interface FernSdkGenApiPayloadSize {
    label: string;
    uploadBytes: number;
    /** Set for gzip runtime bundles only; other payloads upload their decoded bytes. */
    decodedBytes: number | undefined;
}

interface FernSdkGenApiUploadSizes {
    multipartBodyBytes: number;
    sourceArchiveBytes: number;
    payloads: FernSdkGenApiPayloadSize[];
}

export interface FernSdkGenApiRequest {
    protocolVersion: 2;
    apiName: string;
    cliVersion?: string;
    /** Where this run happened; describes the build, so it is kept out of the idempotency key. */
    provenance?: FernSdkGenApiProvenance;
    idempotencyKey: string;
    credentialSetId?: string;
    apiInputs: Array<{ id: string; specIndexes: "all" | number[] }>;
    targets: Array<{
        targetId: string;
        apiInputId: string;
        language: FernSdkGenApiLanguage;
        sdk: { name: string; version?: string; apiVersion?: string };
        fernGenerator: { id: string; version?: string };
        payloadKind: GenerationPayloadKind;
        package?: FernSdkGenApiPackageConfig;
        invocation: {
            customConfig: Record<string, unknown>;
            keywords: string[];
            smartCasing: boolean;
            smartCasingDigitWordBoundary: boolean;
            disableExamples: boolean;
            audiences?: string[];
            readme?: Record<string, unknown>;
            settings?: Record<string, unknown>;
            apiOverride?: Record<string, unknown>;
        };
        requestedOutput: FernSdkGenApiRequestedOutput;
        /** GitHub context used only to resolve AUTO for a downloadable dry-run preview. */
        autoVersionPreview?: { github: FernSdkGenApiGithubRequestedOutput };
    }>;
}

export type FernSdkGenApiPublishCredential =
    | { targetId: string; registry: "npm"; token: string }
    | { targetId: string; registry: "crates"; token: string }
    | { targetId: string; registry: "pypi"; username: string; password: string }
    | {
          targetId: string;
          registry: "maven";
          username: string;
          password: string;
          signature?: { keyId: string; password: string; secretKey: string };
      };

export interface FernSdkGenApiPublishCredentials {
    schemaVersion: "fern-publish-credentials/v1";
    credentialSetId: string;
    targets: FernSdkGenApiPublishCredential[];
}

/**
 * PostHog feature flag that routes generation through sdk-gen-api. It is evaluated once per
 * (organization, generator) with these properties, so release conditions can target any combination:
 *
 * - `org`: the Fern organization
 * - `generator`: the generator name, e.g. `fernapi/fern-python-sdk`
 * - `language`: the generator's sdk-gen-api language, e.g. `python` (absent for generators sdk-gen-api does not know)
 * - `environment`: the CLI release environment (`prod`, `pre-prod`, `beta`, ...)
 *
 * Configure it as a multivariate flag with `true` / `false` variants and give every condition set a
 * variant override. PostHog uses the first matching set, so order them most specific first: an
 * org + language set, then an org-wide set (all languages for one org), then a language-wide set (one
 * language for every org), then a catch-all set holding the default. A flag that is missing, off, or
 * unreachable keeps every generator on Fiddle.
 */
export const USE_SDK_GEN_API_FEATURE_FLAG = "use-sdk-gen-api";

/** One generator in one organization: the unit the `use-sdk-gen-api` flag is evaluated for. */
export interface FernSdkGenApiFlagTarget {
    organization: string;
    /** The full generator name, e.g. `fernapi/fern-python-sdk`. */
    generatorName: string;
}

/** Runtime override of the `use-sdk-gen-api` flag; see {@link getFernSdkGenApiEnvOverride}. Never defined at build time. */
export const USE_SDK_GEN_API_ENV_VAR = "FERN_USE_SDK_GEN_API";

/**
 * Runtime override for tests and debugging. `FERN_USE_SDK_GEN_API=true` routes every generator through
 * sdk-gen-api and `false` keeps every generator off it (generation on Fiddle, upgrades on FDR versions),
 * whatever the flag says, without a flag request. Unset or any other value defers to the flag.
 */
export function getFernSdkGenApiEnvOverride(): boolean | undefined {
    const value = process.env[USE_SDK_GEN_API_ENV_VAR]?.trim().toLowerCase();
    if (value === "true") {
        return true;
    }
    if (value === "false") {
        return false;
    }
    return undefined;
}

export function isFernSdkGenApiEnabled(target: FernSdkGenApiFlagTarget): Promise<boolean> {
    const override = getFernSdkGenApiEnvOverride();
    if (override != null) {
        return Promise.resolve(override);
    }
    return getFeatureFlagClient().isEnabled(USE_SDK_GEN_API_FEATURE_FLAG, getFlagContext(target));
}

/**
 * The flag value already resolved in this process, without a network request. For latency-bound
 * paths such as the exit-time upgrade nudge; `undefined` means the flag has not been evaluated.
 */
export function getResolvedFernSdkGenApiEnabled(target: FernSdkGenApiFlagTarget): boolean | undefined {
    const override = getFernSdkGenApiEnvOverride();
    if (override != null) {
        return override;
    }
    return getFeatureFlagClient().getCachedValue(USE_SDK_GEN_API_FEATURE_FLAG, getFlagContext(target));
}

/**
 * Evaluates the flag for each distinct generator in parallel. Never rejects: the flag client already
 * resolves failures to off, and the catch keeps that guarantee for callers that start this early.
 */
export async function resolveFernSdkGenApiEnabledByGenerator({
    organization,
    generatorNames
}: {
    organization: string;
    generatorNames: readonly string[];
}): Promise<ReadonlyMap<string, boolean>> {
    const uniqueGeneratorNames = [...new Set(generatorNames)];
    const enabled = await Promise.all(
        uniqueGeneratorNames.map(async (generatorName) => {
            try {
                return await isFernSdkGenApiEnabled({ organization, generatorName });
            } catch {
                // Routing falls back to Fiddle rather than failing generation on a flag error.
                return false;
            }
        })
    );
    return new Map(uniqueGeneratorNames.map((generatorName, index) => [generatorName, enabled[index] === true]));
}

function getFlagContext({ organization, generatorName }: FernSdkGenApiFlagTarget): FeatureFlagContext {
    const language = getFernSdkGenApiLanguage(generatorName);
    return { org: organization, generator: generatorName, ...(language != null ? { language } : {}) };
}

/**
 * Generators that only run through sdk-gen-api and have no Fiddle fallback.
 * When sdk-gen-api is disabled, these generators must fail fast with a clear
 * message instead of falling through to Fiddle where they would fail opaquely.
 */
const SDK_GEN_API_ONLY_GENERATORS: ReadonlySet<string> = new Set(["fernapi/fern-mcp-server"]);

export function isSdkGenApiOnly(generatorName: string): boolean {
    return SDK_GEN_API_ONLY_GENERATORS.has(generatorName);
}

/**
 * Whether a first-party generator version is at or past its SDK Config cutover (a Postman-built
 * generator). Those versions have no Fiddle route, so `use-sdk-gen-api` only governs earlier (Fern-built)
 * versions. False for generators outside the cutover table and for versions it cannot classify
 * (`latest`, ranges, partial versions), which keep their flag-based routing.
 */
export function isPostCutoverGeneratorVersion({
    generatorName,
    version
}: {
    generatorName: string;
    version: string;
}): boolean {
    const language = getFernSdkGenApiLanguage(generatorName);
    if (language == null || parseExactSemver(version) == null) {
        return false;
    }
    return (
        selectGeneratorConfigRoute({ generatorId: generatorName, language, requestedVersion: version }).configKind ===
        "sdk-config-v1"
    );
}

/**
 * Routing that does not depend on `use-sdk-gen-api`. SDK Config runs and post-cutover versions have no
 * Fiddle route, so they use sdk-gen-api unless `FERN_USE_SDK_GEN_API=false` turns it off (returns `false`,
 * which callers must reject rather than send to Fiddle). Returns `undefined` when the flag decides:
 * pre-cutover versions, unclassifiable versions, generators outside the cutover table, and
 * sdk-gen-api-only generators, whose access the flag still gates.
 */
export function getFlagIndependentSdkGenApiRouting({
    generatorName,
    version,
    usesSdkConfig
}: {
    generatorName: string;
    version: string;
    usesSdkConfig: boolean;
}): boolean | undefined {
    if (isSdkGenApiOnly(generatorName)) {
        return undefined;
    }
    if (!usesSdkConfig && !isPostCutoverGeneratorVersion({ generatorName, version })) {
        return undefined;
    }
    return getFernSdkGenApiEnvOverride() !== false;
}

/**
 * Whether `fern generate` builds this generator's SDK Config v1 payload from generators.yml
 * in memory when no `--sdk-config` document is given. Deliberately limited to sdk-gen-api-only
 * generators: they have no legacy route and generators.yml is their configuration surface, so
 * demanding a migrated document would be a step with nothing to migrate. Every other generator
 * keeps the explicit `fern sdk migrate` → `--sdk-config` flow. Widening this to all generators
 * at or past their cutover is a one-line change here, and a product decision.
 */
export function synthesizesSdkConfig(generatorName: string): boolean {
    return isSdkGenApiOnly(generatorName);
}

export function getFernSdkGenApiOrigin(): string | undefined {
    const configured = process.env.FERN_SDK_GEN_API_ORIGIN ?? process.env.DEFAULT_SDK_GEN_API_ORIGIN;
    if (configured == null) {
        return undefined;
    }

    let origin: URL;
    try {
        origin = new URL(configured);
    } catch {
        throw new Error("FERN_SDK_GEN_API_ORIGIN must be a valid URL");
    }
    if (origin.username.length > 0 || origin.password.length > 0) {
        throw new Error("FERN_SDK_GEN_API_ORIGIN must not contain credentials");
    }
    const isLoopbackHttp = origin.protocol === "http:" && LOOPBACK_HOSTNAMES.has(origin.hostname);
    if (origin.protocol !== "https:" && !isLoopbackHttp) {
        throw new Error("FERN_SDK_GEN_API_ORIGIN must use HTTPS unless it targets localhost");
    }
    return origin.toString().replace(/\/$/, "");
}

export function getFernSdkGenApiLanguage(generatorName: string): FernSdkGenApiLanguage | undefined {
    return getGeneratorLanguage(generatorName);
}

/** Validates a legacy Fern target and selects its pinned or unpinned payload route without remote work. */
export function selectFernSdkGenApiRoute(
    generatorInvocation: generatorsYml.GeneratorInvocation,
    configKind: GenerationConfigKind = "legacy-fern"
): GenerationConfigRoute | undefined {
    const language = getFernSdkGenApiLanguage(generatorInvocation.name);
    if (language == null) {
        return undefined;
    }
    if (generatorInvocation.version === FERN_GENERATOR_LATEST_VERSION && configKind === "legacy-fern") {
        return selectUnpinnedGeneratorConfigRoute({
            generatorId: generatorInvocation.name,
            language: generatorInvocation.language ?? language,
            configKind,
            versionSource: "fern-latest"
        });
    }
    // `configKind` is what the caller can supply for this generator: "sdk-config-v1" when a
    // `--sdk-config` document was given or the generator synthesizes one from generators.yml
    // (see synthesizesSdkConfig), else "legacy-fern". A mismatch with the version's expected
    // kind is the "run `fern sdk migrate`" error.
    return validateGeneratorConfigCompatibility({
        generatorId: generatorInvocation.name,
        language: generatorInvocation.language ?? language,
        requestedVersion: generatorInvocation.version,
        configKind
    });
}

interface FernSdkGenApiOutputMapping {
    package?: FernSdkGenApiPackageConfig;
    requestedOutput: FernSdkGenApiRequestedOutput;
}

/**
 * Preserves Fern's delivery and publication intent without forwarding credentials. The shared
 * config contract carries externally managed credential references; resolving Fern secrets into
 * those references belongs to the downstream distribution workstream.
 */
export function mapFernSdkGenApiOutput(
    generatorInvocation: generatorsYml.GeneratorInvocation,
    githubOptions?: FernSdkGenApiGithubOptions
): FernSdkGenApiOutputMapping {
    const outputMode = generatorInvocation.outputMode;
    switch (outputMode.type) {
        case "downloadFiles":
            return { requestedOutput: { type: "download" } };
        case "github":
            return mapGithubOutput({
                owner: outputMode.owner,
                repo: outputMode.repo,
                branch: outputMode.branch,
                mode: outputMode.makePr === true ? "pull-request" : "release",
                license: outputMode.license,
                publishInfo: outputMode.publishInfo,
                githubOptions
            });
        case "githubV2": {
            const github = outputMode.githubV2;
            return mapGithubOutput({
                owner: github.owner,
                repo: github.repo,
                host: github.host,
                branch: github.branch,
                mode: github.type === "pullRequest" ? "pull-request" : github.type === "push" ? "push" : "release",
                reviewers: github.type === "pullRequest" ? mapGithubReviewers(github.reviewers) : undefined,
                license: github.license,
                publishInfo: github.publishInfo,
                workflows: github.workflows,
                githubOptions
            });
        }
        case "publishV2": {
            const mapped = mapPublishOutputV2(outputMode.publishV2);
            return {
                ...(mapped.package != null ? { package: mapped.package } : {}),
                requestedOutput: { type: "publish", publish: mapped.publish }
            };
        }
        case "publish": {
            const mapped = mapLegacyPublishOutput(generatorInvocation, outputMode.registryOverrides);
            return {
                ...(mapped.package != null ? { package: mapped.package } : {}),
                requestedOutput: { type: "publish", publish: mapped.publish }
            };
        }
    }
}

function mapGithubOutput({
    owner,
    repo,
    host,
    branch,
    mode,
    reviewers,
    license,
    publishInfo,
    workflows,
    githubOptions
}: {
    owner: string;
    repo: string;
    host?: string;
    branch?: string;
    mode: "release" | "pull-request" | "push";
    reviewers?: { teams?: string[]; users?: string[] };
    license?: FernFiddle.GithubLicense;
    publishInfo?: FernFiddle.GithubPublishInfo;
    workflows?: boolean;
    githubOptions?: FernSdkGenApiGithubOptions;
}): FernSdkGenApiOutputMapping {
    const publication = publishInfo != null ? mapGithubPublishInfo(publishInfo) : undefined;
    // TODO: Before broadly enabling this route, require downstream credential resolution to bind
    // credentials to approved GitHub installations/repositories and registry hosts/package namespaces.
    return {
        ...(publication?.package != null ? { package: publication.package } : {}),
        requestedOutput: applyGithubOptionsToRequestedOutput(
            {
                type: "github",
                repository: `${owner}/${repo}`,
                ...(host != null ? { host } : {}),
                ...(branch != null ? { branch } : {}),
                mode,
                ...(reviewers != null ? { reviewers } : {}),
                ...(license != null ? { license } : {}),
                ...(publication != null ? { publish: publication.publish } : {}),
                // generators.yml resolves an unset `github.workflows` to true, so only the opt-out is
                // sent. Every request that keeps the default stays unchanged on the wire.
                ...(workflows === false ? { workflows: false } : {})
            },
            githubOptions
        )
    };
}

function applyGithubOptionsToRequestedOutput(
    requestedOutput: FernSdkGenApiRequestedOutput,
    githubOptions: FernSdkGenApiGithubOptions | undefined
): FernSdkGenApiRequestedOutput {
    if (requestedOutput.type !== "github" || githubOptions == null) {
        return requestedOutput;
    }
    const { autoMerge, ...options } = githubOptions;
    return {
        ...requestedOutput,
        ...options,
        // GitHub auto-merge applies only to a pull request Fern opens, as on Fiddle, so other modes never
        // send it. Requests without auto-merge stay unchanged on the wire.
        ...(autoMerge === true && requestedOutput.mode === "pull-request" ? { autoMerge: true } : {})
    };
}

function mapGithubReviewers(
    reviewers: FernFiddle.GithubPullRequestReviewer[] | undefined
): { teams?: string[]; users?: string[] } | undefined {
    if (reviewers == null) {
        return undefined;
    }
    const teams = reviewers.filter((reviewer) => reviewer.type === "team").map((reviewer) => reviewer.name);
    const users = reviewers.filter((reviewer) => reviewer.type === "user").map((reviewer) => reviewer.name);
    if (teams.length === 0 && users.length === 0) {
        return undefined;
    }
    return {
        ...(teams.length > 0 ? { teams } : {}),
        ...(users.length > 0 ? { users } : {})
    };
}

interface FernSdkGenApiPublicationMapping {
    package?: FernSdkGenApiPackageConfig;
    publish: FernSdkGenApiPublishConfig;
}

function mapPublishOutputV2(publish: FernFiddle.PublishOutputModeV2): FernSdkGenApiPublicationMapping {
    switch (publish.type) {
        case "npmOverride":
            return mapNpmPublish(publish.npmOverride);
        case "mavenOverride":
            return mapMavenPublish(publish.mavenOverride);
        case "pypiOverride":
            return mapPypiPublish(publish.pypiOverride);
        case "rubyGemsOverride":
            return mapNamedPublish("rubygems", publish.rubyGemsOverride);
        case "nugetOverride":
            return mapNamedPublish("nuget", publish.nugetOverride);
        case "cratesOverride":
            return mapNamedPublish("crates", publish.cratesOverride);
        case "postman":
            throw new Error("sdk-gen-api does not support Postman collection publication as an SDK output");
    }
}

function mapGithubPublishInfo(publish: FernFiddle.GithubPublishInfo): FernSdkGenApiPublicationMapping {
    switch (publish.type) {
        case "npm":
            return mapNpmPublish(publish);
        case "maven":
            return mapMavenPublish(publish);
        case "pypi":
            return mapPypiPublish(publish);
        case "rubygems":
            return mapNamedPublish("rubygems", publish);
        case "nuget":
            return mapNamedPublish("nuget", publish);
        case "crates":
            return mapNamedPublish("crates", publish);
        case "postman":
            throw new Error("sdk-gen-api does not support Postman collection publication as an SDK output");
    }
}

function mapNpmPublish(
    output: Pick<FernFiddle.NpmOutput, "registryUrl" | "packageName"> | undefined
): FernSdkGenApiPublicationMapping {
    return {
        ...(output?.packageName ? { package: { packageName: output.packageName } } : {}),
        publish: {
            registry: "npm",
            ...(output?.registryUrl ? { url: output.registryUrl } : {})
        }
    };
}

function mapPypiPublish(
    output:
        | Pick<FernFiddle.PypiOutput, "registryUrl" | "coordinate">
        | Pick<FernFiddle.PyPiOutputWithOptionalCreds, "registryUrl" | "packageName">
        | undefined
): FernSdkGenApiPublicationMapping {
    const packageName = output != null && "coordinate" in output ? output.coordinate : output?.packageName;
    return {
        ...(packageName ? { package: { packageName } } : {}),
        publish: {
            registry: "pypi",
            ...(output?.registryUrl ? { url: output.registryUrl } : {})
        }
    };
}

function mapMavenPublish(
    output: Pick<FernFiddle.MavenOutput, "registryUrl" | "coordinate"> | undefined
): FernSdkGenApiPublicationMapping {
    const packageConfig = output?.coordinate != null ? packageFromMavenCoordinate(output.coordinate) : undefined;
    return {
        ...(packageConfig != null ? { package: packageConfig } : {}),
        publish: {
            registry: "maven",
            ...(output?.registryUrl ? { url: output.registryUrl } : {})
        }
    };
}

/** Fern states trusted publishing in the `api-key` field, as a marker rather than a secret name. */
const TRUSTED_PUBLISHING_API_KEYS = new Set(["OIDC", "<USE_OIDC>"]);

/**
 * A literal `api-key` is dropped here, while the same value in sdk-config.yml is rejected outright.
 * The asymmetry is deliberate. generators.yml is Fern's own format and may legitimately carry one,
 * so failing would break a config that is valid where it was written; sdk-config.yml documents this
 * field as a secret name and its schema accepts nothing else. `fern sdk migrate` never carries a
 * literal across, so a migrated config cannot reach the stricter path with one.
 *
 * A trusted publishing marker is not dropped. It is the one non-expression value with somewhere to
 * go, and dropping it left the generated workflow reading a secret that was never meant to exist.
 */
function mapNamedPublish(
    registry: "nuget" | "rubygems" | "crates",
    output: { registryUrl: string; packageName: string; apiKey?: string } | undefined
): FernSdkGenApiPublicationMapping {
    const namesSecret = registry === "nuget" || registry === "rubygems";
    const trustedPublishing = namesSecret && output?.apiKey != null && TRUSTED_PUBLISHING_API_KEYS.has(output.apiKey);
    const apiKeyEnvironmentVariable =
        namesSecret && !trustedPublishing ? parseSecretNameExpression(output?.apiKey) : undefined;
    return {
        ...(output?.packageName ? { package: { packageName: output.packageName } } : {}),
        publish: {
            registry,
            ...(output?.registryUrl ? { url: output.registryUrl } : {}),
            ...(apiKeyEnvironmentVariable != null ? { apiKeyEnvironmentVariable } : {}),
            ...(trustedPublishing ? { trustedPublishing: true } : {})
        }
    };
}

function packageFromMavenCoordinate(coordinate: string): FernSdkGenApiPackageConfig {
    const [groupId, artifactId] = coordinate.split(":");
    if (!groupId || !artifactId) {
        throw new Error(`Invalid Maven coordinate for sdk-gen-api: ${coordinate}`);
    }
    return { groupId, artifactId };
}

function mapLegacyPublishOutput(
    generatorInvocation: generatorsYml.GeneratorInvocation,
    overrides: FernFiddle.RegistryOverrides
): FernSdkGenApiPublicationMapping {
    const language = getFernSdkGenApiLanguage(generatorInvocation.name);
    if ((language === "typescript" || language === "mcp") && overrides.npm != null) {
        return mapNpmPublish(overrides.npm);
    }
    if ((language === "java" || language === "kotlin") && overrides.maven != null) {
        return mapMavenPublish(overrides.maven);
    }
    const registry = defaultPublishRegistry(language);
    if (registry == null) {
        throw new Error(`sdk-gen-api cannot infer a registry for ${language ?? generatorInvocation.name}`);
    }
    return { publish: { registry } };
}

function defaultPublishRegistry(language: FernSdkGenApiLanguage | undefined): FernSdkGenApiPublishRegistry | undefined {
    switch (language) {
        case "typescript":
            return "npm";
        case "python":
            return "pypi";
        case "java":
        case "kotlin":
            return "maven";
        case "go":
            return "go";
        case "csharp":
            return "nuget";
        case "php":
            return "composer";
        case "ruby":
            return "rubygems";
        case "rust":
            return "crates";
        case "mcp":
            return "npm";
        case "swift":
        case "cli":
        case undefined:
            return undefined;
    }
}

function getDirectPublishCredential(
    targetId: string,
    generatorInvocation: generatorsYml.GeneratorInvocation
): FernSdkGenApiPublishCredential | undefined {
    const outputMode = generatorInvocation.outputMode;
    if (outputMode.type !== "publish" && outputMode.type !== "publishV2") {
        return undefined;
    }
    const requestedOutput = mapFernSdkGenApiOutput(generatorInvocation).requestedOutput;
    if (requestedOutput.type === "publish" && requestedOutput.publish.url != null) {
        validateFernSdkGenApiPublishUrl(requestedOutput.publish.url);
    }
    if (outputMode.type === "publish") {
        const language = getFernSdkGenApiLanguage(generatorInvocation.name);
        if ((language === "typescript" || language === "mcp") && outputMode.registryOverrides.npm != null) {
            return npmCredential(targetId, outputMode.registryOverrides.npm.token);
        }
        if ((language === "java" || language === "kotlin") && outputMode.registryOverrides.maven != null) {
            return mavenCredential(targetId, outputMode.registryOverrides.maven);
        }
        const registry = defaultPublishRegistry(language);
        if (registry == null || !isSupportedDirectRegistry(registry)) {
            throw new Error(`sdk-gen-api does not support direct ${registry ?? "unknown"} registry publication`);
        }
        throw new Error(`Direct ${registry} publication through sdk-gen-api requires publish credentials`);
    }
    const publish = outputMode.publishV2;
    switch (publish.type) {
        case "npmOverride": {
            const output = requirePublishOverride("npm", publish.npmOverride);
            return npmCredential(targetId, output.token);
        }
        case "mavenOverride": {
            const output = requirePublishOverride("maven", publish.mavenOverride);
            return mavenCredential(targetId, output);
        }
        case "pypiOverride": {
            const output = requirePublishOverride("pypi", publish.pypiOverride);
            return pypiCredential(targetId, output.username, output.password);
        }
        case "cratesOverride": {
            const output = requirePublishOverride("crates", publish.cratesOverride);
            return tokenCredential(targetId, "crates", output.token);
        }
        case "rubyGemsOverride":
            throw new Error("sdk-gen-api does not support direct rubygems registry publication");
        case "nugetOverride":
            throw new Error("sdk-gen-api does not support direct nuget registry publication");
        case "postman":
            throw new Error("sdk-gen-api does not support Postman collection publication as an SDK output");
    }
}

function getDirectPublishCredentialFromSource(
    targetId: string,
    source: FernSdkGenApiPublishCredentialSource,
    publishUrl?: string,
    publishRegistry?: string
): FernSdkGenApiPublishCredential {
    return { targetId, ...resolveFernSdkGenApiPublishCredentialSource(source, publishUrl, publishRegistry) };
}

function requirePublishOverride<T>(registry: string, output: T | undefined): T {
    if (output == null) {
        throw new Error(`Direct ${registry} publication through sdk-gen-api is missing its registry configuration`);
    }
    return output;
}

function npmCredential(targetId: string, token: string): FernSdkGenApiPublishCredential {
    return tokenCredential(targetId, "npm", token);
}

function tokenCredential(
    targetId: string,
    registry: "npm" | "crates",
    token: string | undefined
): FernSdkGenApiPublishCredential {
    return getDirectPublishCredentialFromSource(targetId, { registry, token });
}

function pypiCredential(
    targetId: string,
    username: string | undefined,
    password: string | undefined
): FernSdkGenApiPublishCredential {
    return getDirectPublishCredentialFromSource(targetId, { registry: "pypi", username, password });
}

function mavenCredential(
    targetId: string,
    output: {
        username?: string;
        password?: string;
        signature?: { keyId?: string; password?: string; secretKey?: string } | null;
    }
): FernSdkGenApiPublishCredential {
    return getDirectPublishCredentialFromSource(targetId, {
        registry: "maven",
        username: output.username,
        password: output.password,
        ...(output.signature == null ? {} : { signature: output.signature })
    });
}

function isSupportedDirectRegistry(
    registry: FernSdkGenApiPublishRegistry
): registry is "npm" | "maven" | "pypi" | "crates" {
    return registry === "npm" || registry === "maven" || registry === "pypi" || registry === "crates";
}

export function createFernSdkGenApiPublishCredentials(
    request: FernSdkGenApiRequest,
    generatorInvocations: generatorsYml.GeneratorInvocation[],
    credentialSources?: Array<FernSdkGenApiPublishCredentialSource | undefined>
): FernSdkGenApiPublishCredentials | undefined {
    const targets = request.targets.flatMap((target, index) => {
        if (target.requestedOutput.type !== "publish") {
            return [];
        }
        const generatorInvocation = generatorInvocations[index];
        if (generatorInvocation == null) {
            throw new Error(`Cannot pair sdk-gen-api target ${target.targetId} with publish credentials`);
        }
        const source = credentialSources?.[index];
        const { publishUrl, publishRegistry } = publicationValidationMetadata(target.requestedOutput);
        const credential =
            source != null
                ? getDirectPublishCredentialFromSource(target.targetId, source, publishUrl, publishRegistry)
                : getDirectPublishCredential(target.targetId, generatorInvocation);
        return credential != null ? [credential] : [];
    });
    if (targets.length === 0) {
        return undefined;
    }
    if (targets.length > MAX_PAYLOADS) {
        throw new Error(`sdk-gen-api supports at most ${MAX_PAYLOADS} direct publish credential targets`);
    }
    if (request.credentialSetId == null) {
        throw new Error("sdk-gen-api direct registry targets require a credentialSetId");
    }
    return {
        schemaVersion: "fern-publish-credentials/v1",
        credentialSetId: request.credentialSetId,
        targets
    };
}

export function validateFernSdkGenApiDirectPublishCredentials(
    generatorInvocation: generatorsYml.GeneratorInvocation
): void {
    getDirectPublishCredential("preflight", generatorInvocation);
}

export function validateFernSdkGenApiPublishCredentialSource(
    source: FernSdkGenApiPublishCredentialSource,
    publishUrl?: string
): void {
    resolveFernSdkGenApiPublishCredentialSource(source, publishUrl);
}

export function validateFernSdkGenApiPublishCredentialSources(
    sources: Array<FernSdkGenApiPublishCredentialSource | undefined>
): void {
    validatePublishTargets(
        sources.map((source) => ({
            publicationRequested: source != null,
            credentialsRequired: source != null,
            ...(source == null ? {} : { publishCredential: source })
        }))
    );
}

export function validateFernSdkGenApiPublishTargets(
    targets: Array<{
        requestedOutput?: FernSdkGenApiRequestedOutput;
        publishCredential?: FernSdkGenApiPublishCredentialSource;
    }>
): void {
    validatePublishTargets(
        targets.map((target) => ({
            publicationRequested:
                target.requestedOutput?.type === "publish" ||
                (target.requestedOutput?.type === "github" && target.requestedOutput.publish != null),
            credentialsRequired: target.requestedOutput?.type === "publish",
            ...publicationValidationMetadata(target.requestedOutput),
            ...(target.publishCredential == null ? {} : { publishCredential: target.publishCredential })
        }))
    );
}

function publicationValidationMetadata(requestedOutput: FernSdkGenApiRequestedOutput | undefined): {
    publishRegistry?: string;
    publishUrl?: string;
} {
    const publish =
        requestedOutput?.type === "publish" || requestedOutput?.type === "github" ? requestedOutput.publish : undefined;
    return publish == null
        ? {}
        : {
              publishRegistry: publish.registry,
              ...(publish.url == null ? {} : { publishUrl: publish.url })
          };
}

export interface FernSdkGenApiCandidate {
    generatorInvocation: generatorsYml.GeneratorInvocation;
    sdkVersion: string | undefined;
    specsTarGzBuffer: Buffer | undefined;
    whitelabel?: FernFiddle.WhitelabelConfig;
    /** The effective output used to decide whether AUTO can be resolved after generation. */
    requestedOutput?: FernSdkGenApiRequestedOutput;
}

export interface EligibleFernSdkGenApiCandidate extends FernSdkGenApiCandidate {
    specsTarGzBuffer: Buffer;
}

export function isEligibleForFernSdkGenApi(
    candidate: FernSdkGenApiCandidate
): candidate is EligibleFernSdkGenApiCandidate {
    const { generatorInvocation, sdkVersion, specsTarGzBuffer, whitelabel } = candidate;
    const language = getFernSdkGenApiLanguage(generatorInvocation.name);
    const hasSupportedVersion =
        sdkVersion == null ||
        (sdkVersion.trim().length > 0 &&
            (!isAutoVersion(sdkVersion) || supportsAutoVersion(candidate.requestedOutput)));
    return language != null && hasSupportedVersion && specsTarGzBuffer != null && whitelabel == null;
}

/** Only Fiddle's GitHub delivery replaces the AUTO placeholder; other outputs would ship it. */
export function supportsAutoVersion(requestedOutput: FernSdkGenApiRequestedOutput | undefined): boolean {
    return requestedOutput?.type === "github";
}

export const WHITELABEL_SDK_GEN_API_UNSUPPORTED_REASON =
    "whitelabel generation has not yet moved from Fiddle to the shared pipeline";

/** The reason that isEligibleForFernSdkGenApi rejected a candidate. */
export function describeFernSdkGenApiIneligibility({
    candidate,
    isSdkConfigTarget,
    isPreview
}: {
    candidate: FernSdkGenApiCandidate;
    isSdkConfigTarget: boolean;
    isPreview: boolean;
}): string {
    const { generatorInvocation, sdkVersion, specsTarGzBuffer, whitelabel } = candidate;
    if (whitelabel != null) {
        return WHITELABEL_SDK_GEN_API_UNSUPPORTED_REASON;
    }
    if (sdkVersion != null && isAutoVersion(sdkVersion) && !supportsAutoVersion(candidate.requestedOutput)) {
        if (!isSdkConfigTarget) {
            return "automatic SDK versioning (--version AUTO) through sdk-gen-api requires GitHub output in generators.yml";
        }
        return isPreview
            ? "preview generation only downloads files, so it cannot use --version AUTO"
            : "automatic SDK versioning (--version AUTO) through sdk-gen-api requires GitHub output";
    }
    if (specsTarGzBuffer == null) {
        return "the source archive is unavailable";
    }
    return `generator language ${generatorInvocation.language ?? "unknown"} does not match ${getFernSdkGenApiLanguage(generatorInvocation.name)}`;
}

export interface FernSdkGenApiPayload {
    payloadKind: GenerationPayloadKind;
    body: Buffer;
    package?: FernSdkGenApiPackageConfig;
}

/** Validated customer SDK Config metadata plus its JSON wire payload for sdk-gen-api. */
export interface FernSdkConfigV1Payload {
    sdkName: string;
    sdkVersion?: string;
    apiVersion?: string;
    /** Undefined selects all audiences; a present empty array selects only untagged API elements. */
    audiences?: string[];
    clientPathParameterStyle?: "inline" | "wrapped" | "language-default";
    targets: Array<{
        body: Buffer;
        language: string;
        generatorVersion?: string;
        sdkName?: string;
        sdkVersion?: string;
        clientPathParameterStyle?: "inline" | "wrapped" | "language-default";
        requestedOutput?: FernSdkGenApiRequestedOutput;
        /** Sanitized configured GitHub output retained while a preview's actual output is download-only. */
        autoVersionPreviewOutput?: FernSdkGenApiGithubRequestedOutput;
        /** Local-only destination for a requested ZIP artifact; never serialized to sdk-gen-api. */
        absolutePathToLocalOutputArchive?: AbsoluteFilePath;
        package?: FernSdkGenApiPackageConfig;
        publishCredential?: FernSdkGenApiPublishCredentialSource;
    }>;
}

export interface FernSdkGenApiBuildParameters {
    apiName: string;
    organization: string;
    cliVersion: string | undefined;
    /** Where this run happened (see `detectSdkGenApiProvenance`); absent when nothing could be read. */
    provenance?: FernSdkGenApiProvenance;
    generatorInvocation: generatorsYml.GeneratorInvocation;
    resolvedGeneratorVersion?: string;
    sdkGenApiRoute?: GenerationConfigRoute;
    sdkName?: string;
    sdkVersion?: string;
    apiVersion?: string;
    token: FernToken;
    specsTarGzBuffer: Buffer;
    payload: FernSdkGenApiPayload;
    requestedOutput?: FernSdkGenApiRequestedOutput;
    autoVersionPreviewOutput?: FernSdkGenApiGithubRequestedOutput;
    publishCredential?: FernSdkGenApiPublishCredentialSource;
    githubOptions?: FernSdkGenApiGithubOptions;
    absolutePathToLocalOutputArchive?: AbsoluteFilePath;
    absolutePathToPreview: AbsoluteFilePath | undefined;
    context: InteractiveTaskContext;
    targetIdSeed?: string;
    sourceSpecIndexes?: number[];
    audiences?: string[];
    skipFernignore?: boolean;
    /**
     * MCP targets only: a zip of the target's customer-authored custom-tool + hook modules, laid out
     * under `mcp/` (see `collectMcpCustomCode`). Uploaded as the `customCode` multipart part; sdk-gen-api
     * stores it and supplies it as the build's `hooksLocation`.
     */
    mcpCustomCode?: Buffer;
}

export interface FernSdkGenApiBuildResponse {
    createdSnippets: false;
    snippetsS3PreSignedReadUrl: undefined;
    actualVersion: string | undefined;
    pullRequestUrl: string | undefined;
    noChangesDetected: boolean | undefined;
    publishTarget: PublishTarget | undefined;
}

interface FernSdkGenApiBatchParticipant extends FernSdkGenApiBuildParameters {
    resolve: (response: FernSdkGenApiBuildResponse) => void;
    reject: (error: unknown) => void;
}

/**
 * Coordinates the generators in one Fern group so they remain one multi-target backend build.
 * Each generator keeps its own task context and output directory, while submission and polling
 * happen once for the group.
 */
export class FernSdkGenApiBatch {
    private expectedTargets: number;
    private readonly participants: FernSdkGenApiBatchParticipant[] = [];
    private readonly removedTargetIds = new Set<string>();
    private terminalError: unknown;
    private dispatched = false;

    public constructor(expectedTargets: number) {
        if (expectedTargets < 1) {
            throw new Error("A Fern sdk-gen-api batch must expect at least one target");
        }
        this.expectedTargets = expectedTargets;
    }

    public run(parameters: FernSdkGenApiBuildParameters): Promise<FernSdkGenApiBuildResponse> {
        if (this.terminalError != null) {
            return Promise.reject(this.terminalError);
        }
        if (parameters.targetIdSeed != null && this.removedTargetIds.has(parameters.targetIdSeed)) {
            return Promise.reject(new Error(`Fern sdk-gen-api target ${parameters.targetIdSeed} was removed`));
        }
        if (this.dispatched) {
            return Promise.reject(new Error("The Fern sdk-gen-api batch was already dispatched"));
        }
        return new Promise((resolve, reject) => {
            this.participants.push({ ...parameters, resolve, reject });
            this.dispatchIfReady();
        });
    }

    /** Removes a statically selected target that became ineligible after SDK-version/source resolution. */
    public skip(): void {
        if (this.dispatched || this.terminalError != null) {
            return;
        }
        this.expectedTargets -= 1;
        this.dispatchIfReady();
    }

    /** Removes one failed automation target while preserving undispatched siblings. */
    public remove(targetIdSeed: string, error: unknown): boolean {
        if (this.dispatched || this.terminalError != null) {
            return false;
        }
        if (this.removedTargetIds.has(targetIdSeed)) {
            return false;
        }
        this.removedTargetIds.add(targetIdSeed);
        const participantIndex = this.participants.findIndex(
            (participant) => participant.targetIdSeed === targetIdSeed
        );
        const [participant] = participantIndex >= 0 ? this.participants.splice(participantIndex, 1) : [];
        participant?.reject(error);
        this.expectedTargets -= 1;
        this.dispatchIfReady();
        return true;
    }

    /** Prevents siblings waiting at the batch barrier from hanging if preparation of one fails. */
    public cancel(error: unknown): void {
        if (this.dispatched || this.terminalError != null) {
            return;
        }
        this.terminalError = error;
        for (const participant of this.participants) {
            participant.reject(error);
        }
    }

    private dispatchIfReady(): void {
        if (
            this.dispatched ||
            this.terminalError != null ||
            this.expectedTargets === 0 ||
            this.participants.length !== this.expectedTargets
        ) {
            return;
        }
        this.dispatched = true;
        void this.dispatch();
    }

    private async dispatch(): Promise<void> {
        const orderedParticipants = [...this.participants].sort(compareFernSdkGenApiParticipants);
        try {
            const results = await executeFernSdkGenApiBuild(orderedParticipants);
            results.forEach((result, index) => {
                const participant = orderedParticipants[index];
                if (result.status === "fulfilled") {
                    participant?.resolve(result.value);
                } else {
                    participant?.reject(result.reason);
                }
            });
        } catch (error) {
            this.terminalError = error;
            for (const participant of this.participants) {
                participant.reject(error);
            }
        }
    }
}

/** Holds every selected target before remote mutations until local payload preparation settles. */
export class FernSdkGenApiPreparationBatch {
    private readonly expectedTargetIds: Set<string>;
    private readonly settledTargetIds = new Set<string>();
    private readonly waiters: Array<{
        resolve: () => void;
        reject: (error: unknown) => void;
    }> = [];
    private readonly preflightParticipants: FernSdkGenApiBuildParameters[] = [];
    private terminalError: unknown;
    private didRunPreflight = false;

    public constructor(targetIds: string[]) {
        this.expectedTargetIds = new Set(targetIds);
        if (this.expectedTargetIds.size !== targetIds.length) {
            throw new Error("Fern sdk-gen-api preparation target IDs must be unique");
        }
    }

    public ready(targetId: string, preflightParameters?: FernSdkGenApiBuildParameters): Promise<void> {
        this.assertExpected(targetId);
        if (this.settledTargetIds.has(targetId)) {
            throw new Error(`Fern sdk-gen-api target ${targetId} prepared more than once`);
        }
        this.settledTargetIds.add(targetId);
        if (preflightParameters != null) {
            this.preflightParticipants.push(preflightParameters);
        }
        return new Promise((resolve, reject) => {
            this.waiters.push({ resolve, reject });
            this.finishIfSettled();
        });
    }

    /** Returns true only when this call newly settles a target that failed before preparation. */
    public fail(targetId: string, error: unknown, isolateFailure: boolean): boolean {
        this.assertExpected(targetId);
        if (this.settledTargetIds.has(targetId)) {
            return false;
        }
        this.settledTargetIds.add(targetId);
        if (!isolateFailure) {
            this.terminalError = error;
        }
        this.finishIfSettled();
        return true;
    }

    private assertExpected(targetId: string): void {
        if (!this.expectedTargetIds.has(targetId)) {
            throw new Error(`Unexpected Fern sdk-gen-api preparation target ${targetId}`);
        }
    }

    private finishIfSettled(): void {
        if (this.settledTargetIds.size !== this.expectedTargetIds.size) {
            return;
        }
        void this.preflightAndReleaseWaiters();
    }

    private async preflightAndReleaseWaiters(): Promise<void> {
        if (!this.didRunPreflight && this.terminalError == null && this.preflightParticipants.length > 0) {
            this.didRunPreflight = true;
            try {
                await prepareFernSdkGenApiSubmission(this.preflightParticipants);
            } catch (error) {
                this.terminalError = error;
            }
        }
        for (const waiter of this.waiters) {
            if (this.terminalError != null) {
                waiter.reject(this.terminalError);
            } else {
                waiter.resolve();
            }
        }
    }
}

export async function runFernSdkGenApiBuild(
    parameters: FernSdkGenApiBuildParameters
): Promise<FernSdkGenApiBuildResponse> {
    const [result] = await executeFernSdkGenApiBuild([parameters]);
    if (result?.status === "fulfilled") {
        return result.value;
    }
    throw result?.reason ?? new Error("sdk-gen-api did not return the requested target");
}

/** Runs every local submission check and constructs multipart bytes without remote I/O. */
export async function preflightFernSdkGenApiBuild(parameters: FernSdkGenApiBuildParameters): Promise<void> {
    await prepareFernSdkGenApiSubmission([parameters]);
}

export function validateFernSdkGenApiTargetCount(targetCount: number): void {
    if (targetCount > MAX_PAYLOADS) {
        throw new Error(
            `sdk-gen-api supports at most ${MAX_PAYLOADS} target payloads per build; received ${targetCount}`
        );
    }
}

async function prepareFernSdkGenApiSubmission(participants: FernSdkGenApiBuildParameters[]): Promise<{
    first: FernSdkGenApiBuildParameters;
    origin: string;
    request: FernSdkGenApiRequest;
    initialForm: FormData;
    createForm: () => FormData;
    sensitiveValues: string[];
    uploadSizes: FernSdkGenApiUploadSizes;
}> {
    const first = participants[0];
    if (first == null) {
        throw new Error("Cannot submit an empty Fern sdk-gen-api build");
    }
    assertGeneratorConfigCompatibility(participants);
    let origin: string | undefined;
    try {
        origin = getFernSdkGenApiOrigin();
    } catch (error) {
        return first.context.failAndThrow(
            error instanceof Error ? error.message : "Invalid sdk-gen-api origin",
            error,
            {
                code: CliError.Code.ConfigError
            }
        );
    }
    if (!origin) {
        return first.context.failAndThrow(
            "FERN_SDK_GEN_API_ORIGIN is required when sdk-gen-api generation is enabled",
            undefined,
            { code: CliError.Code.ConfigError }
        );
    }

    assertSameBatchInput(participants);
    const payloadSizes = await validateProtocolInputs(participants, first);
    const request = createFernSdkGenApiBatchRequest({
        apiName: first.apiName,
        organization: first.organization,
        cliVersion: first.cliVersion,
        provenance: first.provenance,
        specsTarGzBuffer: first.specsTarGzBuffer,
        targets: participants.map((participant) => ({
            generatorInvocation: participant.generatorInvocation,
            resolvedGeneratorVersion: participant.resolvedGeneratorVersion,
            sdkGenApiRoute: participant.sdkGenApiRoute,
            sdkName: participant.sdkName,
            sdkVersion: participant.sdkVersion,
            apiVersion: participant.apiVersion,
            targetIdSeed: participant.targetIdSeed,
            sourceSpecIndexes: participant.sourceSpecIndexes,
            audiences: participant.audiences,
            payload: participant.payload,
            requestedOutput: participant.requestedOutput,
            autoVersionPreviewOutput: participant.autoVersionPreviewOutput,
            publishCredential: participant.publishCredential,
            githubOptions: participant.githubOptions
        }))
    });
    const credentials = createFernSdkGenApiPublishCredentials(
        request,
        participants.map((participant) => participant.generatorInvocation),
        participants.map((participant) => participant.publishCredential)
    );
    const credentialsBody = credentials != null ? Buffer.from(JSON.stringify(credentials)) : undefined;
    if (credentialsBody != null && credentialsBody.length > MAX_PUBLISH_CREDENTIALS_BYTES) {
        return first.context.failAndThrow(
            `sdk-gen-api publish credentials file is ${formatKiB(credentialsBody.length)}, exceeding the 64 KiB limit`,
            undefined,
            { code: CliError.Code.ConfigError }
        );
    }
    // MCP targets may carry a zip of customer custom-tool/hook modules (see collectMcpCustomCode).
    // The multipart `customCode` part is singular, so enforce at most one per build rather than
    // silently dropping the rest — fail loudly if a batch has more than one MCP target with custom code.
    const customCodeParticipants = participants.filter((participant) => participant.mcpCustomCode != null);
    if (customCodeParticipants.length > 1) {
        return first.context.failAndThrow(
            "sdk-gen-api supports custom code for at most one MCP target per build, but this batch has " +
                `${customCodeParticipants.length}. Generate the MCP targets with custom code in separate builds.`,
            undefined,
            { code: CliError.Code.ConfigError }
        );
    }
    const mcpCustomCode = customCodeParticipants[0]?.mcpCustomCode;
    const aggregateUploadBytes =
        first.specsTarGzBuffer.length +
        participants.reduce((total, participant) => total + participant.payload.body.length, 0) +
        (credentialsBody?.length ?? 0) +
        (mcpCustomCode?.length ?? 0);
    if (aggregateUploadBytes > MAX_TOTAL_UPLOAD_FILE_BYTES) {
        return first.context.failAndThrow(
            `sdk-gen-api source archive, target payloads, and publish credentials total ${formatMiB(aggregateUploadBytes)}, exceeding the ${formatLimitMiB(MAX_TOTAL_UPLOAD_FILE_BYTES)} in-memory upload limit`,
            undefined,
            { code: CliError.Code.ConfigError }
        );
    }
    const serializedRequest = JSON.stringify(request);
    const serializedRequestBytes = Buffer.byteLength(serializedRequest, "utf8");
    if (serializedRequestBytes > MAX_REQUEST_FIELD_BYTES) {
        return first.context.failAndThrow(
            `sdk-gen-api serialized request field is ${formatMiB(serializedRequestBytes)}, exceeding the 1 MiB UTF-8 field limit; reduce generator customConfig, readme, settings, or API override metadata`,
            undefined,
            { code: CliError.Code.ConfigError }
        );
    }

    const createForm = (): FormData => {
        const form = new FormData();
        form.append("request", serializedRequest);
        form.append("sources", first.specsTarGzBuffer, {
            filename: "specs.tar.gz",
            contentType: "application/gzip"
        });
        participants.forEach((participant, index) => {
            const target = request.targets[index];
            if (target == null) {
                throw new Error(`Cannot pair sdk-gen-api payload at index ${index} with a target`);
            }
            const isRuntimeBundle = participant.payload.payloadKind === "fern-runtime-bundle";
            // sdk-gen-api correlates payloads by this filename; ordering is only deterministic batching.
            form.append("payloads", participant.payload.body, {
                filename: `${target.targetId}.json${isRuntimeBundle ? ".gz" : ""}`,
                contentType: isRuntimeBundle ? "application/gzip" : "application/json"
            });
        });
        if (credentialsBody != null) {
            form.append("credentials", credentialsBody, {
                filename: "publish-credentials.v1.json",
                contentType: "application/json"
            });
        }
        if (mcpCustomCode != null) {
            form.append("customCode", mcpCustomCode, {
                filename: "custom-code.zip",
                contentType: "application/zip"
            });
        }
        return form;
    };
    const initialForm = createForm();
    const multipartBodyLength = initialForm.getLengthSync();
    if (multipartBodyLength > MAX_MULTIPART_BODY_BYTES) {
        return first.context.failAndThrow(
            `sdk-gen-api multipart request is ${formatMiB(multipartBodyLength)}, exceeding the ${formatLimitMiB(MAX_MULTIPART_BODY_BYTES)} limit; reduce source or target payload size`,
            undefined,
            { code: CliError.Code.ConfigError }
        );
    }
    return {
        first,
        origin,
        request,
        initialForm,
        createForm,
        sensitiveValues: normalizeSensitiveValues([first.token.value, ...getCredentialSecretValues(credentials)]),
        uploadSizes: {
            multipartBodyBytes: multipartBodyLength,
            sourceArchiveBytes: first.specsTarGzBuffer.length,
            payloads: payloadSizes
        }
    };
}

/**
 * Posts the build, retrying a 429 (rate limit, organization lock or concurrency cap) after the server's
 * Retry-After. A refused create writes nothing, so a retry cannot duplicate the build. A wait longer than
 * the remaining budget (e.g. a paused organization) is not retried and fails with the server's message.
 */
async function postFernSdkGenApiBuild({
    first,
    origin,
    initialForm,
    createForm
}: {
    first: FernSdkGenApiBuildParameters;
    origin: string;
    initialForm: FormData;
    createForm: () => FormData;
}): Promise<string> {
    let waitedMs = 0;
    for (let attempt = 1; ; attempt++) {
        // A FormData stream can only be sent once, so each retry needs a fresh body.
        const form = attempt === 1 ? initialForm : createForm();
        try {
            const response = await axios.post<{ buildId: string }>(`${origin}/v1/fern/build`, form, {
                headers: {
                    ...form.getHeaders(),
                    // TODO: Replace the reusable Fern bearer token with a short-lived, audience-restricted
                    // sdk-generation token once cross-service token exchange is available.
                    Authorization: `Bearer ${first.token.value}`,
                    "X-Fern-Organization-Id": first.organization
                },
                maxBodyLength: MAX_MULTIPART_BODY_BYTES,
                timeout: REQUEST_TIMEOUT_MS
            });
            return response.data.buildId;
        } catch (error) {
            const delayMs = getRateLimitRetryDelayMs(error, attempt);
            if (
                delayMs == null ||
                attempt >= RATE_LIMIT_MAX_ATTEMPTS ||
                waitedMs + delayMs > RATE_LIMIT_MAX_TOTAL_WAIT_MS
            ) {
                throw error;
            }
            first.context.logger.warn(
                `sdk-gen-api is rate limiting build submissions (429). Retrying in ${Math.ceil(delayMs / 1_000)}s (attempt ${attempt + 1}/${RATE_LIMIT_MAX_ATTEMPTS})...`
            );
            await delay(delayMs);
            waitedMs += delayMs;
        }
    }
}

/** The wait before retrying a 429: Retry-After (seconds or HTTP date) plus jitter, else exponential backoff. */
function getRateLimitRetryDelayMs(error: unknown, attempt: number): number | undefined {
    if (!(error instanceof AxiosError) || error.response?.status !== 429) {
        return undefined;
    }
    const jitterMs = Math.floor(Math.random() * RATE_LIMIT_JITTER_MS);
    const retryAfterMs = parseRetryAfterMs(error.response.headers?.["retry-after"]);
    if (retryAfterMs != null) {
        return retryAfterMs + jitterMs;
    }
    return Math.min(RATE_LIMIT_BASE_DELAY_MS * 2 ** (attempt - 1), RATE_LIMIT_MAX_BACKOFF_MS) + jitterMs;
}

function parseRetryAfterMs(header: unknown): number | undefined {
    if (typeof header !== "string") {
        return undefined;
    }
    const value = header.trim();
    if (/^\d+$/.test(value)) {
        return Number(value) * 1_000;
    }
    const date = Date.parse(value);
    return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
}

async function executeFernSdkGenApiBuild(
    participants: FernSdkGenApiBuildParameters[]
): Promise<PromiseSettledResult<FernSdkGenApiBuildResponse>[]> {
    const { first, origin, request, initialForm, createForm, sensitiveValues, uploadSizes } =
        await prepareFernSdkGenApiSubmission(participants);

    logFernSdkGenApiSubmissionDebug({ first, origin, request, participants, sensitiveValues });

    let buildId: string;
    try {
        buildId = await postFernSdkGenApiBuild({ first, origin, initialForm, createForm });
    } catch (error) {
        logFernSdkGenApiSubmissionFailureDebug(first.context, error, sensitiveValues);
        const sanitizedError = sanitizeFernSdkGenApiSubmissionError(error, sensitiveValues);
        if (sanitizedError.status === 413) {
            return first.context.failAndThrow(describeRequestTooLarge(uploadSizes), sanitizedError, {
                code: CliError.Code.ConfigError
            });
        }
        return first.context.failAndThrow(
            `Failed to submit sdk-gen-api build: ${sanitizedError.message}${describeSpentGuestBuild(sanitizedError, first.token)}`,
            sanitizedError,
            { code: CliError.Code.NetworkError }
        );
    }

    for (const participant of participants) {
        participant.context.logger.debug(`sdk-gen-api build ID: ${buildId}`);
    }
    instrumentFernSdkGenApiBuildSubmitted({ participants, request, origin, buildId });
    const loggedByTarget = new Map<string, number>();
    const pollDeadline = Date.now() + POLL_TIMEOUT_MS;
    for (;;) {
        const isFinalPoll = Date.now() >= pollDeadline;
        let status: FernBuildStatus;
        try {
            const response = await axios.get<FernBuildStatus>(`${origin}/v1/fern/build/${buildId}`, {
                headers: {
                    Authorization: `Bearer ${first.token.value}`,
                    "X-Fern-Organization-Id": first.organization
                },
                timeout: POLL_REQUEST_TIMEOUT_MS
            });
            status = sanitizeFernBuildStatus(response.data, sensitiveValues);
        } catch (error) {
            const sanitizedError = sanitizeFernSdkGenApiSubmissionError(error, sensitiveValues);
            return first.context.failAndThrow("Failed to poll sdk-gen-api build", sanitizedError, {
                code: CliError.Code.NetworkError
            });
        }

        const missingTarget = request.targets.find(
            (requestTarget) => !status.targets.some((target) => target.targetId === requestTarget.targetId)
        );
        if (missingTarget != null) {
            return first.context.failAndThrow(
                `sdk-gen-api response did not contain target ${missingTarget.targetId}`,
                undefined,
                { code: CliError.Code.InternalError }
            );
        }

        for (const [index, requestTarget] of request.targets.entries()) {
            const target = status.targets.find((candidate) => candidate.targetId === requestTarget.targetId);
            const context = participants[index]?.context;
            if (target == null || context == null) {
                continue;
            }
            const logged = loggedByTarget.get(target.targetId) ?? 0;
            for (const log of target.logs.slice(logged)) {
                logFernSdkGenApiMessage(context, log);
            }
            loggedByTarget.set(target.targetId, target.logs.length);
        }

        const allTargetsTerminal = request.targets.every((requestTarget) => isTerminal(status, requestTarget.targetId));
        if (allTargetsTerminal || status.status === "failed" || status.status === "succeeded") {
            const results = await Promise.allSettled(
                participants.map((participant, index) =>
                    finishFernSdkGenApiTarget(
                        participant,
                        request.targets[index]?.targetId,
                        status,
                        request.targets[index]?.requestedOutput
                    )
                )
            );
            instrumentFernSdkGenApiBuildFinished({ participants, request, origin, buildId, status });
            logGuestBuildLink({ participant: first, status, buildId });
            return results;
        }
        if (isFinalPoll) {
            instrumentFernSdkGenApiBuildFinished({ participants, request, origin, buildId, status, timedOut: true });
            return first.context.failAndThrow(
                `Timed out waiting for sdk-gen-api build ${buildId} after ${POLL_TIMEOUT_MS / 60_000} minutes`,
                undefined,
                { code: CliError.Code.InternalError }
            );
        }
        await delay(POLL_INTERVAL_MS);
    }
}

/**
 * Records one event per target so an sdk-gen-api build or target ID can be traced back to the
 * organization, CLI run (`fern_run_id`, `github_run_id`), and, for logged-in users, the user.
 */
function instrumentFernSdkGenApiBuildSubmitted({
    participants,
    request,
    origin,
    buildId
}: {
    participants: FernSdkGenApiBuildParameters[];
    request: FernSdkGenApiRequest;
    origin: string;
    buildId: string;
}): void {
    for (const [index, participant] of participants.entries()) {
        const target = request.targets[index];
        if (target == null) {
            continue;
        }
        try {
            participant.context.instrumentPostHogEvent({
                orgId: participant.organization,
                command: "sdk-gen-api build submitted",
                properties: {
                    sdkGenApiBuildId: buildId,
                    sdkGenApiTargetId: target.targetId,
                    sdkGenApiTargetCount: request.targets.length,
                    sdkGenApiHost: new URL(origin).host,
                    apiName: request.apiName,
                    generatorName: target.fernGenerator.id,
                    generatorVersion: target.fernGenerator.version ?? participant.generatorInvocation.version,
                    language: target.language,
                    payloadKind: target.payloadKind,
                    outputMode: target.requestedOutput.type,
                    sdkName: target.sdk.name,
                    sdkVersion: target.sdk.version
                }
            });
        } catch (error) {
            participant.context.logger.debug(`[telemetry] failed to send sdk-gen-api build event: ${String(error)}`);
        }
    }
}

/**
 * Records each target's outcome once the build stops, with the same properties as the submitted
 * event, so pass/fail rates can be read per generator and organization.
 */
function instrumentFernSdkGenApiBuildFinished({
    participants,
    request,
    origin,
    buildId,
    status,
    timedOut = false
}: {
    participants: FernSdkGenApiBuildParameters[];
    request: FernSdkGenApiRequest;
    origin: string;
    buildId: string;
    status: FernBuildStatus;
    timedOut?: boolean;
}): void {
    for (const [index, participant] of participants.entries()) {
        const target = request.targets[index];
        if (target == null) {
            continue;
        }
        const result = status.targets.find((candidate) => candidate.targetId === target.targetId);
        try {
            participant.context.instrumentPostHogEvent({
                orgId: participant.organization,
                command: "sdk-gen-api build finished",
                properties: {
                    sdkGenApiBuildId: buildId,
                    sdkGenApiTargetId: target.targetId,
                    sdkGenApiHost: new URL(origin).host,
                    sdkGenApiBuildStatus: status.status,
                    sdkGenApiTargetStatus: result?.status ?? "missing",
                    succeeded: !timedOut && result?.status === "succeeded",
                    timedOut,
                    errorCode: result?.error?.code,
                    publicationStatus: result?.publication?.status,
                    apiName: request.apiName,
                    generatorName: target.fernGenerator.id,
                    generatorVersion: target.fernGenerator.version ?? participant.generatorInvocation.version,
                    language: target.language,
                    payloadKind: target.payloadKind,
                    outputMode: target.requestedOutput.type
                }
            });
        } catch (error) {
            participant.context.logger.debug(`[telemetry] failed to send sdk-gen-api build event: ${String(error)}`);
        }
    }
}

function logFernSdkGenApiSubmissionDebug({
    first,
    origin,
    request,
    participants,
    sensitiveValues
}: {
    first: FernSdkGenApiBuildParameters;
    origin: string;
    request: FernSdkGenApiRequest;
    participants: FernSdkGenApiBuildParameters[];
    sensitiveValues: string[];
}): void {
    const payloadsByTargetId = new Map(
        request.targets.map((target, index) => {
            const participant = participants[index];
            return [
                target.targetId,
                {
                    uploadBytes: participant?.payload.body.length ?? 0,
                    targetIdSeed: participant?.targetIdSeed,
                    sourceSpecIndexes: participant?.sourceSpecIndexes
                }
            ];
        })
    );
    first.context.logger.debug(
        `Submitting sdk-gen-api build: ${serializeSdkGenApiDebugValue(
            {
                origin,
                sourceArchiveBytes: first.specsTarGzBuffer.length,
                request: {
                    protocolVersion: request.protocolVersion,
                    apiName: request.apiName,
                    cliVersion: request.cliVersion,
                    idempotencyKey: redactIdentifierForDebug(request.idempotencyKey),
                    credentialSetId:
                        request.credentialSetId == null ? undefined : redactIdentifierForDebug(request.credentialSetId),
                    apiInputs: request.apiInputs,
                    targets: request.targets.map((target) => ({
                        targetId: target.targetId,
                        apiInputId: target.apiInputId,
                        language: target.language,
                        sdk: target.sdk,
                        fernGenerator: target.fernGenerator,
                        payloadKind: target.payloadKind,
                        package: target.package,
                        requestedOutput: target.requestedOutput,
                        invocation: {
                            customConfigKeys: Object.keys(target.invocation.customConfig).sort(),
                            keywords: target.invocation.keywords,
                            smartCasing: target.invocation.smartCasing,
                            smartCasingDigitWordBoundary: target.invocation.smartCasingDigitWordBoundary,
                            disableExamples: target.invocation.disableExamples,
                            audiences: target.invocation.audiences,
                            hasReadme: target.invocation.readme != null,
                            hasSettings: target.invocation.settings != null,
                            hasApiOverride: target.invocation.apiOverride != null
                        },
                        payload: payloadsByTargetId.get(target.targetId)
                    }))
                }
            },
            sensitiveValues
        )}`
    );
}

function logFernSdkGenApiSubmissionFailureDebug(
    context: InteractiveTaskContext,
    error: unknown,
    sensitiveValues: string[]
): void {
    if (!(error instanceof AxiosError)) {
        context.logger.debug(
            `sdk-gen-api submission failed before receiving an HTTP response: ${serializeSdkGenApiDebugValue(
                error instanceof Error ? { name: error.name, message: error.message } : { error: String(error) },
                sensitiveValues
            )}`
        );
        return;
    }
    context.logger.debug(
        `sdk-gen-api submission HTTP failure: ${serializeSdkGenApiDebugValue(
            {
                status: error.response?.status ?? error.status,
                statusText: error.response?.statusText,
                code: error.code,
                responseBody: error.response?.data
            },
            sensitiveValues
        )}`
    );
}

function redactIdentifierForDebug(value: string): string {
    return value.length <= 12 ? value : `${value.slice(0, 12)}...`;
}

function serializeSdkGenApiDebugValue(value: unknown, sensitiveValues: string[]): string {
    let serialized: string;
    try {
        serialized = typeof value === "string" ? value : JSON.stringify(value);
    } catch (error) {
        serialized = error instanceof Error ? `Failed to serialize debug value: ${error.message}` : String(value);
    }
    const redacted = redactSensitiveValues(serialized, sensitiveValues);
    return redacted.length > MAX_DEBUG_LOG_BYTES
        ? `${redacted.slice(0, MAX_DEBUG_LOG_BYTES)}... [truncated ${redacted.length - MAX_DEBUG_LOG_BYTES} bytes]`
        : redacted;
}

function logFernSdkGenApiMessage(
    context: InteractiveTaskContext,
    log: FernBuildStatus["targets"][number]["logs"][number]
): void {
    switch (log.level.toLowerCase()) {
        case "error":
            context.logger.error(log.message);
            return;
        case "warn":
        case "warning":
            context.logger.warn(log.message);
            return;
        case "debug":
        case "trace":
            context.logger.debug(log.message);
            return;
        default:
            context.logger.info(log.message);
    }
}

/**
 * A guest build identical to an earlier one that already ended is refused (409, the quota unit was spent) by
 * sdk-gen-api versions that reserve before replaying; say what to change instead of leaving the agent with the
 * server's wording.
 */
function describeSpentGuestBuild(error: FernSdkGenApiSubmissionError, token: FernToken): string {
    if (token.type !== "guest" || error.status !== 409 || !/idempotency key/i.test(error.message)) {
        return "";
    }
    return " This run is identical to an earlier guest build that has already ended. Change the input (for example --version), or start a fresh guest session with --new-session.";
}

/**
 * sdk-gen-api (or a proxy in front of it) answers 413 when the upload exceeds its size limits. Those limits roll
 * out separately from this CLI's local checks, so a request that passed them can still be too large for the server.
 */
function describeRequestTooLarge(uploadSizes: FernSdkGenApiUploadSizes): string {
    const sizes = [
        `multipart request ${formatMiB(uploadSizes.multipartBodyBytes)}`,
        `source archive ${formatMiB(uploadSizes.sourceArchiveBytes)}`,
        ...uploadSizes.payloads.map((payload) =>
            payload.decodedBytes == null
                ? `${payload.label} ${formatMiB(payload.uploadBytes)}`
                : `${payload.label} ${formatMiB(payload.uploadBytes)} compressed (${formatMiB(payload.decodedBytes)} decoded)`
        )
    ];
    return `Failed to submit sdk-gen-api build: the request exceeded the sdk-gen-api server's size limit (HTTP 413). Sizes computed by the CLI: ${sizes.join("; ")}. Upgrade the Fern CLI (\`fern upgrade\`), or retry later: the server may not have rolled out larger limits yet.`;
}

function sanitizeFernSdkGenApiSubmissionError(error: unknown, sensitiveValues: string[]): FernSdkGenApiSubmissionError {
    if (!(error instanceof AxiosError)) {
        return new FernSdkGenApiSubmissionError(
            redactSensitiveValues(error instanceof Error ? error.message : "Unknown submission error", sensitiveValues),
            undefined,
            undefined
        );
    }
    const responseMessage = getFernSdkGenApiResponseMessage(error, sensitiveValues);
    return new FernSdkGenApiSubmissionError(
        responseMessage ?? redactSensitiveValues(error.message, sensitiveValues),
        error.response?.status ?? error.status,
        error.code
    );
}

function getFernSdkGenApiResponseMessage(error: AxiosError, sensitiveValues: string[]): string | undefined {
    const data = error.response?.data;
    if (typeof data === "object" && data != null && "message" in data && typeof data.message === "string") {
        return redactSensitiveValues(data.message, sensitiveValues);
    }
    if (data == null) {
        return undefined;
    }
    return `sdk-gen-api response body: ${serializeSdkGenApiDebugValue(data, sensitiveValues)}`;
}

function getCredentialSecretValues(credentials: FernSdkGenApiPublishCredentials | undefined): string[] {
    return (credentials?.targets ?? []).flatMap((target) => {
        if (target.registry === "npm" || target.registry === "crates") {
            return [target.token];
        }
        if (target.registry === "pypi") {
            return [target.username, target.password];
        }
        return [
            target.username,
            target.password,
            ...(target.signature != null
                ? [target.signature.keyId, target.signature.password, target.signature.secretKey]
                : [])
        ];
    });
}

function sanitizeFernBuildStatus(status: FernBuildStatus, sensitiveValues: string[]): FernBuildStatus {
    return {
        ...status,
        targets: status.targets.map((target) => ({
            ...target,
            logs: target.logs.map((log) => ({
                ...log,
                message: redactSensitiveValues(log.message, sensitiveValues)
            })),
            ...(target.error == null
                ? {}
                : {
                      error: {
                          ...(typeof target.error.code === "string"
                              ? { code: redactSensitiveValues(target.error.code, sensitiveValues) }
                              : {}),
                          message: redactSensitiveValues(target.error.message, sensitiveValues)
                      }
                  }),
            ...(target.publication == null
                ? {}
                : target.publication.status === "success"
                  ? {
                        publication: {
                            ...target.publication,
                            publishTarget: {
                                ...target.publication.publishTarget,
                                identifier: redactPublicationIdentifier(
                                    target.publication.publishTarget.identifier,
                                    sensitiveValues
                                )
                            }
                        }
                    }
                  : {
                        publication: {
                            ...target.publication,
                            publishTarget: {
                                ...target.publication.publishTarget,
                                identifier: redactPublicationIdentifier(
                                    target.publication.publishTarget.identifier,
                                    sensitiveValues
                                )
                            },
                            error: sanitizePublicationError(target.publication.error, sensitiveValues)
                        }
                    })
        }))
    };
}

/**
 * Redacts the publication error's free-text fields. The build status response is not schema-validated,
 * so the optional `reason`/`detail` fields are type-checked here: anything malformed is dropped rather
 * than failing the build, keeping older and newer sdk-gen-api servers compatible.
 */
function sanitizePublicationError(error: FernPublicationError, sensitiveValues: string[]): FernPublicationError {
    const { reason, detail, ...rest } = error;
    const redactedDetail =
        typeof detail === "string" ? redactSensitiveValues(detail, sensitiveValues).trim() : undefined;
    // A reason is a fixed identifier; drop it entirely if it would need redaction.
    const safeReason =
        typeof reason === "string" &&
        PUBLICATION_ERROR_REASON_PATTERN.test(reason) &&
        redactSensitiveValues(reason, sensitiveValues) === reason
            ? reason
            : undefined;
    return {
        ...rest,
        message: redactSensitiveValues(error.message, sensitiveValues),
        ...(safeReason != null ? { reason: safeReason } : {}),
        ...(redactedDetail != null && redactedDetail.length > 0 ? { detail: redactedDetail } : {})
    };
}

/**
 * `sdk-gen-api publication failed (<code>): <message>`, followed by `: <detail> [<reason>]` when the
 * server supplied a detail. Expects an error that has already passed through {@link sanitizePublicationError}.
 */
function formatFernSdkGenApiPublicationFailure(error: FernPublicationError): string {
    const summary = `sdk-gen-api publication failed (${error.code}): ${error.message}`;
    if (error.detail == null || error.detail === error.message) {
        return summary;
    }
    return error.reason != null ? `${summary}: ${error.detail} [${error.reason}]` : `${summary}: ${error.detail}`;
}

function assertGeneratorConfigCompatibility(participants: FernSdkGenApiBuildParameters[]): void {
    for (const participant of participants) {
        const { generatorInvocation } = participant;
        const language = generatorInvocation.language ?? getFernSdkGenApiLanguage(generatorInvocation.name);
        if (language == null) {
            participant.context.failAndThrow(
                `Cannot submit SDK generation to sdk-gen-api: generator language is unknown for ${generatorInvocation.name}`,
                undefined,
                { code: CliError.Code.ConfigError }
            );
        }
        let route: GenerationConfigRoute;
        try {
            route = validateParticipantRoute(participant, language);
        } catch (error) {
            if (!(error instanceof GeneratorConfigCompatibilityError)) {
                throw error;
            }
            participant.context.failAndThrow(formatGeneratorConfigCompatibilityError(error), undefined, {
                code: CliError.Code.ConfigError,
                instructionsTopic: getGeneratorConfigCompatibilityInstructionsTopic(error)
            });
        }
        if (route.payloadKind !== participant.payload.payloadKind) {
            participant.context.failAndThrow(
                `Cannot submit SDK generation to sdk-gen-api: selected route payload ${route.payloadKind} does not match participant payload ${participant.payload.payloadKind}`,
                undefined,
                { code: CliError.Code.ConfigError }
            );
        }
    }
}

function validateParticipantRoute(
    participant: FernSdkGenApiBuildParameters,
    language: FernSdkGenApiLanguage
): GenerationConfigRoute {
    const { generatorInvocation, sdkGenApiRoute } = participant;
    if (sdkGenApiRoute?.requestedVersion == null) {
        if (sdkGenApiRoute != null) {
            if (!isGeneratorVersionForUnpinnedRoute(sdkGenApiRoute, generatorInvocation.version)) {
                throw unpinnedRouteVersionMismatchError(sdkGenApiRoute, generatorInvocation.version);
            }
            return selectUnpinnedGeneratorConfigRoute({
                generatorId: generatorInvocation.name,
                language,
                configKind: sdkGenApiRoute.configKind,
                versionSource: sdkGenApiRoute.versionSource
            });
        }
        return validateGeneratorConfigCompatibility({
            generatorId: generatorInvocation.name,
            language,
            requestedVersion: generatorInvocation.version,
            configKind: participant.payload.payloadKind === "fern-runtime-bundle" ? "legacy-fern" : "sdk-config-v1"
        });
    }
    return validateGeneratorConfigCompatibility({
        generatorId: generatorInvocation.name,
        language,
        requestedVersion: sdkGenApiRoute.requestedVersion,
        configKind: sdkGenApiRoute.configKind
    });
}

export function formatGeneratorConfigCompatibilityError(error: GeneratorConfigCompatibilityError): string {
    const diagnostic = [
        error.code,
        `generator=${error.generatorId}`,
        `language=${error.language}`,
        `requestedVersion=${error.requestedVersion}`,
        `cutoverVersion=${error.cutoverVersion ?? "n/a"}`,
        `receivedConfigKind=${String(error.receivedConfigKind)}`,
        `expectedConfigKind=${error.expectedConfigKind ?? "n/a"}`,
        `expectedLanguage=${error.expectedLanguage ?? "n/a"}`,
        `retryable=${error.retryable}`,
        `recommendedAction=${error.recommendedAction}`
    ].join("; ");
    const migrationHint =
        error.recommendedAction === "USE_SDK_CONFIG_V1"
            ? " Run `fern sdk migrate`, then pass the generated document with `fern generate --sdk-config <path>` before using this generator version."
            : "";
    return `Cannot submit SDK generation to sdk-gen-api: ${error.message} [${diagnostic}].${migrationHint}`;
}

export function getGeneratorConfigCompatibilityInstructionsTopic(
    error: GeneratorConfigCompatibilityError
): InstructionsTopic | undefined {
    return error.recommendedAction === "USE_SDK_CONFIG_V1" ? InstructionsTopic.SdksMigrate : undefined;
}

function resolveFernGeneratorWireVersion(
    route: GenerationConfigRoute | undefined,
    invocation: generatorsYml.GeneratorInvocation,
    resolvedGeneratorVersion?: string
): string | undefined {
    if (route == null) {
        return invocation.version;
    }
    if (route.requestedVersion != null) {
        return route.requestedVersion;
    }
    if (!isGeneratorVersionForUnpinnedRoute(route, invocation.version)) {
        throw unpinnedRouteVersionMismatchError(route, invocation.version);
    }
    return resolvedGeneratorVersion;
}

function unpinnedRouteVersionMismatchError(route: GenerationConfigRoute, invocationVersion: string): Error {
    return new Error(
        `An unpinned sdk-gen-api route does not match its generator version representation: invocationVersion=${JSON.stringify(invocationVersion)}; configKind=${route.configKind}; versionSource=${route.requestedVersion == null ? route.versionSource : "pinned"}`
    );
}

function resolveFernGeneratorVersionKey(
    route: GenerationConfigRoute | undefined,
    invocation: generatorsYml.GeneratorInvocation,
    resolvedGeneratorVersion?: string
): string {
    return (
        resolveFernGeneratorWireVersion(route, invocation, resolvedGeneratorVersion) ??
        UNPINNED_FERN_GENERATOR_VERSION_KEY
    );
}

function compareFernSdkGenApiParticipants(
    left: FernSdkGenApiBuildParameters,
    right: FernSdkGenApiBuildParameters
): number {
    const seedComparison = TARGET_ID_SEED_COLLATOR.compare(left.targetIdSeed ?? "", right.targetIdSeed ?? "");
    if (seedComparison !== 0) {
        return seedComparison;
    }
    const generatorComparison = left.generatorInvocation.name.localeCompare(right.generatorInvocation.name);
    if (generatorComparison !== 0) {
        return generatorComparison;
    }
    const versionComparison = resolveFernGeneratorVersionKey(
        left.sdkGenApiRoute,
        left.generatorInvocation
    ).localeCompare(resolveFernGeneratorVersionKey(right.sdkGenApiRoute, right.generatorInvocation));
    if (versionComparison !== 0) {
        return versionComparison;
    }
    return (left.sdkVersion ?? "").localeCompare(right.sdkVersion ?? "");
}

async function validateProtocolInputs(
    participants: FernSdkGenApiBuildParameters[],
    first: FernSdkGenApiBuildParameters
): Promise<FernSdkGenApiPayloadSize[]> {
    if (participants.length > MAX_PAYLOADS) {
        first.context.failAndThrow(
            `sdk-gen-api supports at most ${MAX_PAYLOADS} target payloads per build; received ${participants.length}`,
            undefined,
            { code: CliError.Code.ConfigError }
        );
    }
    if (first.specsTarGzBuffer.length > MAX_SOURCE_COMPRESSED_BYTES) {
        first.context.failAndThrow(
            `sdk-gen-api source archive is ${formatMiB(first.specsTarGzBuffer.length)}, exceeding the 25 MiB compressed limit`,
            undefined,
            { code: CliError.Code.ConfigError }
        );
    }
    const oversizedPayloadIndex = participants.findIndex(
        (participant) =>
            participant.payload.body.length >
            (participant.payload.payloadKind === "fern-runtime-bundle"
                ? MAX_RUNTIME_BUNDLE_COMPRESSED_BYTES
                : MAX_PAYLOAD_BYTES)
    );
    if (oversizedPayloadIndex >= 0) {
        const participant = participants[oversizedPayloadIndex];
        const maxBytes =
            participant?.payload.payloadKind === "fern-runtime-bundle"
                ? MAX_RUNTIME_BUNDLE_COMPRESSED_BYTES
                : MAX_PAYLOAD_BYTES;
        first.context.failAndThrow(
            `sdk-gen-api ${payloadLabel(participant, oversizedPayloadIndex)} is ${formatMiB(participant?.payload.body.length ?? 0)}, exceeding the ${formatMiB(maxBytes)} upload limit`,
            undefined,
            { code: CliError.Code.ConfigError }
        );
    }
    const totalUploadFileBytes = participants.reduce(
        (total, participant) => total + participant.payload.body.length,
        first.specsTarGzBuffer.length
    );
    if (totalUploadFileBytes > MAX_TOTAL_UPLOAD_FILE_BYTES) {
        first.context.failAndThrow(
            `sdk-gen-api source archive and target payloads total ${formatMiB(totalUploadFileBytes)}, exceeding the ${formatLimitMiB(MAX_TOTAL_UPLOAD_FILE_BYTES)} in-memory upload limit; reduce the source archive size, target payload size, or number of targets`,
            undefined,
            { code: CliError.Code.ConfigError }
        );
    }
    const totalRuntimeBundleBytes = participants.reduce(
        (total, participant) =>
            participant.payload.payloadKind === "fern-runtime-bundle" ? total + participant.payload.body.length : total,
        0
    );
    if (totalRuntimeBundleBytes > MAX_TOTAL_RUNTIME_BUNDLE_COMPRESSED_BYTES) {
        first.context.failAndThrow(
            `sdk-gen-api runtime bundles total ${formatMiB(totalRuntimeBundleBytes)}, exceeding the ${formatLimitMiB(MAX_TOTAL_RUNTIME_BUNDLE_COMPRESSED_BYTES)} compressed limit; reduce the number or size of targets`,
            undefined,
            { code: CliError.Code.ConfigError }
        );
    }
    await getBoundedGzipSize({
        buffer: first.specsTarGzBuffer,
        maxBytes: MAX_SOURCE_DECOMPRESSED_BYTES,
        label: "source archive",
        context: first.context
    });
    const payloadSizes: FernSdkGenApiPayloadSize[] = [];
    let totalPayloadBytes = 0;
    for (const [index, participant] of participants.entries()) {
        const label = payloadLabel(participant, index);
        const decodedBytes =
            participant.payload.payloadKind === "fern-runtime-bundle"
                ? await getBoundedGzipSize({
                      buffer: participant.payload.body,
                      maxBytes: MAX_RUNTIME_BUNDLE_DECOMPRESSED_BYTES,
                      remainingBudgetBytes: MAX_TOTAL_PAYLOAD_BYTES - totalPayloadBytes,
                      label,
                      context: first.context
                  })
                : undefined;
        totalPayloadBytes += decodedBytes ?? participant.payload.body.length;
        if (totalPayloadBytes > MAX_TOTAL_PAYLOAD_BYTES) {
            first.context.failAndThrow(
                `sdk-gen-api target payloads total ${formatMiB(totalPayloadBytes)}, exceeding the ${formatLimitMiB(MAX_TOTAL_PAYLOAD_BYTES)} decoded limit; reduce the number or size of targets`,
                undefined,
                { code: CliError.Code.ConfigError }
            );
        }
        payloadSizes.push({ label, uploadBytes: participant.payload.body.length, decodedBytes });
    }
    return payloadSizes;
}

function payloadLabel(participant: FernSdkGenApiBuildParameters | undefined, index: number): string {
    const kind = participant?.payload.payloadKind ?? "target payload";
    return `${kind} ${participant?.targetIdSeed ?? index.toString()}`;
}

/**
 * Counts the decoded bytes of a gzip buffer without holding them. Counting stops one byte past `maxBytes`, so a
 * buffer exactly one byte over is reported with its size. It also stops once the count passes
 * `remainingBudgetBytes` and returns that partial count, which the caller then reports as over its total budget.
 */
async function getBoundedGzipSize({
    buffer,
    maxBytes,
    remainingBudgetBytes = Number.POSITIVE_INFINITY,
    label,
    context
}: {
    buffer: Buffer;
    maxBytes: number;
    remainingBudgetBytes?: number;
    label: string;
    context: InteractiveTaskContext;
}): Promise<number> {
    const count = await countGunzipBytes(buffer, Math.min(maxBytes + 1, remainingBudgetBytes));
    switch (count.type) {
        case "malformed":
            return context.failAndThrow(
                `sdk-gen-api ${label} is malformed gzip; regenerate it and retry`,
                count.error,
                { code: CliError.Code.ConfigError }
            );
        case "stopped":
            if (count.bytes > maxBytes + 1) {
                return context.failAndThrow(
                    `sdk-gen-api ${label} exceeds the ${formatMiB(maxBytes)} decompressed limit`,
                    undefined,
                    { code: CliError.Code.ConfigError }
                );
            }
            return count.bytes;
        case "complete":
            if (count.bytes > maxBytes) {
                return context.failAndThrow(
                    `sdk-gen-api ${label} is ${formatMiB(count.bytes)} decompressed, exceeding the ${formatMiB(maxBytes)} decompressed limit`,
                    undefined,
                    { code: CliError.Code.ConfigError }
                );
            }
            return count.bytes;
        default:
            assertNever(count);
    }
}

type GunzipByteCount =
    | { type: "complete"; bytes: number }
    | { type: "stopped"; bytes: number }
    | { type: "malformed"; error: Error };

function countGunzipBytes(buffer: Buffer, stopAfterBytes: number): Promise<GunzipByteCount> {
    return new Promise((resolve) => {
        const gunzip = createGunzip({ chunkSize: GUNZIP_COUNT_CHUNK_BYTES });
        let bytes = 0;
        let settled = false;
        const settle = (count: GunzipByteCount): void => {
            if (!settled) {
                settled = true;
                resolve(count);
            }
        };
        gunzip.on("data", (chunk: Buffer) => {
            if (settled) {
                return;
            }
            bytes += chunk.length;
            if (bytes > stopAfterBytes) {
                settle({ type: "stopped", bytes });
                gunzip.destroy();
            }
        });
        gunzip.on("end", () => settle({ type: "complete", bytes }));
        gunzip.on("error", (error) => settle({ type: "malformed", error }));
        // A stream that closes before `end` or `error` did not decode its whole input, so fail closed.
        gunzip.on("close", () =>
            settle({ type: "malformed", error: new Error("gzip stream closed before decoding finished") })
        );
        gunzip.end(buffer);
    });
}

function formatMiB(bytes: number): string {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

function formatLimitMiB(bytes: number): string {
    return `${bytes / (1024 * 1024)} MiB`;
}

function formatKiB(bytes: number): string {
    return `${(bytes / 1024).toFixed(2)} KiB`;
}

function isTerminal(status: FernBuildStatus, targetId: string): boolean {
    const target = status.targets.find((candidate) => candidate.targetId === targetId);
    return target?.status === "failed" || target?.status === "succeeded";
}

/**
 * Like the site-only claim link of a guest docs publish: the one dashboard page of this build (all
 * its SDKs), where they can be re-downloaded and claimed while the guest session's work is kept.
 * Printed once per build, and only when the build produced something to download: a no-change
 * AUTO preview has no artifact, so there is nothing to link to.
 */
function logGuestBuildLink({
    participant,
    status,
    buildId
}: {
    participant: FernSdkGenApiBuildParameters;
    status: FernBuildStatus;
    buildId: string;
}): void {
    if (participant.token.type !== "guest") {
        return;
    }
    if (!status.targets.some((target) => target.status === "succeeded" && target.result?.artifactUrl != null)) {
        return;
    }
    const buildUrl = getGuestSdkBuildUrl({ claimUrl: participant.token.claimUrl, buildId });
    participant.context.logger.info(
        buildUrl != null
            ? `Build ${buildId} is kept for 7 days: ${buildUrl} (claiming the session moves it into your organization)`
            : `Build ${buildId} is kept for 7 days (claiming the session moves it into your organization)`
    );
}

async function finishFernSdkGenApiTarget(
    participant: FernSdkGenApiBuildParameters,
    targetId: string | undefined,
    status: FernBuildStatus,
    requestedOutput: FernSdkGenApiRequestedOutput | undefined
): Promise<FernSdkGenApiBuildResponse> {
    const target = status.targets.find((candidate) => candidate.targetId === targetId);
    if (target == null) {
        return participant.context.failAndThrow(
            "sdk-gen-api response did not contain the requested target",
            undefined,
            {
                code: CliError.Code.InternalError
            }
        );
    }
    if (target.status === "failed") {
        if (target.publication?.status === "failure") {
            return participant.context.failAndThrow(
                formatFernSdkGenApiPublicationFailure(target.publication.error),
                undefined,
                { code: CliError.Code.ContainerError }
            );
        }
        return participant.context.failAndThrow(formatFernSdkGenApiTargetError(target.error), undefined, {
            code: CliError.Code.ContainerError
        });
    }
    if (target.status !== "succeeded") {
        return participant.context.failAndThrow(
            `sdk-gen-api build ended with status ${status.status} while target ${target.targetId} remained ${target.status}`,
            undefined,
            { code: CliError.Code.InternalError }
        );
    }
    const autoVersion = participant.sdkVersion != null && isAutoVersion(participant.sdkVersion);
    const noChangeAutoPreview =
        autoVersion &&
        target.publication?.status === "success" &&
        target.publication.output.noChangesDetected === true &&
        target.result?.actualVersion == null;
    const artifactUrl = target.result?.artifactUrl;
    if (artifactUrl == null && !noChangeAutoPreview) {
        return participant.context.failAndThrow("sdk-gen-api target completed without an artifact URL", undefined, {
            code: CliError.Code.InternalError
        });
    }
    if (artifactUrl == null) {
        participant.context.logger.info("No changes detected; there is no SDK preview to download.");
    } else {
        if (participant.absolutePathToPreview != null) {
            await downloadFilesForTask({
                s3PreSignedReadUrl: artifactUrl,
                absolutePathToLocalOutput: join(
                    participant.absolutePathToPreview,
                    RelativeFilePath.of(
                        getSdkGenApiPreviewOutputDirectoryName(
                            participant.generatorInvocation.name,
                            getSdkConfigTargetIndex(participant.generatorInvocation)
                        )
                    )
                ),
                context: participant.context,
                skipFernignore: participant.skipFernignore
            });
        } else if (participant.absolutePathToLocalOutputArchive != null) {
            await downloadArchiveForTask({
                s3PreSignedReadUrl: artifactUrl,
                absolutePathToLocalOutput: participant.absolutePathToLocalOutputArchive,
                context: participant.context
            });
        } else if (participant.generatorInvocation.absolutePathToLocalOutput != null) {
            await downloadFilesForTask({
                s3PreSignedReadUrl: artifactUrl,
                absolutePathToLocalOutput: participant.generatorInvocation.absolutePathToLocalOutput,
                context: participant.context,
                skipFernignore: participant.skipFernignore
            });
        }
    }
    // An AUTO build that released nothing has no version, and "AUTO" itself is not one.
    const actualVersion = target.result?.actualVersion ?? (autoVersion ? undefined : participant.sdkVersion);
    const githubDelivery =
        participant.autoVersionPreviewOutput != null
            ? {
                  pullRequestUrl: undefined,
                  noChangesDetected:
                      target.publication?.status === "success" && target.publication.output.noChangesDetected === true
                          ? true
                          : undefined
              }
            : resolveGithubDelivery(participant, target, requestedOutput);
    if (autoVersion && actualVersion != null) {
        // Fern Autorelease reads the version from this phrase, which the legacy Fiddle path also logs.
        participant.context.logger.info(`AUTO versioning picked new version: ${actualVersion}`);
    }
    return {
        createdSnippets: false,
        snippetsS3PreSignedReadUrl: undefined,
        actualVersion,
        ...githubDelivery,
        publishTarget:
            actualVersion == null || participant.autoVersionPreviewOutput != null
                ? undefined
                : mapFernSdkGenApiPublishTarget(target, actualVersion)
    };
}

function formatFernSdkGenApiTargetError(error: FernBuildStatus["targets"][number]["error"]): string {
    const message = error?.message || "sdk-gen-api generation failed";
    return error?.code != null && error.code !== "" ? `${error.code}: ${message}` : message;
}

type GithubDeliveryOutcome = Pick<FernSdkGenApiBuildResponse, "pullRequestUrl" | "noChangesDetected">;

/**
 * Reports what sdk-gen-api did with a requested GitHub delivery. A target that succeeded without a
 * publication result never confirmed delivery, so it fails instead of reporting success; a skip for
 * "no changes" is reported explicitly so it cannot be mistaken for a created pull request.
 */
function resolveGithubDelivery(
    participant: FernSdkGenApiBuildParameters,
    target: FernBuildStatus["targets"][number],
    requestedOutput: FernSdkGenApiRequestedOutput | undefined
): GithubDeliveryOutcome {
    if (requestedOutput?.type !== "github") {
        return { pullRequestUrl: undefined, noChangesDetected: undefined };
    }
    const { publication } = target;
    if (publication?.status !== "success" || publication.publishTarget.type !== "github") {
        return participant.context.failAndThrow(
            `sdk-gen-api reported the build as succeeded but did not confirm the GitHub delivery to ${requestedOutput.repository}`,
            undefined,
            { code: CliError.Code.InternalError }
        );
    }
    const pullRequestUrl = toPullRequestLink(publication.output.pullRequestUrl);
    const noChangesDetected = publication.output.noChangesDetected === true;
    // A run that delivered nothing never created a pull request, so "no changes" wins over any link.
    const outcome: GithubDeliveryOutcome = {
        pullRequestUrl: noChangesDetected ? undefined : pullRequestUrl,
        noChangesDetected: noChangesDetected ? true : undefined
    };
    const linkRejected = publication.output.pullRequestUrl != null && pullRequestUrl == null;
    logGithubDelivery(participant.context.logger, requestedOutput, outcome, linkRejected);
    return outcome;
}

/** Keeps only the origin and path of a safe HTTPS link, so a query string or fragment is never printed. */
function toPullRequestLink(value: string | undefined): string | undefined {
    const safeUrl = value == null ? undefined : getSafePublicationUrl(value);
    if (safeUrl == null) {
        return undefined;
    }
    const { origin, pathname } = new URL(safeUrl);
    return `${origin}${pathname}`;
}

function logGithubDelivery(
    logger: InteractiveTaskContext["logger"],
    { repository, mode }: Extract<FernSdkGenApiRequestedOutput, { type: "github" }>,
    { pullRequestUrl, noChangesDetected }: GithubDeliveryOutcome,
    linkRejected: boolean
): void {
    if (noChangesDetected) {
        logger.info(`No changes detected for ${repository}; nothing was delivered to GitHub.`);
        return;
    }
    if (pullRequestUrl != null) {
        logger.info(`Pull request: ${pullRequestUrl}`);
        return;
    }
    if (linkRejected) {
        logger.warn(`sdk-gen-api returned a pull request link for ${repository} that was not a safe HTTPS URL.`);
        return;
    }
    if (mode === "pull-request") {
        logger.warn(`sdk-gen-api did not return a pull request link for ${repository}.`);
    }
}

function getSdkConfigTargetIndex(generatorInvocation: generatorsYml.GeneratorInvocation): number | undefined {
    return generatorInvocation.sdkConfigTargetIndex;
}

function mapFernSdkGenApiPublishTarget(
    target: FernBuildStatus["targets"][number],
    version: string
): PublishTarget | undefined {
    if (target.publication?.status !== "success") {
        return undefined;
    }
    const registry = target.publication.publishTarget.type;
    const identifier = target.publication.publishTarget.identifier;
    const url = getSafePublicationUrl(identifier);
    switch (registry) {
        case "npm":
            return {
                registry,
                label: "npm",
                version,
                identifier,
                ...(url != null ? { url } : {})
            };
        case "pypi":
            return {
                registry,
                label: "PyPI",
                version,
                identifier,
                ...(url != null ? { url } : {})
            };
        case "crates":
            return {
                registry,
                label: "crates.io",
                version,
                identifier,
                ...(url != null ? { url } : {})
            };
        case "maven":
            return {
                registry,
                label: "Maven Central",
                version,
                identifier,
                ...(url != null ? { url } : {})
            };
        case "github":
        case "unsupported":
            return undefined;
    }
}

function getSafePublicationUrl(identifier: string): string | undefined {
    try {
        const url = new URL(identifier);
        return url.protocol === "https:" && url.username.length === 0 && url.password.length === 0
            ? identifier
            : undefined;
    } catch {
        return undefined;
    }
}

function assertSameBatchInput(participants: FernSdkGenApiBuildParameters[]): void {
    const first = participants[0];
    if (first == null) {
        return;
    }
    const sourceHash = createHash("sha256").update(first.specsTarGzBuffer).digest("hex");
    for (const participant of participants.slice(1)) {
        const participantSourceHash = createHash("sha256").update(participant.specsTarGzBuffer).digest("hex");
        if (
            participant.apiName !== first.apiName ||
            participant.organization !== first.organization ||
            participant.token.value !== first.token.value ||
            participantSourceHash !== sourceHash
        ) {
            throw new Error("Fern sdk-gen-api batch targets must share API, organization, token, and sources");
        }
    }
}

export function createFernSdkGenApiRequest({
    apiName,
    organization,
    cliVersion,
    generatorInvocation,
    resolvedGeneratorVersion,
    sdkGenApiRoute,
    sdkName,
    sdkVersion,
    apiVersion,
    specsTarGzBuffer,
    payload,
    requestedOutput,
    autoVersionPreviewOutput,
    publishCredential,
    githubOptions
}: {
    apiName: string;
    organization: string;
    cliVersion: string | undefined;
    generatorInvocation: generatorsYml.GeneratorInvocation;
    resolvedGeneratorVersion?: string;
    sdkGenApiRoute?: GenerationConfigRoute;
    sdkName?: string;
    sdkVersion?: string;
    apiVersion?: string;
    specsTarGzBuffer: Buffer;
    payload: FernSdkGenApiPayload;
    requestedOutput?: FernSdkGenApiRequestedOutput;
    autoVersionPreviewOutput?: FernSdkGenApiGithubRequestedOutput;
    publishCredential?: FernSdkGenApiPublishCredentialSource;
    githubOptions?: FernSdkGenApiGithubOptions;
}): FernSdkGenApiRequest {
    return createFernSdkGenApiBatchRequest({
        apiName,
        organization,
        cliVersion,
        specsTarGzBuffer,
        targets: [
            {
                generatorInvocation,
                resolvedGeneratorVersion,
                sdkGenApiRoute,
                sdkName,
                sdkVersion,
                apiVersion,
                payload,
                requestedOutput,
                autoVersionPreviewOutput,
                publishCredential,
                githubOptions
            }
        ]
    });
}

export function createFernSdkGenApiBatchRequest({
    apiName,
    organization,
    cliVersion,
    provenance,
    specsTarGzBuffer,
    targets
}: {
    apiName: string;
    organization: string;
    cliVersion: string | undefined;
    provenance?: FernSdkGenApiProvenance;
    specsTarGzBuffer: Buffer;
    targets: Array<{
        generatorInvocation: generatorsYml.GeneratorInvocation;
        resolvedGeneratorVersion?: string;
        sdkGenApiRoute?: GenerationConfigRoute;
        sdkName?: string;
        sdkVersion?: string;
        apiVersion?: string;
        targetIdSeed?: string;
        sourceSpecIndexes?: number[];
        audiences?: string[];
        payload: FernSdkGenApiPayload;
        requestedOutput?: FernSdkGenApiRequestedOutput;
        autoVersionPreviewOutput?: FernSdkGenApiGithubRequestedOutput;
        publishCredential?: FernSdkGenApiPublishCredentialSource;
        githubOptions?: FernSdkGenApiGithubOptions;
    }>;
}): FernSdkGenApiRequest {
    if (targets.length === 0) {
        throw new Error("Cannot create an empty Fern sdk-gen-api request");
    }
    const apiInputs: FernSdkGenApiRequest["apiInputs"] = [];
    const apiInputIds = targets.map(({ targetIdSeed, sourceSpecIndexes }, index) => {
        if (sourceSpecIndexes == null) {
            if (!apiInputs.some((input) => input.id === "default")) {
                apiInputs.push({ id: "default", specIndexes: "all" });
            }
            return "default";
        }
        const id = `target-${targetIdSeed ?? index.toString()}`;
        apiInputs.push({ id, specIndexes: sourceSpecIndexes });
        return id;
    });
    const requestTargets = targets.map(
        (
            {
                generatorInvocation,
                resolvedGeneratorVersion,
                sdkGenApiRoute,
                sdkName,
                sdkVersion,
                apiVersion,
                targetIdSeed,
                audiences,
                payload,
                requestedOutput,
                autoVersionPreviewOutput,
                githubOptions
            },
            index
        ) => {
            const language = getFernSdkGenApiLanguage(generatorInvocation.name);
            if (language == null) {
                throw new Error(`Unsupported Fern SDK generator: ${generatorInvocation.name}`);
            }
            const output = mapFernSdkGenApiOutput(generatorInvocation, githubOptions);
            const targetRequestedOutput = applyGithubOptionsToRequestedOutput(
                requestedOutput ?? output.requestedOutput,
                githubOptions
            );
            // SDK Config is the package configuration authority. Legacy output-derived package
            // identity must not overwrite a customer-edited SDK Config document.
            const packageConfig = payload.payloadKind === "fern-runtime-bundle" ? output.package : payload.package;
            const fernGeneratorVersion = resolveFernGeneratorWireVersion(
                sdkGenApiRoute,
                generatorInvocation,
                resolvedGeneratorVersion
            );
            const fernGeneratorVersionKey = resolveFernGeneratorVersionKey(
                sdkGenApiRoute,
                generatorInvocation,
                resolvedGeneratorVersion
            );
            const targetId = createHash("sha256")
                .update(
                    `${apiName}:${generatorInvocation.name}:${fernGeneratorVersionKey}:${targetIdSeed ?? index.toString()}`
                )
                .digest("hex")
                .slice(0, 20);
            return {
                targetId,
                apiInputId: apiInputIds[index] ?? "default",
                language,
                sdk: {
                    name: sdkName ?? apiName,
                    ...(sdkVersion != null ? { version: sdkVersion } : {}),
                    ...(apiVersion != null ? { apiVersion } : {})
                },
                fernGenerator: {
                    id: generatorInvocation.name,
                    ...(fernGeneratorVersion != null ? { version: fernGeneratorVersion } : {})
                },
                payloadKind: payload.payloadKind,
                ...(packageConfig != null ? { package: packageConfig } : {}),
                invocation: {
                    customConfig: (stripCliConfigKeys(generatorInvocation.config) ?? {}) as Record<string, unknown>,
                    keywords: generatorInvocation.keywords ?? [],
                    smartCasing: generatorInvocation.smartCasing,
                    smartCasingDigitWordBoundary: generatorInvocation.smartCasingDigitWordBoundary,
                    disableExamples: generatorInvocation.disableExamples,
                    ...(audiences != null ? { audiences } : {}),
                    ...(generatorInvocation.readme != null
                        ? { readme: generatorInvocation.readme as Record<string, unknown> }
                        : {}),
                    ...(generatorInvocation.settings != null
                        ? {
                              settings: generatorInvocation.settings as Record<string, unknown>
                          }
                        : {}),
                    ...(generatorInvocation.apiOverride != null
                        ? {
                              apiOverride: generatorInvocation.apiOverride as Record<string, unknown>
                          }
                        : {})
                },
                requestedOutput: targetRequestedOutput,
                ...(autoVersionPreviewOutput != null
                    ? { autoVersionPreview: { github: autoVersionPreviewOutput } }
                    : {})
            };
        }
    );
    const payloadHashes = targets.map((target) => createHash("sha256").update(target.payload.body).digest("hex"));
    const stableRequestIdentity = JSON.stringify({
        protocolVersion: 2,
        organization,
        apiName,
        apiInputs,
        targets: requestTargets,
        payloadHashes,
        sourceHash: createHash("sha256").update(specsTarGzBuffer).digest("hex")
    });
    const credentialSetId = requestTargets.some((target) => target.requestedOutput.type === "publish")
        ? deterministicUuid(stableRequestIdentity)
        : undefined;
    // AUTO and omitted versions depend on external destination state, which the request does not
    // capture. A new CLI invocation must reserve a fresh version instead of replaying an older build.
    const dynamicVersionRunId = requestTargets.some(
        (target) => target.sdk.version == null || isAutoVersion(target.sdk.version)
    )
        ? randomUUID()
        : undefined;
    const idempotencyKey = createHash("sha256")
        .update(specsTarGzBuffer)
        .update(
            JSON.stringify({
                protocolVersion: 2,
                organization,
                apiName,
                credentialSetId,
                apiInputs,
                targets: requestTargets,
                payloadHashes,
                ...(dynamicVersionRunId != null ? { dynamicVersionRunId } : {})
            })
        )
        .digest("hex");

    return {
        protocolVersion: 2,
        apiName,
        ...(cliVersion ? { cliVersion } : {}),
        ...(provenance != null ? { provenance } : {}),
        idempotencyKey,
        ...(credentialSetId != null ? { credentialSetId } : {}),
        apiInputs,
        targets: requestTargets
    };
}

function deterministicUuid(value: string): string {
    const bytes = createHash("sha256").update(value).digest().subarray(0, 16);
    bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x80;
    bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
    const hex = bytes.toString("hex");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
