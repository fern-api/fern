import { resolveSnippetPackageName, VisibilityFilter } from "@fern-api/api-workspace-commons";
import { describeGuestRejection, FernToken, isGuestRejection, readGuestRejection } from "@fern-api/auth";
import { docsYml, generatorsYml } from "@fern-api/configuration";
import { createFdrService } from "@fern-api/core";
import {
    asyncPool,
    errorMessageOrString,
    getProfileVarNames,
    MediaType,
    replaceEnvVariables,
    sanitizePreviewId
} from "@fern-api/core-utils";
import {
    applyTranslatedApiTitlesToNavTree,
    applyTranslatedFrontmatterToNavTree,
    applyTranslatedNavigationOverlays,
    DocsDefinitionResolver,
    findIncompatibleTranslatedApiIds,
    getApiRegistrationConcurrency,
    getTranslatedAnnouncement,
    getTranslatedSettings,
    markUntranslatedNavNodesNoindex,
    type RegisterApiFn,
    replaceImagePathsAndUrls,
    replaceReferencedCode,
    replaceReferencedMarkdown,
    stripMdxComments,
    type TranslatedApiSpec,
    transformAtPrefixImports,
    UploadedFile,
    updateApiDefinitionIdInTree,
    wrapWithHttps
} from "@fern-api/docs-resolver";
import {
    APIV1Read,
    APIV1Write,
    FdrAPI as CjsFdrSdk,
    convertAPIDefinitionToDb,
    convertDbAPIDefinitionToRead,
    DocsV1Write,
    DocsV2Write,
    FdrClient,
    SDKSnippetHolder
} from "@fern-api/fdr-sdk";
import type { DocsPublishGitInput, FileManifestEntry } from "@fern-api/fdr-sdk/orpc-client";
import { dynamic } from "@fern-api/ir-sdk";

type DynamicIr = APIV1Write.DynamicIr;
type DynamicIRUpload = APIV1Write.DynamicIRUpload;
type SnippetsConfig = APIV1Write.SnippetsConfig;
type DocsDefinition = DocsV1Write.DocsDefinition;

import { logViolations } from "@fern-api/api-workspace-validator";
import { fetchGlobalTheme, stitchGlobalTheme } from "@fern-api/docs-resolver";
import { validateMissingRedirects } from "@fern-api/docs-validator";
import {
    AbsoluteFilePath,
    convertToFernHostRelativeFilePath,
    doesPathExist,
    RelativeFilePath,
    relative,
    resolve
} from "@fern-api/fs-utils";
import { getOriginalName } from "@fern-api/ir-utils";
import { detectAirGappedMode, OSSWorkspace } from "@fern-api/lazy-fern-workspace";
import { convertIrToFdrApi } from "@fern-api/register";
import { CliError, InstructionsTopic, TaskContext } from "@fern-api/task-context";
import { AbstractAPIWorkspace, DocsWorkspace, FernWorkspace } from "@fern-api/workspace-loader";
import axios from "axios";
import chalk from "chalk";
import { createHash } from "crypto";
import { readFile } from "fs/promises";
import { camelCase, chunk } from "lodash-es";
import * as mime from "mime-types";
import { basename } from "path";
import terminalLink from "terminal-link";
import {
    attachSdkGenSnippets,
    describeSdkSnippetsReadFailures,
    describeSnippetSources,
    isCliSnippetsAllowed,
    omitSdkLanguages,
    readSdkGenSnippets,
    type SdkGenSnippets
} from "./attachSdkGenSnippets.js";
import { shouldMergeThemeServerSide } from "./compileGlobalTheme.js";
import { countNavigationPages, emptyDocsSiteMessage } from "./countNavigationPages.js";
import { findCustomDomainBlockedMessage, formatCustomDomainRoutingNotice } from "./customDomainRoutingNotice.js";
import { getDocsDeployMode } from "./docsDeployMode.js";
import { buildDocsSourceArchive, findFernRoot } from "./docsSourceArchive.js";
import { computeDynamicIRs, type DynamicIrGeneratorJob } from "./dynamicIr/computeDynamicIRs.js";
import { DynamicIrWorkerPool, parseDynamicIrResult } from "./dynamicIr/DynamicIrWorkerPool.js";
import { logFdrWarnings } from "./fdrWarnings.js";
import { getDynamicGeneratorConfig } from "./getDynamicGeneratorConfig.js";
import { getFdrOrigin, readGuestPublishOutcome } from "./guestDocsSite.js";
import { measureImageSizes } from "./measureImageSizes.js";
import { normalizeRepoUrlToHttps } from "./normalizeRepoUrl.js";
import { publishDocsViaLedger } from "./publishDocsLedger.js";
import { publishDocsViaLedgerPreview } from "./publishDocsLedgerPreview.js";
import { retryWithBackoff } from "./retryWithBackoff.js";

const MEASURE_IMAGE_BATCH_SIZE = 10;
const UPLOAD_FILE_BATCH_SIZE = 10;
const HASH_CONCURRENCY = parseInt(process.env.FERN_DOCS_ASSET_HASH_CONCURRENCY ?? "32", 10);

const REGISTER_MAX_RETRIES = 3;
const REGISTER_BASE_DELAY_MS = 1_000;
const REGISTER_JITTER_FACTOR = 0.5;

/**
 * Extract a human-readable error detail from an oRPC / ledger publish error.
 * When the server returns Zod validation issues (via oRPC's BAD_REQUEST),
 * those are surfaced so the user can see exactly which field failed.
 */
function formatLedgerError(error: unknown): string {
    if (error == null) {
        return "Unknown error";
    }
    const msg = errorMessageOrString(error);

    // oRPC errors carry validation issues in `error.data.issues`.
    const data = (error as { data?: { issues?: Array<{ message?: string; path?: Array<string | number> }> } }).data;
    if (data?.issues != null && Array.isArray(data.issues) && data.issues.length > 0) {
        const issueLines = data.issues
            .map((issue) => {
                const path = issue.path?.join(".") ?? "";
                const message = issue.message ?? "invalid";
                return path ? `  - ${path}: ${message}` : `  - ${message}`;
            })
            .join("\n");
        return msg + "\n" + issueLines;
    }
    return msg;
}

export class DocsPublishConflictError extends Error {
    constructor() {
        super("Another docs publish is currently in progress for this domain.");
        this.name = "DocsPublishConflictError";
    }
}

async function unlockDeploy({
    fdrOrigin,
    token,
    domain,
    basepath
}: {
    fdrOrigin: string;
    token: string;
    domain: string;
    basepath?: string;
}): Promise<void> {
    try {
        await axios.post(
            `${fdrOrigin}/docs-deployment/unlock`,
            { domain, basepath },
            { headers: { Authorization: `Bearer ${token}` } }
        );
    } catch {
        // Best-effort: if unlock fails, the staleness timeout will still release the lock
    }
}

interface FileWithMimeType {
    mediaType: string;
    absoluteFilePath: AbsoluteFilePath;
    relativeFilePath: RelativeFilePath;
}

interface FileWithSanitizedPathAndMimeType extends FileWithMimeType {
    sanitizedPath: RelativeFilePath;
}

export async function calculateFileHash(absoluteFilePath: AbsoluteFilePath | string): Promise<string> {
    const fileBuffer = await readFile(absoluteFilePath);
    return createHash("sha256").update(new Uint8Array(fileBuffer)).digest("hex");
}

export function sanitizeRelativePathForS3(relativeFilePath: RelativeFilePath): RelativeFilePath {
    // Replace ../ segments with _dot_dot_/ to prevent HTTP client normalization issues
    // that cause S3 signature mismatches when paths contain parent directory references
    return relativeFilePath.replace(/\.\.\//g, "_dot_dot_/") as RelativeFilePath;
}

/**
 * Read a file once and return its bytes + sha256 hash. Avoids the double-read
 * we'd otherwise do for files that need both hashing (legacy register) and
 * inclusion in the ledger CAS blob map (publishDocsViaLedger).
 */
async function readAndHashFile(absoluteFilePath: AbsoluteFilePath | string): Promise<{ buffer: Buffer; hash: string }> {
    const buffer = await readFile(absoluteFilePath);
    const hash = createHash("sha256").update(new Uint8Array(buffer)).digest("hex");
    return { buffer, hash };
}

interface CISource {
    type: "github" | "gitlab" | "bitbucket";
    repo?: string;
    runId?: string;
    runUrl?: string;
    commitSha?: string;
    branch?: string;
    actor?: string;
}

export async function publishDocs({
    token,
    organization,
    docsWorkspace,
    domain,
    customDomains,
    apiWorkspaces,
    ossWorkspaces,
    sdkNames = {},
    context,
    preview,
    previewId,
    editThisPage,
    disableTemplates = false,
    skipUpload = false,
    excludeApis = false,
    targetAudiences,
    docsVisibility,
    docsUrl,
    cliVersion,
    ciSource,
    deployerAuthor,
    loginCommand = "fern login",
    multiSource = false,
    uploadSource = false
}: {
    token: FernToken;
    organization: string;
    docsWorkspace: DocsWorkspace;
    domain: string;
    customDomains: string[];
    apiWorkspaces: AbstractAPIWorkspace<unknown>[];
    ossWorkspaces: OSSWorkspace[];
    /** The `sdkName` of each language's SDK in the sdk-config.yml, used to find its build for the SDK snippets. */
    sdkNames?: Record<string, string[]>;
    context: TaskContext;
    preview: boolean;
    previewId: string | undefined;
    editThisPage: docsYml.RawSchemas.FernDocsConfig.EditThisPageConfig | undefined;
    disableTemplates: boolean | undefined;
    skipUpload: boolean | undefined;
    excludeApis?: boolean;
    targetAudiences?: string[];
    /** Which `x-twilio.docsVisibility` tiers to publish; defaults to `public`. */
    docsVisibility?: VisibilityFilter;
    docsUrl?: string;
    cliVersion?: string;
    ciSource?: CISource;
    deployerAuthor?: { username?: string; email?: string };
    /**
     * CLI command to reference in auth-failure hints (e.g. 'fern login' for v1,
     * 'fern auth login' for CLI v2). Defaults to 'fern login'.
     */
    loginCommand?: string;
    multiSource?: boolean;
    /** Send the `fern/` folder with the publish, so a claimed guest site can be written to a repo. */
    uploadSource?: boolean;
}): Promise<string> {
    const publishStartedAt = new Date().toISOString();
    const fdrOrigin = getFdrOrigin();
    const isAirGapped = await detectAirGappedMode(`${fdrOrigin}/health`, context.logger);
    if (isAirGapped) {
        context.logger.debug("Detected air-gapped environment - skipping external FDR service calls");
    }

    const headers: Record<string, string> = {};
    if (cliVersion != null) {
        headers["X-CLI-Version"] = cliVersion;
    }
    if (ciSource != null) {
        headers["X-CI-Source"] = JSON.stringify(ciSource);
        context.logger.debug(`CI source detected: ${ciSource.type} (${ciSource.repo ?? "unknown repo"})`);
    }
    if (deployerAuthor?.username != null) {
        headers["X-Deployer-Author"] = deployerAuthor.username;
    }
    if (deployerAuthor?.email != null) {
        headers["X-Deployer-Author-Email"] = deployerAuthor.email;
    }
    const fdr = createFdrService({
        token: token.value,
        ...(Object.keys(headers).length > 0 && { headers })
    });
    const authConfig = { type: "public" as const };

    const deployMode = getDocsDeployMode();
    if (deployMode !== "legacy") {
        context.logger.debug(`Docs deploy mode: ${deployMode}`);
    }

    if (excludeApis) {
        context.logger.debug(
            "Experimental flag 'exclude-apis' is enabled - API references will be excluded from S3 upload"
        );
    }

    let docsRegistrationId: string | undefined;
    let urlToOutput = customDomains[0] ?? domain;
    const basePath = parseBasePath(domain);
    const disableDynamicSnippets =
        docsWorkspace.config.experimental && docsWorkspace.config.experimental.dynamicSnippets === false;
    if (docsWorkspace.config.experimental?.basepathAware === true) {
        context.logger.warn(
            "experimental.basepath-aware is deprecated. Use 'multi-source: true' on the instance instead."
        );
    }
    const isBasepathAware = multiSource || docsWorkspace.config.experimental?.basepathAware === true;

    if (isBasepathAware) {
        context.logger.debug("Basepath-aware mode is enabled - using basepath-aware S3 key format");
    }

    let deployLocked = false;
    const doUnlock = () => {
        if (deployLocked && !preview) {
            deployLocked = false;
            context.logger.debug("Unlocking docs deploy due to early exit...");
            void unlockDeploy({ fdrOrigin, token: token.value, domain, basepath: basePath });
        }
    };
    const onSignal = async () => {
        if (deployLocked && !preview) {
            deployLocked = false;
            context.logger.debug("Unlocking docs deploy due to signal...");
            await unlockDeploy({ fdrOrigin, token: token.value, domain, basepath: basePath });
        }
        process.exit(1);
    };
    process.on("SIGINT", onSignal);
    process.on("SIGTERM", onSignal);

    let dynamicIrWorkerPool: DynamicIrWorkerPool | undefined;
    try {
        const globalThemeName = docsWorkspace.config.globalTheme;
        const fetchedTheme =
            globalThemeName != null
                ? await fetchGlobalTheme({
                      themeName: globalThemeName,
                      organization,
                      fdrOrigin,
                      token: token.value,
                      taskContext: context
                  })
                : undefined;
        const mergeThemeServerSide = shouldMergeThemeServerSide({ deployMode, theme: fetchedTheme });
        const effectiveWorkspace = mergeThemeServerSide
            ? docsWorkspace
            : await stitchGlobalTheme({
                  docsWorkspace,
                  organization,
                  fdrOrigin,
                  token: token.value,
                  taskContext: context,
                  theme: fetchedTheme
              });
        const ledgerGlobalTheme = mergeThemeServerSide ? globalThemeName : undefined;
        if (ledgerGlobalTheme != null) {
            context.logger.debug(`Global theme "${ledgerGlobalTheme}" will be merged by FDR at publish`);
        }

        // Translated API definitions are registered to FDR after the base definition
        // resolves; the per-locale nav tree is then repointed at them (see below), which
        // is all FDR needs to embed localized API reference content on published sites.
        const buildTranslatedApiDefinitions =
            docsWorkspace.config.translations != null && docsWorkspace.config.translations.length > 1;

        // Read-form API definitions captured during registration, keyed by FDR
        // apiDefinitionId, used to localize sidebar (navigation) titles. Only populated
        // when translations are configured, to avoid extra conversion on normal publishes.
        // Collect API definitions (keyed by FDR definition ID) for the ledger manifest.
        const apiDefinitionCollector = new Map<string, APIV1Write.ApiDefinition>();

        // Collect per-file manifest entries for the ledger publish.
        // The manifest is keyed by `sanitizedPath` (fern-host-relative file path),
        // which matches the `fullPath` used by the FDR register handler when
        // routing fileManifest entries to file artifacts.
        //
        // File content is NOT kept in memory. Instead, ledgerFilePaths maps
        // each content hash to the file's absolute path so that uploadMissingBlobs
        // can re-read only the files the server actually needs.
        const ledgerFileManifest: Record<string, FileManifestEntry> = {};
        const ledgerFilePaths = new Map<string, AbsoluteFilePath>();
        // FileId → fullPath lookup used by mapDocsConfigToLedgerConfig to
        // translate DocsConfig's FileId-based references (e.g. colorsV3.dark.logo)
        // into LedgerConfig path strings.
        //
        // Populated by the uploadFiles callback below in ledger mode as an
        // identity map (fullPath → fullPath).
        const ledgerFileIdToPath = new Map<string, string>();

        const readApiDefinitionsById = new Map<string, APIV1Read.ApiDefinition>();
        const captureReadApiDefinition = (definition: APIV1Write.ApiDefinition, apiDefinitionId: string): void => {
            if (!buildTranslatedApiDefinitions) {
                return;
            }
            try {
                const dbApiDefinition = convertAPIDefinitionToDb(
                    definition,
                    CjsFdrSdk.ApiDefinitionId(apiDefinitionId),
                    new SDKSnippetHolder({
                        snippetsConfigWithSdkId: {},
                        snippetsBySdkId: {},
                        snippetTemplatesByEndpoint: {},
                        snippetTemplatesByEndpointId: {},
                        snippetsBySdkIdAndEndpointId: {}
                    })
                );
                readApiDefinitionsById.set(apiDefinitionId, convertDbAPIDefinitionToRead(dbApiDefinition));
            } catch (error) {
                context.logger.debug(
                    `Failed to build read API definition for ${apiDefinitionId} (translated sidebar titles may stay in the default language): ${String(error)}`
                );
            }
        };

        dynamicIrWorkerPool = disableDynamicSnippets
            ? undefined
            : DynamicIrWorkerPool.create({ registrationConcurrency: getApiRegistrationConcurrency(), context });

        // The snippets sdk-gen serves are read once per snippets config: the dynamic IRs need to know which languages
        // they can skip before registration, and registration (and each locale) adds the same snippets to its definition.
        const sdkGenSnippetsByConfig = new Map<string, Promise<SdkGenSnippets>>();
        const loadSdkGenSnippets = (snippetsConfig: SnippetsConfig): Promise<SdkGenSnippets> => {
            const key = JSON.stringify(snippetsConfig);
            const existing = sdkGenSnippetsByConfig.get(key);
            if (existing != null) {
                return existing;
            }
            // A snippet problem must never fail the docs publish, so the cached promise always resolves.
            const allowCli = isCliSnippetsAllowed();
            const snippets = readSdkGenSnippets({
                token: token.value,
                organization,
                snippetsConfig,
                sdkNames,
                allowCli,
                logger: context.logger
            }).catch((error: unknown): SdkGenSnippets => {
                for (const line of describeSdkSnippetsReadFailures({ snippetsConfig, sdkNames, allowCli, error })) {
                    context.logger.warn(line);
                }
                return new Map();
            });
            sdkGenSnippetsByConfig.set(key, snippets);
            return snippets;
        };

        /** Fetches existing SDK dynamic IRs and generates the rest; the returned loader builds the record. */
        const prepareDynamicIRs = async ({
            workspace,
            snippetsConfig: fullSnippetsConfig
        }: {
            workspace: FernWorkspace | undefined;
            snippetsConfig: SnippetsConfig;
        }): Promise<() => Record<string, DynamicIr> | undefined> => {
            // A language whose snippets sdk-gen serves needs no dynamic IR; the others keep using Fern's.
            const sdkGenLanguages = [...(await loadSdkGenSnippets(fullSnippetsConfig)).keys()];
            const snippetsConfig = omitSdkLanguages(fullSnippetsConfig, sdkGenLanguages);
            if (sdkGenLanguages.length > 0) {
                context.logger.debug(`Skipping dynamic IR for ${sdkGenLanguages.join(", ")} (served by sdk-gen)`);
            }
            let existingDynamicIRs: Record<string, DynamicIr> | undefined;
            let languagesWithExistingSdkDynamicIr: Set<string> = new Set();
            const existingSdkDynamicIrs = await checkAndDownloadExistingSdkDynamicIRs({
                fdr,
                workspace,
                apiWorkspaces,
                organization,
                context,
                snippetsConfig
            });

            if (existingSdkDynamicIrs && Object.keys(existingSdkDynamicIrs).length > 0) {
                existingDynamicIRs = existingSdkDynamicIrs;
                languagesWithExistingSdkDynamicIr = new Set(Object.keys(existingSdkDynamicIrs));
                context.logger.debug(
                    `Using existing SDK dynamic IRs for: ${Object.keys(existingSdkDynamicIrs).join(", ")}`
                );
            }

            const loadGeneratedDynamicIRs = await generateLanguageSpecificDynamicIRs({
                workspace,
                apiWorkspaces,
                organization,
                context,
                snippetsConfig,
                skipLanguages: languagesWithExistingSdkDynamicIr,
                pool: dynamicIrWorkerPool
            });

            return () => {
                const generatedDynamicIRs = loadGeneratedDynamicIRs?.();
                return generatedDynamicIRs != null
                    ? { ...existingDynamicIRs, ...generatedDynamicIRs }
                    : existingDynamicIRs;
            };
        };

        // With worker threads, each API's dynamic IRs start generating as soon as the resolver
        // builds its IR, overlapping the rest of the navigation build. Registration takes them.
        const earlyDynamicIRs = new WeakMap<FernWorkspace, Map<string, ReturnType<typeof prepareDynamicIRs>>>();
        const startedDynamicIRs: Array<ReturnType<typeof prepareDynamicIRs>> = [];
        const startDynamicIRs = ({
            workspace,
            snippetsConfig
        }: {
            workspace: FernWorkspace | undefined;
            snippetsConfig: SnippetsConfig;
        }): void => {
            if (workspace == null || Object.keys(snippetsConfig).length === 0) {
                return;
            }
            let byConfig = earlyDynamicIRs.get(workspace);
            if (byConfig == null) {
                byConfig = new Map();
                earlyDynamicIRs.set(workspace, byConfig);
            }
            const key = JSON.stringify(snippetsConfig);
            if (!byConfig.has(key)) {
                const prepared = prepareDynamicIRs({ workspace, snippetsConfig });
                // Surfaced when the registration awaits it.
                prepared.catch(() => undefined);
                byConfig.set(key, prepared);
                startedDynamicIRs.push(prepared);
            }
        };
        const takeDynamicIRs = (args: {
            workspace: FernWorkspace | undefined;
            snippetsConfig: SnippetsConfig;
        }): ReturnType<typeof prepareDynamicIRs> => {
            const byConfig = args.workspace != null ? earlyDynamicIRs.get(args.workspace) : undefined;
            const key = JSON.stringify(args.snippetsConfig);
            const prepared = byConfig?.get(key);
            if (prepared != null) {
                byConfig?.delete(key);
                return prepared;
            }
            return prepareDynamicIRs(args);
        };

        /**
         * Registers an API definition with FDR (with AI example enhancement and dynamic
         * snippet generation) and returns the resulting apiDefinitionId. Used for the base
         * definition (via the resolver) and, after resolve, for each locale's translated
         * definition.
         */
        const registerApiToFdr: RegisterApiFn = async ({
            ir,
            snippetsConfig,
            playgroundConfig,
            apiName,
            workspace,
            graphqlOperations,
            graphqlTypes,
            showScopes
        }) => {
            // apiName (docs.yml folder name) becomes the FDR API identifier, so users can
            // reference APIs by their folder name in docs components.
            // The snippets sdk-gen saved with the builds of the SDKs docs.yml names become code samples in the
            // definition, which both deploy modes publish.
            const sdkGenSnippets = await loadSdkGenSnippets(snippetsConfig);
            const apiDefinition = attachSdkGenSnippets(
                convertIrToFdrApi({
                    ir,
                    snippetsConfig,
                    playgroundConfig,
                    graphqlOperations,
                    graphqlTypes,
                    context,
                    apiNameOverride: apiName,
                    showScopes
                }),
                sdkGenSnippets
            );

            // create dynamic IR + metadata for each generator language
            let dynamicIRsByLanguage: Record<string, DynamicIr> | undefined;
            if (Object.keys(snippetsConfig).length === 0) {
                context.logger.debug(`No snippets configuration defined, skipping snippet generation...`);
            } else if (!disableDynamicSnippets) {
                const loadDynamicIRs = await takeDynamicIRs({ workspace, snippetsConfig });
                dynamicIRsByLanguage = loadDynamicIRs();
            }
            const snippetSources = describeSnippetSources({
                sdkGenLanguages: sdkGenSnippets.keys(),
                dynamicIrLanguages: Object.keys(dynamicIRsByLanguage ?? {})
            });
            if (snippetSources != null) {
                context.logger.info(snippetSources);
            }

            const effectiveApiName = apiName ?? getOriginalName(ir.apiName);

            let response;
            try {
                response = await retryWithBackoff({
                    fn: () =>
                        fdr.api.register.registerApiDefinition({
                            orgId: CjsFdrSdk.OrgId(organization),
                            apiId: CjsFdrSdk.ApiId(effectiveApiName),
                            definition: apiDefinition,
                            dynamicIRs: dynamicIRsByLanguage
                        }),
                    maxRetries: REGISTER_MAX_RETRIES,
                    baseDelayMs: REGISTER_BASE_DELAY_MS,
                    jitterFactor: REGISTER_JITTER_FACTOR,
                    isRetryable: isTransientError,
                    logger: context.logger,
                    label: `registerApiDefinition failed for ${effectiveApiName}`
                });
            } catch (error) {
                const errorDetails = extractErrorDetails(error);
                context.logger.error(
                    `FDR registerApiDefinition failed. Error details:\n${JSON.stringify(errorDetails, undefined, 2)}`
                );
                if (apiName != null) {
                    return context.failAndThrow(
                        `Failed to publish docs because API definition (${apiName}) could not be uploaded. Please contact support@buildwithfern.com`,
                        errorDetails,
                        { code: CliError.Code.NetworkError }
                    );
                } else {
                    return context.failAndThrow(
                        `Failed to publish docs because API definition could not be uploaded. Please contact support@buildwithfern.com`,
                        errorDetails,
                        { code: CliError.Code.NetworkError }
                    );
                }
            }

            context.logger.debug(`Registered API Definition ${apiName}: ${response.apiDefinitionId}`);

            if (response.dynamicIRs && dynamicIRsByLanguage) {
                if (skipUpload) {
                    context.logger.debug("Skip-upload mode: skipping dynamic IR uploads");
                } else {
                    await uploadDynamicIRs({
                        dynamicIRs: dynamicIRsByLanguage,
                        dynamicIRUploadUrls: response.dynamicIRs,
                        context,
                        apiId: response.apiDefinitionId
                    });
                }
            }

            captureReadApiDefinition(apiDefinition, response.apiDefinitionId);
            apiDefinitionCollector.set(response.apiDefinitionId, apiDefinition);
            return response.apiDefinitionId;
        };

        const resolver = new DocsDefinitionResolver({
            domain,
            docsWorkspace: effectiveWorkspace,
            ossWorkspaces,
            apiWorkspaces,
            taskContext: context,
            cliVersion,
            editThisPage,
            uploadFiles: async (files) => {
                // Pre-compute sanitized paths and attach to file objects
                const filesWithSanitizedPaths = files.map((file) => ({
                    ...file,
                    sanitizedPath: sanitizeRelativePathForS3(file.relativeFilePath)
                }));

                const filesMap = new Map(filesWithSanitizedPaths.map((file) => [file.absoluteFilePath, file]));
                const sanitizedToAbsoluteMap = new Map(
                    filesWithSanitizedPaths.map((file) => [file.sanitizedPath, file.absoluteFilePath])
                );
                const filesWithMimeType: FileWithSanitizedPathAndMimeType[] = filesWithSanitizedPaths
                    .map((fileMetadata) => ({
                        ...fileMetadata,
                        mediaType: mime.lookup(fileMetadata.absoluteFilePath)
                    }))
                    .filter(
                        (fileMetadata): fileMetadata is FileWithSanitizedPathAndMimeType =>
                            fileMetadata.mediaType !== false
                    );

                const imagesToMeasure = filesWithMimeType
                    .filter((file) => MediaType.parse(file.mediaType)?.isImage() ?? false)
                    .map((file) => file.absoluteFilePath);

                const measuredImages = await measureImageSizes(imagesToMeasure, MEASURE_IMAGE_BATCH_SIZE, context);

                context.logger.debug(
                    `Hashing ${measuredImages.size} image files with concurrency ${HASH_CONCURRENCY}...`
                );
                const hashImageStart = performance.now();

                const imageArray = Array.from(measuredImages.values());
                const hashedImages: Array<DocsV2Write.ImageFilePath | null> = await asyncPool(
                    HASH_CONCURRENCY,
                    imageArray,
                    async (image) => {
                        const filePath = filesMap.get(image.filePath);
                        if (filePath == null) {
                            return null;
                        }

                        const sanitizedPath = filePath.sanitizedPath;
                        const { buffer, hash } = await readAndHashFile(filePath.absoluteFilePath);

                        // Populate the ledger file manifest entry for this image.
                        // mediaType is guaranteed non-false here because the file passed
                        // the mime.lookup filter upstream; fall back defensively anyway.
                        const contentType = mime.lookup(filePath.absoluteFilePath) || "application/octet-stream";
                        ledgerFileManifest[sanitizedPath] = {
                            hash,
                            contentType,
                            contentLength: buffer.byteLength,
                            filename: basename(filePath.sanitizedPath),
                            width: image.width,
                            height: image.height
                        };
                        ledgerFilePaths.set(hash, filePath.absoluteFilePath);

                        const obj = {
                            filePath: CjsFdrSdk.docs.v1.write.FilePath(
                                convertToFernHostRelativeFilePath(sanitizedPath)
                            ),
                            width: image.width,
                            height: image.height,
                            blurDataUrl: image.blurDataUrl,
                            alt: undefined,
                            fileHash: hash
                        } as DocsV2Write.ImageFilePath;
                        return obj;
                    }
                );

                const images: DocsV2Write.ImageFilePath[] = hashedImages.filter(
                    (img): img is DocsV2Write.ImageFilePath => img != null
                );
                const hashImageTime = performance.now() - hashImageStart;
                context.logger.debug(`Hashed ${images.length} images in ${hashImageTime.toFixed(0)}ms`);

                const nonImageFiles = filesWithSanitizedPaths.filter(
                    ({ absoluteFilePath }) => !measuredImages.has(absoluteFilePath)
                );

                context.logger.debug(
                    `Hashing ${nonImageFiles.length} non-image files with concurrency ${HASH_CONCURRENCY}...`
                );
                const hashNonImageStart = performance.now();
                const filepaths: CjsFdrSdk.docs.v2.write.FilePathInput[] = await asyncPool(
                    HASH_CONCURRENCY,
                    nonImageFiles,
                    async (file) => {
                        const { buffer, hash } = await readAndHashFile(file.absoluteFilePath);

                        // Populate the ledger file manifest entry for this non-image file.
                        const contentType = mime.lookup(file.absoluteFilePath) || "application/octet-stream";
                        ledgerFileManifest[file.sanitizedPath] = {
                            hash,
                            contentType,
                            contentLength: buffer.byteLength,
                            filename: basename(file.sanitizedPath)
                        };
                        ledgerFilePaths.set(hash, file.absoluteFilePath);

                        return {
                            path: CjsFdrSdk.docs.v1.write.FilePath(
                                convertToFernHostRelativeFilePath(file.sanitizedPath)
                            ),
                            fileHash: hash
                        };
                    }
                );
                const hashNonImageTime = performance.now() - hashNonImageStart;
                context.logger.debug(`Hashed ${filepaths.length} non-image files in ${hashNonImageTime.toFixed(0)}ms`);

                // ── Ledger-only path ─────────────────────────────────────
                // In ledger mode we do NOT call fdr.docs.v2.write.startDocsRegister
                // / startDocsPreviewRegister. The legacy V2 register mints fresh
                // FileId UUIDs per request even for byte-identical inputs, which
                // then leak into the substituted markdown (via
                // replaceImagePathsAndUrls below) and rotate the deployment hash
                // on every publish — defeating the ledger's deployment-level dedup.
                //
                // Instead, we synthesize UploadedFile entries whose `fileId` is
                // the file's sanitized fern-host-relative path. The resolver
                // substitutes `file:<sanitizedPath>` into the markdown, which:
                //   - is byte-identical across publishes of byte-identical
                //     inputs (sanitizedPath is deterministic), so pages dedup
                //     at the CAS layer; and
                //   - resolves directly through the existing path-keyed ledger
                //     reader endpoints (`fileArtifact`/`fileMetadata`, both
                //     keyed on `fullPath` ≡ sanitizedPath) — no new server-
                //     side resolver is needed.
                //
                // File bytes are uploaded later by the ledger missing-blobs
                // step in publishDocsViaLedger / publishDocsViaLedgerPreview;
                // they do not need a separate V2 upload round-trip.
                if (deployMode === "ledger") {
                    const uploadedFiles: UploadedFile[] = [];
                    for (const file of filesWithSanitizedPaths) {
                        const manifestEntry = ledgerFileManifest[file.sanitizedPath];
                        if (manifestEntry == null) {
                            continue;
                        }
                        ledgerFileIdToPath.set(file.sanitizedPath, file.sanitizedPath);
                        uploadedFiles.push({
                            relativeFilePath: file.relativeFilePath,
                            absoluteFilePath: file.absoluteFilePath,
                            fileId: file.sanitizedPath
                        });
                    }
                    context.logger.debug(
                        `[ledger] Skipping V2 startDocsRegister; resolved ${uploadedFiles.length} files by sanitizedPath`
                    );
                    return uploadedFiles;
                }

                if (preview) {
                    let startDocsRegisterResponse;
                    try {
                        startDocsRegisterResponse = await fdr.docs.v2.write.startDocsPreviewRegister({
                            orgId: CjsFdrSdk.OrgId(organization),
                            authConfig,
                            filepaths: filepaths,
                            images,
                            basePath,
                            previewId: previewId != null ? sanitizePreviewId(previewId) : undefined
                        });
                    } catch (error) {
                        return await startDocsRegisterFailed(
                            error,
                            context,
                            organization,
                            domain,
                            loginCommand,
                            token.type
                        );
                    }
                    urlToOutput = startDocsRegisterResponse.previewUrl;
                    docsRegistrationId = startDocsRegisterResponse.docsRegistrationId;
                    context.logger.debug(`Received preview registration ID: ${docsRegistrationId}`);

                    if (skipUpload) {
                        context.logger.debug("Skip-upload mode: skipping file uploads for docs preview");
                    } else {
                        const skippedSet = new Set(startDocsRegisterResponse.skippedFiles || []);
                        const urlsToUpload = Object.fromEntries(
                            Object.entries(startDocsRegisterResponse.uploadUrls).filter(
                                ([filepath]) => !skippedSet.has(filepath)
                            )
                        );

                        const uploadCount = Object.keys(urlsToUpload).length;
                        const skippedCount = skippedSet.size;

                        if (uploadCount > 0) {
                            context.logger.debug(`Uploading ${uploadCount} files (${skippedCount} skipped)...`);
                            await uploadFiles(
                                urlsToUpload,
                                docsWorkspace.absoluteFilePath,
                                context,
                                UPLOAD_FILE_BATCH_SIZE,
                                sanitizedToAbsoluteMap
                            );
                        } else {
                            context.logger.debug(`No files to upload (all ${skippedCount} up to date)`);
                        }
                    }
                    return convertToFilePathPairs(
                        startDocsRegisterResponse.uploadUrls,
                        docsWorkspace.absoluteFilePath,
                        sanitizedToAbsoluteMap
                    );
                } else {
                    let startDocsRegisterResponse;
                    try {
                        startDocsRegisterResponse = await fdr.docs.v2.write.startDocsRegister({
                            domain,
                            customDomains,
                            authConfig,
                            orgId: CjsFdrSdk.OrgId(organization),
                            filepaths: filepaths,
                            images,
                            ...(isBasepathAware && { basepathAware: true })
                        });
                    } catch (error) {
                        return startDocsRegisterFailed(error, context, organization, domain, loginCommand, token.type);
                    }
                    docsRegistrationId = startDocsRegisterResponse.docsRegistrationId;
                    deployLocked = true;
                    logFdrWarnings(startDocsRegisterResponse, context);
                    context.logger.debug(`Received production registration ID: ${docsRegistrationId}`);

                    const skippedCount = startDocsRegisterResponse.skippedFiles?.length || 0;
                    if (skippedCount > 0) {
                        context.logger.info(
                            `Skipped ${skippedCount} unchanged file${skippedCount === 1 ? "" : "s"} (already uploaded)`
                        );
                    }

                    if (skipUpload) {
                        context.logger.debug("Skip-upload mode: skipping file uploads for docs");
                    } else {
                        const skippedSet = new Set(startDocsRegisterResponse.skippedFiles || []);
                        const urlsToUpload = Object.fromEntries(
                            Object.entries(startDocsRegisterResponse.uploadUrls).filter(
                                ([filepath]) => !skippedSet.has(filepath)
                            )
                        );

                        const uploadCount = Object.keys(urlsToUpload).length;

                        if (uploadCount > 0) {
                            context.logger.info(`↑ Uploading ${uploadCount} files...`);
                            await uploadFiles(
                                urlsToUpload,
                                docsWorkspace.absoluteFilePath,
                                context,
                                UPLOAD_FILE_BATCH_SIZE,
                                sanitizedToAbsoluteMap
                            );
                        } else {
                            context.logger.info("No files to upload (all up to date)");
                        }
                    }
                    return convertToFilePathPairs(
                        startDocsRegisterResponse.uploadUrls,
                        docsWorkspace.absoluteFilePath,
                        sanitizedToAbsoluteMap
                    );
                }
            },
            registerApi: registerApiToFdr,
            onApiRegistrationQueued:
                dynamicIrWorkerPool != null
                    ? ({ workspace, snippetsConfig }) => startDynamicIRs({ workspace, snippetsConfig })
                    : undefined,
            // Every API's IR is built by now, and pending registrations hold their own copies. Drop the
            // IRs cached for validation so they don't stay on the heap through registration.
            onNavigationTreeBuilt: () => {
                for (const ossWorkspace of ossWorkspaces) {
                    ossWorkspace.disableResultCaching();
                }
            },
            buildTranslatedApiDefinitions,
            targetAudiences,
            docsVisibility
        });

        context.logger.info("Resolving docs definition...");
        const resolveStart = performance.now();
        let docsDefinition = await resolver.resolve().catch(async (error: unknown) => {
            // Stop and settle any dynamic IRs started during navigation before surfacing the failure.
            await dynamicIrWorkerPool?.terminate();
            await Promise.allSettled(startedDynamicIRs);
            throw error;
        });
        const resolveTime = performance.now() - resolveStart;

        if (docsWorkspace.config.settings?.substituteEnvVars) {
            context.logger.debug("Applying environment variable substitution to docs definition...");
            // Exclude jsFiles from env var substitution to avoid conflicts with JS/TS template literals
            const { jsFiles, ...docsWithoutJsFiles } = docsDefinition;
            const substitutedDocs = replaceEnvVariables(
                docsWithoutJsFiles,
                { onError: (e) => context.failAndThrow(undefined, e, { code: CliError.Code.EnvironmentError }) },
                { substituteAsEmpty: false, keep: getProfileVarNames(docsWorkspace.config.profiles) }
            );
            docsDefinition = { ...substitutedDocs, jsFiles };
        }

        const pageCount = Object.keys(docsDefinition.pages).length;
        const apiWorkspaceCount = apiWorkspaces.length;
        const resolveMemory = process.memoryUsage();
        context.logger.info(
            `Resolved docs definition in ${resolveTime.toFixed(0)}ms: ${pageCount} pages${apiWorkspaceCount ? `, ${apiWorkspaceCount} API workspaces` : ""}`
        );
        context.logger.debug(
            `Memory after resolve: RSS=${(resolveMemory.rss / 1024 / 1024).toFixed(2)}MB, Heap=${(resolveMemory.heapUsed / 1024 / 1024).toFixed(2)}MB`
        );

        // A site whose navigation renders no page — no markdown, and APIs with no endpoints, webhooks,
        // channels or type pages (a spec Fern could not turn into endpoints is the usual cause) — would
        // serve only its 404 page, so it is refused here rather than published.
        if (pageCount === 0 && countNavigationPages(docsDefinition.config.root) === 0) {
            await dynamicIrWorkerPool?.terminate();
            await Promise.allSettled(startedDynamicIRs);
            return context.failAndThrow(emptyDocsSiteMessage({ apiWorkspaceCount }), undefined, {
                code: apiWorkspaceCount > 0 ? CliError.Code.ValidationError : CliError.Code.ConfigError
            });
        }

        // A guest token cannot read the drop site's published pages from FDR (it only gets
        // the publish routes), so the comparison would always be skipped with a confusing
        // "FDR returned 403" warning. A drop site is throwaway, so there is nothing to protect.
        const missingRedirects =
            token.type === "guest"
                ? []
                : await validateMissingRedirects({
                      workspace: docsWorkspace,
                      docsDefinition,
                      instanceUrl: domain,
                      token: token.value,
                      logger: context.logger
                  });
        logViolations({
            context,
            violations: missingRedirects,
            logWarnings: true,
            logSummary: false,
            logBreadcrumbs: false
        });
        if (missingRedirects.some((violation) => violation.severity === "error")) {
            doUnlock();
            return context.failAndThrow("Failed to publish docs.", "Some removed pages have no redirect.", {
                code: CliError.Code.ValidationError
            });
        }

        if (docsRegistrationId == null && deployMode !== "ledger") {
            doUnlock();
            return context.failAndThrow("Failed to publish docs.", "Docs registration ID is missing.", {
                code: CliError.Code.InternalError
            });
        }

        // ── Build ledger git provenance ──
        const ledgerGit: DocsPublishGitInput | undefined =
            ciSource?.repo != null && ciSource?.branch != null
                ? {
                      repoUrl: normalizeRepoUrlToHttps(ciSource.repo, ciSource.type),
                      branch: ciSource.branch,
                      commitSha: ciSource.commitSha
                  }
                : undefined;

        // ── Publish helpers ──────────────────────────────────────────
        const runLegacyPublish = async (): Promise<void> => {
            if (docsRegistrationId == null) {
                return;
            }
            context.logger.debug("Publishing docs to FDR...");
            const publishStart = performance.now();
            await fdr.docs.v2.write.finishDocsRegister({
                docsRegistrationId,
                docsDefinition,
                excludeApis,
                ...(isBasepathAware && !preview && { basepathAware: true })
            });
            const publishTime = performance.now() - publishStart;
            context.logger.debug(`Docs published to FDR in ${publishTime.toFixed(0)}ms`);
        };

        const runLedgerPublish = async (): Promise<void> => {
            if (preview) {
                const previewResult = await publishDocsViaLedgerPreview({
                    docsDefinition,
                    organization,
                    basePath,
                    previewId: previewId != null ? sanitizePreviewId(previewId) : previewId,
                    git: ledgerGit,
                    token: token.value,
                    fdrOrigin,
                    headers,
                    context,
                    apiDefinitions: apiDefinitionCollector,
                    fileManifest: Object.keys(ledgerFileManifest).length > 0 ? ledgerFileManifest : undefined,
                    filePaths: ledgerFilePaths.size > 0 ? ledgerFilePaths : undefined,
                    fileIdToPath: ledgerFileIdToPath.size > 0 ? ledgerFileIdToPath : undefined,
                    editThisPage,
                    resolver,
                    globalTheme: ledgerGlobalTheme
                });
                if (deployMode === "ledger") {
                    urlToOutput = previewResult.previewUrl;
                }
                context.logger.debug(`[ledger] Preview deployment created: ${previewResult.deploymentId}`);
            } else {
                const source = uploadSource ? await readDocsSource(docsWorkspace, context) : undefined;
                const ledgerResult = await publishDocsViaLedger({
                    docsDefinition,
                    publishStartedAt,
                    organization,
                    domain,
                    basepath: basePath,
                    basepathAware: isBasepathAware,
                    previewId,
                    customDomains,
                    git: ledgerGit,
                    token: token.value,
                    fdrOrigin,
                    headers,
                    context,
                    apiDefinitions: apiDefinitionCollector,
                    fileManifest: Object.keys(ledgerFileManifest).length > 0 ? ledgerFileManifest : undefined,
                    filePaths: ledgerFilePaths.size > 0 ? ledgerFilePaths : undefined,
                    fileIdToPath: ledgerFileIdToPath.size > 0 ? ledgerFileIdToPath : undefined,
                    editThisPage,
                    resolver,
                    source,
                    globalTheme: ledgerGlobalTheme
                });
                context.logger.debug(
                    `[ledger] Deployment ${ledgerResult.reusedDeployment ? "reused" : "created"}: ${ledgerResult.deploymentId}`
                );
                if (token.type === "guest") {
                    const outcome = readGuestPublishOutcome(ledgerResult);
                    if (outcome.claimUrl != null) {
                        const expiry =
                            outcome.expiresAt != null ? ` (expires ${outcome.expiresAt.toLocaleString()})` : "";
                        context.logger.info(
                            `Claim only this docs site (opens its banner's Claim): ${outcome.claimUrl}${expiry}`
                        );
                    }
                }
            }
        };

        // ── Execute publish path ─────────────────────────────────────
        // Each publish writes exactly one artifact — legacy or ledger — and
        // the read path is determined by the artifact type itself. A failure
        // of the selected path is a hard failure: the docs were not updated.
        if (deployMode === "ledger") {
            try {
                await runLedgerPublish();
            } catch (error) {
                throwIfCustomDomainBlocked(error, context);
                const detail = formatLedgerError(error);
                return context.failAndThrow("Failed to publish docs via ledger to " + domain + ": " + detail, error, {
                    code: CliError.Code.NetworkError
                });
            }
        } else if (docsRegistrationId != null) {
            try {
                await runLegacyPublish();
            } catch (error) {
                return context.failAndThrow("Failed to publish docs to " + domain, error, {
                    code: CliError.Code.NetworkError
                });
            }
        }

        // Register the translated API definitions for each locale. FDR keys API content
        // by apiDefinitionId, so each translated definition gets its own content-addressed
        // id; we map base -> translated ids per locale and rewrite the nav tree below.
        const translatedApiSpecsByLocale: Map<string, Map<string, TranslatedApiSpec>> = buildTranslatedApiDefinitions
            ? resolver.getTranslatedApiSpecs()
            : new Map();
        const translatedApiIdsByLocale = new Map<string, Map<string, string>>();
        if (translatedApiSpecsByLocale.size > 0) {
            context.logger.info(
                `Registering translated API definitions for ${translatedApiSpecsByLocale.size} locale(s)...`
            );
            for (const [locale, specsByBaseApiId] of translatedApiSpecsByLocale) {
                const idMap = new Map<string, string>();
                for (const [baseApiId, spec] of specsByBaseApiId) {
                    try {
                        const translatedApiId = await registerApiToFdr(spec);
                        // A content-addressed id identical to the base means this
                        // locale has no API translations; leave the nav untouched.
                        if (translatedApiId !== baseApiId) {
                            idMap.set(baseApiId, translatedApiId);
                        }
                    } catch (error) {
                        context.logger.warn(
                            `Failed to register translated API definition for locale "${locale}" ` +
                                `(API reference will render in the default language): ${String(error)}`
                        );
                    }
                }
                if (idMap.size > 0) {
                    translatedApiIdsByLocale.set(locale, idMap);
                }
            }
        }

        await dynamicIrWorkerPool?.terminate();

        // Register translated page content for each configured locale via the V2 endpoint.
        // In ledger mode, translations are handled by publishDocsViaLedger (above),
        // so this block only runs for the legacy mode.
        // In preview mode, register translations against the preview URL (not the production domain)
        // so that translated docs are visible in preview without overwriting production translations.
        const translationPages = resolver.getTranslationPages();
        const translationNavigationOverlays = resolver.getTranslationNavigationOverlays();
        const translationDomain = preview ? urlToOutput : domain;
        if (deployMode !== "ledger" && translationPages != null && Object.keys(translationPages).length > 0) {
            context.logger.info(`Registering translations for ${Object.keys(translationPages).length} locale(s)...`);
            await Promise.all(
                Object.entries(translationPages).map(async ([locale, localePages]) => {
                    try {
                        // Build a translated DocsDefinition by taking the base definition,
                        // overriding translated pages, and updating the nav tree to reflect
                        // any sidebar-title / slug frontmatter in the translated pages.
                        //
                        // For each translated page, we apply the same transformations as default locale pages:
                        // 1. Resolve <Markdown src="..."/> and <Code src="..."/> snippet references
                        // 2. Transform @/ prefix imports to relative paths
                        // 3. Strip MDX comments to prevent leakage
                        // 4. Replace relative image paths with file IDs (using base page path for resolution)
                        // 5. Preserve editThisPageUrl/editThisPageLaunch from the base page
                        const collectedFileIds = resolver.getCollectedFileIds();
                        const docsWorkspacePath = resolver.getDocsWorkspacePath();
                        const markdownFilesToPathName = resolver.getMarkdownFilesToPathName();

                        // Create a locale-aware file loader that prefers translated snippets
                        // (e.g., translations/zh/snippets/foo.mdx) over base snippets.
                        const resolveLocalePath = async (filepath: AbsoluteFilePath): Promise<AbsoluteFilePath> => {
                            const relPath = relative(docsWorkspacePath, filepath);
                            const translatedPath = resolve(
                                docsWorkspacePath,
                                RelativeFilePath.of(`translations/${locale}/${relPath}`)
                            );
                            return (await doesPathExist(translatedPath)) ? translatedPath : filepath;
                        };

                        const localeAwareMarkdownLoader = async (filepath: AbsoluteFilePath): Promise<string> => {
                            const pathToRead = await resolveLocalePath(filepath);
                            const raw = await readFile(pathToRead, "utf-8");
                            // Strip frontmatter (---\n...\n---) from snippet files
                            const fmMatch = raw.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/);
                            return fmMatch != null ? raw.slice(fmMatch[0].length) : raw;
                        };

                        const localeAwareFileLoader = async (filepath: AbsoluteFilePath): Promise<string> => {
                            const pathToRead = await resolveLocalePath(filepath);
                            return readFile(pathToRead, "utf-8");
                        };

                        const translatedPageEntries = await Promise.all(
                            Object.entries(localePages).map(async ([path, rawMarkdown]) => {
                                try {
                                    const basePage = docsDefinition.pages[path as DocsV1Write.PageId];
                                    const absolutePathToMarkdownFile = resolve(
                                        docsWorkspacePath,
                                        RelativeFilePath.of(path)
                                    );

                                    // Resolve <Markdown src="..."/> snippets (must happen before image processing).
                                    // Uses locale-aware loader to prefer translated snippets when available.
                                    const { markdown: markdownResolved } = await replaceReferencedMarkdown({
                                        markdown: rawMarkdown,
                                        absolutePathToFernFolder: docsWorkspacePath,
                                        absolutePathToMarkdownFile,
                                        context,
                                        markdownLoader: localeAwareMarkdownLoader
                                    });

                                    // Resolve <Code src="..."/> references (also locale-aware)
                                    const codeResolved = await replaceReferencedCode({
                                        markdown: markdownResolved,
                                        absolutePathToFernFolder: docsWorkspacePath,
                                        absolutePathToMarkdownFile,
                                        context,
                                        fileLoader: localeAwareFileLoader
                                    });

                                    // Transform @/ prefix imports to relative paths
                                    const importsResolved = transformAtPrefixImports({
                                        markdown: codeResolved,
                                        absolutePathToFernFolder: docsWorkspacePath,
                                        absolutePathToMarkdownFile,
                                        context
                                    });

                                    // Strip MDX comments
                                    let processedMarkdown = stripMdxComments(importsResolved);

                                    // Replace image paths using the base page's location for resolution
                                    // (translated pages reference the same images as the default locale)
                                    processedMarkdown = replaceImagePathsAndUrls(
                                        processedMarkdown,
                                        collectedFileIds,
                                        markdownFilesToPathName,
                                        {
                                            absolutePathToMarkdownFile,
                                            absolutePathToFernFolder: docsWorkspacePath
                                        },
                                        context
                                    );

                                    // Rewrite editThisPageUrl to point to the translated file
                                    let editThisPageUrl = basePage?.editThisPageUrl;
                                    if (editThisPageUrl != null) {
                                        const fernPathPattern = `/fern/${path}`;
                                        const translatedPath = `/fern/translations/${locale}/${path}`;
                                        editThisPageUrl = editThisPageUrl.replace(
                                            fernPathPattern,
                                            translatedPath
                                        ) as typeof editThisPageUrl;
                                    }
                                    return [
                                        path,
                                        {
                                            markdown: processedMarkdown,
                                            rawMarkdown: processedMarkdown,
                                            editThisPageUrl,
                                            editThisPageLaunch: basePage?.editThisPageLaunch
                                        }
                                    ] as const;
                                } catch (pageError) {
                                    context.logger.warn(
                                        `Failed to process translated page "${path}" for locale "${locale}": ${String(pageError)}. Falling back to base page.`
                                    );
                                    return undefined;
                                }
                            })
                        );

                        const successfulTranslatedPageEntries = translatedPageEntries.filter(
                            (entry): entry is NonNullable<typeof entry> => entry != null
                        );
                        const translatedPages = {
                            ...docsDefinition.pages,
                            ...Object.fromEntries(successfulTranslatedPageEntries)
                        };
                        let updatedRoot = applyTranslatedFrontmatterToNavTree(
                            docsDefinition.config.root,
                            // localePages is Record<RelativeFilePath, string> (path -> raw markdown)
                            localePages as Record<string, string>,
                            context
                        );

                        // Apply navigation overlay (translated display-names, titles, etc.)
                        const localeNavOverlay = translationNavigationOverlays?.[locale];
                        let translatedAnnouncement = docsDefinition.config.announcement;
                        let translatedNavbarLinks = docsDefinition.config.navbarLinks;
                        if (localeNavOverlay != null) {
                            updatedRoot = applyTranslatedNavigationOverlays(updatedRoot, localeNavOverlay);
                            translatedAnnouncement =
                                getTranslatedAnnouncement(localeNavOverlay) ?? translatedAnnouncement;
                            if (localeNavOverlay.navbarLinks != null) {
                                translatedNavbarLinks = localeNavOverlay.navbarLinks;
                            }
                        }

                        // Localize API reference content for this locale: patch the sidebar
                        // titles (while the nav still references the base apiDefinitionId),
                        // then repoint the nav's apiDefinitionId references at the translated
                        // definitions registered above.
                        const localeApiIdMap = translatedApiIdsByLocale.get(locale);
                        const translatedApiDefinitionIds = new Set<string>();
                        if (localeApiIdMap != null && localeApiIdMap.size > 0 && updatedRoot != null) {
                            const baseApisForTitles: Record<string, APIV1Read.ApiDefinition> = {};
                            const translatedApisForTitles: Record<string, APIV1Read.ApiDefinition> = {};
                            for (const [baseApiId, translatedApiId] of localeApiIdMap) {
                                const baseRead = readApiDefinitionsById.get(baseApiId);
                                const translatedRead = readApiDefinitionsById.get(translatedApiId);
                                if (baseRead != null) {
                                    baseApisForTitles[baseApiId] = baseRead;
                                }
                                if (translatedRead != null) {
                                    // Key by the base id so titles match the (still base-keyed) nav tree.
                                    translatedApisForTitles[baseApiId] = translatedRead;
                                }
                            }

                            // A translated spec that drifts from the base — a changed OpenAPI tag
                            // name (which derives subpackage/endpoint ids), a missing/added
                            // endpoint, or a changed path — produces an API whose nav nodes can't
                            // all be resolved against it. Repointing the nav at such a definition
                            // would make the docs renderer fail to resolve a node and 500. For those
                            // APIs we keep the nav pointed at the base (default-locale) definition,
                            // but still localize the sidebar titles we can match by locator.
                            const incompatibleApiIds = findIncompatibleTranslatedApiIds(
                                updatedRoot,
                                baseApisForTitles,
                                translatedApisForTitles
                            );
                            if (incompatibleApiIds.size > 0) {
                                context.logger.warn(
                                    `Translated API definition(s) [${Array.from(incompatibleApiIds).join(", ")}] for ` +
                                        `locale "${locale}" diverge from the default-locale spec (e.g. changed OpenAPI ` +
                                        `tag names, operationIds, or paths, or a missing/added endpoint), so they can't ` +
                                        `be fully matched to the navigation tree. Serving the default-locale API for ` +
                                        `those (localized sidebar titles are still applied where they can be matched). ` +
                                        `For fully localized API reference content, translate only human-readable text ` +
                                        `and keep tag names/operationIds/paths identical to the base spec.`
                                );
                            }
                            const rewritableApiIds = new Set(
                                Object.keys(translatedApisForTitles).filter((apiId) => !incompatibleApiIds.has(apiId))
                            );

                            // Work on a deep clone before the in-place id rewrite below, since
                            // locales run concurrently off the shared base nav tree. Title
                            // patching already clones, so only clone explicitly when it's skipped.
                            updatedRoot =
                                Object.keys(translatedApisForTitles).length > 0
                                    ? applyTranslatedApiTitlesToNavTree(
                                          updatedRoot,
                                          baseApisForTitles,
                                          translatedApisForTitles,
                                          { rewritableApiIds }
                                      )
                                    : structuredClone(updatedRoot);
                            for (const [baseApiId, translatedApiId] of localeApiIdMap) {
                                // Keep the base apiDefinitionId for incompatible APIs so the nav
                                // resolves against the base definition instead of the divergent one.
                                if (incompatibleApiIds.has(baseApiId)) {
                                    continue;
                                }
                                updateApiDefinitionIdInTree(updatedRoot, baseApiId, translatedApiId);
                                translatedApiDefinitionIds.add(translatedApiId);
                            }
                        }
                        updatedRoot = markUntranslatedNavNodesNoindex(updatedRoot, {
                            translatedPageIds: new Set(successfulTranslatedPageEntries.map(([path]) => path)),
                            translatedApiDefinitionIds
                        });

                        const translatedDefinition: DocsDefinition = {
                            ...docsDefinition,
                            pages: translatedPages,
                            config: {
                                ...docsDefinition.config,
                                root: updatedRoot,
                                announcement: translatedAnnouncement,
                                navbarLinks: translatedNavbarLinks,
                                settings: getTranslatedSettings(docsDefinition.config.settings, localeNavOverlay)
                            }
                        };
                        const pageCount = Object.keys(localePages).length;
                        context.logger.debug(
                            `Sending translation for locale "${locale}" (${pageCount} page${pageCount === 1 ? "" : "s"})`
                        );
                        // Use a raw fetch instead of the oRPC client to send `docsDefinition`
                        // (the live server expects that field; the published fdr-sdk still uses `content`).
                        const translationResponse = await fetch(`${fdrOrigin}/v2/registry/docs/translations/register`, {
                            method: "POST",
                            headers: {
                                "Content-Type": "application/json",
                                Authorization: `Bearer ${token.value}`,
                                ...headers // Include telemetry headers (X-CLI-Version, X-CI-Source, etc.)
                            },
                            body: JSON.stringify({
                                domain: translationDomain,
                                // Send customDomains in production so FDR fans the translation
                                // S3 write out across every URL the docs are published to.
                                // Skipped in preview because preview deploys to a single
                                // ephemeral URL with no custom-domain mirrors.
                                customDomains: preview ? [] : customDomains,
                                orgId: organization,
                                locale,
                                docsDefinition: translatedDefinition
                            })
                        });
                        if (!translationResponse.ok) {
                            const body = await translationResponse.text();
                            throw new Error(`HTTP ${translationResponse.status}: ${body}`);
                        }
                        context.logger.debug(`Registered translations for locale "${locale}"`);
                    } catch (error) {
                        context.logger.warn(`Failed to register translations for locale "${locale}": ${String(error)}`);
                    }
                })
            );
        }

        const url = wrapWithHttps(urlToOutput);
        await updateAiChatFromDocsDefinition({
            docsDefinition,
            isPreview: preview,
            context
        });

        const link = terminalLink(url, url);
        context.logger.info(chalk.green(`Published docs to ${link}`));
        return url;
    } catch (error) {
        doUnlock();
        throw error;
    } finally {
        deployLocked = false;
        process.removeListener("SIGINT", onSignal);
        process.removeListener("SIGTERM", onSignal);
        await dynamicIrWorkerPool?.terminate();
    }
}

// The server currently returns DocsV1Write.FileS3UploadUrl ({ uploadUrl, fileId }) objects
// as values in uploadUrls, but the oRPC contract types them as plain strings.
// These helpers handle both formats for forward compatibility.
function isLegacyUploadUrlObject(value: unknown): value is { uploadUrl: string; fileId: string } {
    return (
        typeof value === "object" &&
        value !== null &&
        "uploadUrl" in value &&
        typeof (value as { uploadUrl: unknown }).uploadUrl === "string" &&
        "fileId" in value &&
        typeof (value as { fileId: unknown }).fileId === "string"
    );
}

function extractUploadUrl(value: unknown): string {
    if (typeof value === "string") {
        return value;
    }
    if (isLegacyUploadUrlObject(value)) {
        return value.uploadUrl;
    }
    throw new Error(`Unexpected upload URL value: ${JSON.stringify(value)}`);
}

function extractFileId(key: string, value: unknown): DocsV1Write.FileId {
    if (isLegacyUploadUrlObject(value)) {
        return DocsV1Write.FileId(value.fileId);
    }
    return DocsV1Write.FileId(key);
}

async function uploadFiles(
    filesToUpload: Record<string, unknown>,
    docsWorkspacePath: AbsoluteFilePath,
    context: TaskContext,
    batchSize: number,
    sanitizedToAbsoluteMap: Map<string, AbsoluteFilePath>
): Promise<void> {
    const startTime = Date.now();
    const totalFiles = Object.keys(filesToUpload).length;
    context.logger.debug(`Start uploading ${totalFiles} files...`);
    const chunkedFilepathsToUpload = chunk(Object.entries(filesToUpload), batchSize);
    let filesUploaded = 0;
    for (const chunkedFilepaths of chunkedFilepathsToUpload) {
        await Promise.all(
            chunkedFilepaths.map(async ([key, urlValue]) => {
                // Use the mapping to get the original absolute path instead of reconstructing from sanitized key
                const absoluteFilePath =
                    sanitizedToAbsoluteMap.get(key) || resolve(docsWorkspacePath, RelativeFilePath.of(key));
                try {
                    const uploadUrl = extractUploadUrl(urlValue);
                    const mimeType = mime.lookup(absoluteFilePath);
                    await axios.put(uploadUrl, await readFile(absoluteFilePath), {
                        headers: {
                            "Content-Type": mimeType === false ? "application/octet-stream" : mimeType,
                            // Set max cache control for S3 uploads
                            "Cache-Control": "public, max-age=31536000, immutable"
                        }
                    });
                } catch (e) {
                    // file might not exist
                    context.failAndThrow(`Failed to upload ${absoluteFilePath}`, e, {
                        code: CliError.Code.NetworkError
                    });
                }
            })
        );
        const endTime = Date.now();
        filesUploaded += chunkedFilepaths.length;
        context.logger.debug(`Uploaded ${filesUploaded}/${totalFiles} files in ${endTime - startTime}ms`);
    }
    const endTime = Date.now();
    context.logger.debug(`Finished uploading ${totalFiles} files in ${endTime - startTime}ms`);
}

function convertToFilePathPairs(
    uploadUrls: Record<string, unknown>,
    docsWorkspacePath: AbsoluteFilePath,
    sanitizedToAbsoluteMap?: Map<string, AbsoluteFilePath>
): UploadedFile[] {
    const toRet: UploadedFile[] = [];
    for (const [key, urlValue] of Object.entries(uploadUrls)) {
        const relativeFilePath = RelativeFilePath.of(key);
        // Use the mapping to get the original absolute path instead of reconstructing from sanitized key
        const absoluteFilePath = sanitizedToAbsoluteMap?.get(key) || resolve(docsWorkspacePath, relativeFilePath);
        toRet.push({
            relativeFilePath,
            absoluteFilePath,
            fileId: extractFileId(key, urlValue)
        });
    }
    return toRet;
}

async function startDocsRegisterFailed(
    error: unknown,
    context: TaskContext,
    organization: string,
    domain: string,
    loginCommand: string,
    tokenType: FernToken["type"]
): Promise<never> {
    context.instrumentPostHogEvent({
        command: "docs-generation",
        properties: {
            error: JSON.stringify(error)
        }
    });

    const errorDetails = extractErrorDetails(error);
    context.logger.debug(
        `startDocsRegister failed for domain '${domain}', org '${organization}'. Error details:\n${JSON.stringify(errorDetails, undefined, 2)}`
    );

    const errorObj = error as Record<string, unknown>;
    const errorContent = errorObj?.content as Record<string, unknown> | undefined;
    if (errorContent?.reason === "status-code" && errorContent?.statusCode === 409) {
        throw new DocsPublishConflictError();
    }

    throwIfCustomDomainBlocked(error, context);

    if (tokenType === "guest") {
        const rejection = readGuestRejection(error);
        if (isGuestRejection(rejection)) {
            return context.failAndThrow(describeGuestRejection(rejection), undefined, {
                code: CliError.Code.AuthError,
                instructionsTopic: InstructionsTopic.NewSite
            });
        }
    }

    const authErrorMessage = getAuthenticationErrorMessage(error, organization, domain, loginCommand);
    if (authErrorMessage != null) {
        return context.failAndThrow(authErrorMessage, undefined, { code: CliError.Code.AuthError });
    }

    const errorType = errorObj?.error as string | undefined;
    switch (errorType) {
        case "InvalidCustomDomainError":
            return context.failAndThrow(
                `Your docs domain should end with ${process.env.DOCS_DOMAIN_SUFFIX ?? "docs.buildwithfern.com"}`,
                undefined,
                { code: CliError.Code.ConfigError }
            );
        case "InvalidDomainError":
            return context.failAndThrow(
                "Please make sure that none of your custom domains are not overlapping (i.e. one is a substring of another)",
                undefined,
                { code: CliError.Code.ConfigError }
            );
        case "UnauthorizedError":
            return context.failAndThrow(
                buildAuthFailureMessage(domain, organization, errorContent, loginCommand),
                undefined,
                {
                    code: CliError.Code.AuthError
                }
            );
        case "UserNotInOrgError":
            return context.failAndThrow(
                `You do not belong to organization '${organization}'. Please run '${loginCommand}' to ensure you are logged in with the correct account.\n\n` +
                    "Please ensure you have membership at https://dashboard.buildwithfern.com, and ask a team member for an invite if not.",
                undefined,
                { code: CliError.Code.AuthError }
            );
        case "UnavailableError":
            return context.failAndThrow(
                "Failed to publish docs. Please try again later or reach out to Fern support at support@buildwithfern.com.",
                undefined,
                { code: CliError.Code.NetworkError }
            );
        default:
            return context.failAndThrow("Failed to publish docs.", error, { code: CliError.Code.NetworkError });
    }
}

function getAuthenticationErrorMessage(
    error: unknown,
    organization: string,
    domain: string,
    loginCommand: string
): string | undefined {
    if (typeof error !== "object" || error == null) {
        return undefined;
    }
    const rawContent = (error as Record<string, unknown>).content;
    const content: Record<string, unknown> | undefined =
        typeof rawContent === "object" && rawContent != null ? (rawContent as Record<string, unknown>) : undefined;

    if (content?.reason === "status-code") {
        const statusCode = typeof content.statusCode === "number" ? content.statusCode : undefined;

        if (statusCode === 401 || statusCode === 403) {
            return buildAuthFailureMessage(domain, organization, content, loginCommand);
        }
    }

    return undefined;
}

function buildAuthFailureMessage(
    domain: string,
    organization: string,
    errorContent: Record<string, unknown> | undefined,
    loginCommand: string
): string {
    const { code, message } = extractServerError(errorContent);

    switch (code) {
        case "FORBIDDEN":
            return buildForbiddenMessage(domain, organization, message, loginCommand);
        case "UNAUTHORIZED":
            return buildUnauthorizedMessage(organization, message, loginCommand);
        case "INTERNAL_SERVER_ERROR":
            return `An internal server error occurred while publishing docs to '${domain}'. Please try again or reach out to support@buildwithfern.com for assistance.`;
        default:
            if (message != null) {
                return message;
            }
            return `Failed to publish docs to '${domain}'. Please reach out to support@buildwithfern.com for assistance.`;
    }
}

// FDR overloads FORBIDDEN for domain ownership, org membership, CLI permissions,
// and entitlement errors. Only org membership needs CLI-specific hints (fern login);
// all other FDR FORBIDDEN messages are already actionable with billing URLs and
// admin contact guidance, so we pass them through directly.
const FORBIDDEN_ORG_MEMBERSHIP_PATTERNS = ["does not belong to organization", "User does not belong"];

function buildForbiddenMessage(
    domain: string,
    organization: string,
    message: string | undefined,
    loginCommand: string
): string {
    if (message == null) {
        return `You do not have permission to publish docs to '${domain}' under organization '${organization}'.`;
    }

    if (FORBIDDEN_ORG_MEMBERSHIP_PATTERNS.some((pattern) => message.includes(pattern))) {
        return (
            `You are not a member of organization '${organization}'. ` +
            `Please run '${loginCommand}' to ensure you are logged in with the correct account.\n\n` +
            "Please ensure you have membership at https://dashboard.buildwithfern.com, and ask a team member for an invite if not."
        );
    }

    return message;
}

function buildUnauthorizedMessage(organization: string, message: string | undefined, loginCommand: string): string {
    if (message != null && message.includes("Invalid authorization token")) {
        return "Your authentication token is invalid or expired. " + `Please run '${loginCommand}' to re-authenticate.`;
    }

    return (
        `You are not authorized to publish docs under organization '${organization}'. ` +
        `Please run '${loginCommand}' to ensure you are logged in with the correct account.\n\n` +
        "Please ensure you have membership at https://dashboard.buildwithfern.com, and ask a team member for an invite if not."
    );
}

function extractServerError(content: Record<string, unknown> | undefined): {
    code: string | undefined;
    message: string | undefined;
} {
    if (content == null) {
        return { code: undefined, message: undefined };
    }

    const body = content.body as Record<string, unknown> | string | undefined;
    if (body != null && typeof body === "object") {
        const code = typeof body.code === "string" ? body.code : undefined;
        const message = typeof body.message === "string" ? body.message : undefined;
        return { code, message };
    }

    const message =
        typeof body === "string" && body.length > 0
            ? body
            : typeof content.errorMessage === "string"
              ? content.errorMessage
              : typeof content.message === "string"
                ? content.message
                : undefined;

    return { code: undefined, message };
}

function parseBasePath(domain: string): string | undefined {
    try {
        return new URL(wrapWithHttps(domain)).pathname;
    } catch (e) {
        return undefined;
    }
}

async function checkAndDownloadExistingSdkDynamicIRs({
    fdr,
    workspace,
    apiWorkspaces,
    organization,
    context,
    snippetsConfig
}: {
    fdr: FdrClient;
    workspace: FernWorkspace | undefined;
    apiWorkspaces: AbstractAPIWorkspace<unknown>[];
    organization: string;
    context: TaskContext;
    snippetsConfig: SnippetsConfig;
}): Promise<Record<string, DynamicIr> | undefined> {
    if (!workspace) {
        return undefined;
    }

    const snippetConfigWithVersions = await buildSnippetConfigurationWithVersions({
        fdr,
        generators: collectSnippetGeneratorCandidates({ workspace, apiWorkspaces, context }),
        snippetsConfig,
        context
    });

    if (Object.keys(snippetConfigWithVersions).length === 0) {
        context.logger.debug(`[SDK Dynamic IR] No snippet configs found, skipping S3 check`);
        return undefined;
    }

    try {
        const snippetConfig = Object.fromEntries(
            Object.entries(snippetConfigWithVersions).map(([lang, info]) => [
                lang,
                { packageName: info.packageName, version: info.version }
            ])
        );
        const response = await fdr.api.register.checkSdkDynamicIrExists({
            orgId: CjsFdrSdk.OrgId(organization),
            snippetConfiguration: snippetConfig
        });

        const existingDynamicIrs = response.existingDynamicIrs ?? {};

        if (Object.keys(existingDynamicIrs).length === 0) {
            context.logger.debug("[SDK Dynamic IR] No existing SDK dynamic IRs found in S3");
            return undefined;
        }

        const result: Record<string, DynamicIr> = {};
        for (const [language, sdkDynamicIrDownload] of Object.entries(existingDynamicIrs ?? {})) {
            try {
                context.logger.debug(`Downloading existing SDK dynamic IR for ${language}...`);
                const downloadResponse = await fetch(sdkDynamicIrDownload.downloadUrl);
                if (downloadResponse.ok) {
                    const dynamicIR = (await downloadResponse.json()) as unknown;
                    result[language] = { dynamicIR };
                    context.logger.debug(`Successfully downloaded SDK dynamic IR for ${language}`);
                } else {
                    context.logger.warn(
                        `Failed to download SDK dynamic IR for ${language}: ${downloadResponse.status}`
                    );
                }
            } catch (error) {
                context.logger.warn(`Error downloading SDK dynamic IR for ${language}: ${error}`);
            }
        }

        return Object.keys(result).length > 0 ? result : undefined;
    } catch (error) {
        context.logger.debug(`Error checking for existing SDK dynamic IRs: ${error}`);
        return undefined;
    }
}
// normalize Go package names by stripping https:// prefix to match how upload keys are generated.
function normalizeGoPackageForLookup(repository: string): string {
    return repository.replace(/^https:\/\//, "");
}

/**
 * Resolves the package name a generator contributes snippets under, for matching
 * against `docs.yml` `snippets:` entries. Prefers the shared resolver (publish
 * target, then raw generator config); falls back to the dynamic generator output
 * config for repo-URL-keyed languages (go, swift).
 */
export function getDocsSnippetPackageName({
    generatorInvocation,
    dynamicGeneratorConfig
}: {
    generatorInvocation: generatorsYml.GeneratorInvocation;
    dynamicGeneratorConfig: dynamic.GeneratorConfig | undefined;
}): string | undefined {
    let packageName = resolveSnippetPackageName(generatorInvocation);

    if (packageName == null && dynamicGeneratorConfig?.outputConfig.type === "publish") {
        const publishInfo = dynamicGeneratorConfig.outputConfig.value;
        switch (publishInfo.type) {
            case "npm":
            case "nuget":
            case "pypi":
            case "rubygems":
            case "crates":
                packageName = publishInfo.packageName;
                break;
            case "maven":
                packageName = publishInfo.coordinate;
                break;
            case "go":
            case "swift":
                packageName = publishInfo.repoUrl;
                break;
        }
    }

    if (packageName == null || packageName === "") {
        return undefined;
    }

    // Normalize Go package names to strip https:// prefix,
    // matching how snippetConfiguration values are normalized
    if (generatorInvocation.language === "go") {
        return normalizeGoPackageForLookup(packageName);
    }
    return packageName;
}
async function buildSnippetConfigurationWithVersions({
    fdr,
    generators,
    snippetsConfig,
    context
}: {
    fdr: FdrClient;
    generators: generatorsYml.GeneratorInvocation[];
    snippetsConfig: SnippetsConfig;
    context: TaskContext;
}): Promise<Record<string, { packageName: string; version: string | undefined }>> {
    const result: Record<string, { packageName: string; version: string | undefined }> = {};

    const snippetConfigs: Array<{
        language: string;
        snippetName: string | undefined;
        explicitVersion: string | undefined;
    }> = [
        {
            language: "typescript",
            snippetName: snippetsConfig.typescriptSdk?.package ?? undefined,
            explicitVersion: snippetsConfig.typescriptSdk?.version ?? undefined
        },
        {
            language: "python",
            snippetName: snippetsConfig.pythonSdk?.package ?? undefined,
            explicitVersion: snippetsConfig.pythonSdk?.version ?? undefined
        },
        {
            language: "java",
            snippetName: snippetsConfig.javaSdk?.coordinate ?? undefined,
            explicitVersion: snippetsConfig.javaSdk?.version ?? undefined
        },
        {
            language: "go",
            // Normalize to match S3 upload key format (github.com/owner/repo vs https://github.com/owner/repo)
            snippetName:
                snippetsConfig.goSdk?.githubRepo && normalizeGoPackageForLookup(snippetsConfig.goSdk?.githubRepo),
            explicitVersion: snippetsConfig.goSdk?.version ?? undefined
        },
        {
            language: "csharp",
            snippetName: snippetsConfig.csharpSdk?.package ?? undefined,
            explicitVersion: snippetsConfig.csharpSdk?.version ?? undefined
        },
        {
            language: "ruby",
            snippetName: snippetsConfig.rubySdk?.gem ?? undefined,
            explicitVersion: snippetsConfig.rubySdk?.version ?? undefined
        },
        {
            language: "php",
            snippetName: snippetsConfig.phpSdk?.package ?? undefined,
            explicitVersion: snippetsConfig.phpSdk?.version ?? undefined
        },
        {
            language: "swift",
            snippetName: snippetsConfig.swiftSdk?.package ?? undefined,
            explicitVersion: snippetsConfig.swiftSdk?.version ?? undefined
        },
        {
            language: "rust",
            snippetName: snippetsConfig.rustSdk?.package ?? undefined,
            explicitVersion: snippetsConfig.rustSdk?.version ?? undefined
        }
    ];

    for (const config of snippetConfigs) {
        if (!config.snippetName) {
            continue;
        }

        let version: string | undefined = config.explicitVersion ?? undefined;
        if (!version) {
            const versionResult = await computeSemanticVersionForLanguage({
                fdr,
                generators,
                language: config.language,
                snippetName: config.snippetName,
                context
            });
            version = versionResult?.version;
        }

        // Include the entry even if no version is available - the API will use the latest version
        result[config.language] = { packageName: config.snippetName, version };
        if (!version) {
            context.logger.debug(`[SDK Dynamic IR] ${config.language}: no version specified, will use latest`);
        }
    }

    return result;
}

/**
 * Picks the generator whose snippet package name matches the docs `snippets:` entry
 * (`snippetName`), so the semantic version is computed against the package the docs
 * actually request. When no generator resolves to `snippetName`, falls back to the
 * first generator with a registry publish target, preserving the historical behavior.
 */
export function selectVersionGeneratorForSnippet({
    generators,
    language,
    snippetName
}: {
    generators: generatorsYml.GeneratorInvocation[];
    language: string;
    snippetName: string;
}):
    | {
          generatorName: string;
          generatorPackage: string;
          githubRepository: string | undefined;
          matchesSnippetName: boolean;
          assumedFromSnippetName?: boolean;
      }
    | undefined {
    const normalize = (pkg: string) => (language === "go" ? normalizeGoPackageForLookup(pkg) : pkg);
    const toResult = (
        generatorInvocation: generatorsYml.GeneratorInvocation,
        generatorPackage: string,
        matchesSnippetName: boolean
    ) => ({
        generatorName: generatorInvocation.name,
        generatorPackage,
        githubRepository:
            generatorInvocation.outputMode.type === "githubV2"
                ? `${generatorInvocation.outputMode.githubV2.owner}/${generatorInvocation.outputMode.githubV2.repo}`
                : undefined,
        matchesSnippetName
    });

    const candidates = generators.filter((generatorInvocation) => generatorInvocation.language === language);
    const target = normalize(snippetName);
    for (const generatorInvocation of candidates) {
        const pkgName = resolveSnippetPackageName(generatorInvocation);
        if (pkgName != null && normalize(pkgName) === target) {
            return toResult(generatorInvocation, pkgName, true);
        }
    }
    for (const generatorInvocation of candidates) {
        const pkgName = generatorsYml.getPackageName({ generatorInvocation });
        if (pkgName != null) {
            return toResult(generatorInvocation, pkgName, false);
        }
    }
    const sole = getSoleUnnamedGenerator(candidates);
    if (sole != null) {
        return { ...toResult(sole, snippetName, true), assumedFromSnippetName: true };
    }
    return undefined;
}

/**
 * Generators eligible to supply docs snippets for an API section. The section's own
 * generators.yml comes first; generators from the other API workspaces in the fern folder
 * follow, because SDKs are commonly generated from one workspace (e.g. `apis/unified`)
 * while the docs reference a docs-only workspace (e.g. `apis/waves-v4`) with no groups.
 */
export function collectSnippetGeneratorCandidates({
    workspace,
    apiWorkspaces,
    context
}: {
    workspace: FernWorkspace;
    apiWorkspaces: AbstractAPIWorkspace<unknown>[];
    context: TaskContext;
}): generatorsYml.GeneratorInvocation[] {
    const own = workspace.generatorsConfiguration?.groups.flatMap((group) => group.generators) ?? [];
    const others = apiWorkspaces.filter((candidate) => candidate.workspaceName !== workspace.workspaceName);
    const borrowed = others.flatMap(
        (candidate) =>
            candidate.generatorsConfiguration?.groups.flatMap((group) =>
                group.generators.map((generatorInvocation) => ({ generatorInvocation, from: candidate.workspaceName }))
            ) ?? []
    );
    if (own.length === 0) {
        context.logger.debug(
            `[SDK Dynamic IR] API workspace "${workspace.workspaceName ?? ""}" has no SDK generators in its generators.yml${workspace.generatorsConfiguration == null ? " (none loaded)" : ""}; ${borrowed.length > 0 ? `considering ${borrowed.length} generator(s) from ${[...new Set(borrowed.map((b) => b.from))].join(", ")}` : `no other API workspace in the fern folder has generators either (${others.length} other workspace(s))`}`
        );
    }
    return [...own, ...borrowed.map((b) => b.generatorInvocation)];
}

/**
 * When a language has exactly one generator and nothing in its publish target or
 * config names the package (e.g. a github-only TypeScript SDK — the npm name only
 * lives in the `output: npm:` block), the docs `snippets:` entry is the only
 * source of truth for the package name, so that generator is taken as the match.
 */
export function getSoleUnnamedGenerator(
    candidates: generatorsYml.GeneratorInvocation[]
): generatorsYml.GeneratorInvocation | undefined {
    const [only] = candidates;
    if (candidates.length !== 1 || only == null) {
        return undefined;
    }
    return resolveSnippetPackageName(only) == null ? only : undefined;
}

/**
 * Like {@link getSoleUnnamedGenerator}, but the API section's own generators.yml wins: a
 * generator borrowed from a sibling API workspace doesn't make the section's own one ambiguous.
 */
export function getSoleUnnamedSnippetGenerator({
    language,
    ownGenerators,
    candidates
}: {
    language: string;
    ownGenerators: generatorsYml.GeneratorInvocation[];
    candidates: generatorsYml.GeneratorInvocation[];
}): generatorsYml.GeneratorInvocation | undefined {
    const ofLanguage = (generators: generatorsYml.GeneratorInvocation[]) =>
        generators.filter((generatorInvocation) => generatorInvocation.language === language);
    const own = ofLanguage(ownGenerators);
    return getSoleUnnamedGenerator(own.length > 0 ? own : ofLanguage(candidates));
}

/**
 * Maps each namespaced spec's top-level `fernFilepath` part (the importer camelCases the namespace,
 * e.g. `messaging/bulk-messages` → `messagingBulkMessages`) to its generators.yml `namespace:`, so the
 * CLI dynamic snippets mount commands the way the runtime's `spec_under` does.
 */
export function getCliSnippetNamespaces(specs: ReadonlyArray<object>): Record<string, string> | undefined {
    const namespaces: Record<string, string> = {};
    for (const spec of specs) {
        const namespace = "namespace" in spec ? spec.namespace : undefined;
        if (typeof namespace === "string" && namespace.length > 0) {
            namespaces[camelCase(namespace)] = namespace;
        }
    }
    return Object.keys(namespaces).length > 0 ? namespaces : undefined;
}

export function withCliSnippetNamespaces({
    dynamicGeneratorConfig,
    language,
    namespaces
}: {
    dynamicGeneratorConfig: dynamic.GeneratorConfig | undefined;
    language: generatorsYml.GenerationLanguage | undefined;
    namespaces: Record<string, string> | undefined;
}): dynamic.GeneratorConfig | undefined {
    if (language !== "cli" || namespaces == null || dynamicGeneratorConfig == null) {
        return dynamicGeneratorConfig;
    }
    const customConfig = dynamicGeneratorConfig.customConfig;
    return {
        ...dynamicGeneratorConfig,
        customConfig: {
            ...(customConfig != null && typeof customConfig === "object" ? customConfig : {}),
            namespaces
        }
    };
}

export function describeGeneratorForSnippetLog(generatorInvocation: generatorsYml.GeneratorInvocation): string {
    const config = generatorInvocation.config;
    const configKeys = typeof config === "object" && config !== null ? Object.keys(config).join(",") : "none";
    return `${generatorInvocation.name} (language=${generatorInvocation.language ?? "unknown"}, output=${generatorInvocation.outputMode.type}, publish-target=${generatorsYml.getPackageName({ generatorInvocation }) ?? "none"}, config keys=[${configKeys}])`;
}

async function computeSemanticVersionForLanguage({
    fdr,
    generators,
    language,
    snippetName,
    context
}: {
    fdr: FdrClient;
    generators: generatorsYml.GeneratorInvocation[];
    language: string;
    snippetName: string;
    context: TaskContext;
}): Promise<{ version: string; generatorPackage: string } | undefined> {
    let fdrLanguage: CjsFdrSdk.sdks.Language;
    switch (language) {
        case "csharp":
            fdrLanguage = "Csharp";
            break;
        case "go":
            fdrLanguage = "Go";
            break;
        case "java":
            fdrLanguage = "Java";
            break;
        case "python":
            fdrLanguage = "Python";
            break;
        case "ruby":
            fdrLanguage = "Ruby";
            break;
        case "typescript":
            fdrLanguage = "TypeScript";
            break;
        case "php":
            fdrLanguage = "Php";
            break;
        case "swift":
            fdrLanguage = "Swift";
            break;
        default:
            return undefined;
    }

    const selected = selectVersionGeneratorForSnippet({ generators, language, snippetName });

    if (selected == null) {
        const sameLanguage = generators.filter((generatorInvocation) => generatorInvocation.language === language);
        context.logger.debug(
            `[SDK Dynamic IR] ${language}: none of ${sameLanguage.length} ${language} generator(s) in generators.yml resolved a package name (checked publish target and generator config): ${sameLanguage.map(describeGeneratorForSnippetLog).join("; ") || "no generators for this language"}`
        );
        return undefined;
    }
    if (selected.assumedFromSnippetName) {
        context.logger.debug(
            `[SDK Dynamic IR] ${language}: ${selected.generatorName} is the only ${language} generator and has no package name in config; assuming it publishes snippets package "${snippetName}"`
        );
    } else if (!selected.matchesSnippetName) {
        context.logger.debug(
            `[SDK Dynamic IR] ${language}: no generator resolved package "${snippetName}"; computing version against publish target "${selected.generatorPackage}" of ${selected.generatorName}`
        );
    }
    const { generatorPackage, githubRepository } = selected;

    try {
        const response = await fdr.sdks.computeSemanticVersion({
            githubRepository,
            language: fdrLanguage,
            package: generatorPackage
        });

        context.logger.debug(
            `[SDK Dynamic IR] ${language}: computed version ${response.version} for package "${generatorPackage}"`
        );
        return { version: response.version, generatorPackage };
    } catch (error) {
        context.logger.debug(`[SDK Dynamic IR] ${language}: error computing version: ${error}`);
        return undefined;
    }
}

async function generateLanguageSpecificDynamicIRs({
    workspace,
    apiWorkspaces,
    organization,
    context,
    snippetsConfig,
    skipLanguages = new Set(),
    pool
}: {
    workspace: FernWorkspace | undefined;
    apiWorkspaces: AbstractAPIWorkspace<unknown>[];
    organization: string;
    context: TaskContext;
    snippetsConfig: SnippetsConfig;
    skipLanguages?: Set<string>;
    pool?: DynamicIrWorkerPool;
}): Promise<(() => Record<string, DynamicIr>) | undefined> {
    const generatorJobs: DynamicIrGeneratorJob[] = [];

    if (!workspace) {
        return undefined;
    }

    let snippetConfiguration = {
        typescript: snippetsConfig.typescriptSdk?.package,
        python: snippetsConfig.pythonSdk?.package,
        java: snippetsConfig.javaSdk?.coordinate,
        // normalize Go package name to match generator package format for comparison logic
        go: snippetsConfig.goSdk?.githubRepo && normalizeGoPackageForLookup(snippetsConfig.goSdk?.githubRepo),
        csharp: snippetsConfig.csharpSdk?.package,
        ruby: snippetsConfig.rubySdk?.gem,
        php: snippetsConfig.phpSdk?.package,
        swift: snippetsConfig.swiftSdk?.package,
        rust: snippetsConfig.rustSdk?.package,
        cli: snippetsConfig.cliSdk?.package
    };

    const allGenerators = collectSnippetGeneratorCandidates({ workspace, apiWorkspaces, context });
    const ownGenerators = workspace.generatorsConfiguration?.groups.flatMap((group) => group.generators) ?? [];
    const cliNamespaces = getCliSnippetNamespaces(
        apiWorkspaces.find(
            (candidate): candidate is OSSWorkspace =>
                candidate instanceof OSSWorkspace && candidate.workspaceName === workspace.workspaceName
        )?.specs ?? []
    );
    if (cliNamespaces != null) {
        context.logger.debug(`[SDK Dynamic IR] cli namespaces: ${JSON.stringify(cliNamespaces)}`);
    }
    for (const generatorInvocation of allGenerators) {
        const dynamicGeneratorConfig = withCliSnippetNamespaces({
            dynamicGeneratorConfig: getDynamicGeneratorConfig({
                apiName: workspace.workspaceName ?? "",
                organization,
                generatorInvocation
            }),
            language: generatorInvocation.language,
            namespaces: cliNamespaces
        });
        let packageName = getDocsSnippetPackageName({ generatorInvocation, dynamicGeneratorConfig });

        if (!generatorInvocation.language) {
            continue;
        }

        // Skip languages that already have SDK dynamic IRs
        if (skipLanguages.has(generatorInvocation.language)) {
            context.logger.debug(
                `Skipping dynamic IR generation for ${generatorInvocation.language} (using existing SDK dynamic IR)`
            );
            continue;
        }

        const requestedPackage = snippetConfiguration[generatorInvocation.language];
        if (requestedPackage == null) {
            continue;
        }
        if (packageName == null) {
            const sole = getSoleUnnamedSnippetGenerator({
                language: generatorInvocation.language,
                ownGenerators,
                candidates: allGenerators
            });
            if (sole !== generatorInvocation) {
                context.logger.debug(
                    `[SDK Dynamic IR] ${generatorInvocation.language}: ${describeGeneratorForSnippetLog(generatorInvocation)} has no resolvable package name, cannot match snippets package "${requestedPackage}"`
                );
                continue;
            }
            context.logger.debug(
                `[SDK Dynamic IR] ${generatorInvocation.language}: ${describeGeneratorForSnippetLog(generatorInvocation)} is the only ${generatorInvocation.language} generator and has no package name in config; assuming it publishes snippets package "${requestedPackage}"`
            );
            packageName = requestedPackage;
        }
        if (requestedPackage !== packageName) {
            context.logger.debug(
                `[SDK Dynamic IR] ${generatorInvocation.language}: generator "${generatorInvocation.name}" package "${packageName}" does not match snippets package "${requestedPackage}"`
            );
            continue;
        }

        generatorJobs.push({
            language: generatorInvocation.language,
            smartCasing: generatorInvocation.smartCasing,
            smartCasingDigitWordBoundary: generatorInvocation.smartCasingDigitWordBoundary,
            packageName,
            dynamicGeneratorConfig
        });
    }

    const languagesWithDynamicIr = new Set<string>();
    const dynamicIRLoaders: Array<[language: string, load: () => unknown]> = [];
    for (const [language, load] of await generateDynamicIRs({ workspace, generatorJobs, context, pool })) {
        if (load != null) {
            dynamicIRLoaders.push([language, load]);
            languagesWithDynamicIr.add(language);
        } else {
            context.logger.debug(`Failed to create dynamic IR for ${language}`);
        }
    }

    for (const [language, packageName] of Object.entries(snippetConfiguration)) {
        if (language && packageName && !languagesWithDynamicIr.has(language) && !skipLanguages.has(language)) {
            context.logger.warn(
                getUnknownSnippetPackageWarning({
                    language,
                    packageName,
                    workspaceName: workspace.workspaceName,
                    otherApiWorkspaceCount: apiWorkspaces.length
                })
            );
        }
    }

    if (languagesWithDynamicIr.size > 0) {
        return () => {
            const languageSpecificIRs: Record<string, DynamicIr> = {};
            for (const [language, load] of dynamicIRLoaders) {
                // include metadata along with the dynamic IR
                languageSpecificIRs[language] = { dynamicIR: load() };
            }
            return languageSpecificIRs;
        };
    }

    return undefined;
}

/**
 * The warning for a docs `snippets:` entry that no sdk-gen build and no generator resolved to, so the docs have no
 * SDK snippets for that language.
 */
export function getUnknownSnippetPackageWarning({
    language,
    packageName,
    workspaceName,
    otherApiWorkspaceCount
}: {
    language: string;
    packageName: string;
    workspaceName: string | undefined;
    otherApiWorkspaceCount: number;
}): string {
    return `No ${language} SDK snippets for package \`${packageName}\`: no sdk-gen build was found, and no generator in the generators.yml of this fern folder (checked ${workspaceName ? `${workspaceName}/` : ""}generators.yml and the other ${otherApiWorkspaceCount} API workspace(s)) publishes that package.`;
}

/**
 * Generates each job's dynamic IR on a worker thread when a pool is available, falling back to
 * generating in-process (which reproduces any error and its logs) if the worker fails.
 */
async function generateDynamicIRs({
    workspace,
    generatorJobs,
    context,
    pool
}: {
    workspace: FernWorkspace;
    generatorJobs: DynamicIrGeneratorJob[];
    context: TaskContext;
    pool: DynamicIrWorkerPool | undefined;
}): Promise<Array<[language: string, load: (() => unknown) | undefined]>> {
    if (generatorJobs.length === 0) {
        return [];
    }
    if (pool != null) {
        try {
            const { results, logs } = await pool.run(workspace, generatorJobs);
            for (const [level, args] of logs) {
                context.logger.log(level, ...args);
            }
            return results.map(([language, gzippedJson]) => [
                language,
                gzippedJson == null ? undefined : () => parseDynamicIrResult(gzippedJson)
            ]);
        } catch (error) {
            if (pool.isTerminated) {
                throw error;
            }
            context.logger.debug(`Dynamic IR worker failed (${String(error)}); generating in-process`);
        }
    }
    return computeDynamicIRs({ workspace, generators: generatorJobs, context }).map(([language, dynamicIR]) => [
        language,
        dynamicIR == null ? undefined : () => dynamicIR
    ]);
}

async function uploadDynamicIRs({
    dynamicIRs,
    dynamicIRUploadUrls,
    context,
    apiId
}: {
    dynamicIRs: Record<string, DynamicIr>;
    dynamicIRUploadUrls: Record<string, DynamicIRUpload>;
    context: TaskContext;
    apiId: string;
}) {
    if (Object.keys(dynamicIRUploadUrls).length > 0) {
        for (const [language, source] of Object.entries(dynamicIRUploadUrls)) {
            const dynamicIR = dynamicIRs[language]?.dynamicIR;

            if (dynamicIR) {
                const jsonBody = JSON.stringify(dynamicIR);
                try {
                    const response = await fetch(source.uploadUrl, {
                        method: "PUT",
                        body: jsonBody,
                        headers: {
                            "Content-Type": "application/octet-stream",
                            "Content-Length": Buffer.byteLength(jsonBody, "utf8").toString()
                        }
                    });

                    if (response.ok) {
                        context.logger.debug(`Uploaded dynamic IR for ${apiId}:${language}`);
                    } else {
                        context.logger.warn(`Failed to upload dynamic IR for ${apiId}:${language}`);
                    }
                } catch (error) {
                    context.logger.warn(`Network error uploading dynamic IR for ${apiId}:${language}: ${error}`);
                }
            } else {
                context.logger.warn(`Could not find matching dynamic IR to upload for ${apiId}:${language}`);
            }
        }
    }
}

export async function updateAiChatFromDocsDefinition({
    docsDefinition,
    isPreview,
    context
}: {
    docsDefinition: DocsDefinition;
    isPreview: boolean;
    context: TaskContext;
}): Promise<void> {
    const location = docsDefinition.config.aiChatConfig?.location;
    if (location == null || location.length === 0 || isPreview) {
        return;
    }
    context.logger.warn(
        chalk.yellow(
            "`ai-search.location` in docs.yml is deprecated and ignored. Enable Ask Fern from the Fern dashboard instead, and remove `location` from docs.yml."
        )
    );
}

/**
 * Returns true when the error looks transient and is worth retrying
 * (no HTTP status, 429, or 5xx). Fails fast on client errors like
 * 400 (bad request), 401 (auth), 403 (forbidden).
 */
function isTransientError(error: unknown): boolean {
    const errorObj = error as Record<string, unknown>;
    const content = errorObj?.content as Record<string, unknown> | undefined;
    const status = (errorObj?.statusCode ?? content?.statusCode) as number | undefined;

    if (status == null) {
        return true;
    }
    return status === 429 || status >= 500;
}

function throwIfCustomDomainBlocked(error: unknown, context: TaskContext): void {
    const blocked = findCustomDomainBlockedMessage(error);
    if (blocked != null) {
        context.failAndThrow(formatCustomDomainRoutingNotice(blocked, "blocked"), undefined, {
            code: CliError.Code.ConfigError
        });
    }
}

/**
 * Extracts detailed error information from an FDR SDK error response.
 * This helps debug network/fetch failures by providing structured error details
 * including status codes, error messages, and any underlying cause information.
 */
function extractErrorDetails(error: unknown): Record<string, unknown> {
    const errorObj = error as Record<string, unknown>;
    const content = errorObj?.content as Record<string, unknown> | undefined;

    return {
        errorType: errorObj?.error,
        statusCode: errorObj?.statusCode ?? content?.statusCode,
        reason: content?.reason,
        errorMessage: content?.errorMessage ?? content?.message,
        body: content?.body,
        // Include any underlying error/cause information
        cause: content?.cause,
        // Include the raw error for complete debugging if needed
        rawError: error
    };
}

async function readDocsSource(docsWorkspace: DocsWorkspace, context: TaskContext): Promise<Buffer | undefined> {
    try {
        const archive = await buildDocsSourceArchive({ fernRoot: await findFernRoot(docsWorkspace.absoluteFilePath) });
        if (archive.type === "skipped") {
            context.logger.warn(
                `Not uploading your fern/ folder with the site: ${archive.reason}. Claiming still works, but connecting a GitHub repo won't add the folder to it.`
            );
            return undefined;
        }
        if (archive.unreadable.length > 0) {
            context.logger.warn(
                `Leaving ${archive.unreadable.length} unreadable file(s) out of the uploaded fern/ folder: ${archive.unreadable.slice(0, 5).join(", ")}`
            );
        }
        context.logger.info(
            `Uploading your fern/ folder (${archive.fileCount} files) with the site, so connecting a GitHub repo after claiming adds it there. Pass --no-source to skip.`
        );
        return archive.buffer;
    } catch (error) {
        context.logger.warn(`Not uploading your fern/ folder with the site: ${errorMessageOrString(error)}`);
        return undefined;
    }
}
