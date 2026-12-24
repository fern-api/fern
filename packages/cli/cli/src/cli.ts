#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import type { ReadStream, WriteStream } from "node:tty";
import { fromBinary, toBinary } from "@bufbuild/protobuf";
import { CodeGeneratorRequestSchema, CodeGeneratorResponseSchema } from "@bufbuild/protobuf/wkt";
import { getToken } from "@fern-api/auth";
import { logErrorMessage } from "@fern-api/cli-logger";
import { getOrCreateFernRunId } from "@fern-api/cli-telemetry";
import type { OutputFormat } from "@fern-api/cli-v2";
import {
    LinkCheckClient,
    LinkCheckError,
    LinkCheckFormatter,
    LinkIgnoreFilter,
    ProgressRenderer,
    runCliV2,
    SourceResolver
} from "@fern-api/cli-v2";
import {
    correctIncorrectDockerOrg,
    GENERATORS_CONFIGURATION_FILENAME,
    generatorsYml,
    getFernDirectory,
    INCORRECT_DOCKER_ORG,
    loadProjectConfig,
    PROJECT_CONFIG_FILENAME
} from "@fern-api/configuration-loader";
import { getFiddleOrigin } from "@fern-api/core";
import {
    ContainerRunner,
    errorMessageOrString,
    extractErrorMessage,
    haveSameNullishness,
    undefinedIfNullish,
    undefinedIfSomeNullish
} from "@fern-api/core-utils";
import { AbsoluteFilePath, cwd, doesPathExist, isURL, resolve } from "@fern-api/fs-utils";
import { formatBootstrapSummary, replayForget, replayInit, replayResolve, replayStatus } from "@fern-api/generator-cli";
import {
    getDefaultOrganizationName,
    initializeAPI,
    initializeDocs,
    initializeWithMintlify,
    initializeWithReadme,
    LoadOpenAPIStatus,
    loadOpenAPIFromUrl
} from "@fern-api/init";
import { LOG_LEVELS, LogLevel } from "@fern-api/logger";
import { askToLogin, getDashboardBaseUrl, login, logout } from "@fern-api/login";
import { type Project } from "@fern-api/project-loader";
import { protocGenFern } from "@fern-api/protoc-gen-fern";
import {
    isDynamicIrWorkerThread,
    registerDynamicIrWorkerEntrypoint,
    runDynamicIrWorkerThread
} from "@fern-api/remote-workspace-runner";
import { CliError, InstructionsTopic } from "@fern-api/task-context";
import { LAYOUTS } from "@fern-api/wizard";
import chalk from "chalk";
import getPort from "get-port";
import { Argv } from "yargs";
import { hideBin } from "yargs/helpers";
import yargs from "yargs/yargs";
import { CliContext } from "./cli-context/CliContext.js";
import { getLatestVersionOfCli } from "./cli-context/upgrade-utils/getLatestVersionOfCli.js";
import { GlobalCliOptions, loadProjectAndRegisterWorkspacesWithContext } from "./cliCommons.js";
import { addGeneratorCommands, addGetOrganizationCommand } from "./cliV2.js";
import { addGeneratorToWorkspaces } from "./commands/add-generator/addGeneratorToWorkspaces.js";
import { setupAgent } from "./commands/agent/setupAgent.js";
import { executeAutomationsGenerate } from "./commands/automations/generate/executeAutomationsGenerate.js";
import { listPreviewGroups } from "./commands/automations/listPreviewGroups.js";
import { executeAutomationsUpgrade } from "./commands/automations/upgrade/executeAutomationsUpgrade.js";
import { claimGuestSession } from "./commands/claim/claimGuestSession.js";
import { detect } from "./commands/detect/detect.js";
import { diff } from "./commands/diff/diff.js";
import { applyDocsBrand } from "./commands/docs-brand/applyDocsBrand.js";
import { previewDocsWorkspace } from "./commands/docs-dev/devDocsWorkspace.js";
import { parseDocsDevDuration } from "./commands/docs-dev/parseDocsDevDuration.js";
import { DEFAULT_DOCS_DEV_PORT, runDocsDevStop } from "./commands/docs-dev/stopDocsDevServer.js";
import { docsDiff } from "./commands/docs-diff/docsDiff.js";
import { exportDocs } from "./commands/docs-export/exportDocs.js";
import { generateLibraryDocs } from "./commands/docs-md-generate/generateLibraryDocs.js";
import { deleteDocsPreview } from "./commands/docs-preview/deleteDocsPreview.js";
import { listDocsPreview, parsePreviewListLimit } from "./commands/docs-preview/listDocsPreview.js";
import { deleteDocsTheme } from "./commands/docs-theme/deleteDocsTheme.js";
import { downloadDocsTheme } from "./commands/docs-theme/downloadDocsTheme.js";
import { exportDocsTheme } from "./commands/docs-theme/exportDocsTheme.js";
import { listDocsThemes } from "./commands/docs-theme/listDocsThemes.js";
import { rebuildDocsThemeSites } from "./commands/docs-theme/rebuildDocsThemeSites.js";
import { uploadDocsTheme } from "./commands/docs-theme/uploadDocsTheme.js";
import { checkDocsUrl } from "./commands/docs-url/checkDocsUrl.js";
import { downgrade } from "./commands/downgrade/downgrade.js";
import { generateOpenAPIForWorkspaces } from "./commands/export/generateOpenAPIForWorkspaces.js";
import { formatWorkspaces } from "./commands/format/formatWorkspaces.js";
import { parseGeneratorArg } from "./commands/generate/filterGenerators.js";
import { GenerationMode, generateAPIWorkspaces } from "./commands/generate/generateAPIWorkspaces.js";
import { generateDocsWorkspace } from "./commands/generate/generateDocsWorkspace.js";
import { generateDynamicIrForWorkspaces } from "./commands/generate-dynamic-ir/generateDynamicIrForWorkspaces.js";
import { generateFdrApiDefinitionForWorkspaces } from "./commands/generate-fdr/generateFdrApiDefinitionForWorkspaces.js";
import { generateIrForWorkspaces } from "./commands/generate-ir/generateIrForWorkspaces.js";
import { generateOpenApiToFdrApiDefinitionForWorkspaces } from "./commands/generate-openapi-fdr/generateOpenApiToFdrApiDefinitionForWorkspaces.js";
import { generateOpenAPIIrForWorkspaces } from "./commands/generate-openapi-ir/generateOpenAPIIrForWorkspaces.js";
import { compareOpenAPISpecs } from "./commands/generate-overrides/compareOpenAPISpecs.js";
import { writeOverridesForWorkspaces } from "./commands/generate-overrides/writeOverridesForWorkspaces.js";
import { initDocsFromStarter } from "./commands/init/initDocsFromStarter.js";
import { runInitWizard } from "./commands/init/runInitWizard.js";
import { installDependencies } from "./commands/install-dependencies/installDependencies.js";
import { instructions } from "./commands/instructions/instructions.js";
import { generateJsonschemaForWorkspaces } from "./commands/jsonschema/generateJsonschemaForWorkspace.js";
import { installMcpServer } from "./commands/mcp/installMcpServer.js";
import { MCP_CLIENTS, McpClient } from "./commands/mcp/mcpConfig.js";
import { mergeOpenAPIWithOverrides } from "./commands/merge/mergeOpenAPIWithOverrides.js";
import { mockServer } from "./commands/mock/mockServer.js";
import { checkOrganization, createOrganization } from "./commands/org/orgAvailability.js";
import {
    applyOrgBoundsToVersion,
    getOrgConfig,
    setOrgCliVersion,
    unsetOrgCliVersion,
    warnIfVersionOutsideOrgBounds
} from "./commands/org/orgConfig.js";
import { createOrgToken, listOrgTokens, revokeOrgToken } from "./commands/org/orgTokens.js";
import { registerWorkspacesV1 } from "./commands/register/registerWorkspacesV1.js";
import { registerWorkspacesV2 } from "./commands/register/registerWorkspacesV2.js";
import { resolveSpecsForWorkspaces } from "./commands/resolve-specs/resolveSpecsForWorkspaces.js";
import { addCustomTool, addHook } from "./commands/sdk-add-custom/addMcpCustomCode.js";
import { sdkDiffCommand } from "./commands/sdk-diff/sdkDiffCommand.js";
import { sdkMigrate } from "./commands/sdk-migrate/sdkMigrate.js";
import type { SdkPreviewResult, SdkPreviewSuccess } from "./commands/sdk-preview/sdkPreview.js";
import { sdkPreview, toSerializableSdkPreviewResult } from "./commands/sdk-preview/sdkPreview.js";
import { selfUpdate } from "./commands/self-update/selfUpdate.js";
import { testOutput } from "./commands/test/testOutput.js";
import { generateToken } from "./commands/token/token.js";
import { updateApiSpec } from "./commands/upgrade/updateApiSpec.js";
import { upgrade } from "./commands/upgrade/upgrade.js";
import { validateDocsBrokenLinks } from "./commands/validate/validateDocsBrokenLinks.js";
import { logMdxValidationResults, validateMdxFiles } from "./commands/validate/validateMdx.js";
import { validateWorkspaces } from "./commands/validate/validateWorkspaces.js";
import { whoami } from "./commands/whoami/whoami.js";
import { writeDefinitionForWorkspaces } from "./commands/write-definition/writeDefinitionForWorkspaces.js";
import { writeDocsDefinitionForProject } from "./commands/write-docs-definition/writeDocsDefinitionForProject.js";
import { FERN_CWD_ENV_VAR } from "./cwd.js";
import {
    ALLOW_OLD_CLI_VERSION_FLAG,
    hasOldCliVersionConsent,
    isOlderThanMinimumIsolatedCliVersion,
    MINIMUM_ISOLATED_CLI_VERSION
} from "./oldCliVersionGate.js";
import { rerunFernCliAtVersion } from "./rerunFernCliAtVersion.js";
import { resolveGroupGithubConfig } from "./resolveGroupGithubConfig.js";
import { RUNTIME } from "./runtime.js";
import { installProcessHandlers } from "./telemetry/processHandlers.js";
import { isSdkConfigInitEnabled } from "./utils/isSdkConfigInitEnabled.js";
import {
    getInvokedCommandName,
    isBareInit,
    isVersionQuery,
    isVersionRedirectionExempt
} from "./utils/versionRedirection.js";

// Node 26+ on Linux enables io_uring in libuv, which has a busy-loop bug that
// hangs the process. UV_USE_IO_URING must be set before Node starts (libuv
// reads it at init), so re-exec with it set. spawnSync doesn't use the event
// loop, so the broken io_uring backend cannot stall the re-exec.
if (
    process.platform === "linux" &&
    parseInt(process.versions.node.split(".")[0] ?? "0", 10) >= 26 &&
    process.env.UV_USE_IO_URING !== "0"
) {
    const result = spawnSync(process.execPath, process.argv.slice(1), {
        env: { ...process.env, UV_USE_IO_URING: "0" },
        stdio: "inherit"
    });
    if (result.signal) {
        process.kill(process.pid, result.signal);
    }
    process.exit(result.status ?? 1);
}

// libuv sizes its threadpool (async fs, zlib, dns) lazily on first use, so
// this takes effect as long as it runs before any async I/O. The default of 4
// is a bottleneck for the highly concurrent file reads in docs validation.
if (process.env.UV_THREADPOOL_SIZE == null) {
    process.env.UV_THREADPOOL_SIZE = "8";
}

if (isDynamicIrWorkerThread()) {
    runDynamicIrWorkerThread();
} else {
    registerDynamicIrWorkerEntrypoint(typeof __filename === "string" ? __filename : undefined);
    void runCli();
}

async function runCli() {
    // Shell completion must be fast and side-effect-free. When the shell
    // invokes `fern --get-yargs-completions …` we skip version redirection
    // (network call) and suppress upgrade notices so TAB never produces
    // extraneous output.
    const isCompletion = process.argv.includes("--get-yargs-completions");

    if (!isCompletion) {
        getOrCreateFernRunId();
    }

    const isLocal = process.argv.includes("--local");
    const cliContext = await CliContext.create(process.stdout, process.stderr, { isLocal });

    if (isCompletion) {
        cliContext.suppressUpgradeMessage();
    }

    // In packaged CLI runs, escaped errors (uncaughtException, unhandledRejection)
    // would otherwise exit without firing and flushing telemetry.
    installProcessHandlers(cliContext, { isLocal });

    const exit = async () => {
        await cliContext.exit();
    };

    if (RUNTIME.type === "node" && RUNTIME.parsedVersion != null && RUNTIME.parsedVersion >= 18) {
        const { setGlobalDispatcher, Agent } = await import("undici");
        setGlobalDispatcher(
            new Agent({ connect: { timeout: 2147483647 }, bodyTimeout: 0, headersTimeout: 2147483647 })
        );
    }

    if (process.env.HTTP_PROXY != null) {
        const { setGlobalDispatcher, ProxyAgent } = await import("undici");
        const proxyAgent = new ProxyAgent(process.env.HTTP_PROXY);
        setGlobalDispatcher(proxyAgent);
    }

    // eslint-disable-next-line @typescript-eslint/no-misused-promises
    process.on("SIGINT", async () => {
        cliContext.suppressUpgradeMessage();
        await exit();
    });

    try {
        const cwd = process.env[FERN_CWD_ENV_VAR];
        if (cwd != null) {
            process.chdir(cwd);
        }

        // Skip version redirection for shell completion (avoids a slow network
        // round-trip on every TAB press) and for commands that are exempt from
        // it (see VERSION_REDIRECTION_EXEMPT_COMMANDS).
        if (isCompletion || isVersionRedirectionExempt(process.argv)) {
            await tryRunCli(cliContext);
        } else {
            const versionOfCliToRun = await getIntendedVersionOfCli(cliContext);
            // Older CLIs upgrade through an unisolated npx, so upgrade away from them with this CLI
            // unless the user opted into running the older CLI.
            const isUpgradeFromOldCli =
                getInvokedCommandName(process.argv) === "upgrade" &&
                isOlderThanMinimumIsolatedCliVersion(versionOfCliToRun) &&
                !hasOldCliVersionConsent(process.argv.slice(2));
            // Printing the version doesn't need the older CLI, so answer here instead of running it.
            const isVersionQueryForOldCli =
                isVersionQuery(process.argv) &&
                isOlderThanMinimumIsolatedCliVersion(versionOfCliToRun) &&
                !hasOldCliVersionConsent(process.argv.slice(2));
            if (cliContext.environment.packageVersion === versionOfCliToRun || isUpgradeFromOldCli) {
                await tryRunCli(cliContext);
            } else if (isVersionQueryForOldCli) {
                cliContext.logger.info(versionOfCliToRun);
            } else {
                await rerunFernCliAtVersion({
                    version: versionOfCliToRun,
                    cliContext
                });
            }
        }
    } catch (error) {
        cliContext.failWithoutThrowing(undefined, error);
    }

    await exit();
}

async function tryRunCli(cliContext: CliContext) {
    const args = hideBin(process.argv);

    if (args[0] === "completion") {
        yargs(args)
            .scriptName(cliContext.environment.cliName)
            .completion("completion", "Generate shell completion script")
            .parse();
        return;
    }

    const cli: Argv<GlobalCliOptions> = yargs(args)
        .scriptName(cliContext.environment.cliName)
        .version(false)
        .completion("completion", "Generate shell completion script")
        .fail((message, error: unknown, argv) => {
            // if error is null, it's a yargs validation error
            if (error == null) {
                argv.showHelp();
                logErrorMessage({
                    message,
                    error: undefined,
                    logger: cliContext.logger,
                    instructionsTopic: InstructionsTopic.Index
                });
            }
        })
        .strict()
        .exitProcess(false)
        .command(
            "$0",
            false,
            (yargs) =>
                yargs
                    .option("version", {
                        describe: "Print current version",
                        alias: "v"
                    })
                    .version(false),
            (argv) => {
                if (argv.version != null) {
                    cliContext.logger.info(cliContext.environment.packageVersion);
                } else {
                    cli.showHelp();
                    cliContext.failAndThrow(undefined, undefined, { code: CliError.Code.ConfigError });
                }
            }
        )
        .option("log-level", {
            default: LogLevel.Info,
            choices: LOG_LEVELS
        })
        .option(ALLOW_OLD_CLI_VERSION_FLAG.slice(2), {
            boolean: true,
            description: `Run the CLI version pinned in fern.config.json even if it is older than ${MINIMUM_ISOLATED_CLI_VERSION}, which can run executables from the project directory`
        })
        .demandCommand()
        .recommendCommands();

    addDiffCommand(cli, cliContext);
    addSdkDiffCommand(cli, cliContext);
    addInitCommand(cli, cliContext);
    addTokenCommand(cli, cliContext);
    addAddCommand(cli, cliContext);
    addGenerateCommand(cli, cliContext);
    addIrCommand(cli, cliContext);
    addFdrCommand(cli, cliContext);
    addOpenAPIIrCommand(cli, cliContext);
    addResolveSpecsCommand(cli, cliContext);
    addDynamicIrCommand(cli, cliContext);
    addValidateCommand(cli, cliContext);
    addRegisterCommand(cli, cliContext);
    addRegisterV2Command(cli, cliContext);
    addLoginCommand(cli, cliContext);
    addLogoutCommand(cli, cliContext);
    addClaimCommand(cli, cliContext);
    addWhoamiCommand(cli, cliContext);
    addInstructionsCommand(cli, cliContext);
    addMcpCommand(cli, cliContext);
    addFormatCommand(cli, cliContext);
    addWriteDefinitionCommand(cli, cliContext);
    addDocsCommand(cli, cliContext);
    addMockCommand(cli, cliContext);
    addOverridesCommand(cli, cliContext);
    addWriteOverridesCommand(cli, cliContext); // Deprecated: use `fern overrides write` instead
    addTestCommand(cli, cliContext);
    addApiCommand(cli, cliContext);
    addSelfUpdateCommand(cli, cliContext);
    addUpgradeCommand({
        cli,
        cliContext,
        onRun: () => {
            cliContext.suppressUpgradeMessage();
        }
    });
    addDowngradeCommand(cli, cliContext);
    addGenerateJsonschemaCommand(cli, cliContext);
    addWriteDocsDefinitionCommand(cli, cliContext);
    addExportCommand(cli, cliContext);
    addReplayCommand(cli, cliContext);
    addBetaCommand(cli, cliContext);

    addSdkCommand(cli, cliContext);
    addAutomationsCommand(cli, cliContext);

    // CLI V2 Sanctioned Commands
    addGetOrganizationCommand(cli, cliContext);
    addGeneratorCommands(cli, cliContext);
    addOrgCommand(cli, cliContext);

    addAgentCommand(cli, cliContext);
    addDetectCommand(cli, cliContext);

    addProtocGenFernCommand(cli, cliContext);
    addInstallDependenciesCommand(cli, cliContext);

    cli.middleware(async (argv) => {
        cliContext.setLogLevel(argv["log-level"]);
        // This must run in global middleware, before version/debug logging and project loading can
        // write to stdout. At this point argv._ is yargs' resolved command path, and aliases have
        // already populated argv.output.
        const isSdkMigrateStdout = argv._[0] === "sdk" && argv._[1] === "migrate" && argv.output === "-";
        const isDocsLinkCheckMachineOutput =
            argv._[0] === "docs" &&
            argv._[1] === "link" &&
            argv._[2] === "check" &&
            (argv.output === "json" || argv.output === "csv");
        if ((argv as Record<string, unknown>).json === true || isSdkMigrateStdout || isDocsLinkCheckMachineOutput) {
            cliContext.enableJsonMode();
        }
        cliContext.logFernVersionDebug();
    });

    await cli.parse();
}

async function getIntendedVersionOfCli(cliContext: CliContext): Promise<string> {
    if (process.env.FERN_NO_VERSION_REDIRECTION === "true") {
        // Redirection is off (e.g. local dev builds), so we won't re-exec at the
        // org bounds — but still surface a warning if the running version is out
        // of range, otherwise enforcement would be silently invisible here.
        // `upgrade` is skipped: it is about to move the project off this version.
        const orgId = await getOrganization(cliContext);
        if (orgId != null && getInvokedCommandName(process.argv) !== "upgrade") {
            await warnIfVersionOutsideOrgBounds({
                cliContext,
                orgId,
                currentVersion: cliContext.environment.packageVersion
            });
        }
        return cliContext.environment.packageVersion;
    }
    const fernDirectory = await getFernDirectory();
    if (fernDirectory != null) {
        const projectConfig = await cliContext.runTask((context) =>
            loadProjectConfig({ directory: fernDirectory, context })
        );
        let intendedVersion: string;
        if (projectConfig.version === "*") {
            intendedVersion = cliContext.environment.packageVersion;
        } else if (projectConfig.version === "latest") {
            intendedVersion = await getLatestVersionOfCli({ cliEnvironment: cliContext.environment });
        } else {
            intendedVersion = projectConfig.version;
        }
        // Clamp to the org-level CLI version bounds (floor/ceiling) if set. Fails
        // open to the resolved version when bounds are unset or unreachable.
        return await applyOrgBoundsToVersion({
            cliContext,
            orgId: projectConfig.organization,
            intendedVersion
        });
    }
    return getLatestVersionOfCli({ cliEnvironment: cliContext.environment });
}

async function getOrganization(cliContext: CliContext): Promise<string | undefined> {
    const fernDirectory = await getFernDirectory();
    if (fernDirectory != null) {
        const projectConfig = await cliContext.runTask((context) =>
            loadProjectConfig({ directory: fernDirectory, context })
        );
        return projectConfig.organization;
    }
    return undefined;
}

function addInitCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command(
        "init",
        "Initialize a Fern API (on its own in a terminal, starts the setup wizard)",
        (yargs) =>
            yargs
                .option("api", {
                    boolean: true,
                    description: "Initialize an api."
                })
                .option("docs", {
                    boolean: true,
                    description: "Initialize a docs website."
                })
                .option("organization", {
                    alias: "org",
                    type: "string",
                    description: "Organization name"
                })
                .option("openapi", {
                    type: "string",
                    description: "Filepath or url to an existing OpenAPI spec"
                })
                .option("fern-definition", {
                    boolean: true,
                    description: "Initialize with a sample Fern Definition instead of an OpenAPI spec"
                })
                .option("grpc", {
                    boolean: true,
                    description:
                        "Initialize with a sample gRPC (.proto) API and a C# SDK, the only language with native gRPC output"
                })
                .option("proto", {
                    type: "string",
                    description:
                        "Filepath to an existing .proto file, or a directory of them, to initialize a gRPC API with a C# SDK"
                })
                .option("mintlify", {
                    type: "string",
                    description: "Migrate docs from Mintlify provided a path to a mint.json file"
                })
                .option("readme", {
                    type: "string",
                    description: "Migrate docs from Readme provided a URL to a Readme generated docs site"
                })
                .option("template", {
                    type: "string",
                    choices: LAYOUTS.map((layout) => layout.flag),
                    description: "With --docs, start from Fern's docs starter in this layout"
                })
                .option("guest", {
                    boolean: true,
                    default: false,
                    description:
                        "Run the setup wizard without a Fern account: docs and SDKs are published and generated under a temporary guest session, and the wizard ends with the link that claims them into your organization. On its own, in a terminal."
                }),
        async (argv) => {
            if (isBareInit(process.argv) && cliContext.isInteractive) {
                cliContext.instrumentPostHogEvent({
                    command: argv.guest ? "fern init --guest (wizard)" : "fern init (wizard)"
                });
                await runInitWizard({ cliContext, guest: argv.guest });
                return;
            }
            if (argv.guest) {
                // `fern init --guest` is a bare init, so it only gets here without a terminal (the wizard ran
                // above otherwise); any other flag next to --guest is the second case.
                return cliContext.failWithoutThrowing(
                    isBareInit(process.argv)
                        ? "--guest starts the setup wizard, which needs a terminal. In a script or an agent, run `fern init --organization <name>` and then `fern generate --guest`."
                        : "--guest only works on its own (`fern init --guest`), where it runs the setup wizard without a Fern account. To generate without an account in a project, run `fern generate --guest`.",
                    undefined,
                    { code: CliError.Code.ConfigError }
                );
            }
            if (argv.template != null && argv.docs !== true) {
                return cliContext.failWithoutThrowing("--template only works with --docs.", undefined, {
                    code: CliError.Code.ConfigError
                });
            }
            if (argv.organization == null) {
                const projectConfig = await getOrganization(cliContext);
                if (projectConfig != null) {
                    argv.organization = projectConfig;
                } else if (cliContext.isInteractive) {
                    argv.organization = await cliContext.getInput({
                        message: "Please enter your organization",
                        nonInteractiveError:
                            "--organization is required in non-interactive mode (stdin is not a TTY or CI is set). Example: fern init --organization acme"
                    });
                } else if ((await getToken()) == null) {
                    // Nothing to name the organization after (no prompt, no login), so an agent or script without an
                    // account can still get a project it can publish with `fern generate --guest`.
                    argv.organization = getDefaultOrganizationName(cwd());
                    cliContext.logger.info(
                        `No --organization given and no Fern login found; using ${chalk.bold(argv.organization)} from the directory name. Pass --organization to choose another.`
                    );
                }
                // Otherwise `createFernDirectoryAndWorkspace` (@fern-api/init) reads the organization from the login or
                // FERN_TOKEN.
            }
            if (argv.api != null && argv.docs != null) {
                return cliContext.failWithoutThrowing(
                    "Cannot specify both --api and --docs. Please choose one.",
                    undefined,
                    { code: CliError.Code.ConfigError }
                );
            } else if (argv.readme != null && argv.mintlify != null) {
                return cliContext.failWithoutThrowing(
                    "Cannot specify both --readme and --mintlify. Please choose one.",
                    undefined,
                    { code: CliError.Code.ConfigError }
                );
            } else if (argv.openapi != null && argv["fern-definition"] === true) {
                return cliContext.failWithoutThrowing(
                    "Cannot specify both --openapi and --fern-definition. Please choose one.",
                    undefined,
                    { code: CliError.Code.ConfigError }
                );
            } else if (argv.grpc === true && argv.proto != null) {
                return cliContext.failWithoutThrowing(
                    "Cannot specify both --grpc and --proto. Use --grpc for a sample API, or --proto to use your own.",
                    undefined,
                    { code: CliError.Code.ConfigError }
                );
            } else if (
                (argv.grpc === true || argv.proto != null) &&
                (argv.openapi != null ||
                    argv["fern-definition"] === true ||
                    argv.docs != null ||
                    argv.mintlify != null ||
                    argv.readme != null)
            ) {
                return cliContext.failWithoutThrowing(
                    "Cannot combine --grpc or --proto with --openapi, --fern-definition, --docs, --mintlify or --readme. Please choose one.",
                    undefined,
                    { code: CliError.Code.ConfigError }
                );
            } else if (argv.readme != null) {
                await cliContext.runTask(async (context) => {
                    await initializeWithReadme({
                        readmeUrl: argv.readme,
                        organization: argv.organization ?? "fern",
                        taskContext: context,
                        versionOfCli: await getLatestVersionOfCli({ cliEnvironment: cliContext.environment })
                    });
                });
            } else if (argv.docs === true && argv.template != null) {
                await initDocsFromStarter({
                    cliContext,
                    organization: argv.organization ?? "fern",
                    template: argv.template
                });
            } else if (argv.docs != null) {
                await cliContext.runTask(async (context) => {
                    await initializeDocs({
                        organization: argv.organization,
                        versionOfCli: await getLatestVersionOfCli({ cliEnvironment: cliContext.environment }),
                        taskContext: context,
                        openApi: argv.openapi,
                        useSdkConfig: isSdkConfigInitEnabled()
                    });
                });
            } else if (argv.mintlify != null) {
                await cliContext.runTask(async (taskContext) => {
                    await initializeWithMintlify({
                        pathToMintJson: argv.mintlify,
                        organization: argv.organization ?? "fern",
                        taskContext,
                        versionOfCli: await getLatestVersionOfCli({ cliEnvironment: cliContext.environment })
                    });
                });
            } else {
                const useFernDefinition = argv["fern-definition"] === true;
                const useGrpc = argv.grpc === true || argv.proto != null;
                // gRPC init only scaffolds generators.yml, so it always uses the generators.yml flow.
                const useSdkConfig = isSdkConfigInitEnabled() && !useFernDefinition && !useGrpc;
                let absoluteOpenApiPath: AbsoluteFilePath | undefined = undefined;
                let openApiUrl: string | undefined = undefined;
                let absoluteProtoPath: AbsoluteFilePath | undefined = undefined;
                if (argv.proto != null) {
                    if (isURL(argv.proto)) {
                        cliContext.failAndThrow(
                            "--proto does not support URLs. Download the .proto files and pass their path.",
                            undefined,
                            { code: CliError.Code.ConfigError }
                        );
                    }
                    absoluteProtoPath = AbsoluteFilePath.of(resolve(cwd(), argv.proto));
                    if (!(await doesPathExist(absoluteProtoPath))) {
                        cliContext.failAndThrow(`${absoluteProtoPath} does not exist`, undefined, {
                            code: CliError.Code.ConfigError
                        });
                    }
                }
                if (argv.openapi != null) {
                    if (isURL(argv.openapi)) {
                        openApiUrl = argv.openapi;
                        if (!useSdkConfig) {
                            const result = await loadOpenAPIFromUrl({ url: argv.openapi, logger: cliContext.logger });

                            if (result.status === LoadOpenAPIStatus.Failure) {
                                cliContext.failAndThrow(result.errorMessage, undefined, {
                                    code: CliError.Code.NetworkError
                                });
                            }

                            absoluteOpenApiPath = AbsoluteFilePath.of(result.filePath);
                        }
                    } else {
                        absoluteOpenApiPath = AbsoluteFilePath.of(resolve(cwd(), argv.openapi));
                    }
                    if (absoluteOpenApiPath != null && !(await doesPathExist(absoluteOpenApiPath))) {
                        cliContext.failAndThrow(`${absoluteOpenApiPath} does not exist`, undefined, {
                            code: CliError.Code.ConfigError
                        });
                    }
                }
                await cliContext.runTask(async (context) => {
                    await initializeAPI({
                        organization: argv.organization,
                        versionOfCli: await getLatestVersionOfCli({ cliEnvironment: cliContext.environment }),
                        context,
                        openApiPath: absoluteOpenApiPath,
                        openApiUrl,
                        useFernDefinition,
                        useSdkConfig,
                        includeDocs: argv.api == null && argv.grpc !== true && argv.proto == null,
                        useGrpc: argv.grpc === true,
                        protoPath: absoluteProtoPath
                    });
                });
            }
        }
    );
}

function addDiffCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command(
        "diff",
        "Diff two versions of an API",
        (yargs) =>
            yargs
                .option("from", {
                    string: true,
                    demandOption: true,
                    description: "The previous version of the API"
                })
                .option("to", {
                    string: true,
                    demandOption: true,
                    description: "The next version of the API"
                })
                .option("from-version", {
                    string: true,
                    description: "The previous version of the API (e.g. 1.1.0)"
                })
                .option("from-generator-version", {
                    string: true,
                    description: "The previous version of the generator (e.g. 1.1.0)"
                })
                .option("to-generator-version", {
                    string: true,
                    description: "The next version of the generator (e.g. 1.1.0)"
                })
                .option("quiet", {
                    boolean: true,
                    default: false,
                    alias: "q",
                    description: "Whether to suppress output written to stderr"
                })
                .middleware((argv) => {
                    if (!haveSameNullishness(argv.fromGeneratorVersion, argv.toGeneratorVersion)) {
                        throw new CliError({
                            message:
                                "Both --from-generator-version and --to-generator-version must be provided together, or neither should be provided",
                            code: CliError.Code.ValidationError
                        });
                    }
                }),
        async (argv) => {
            // Large IR files (>2 GB) can exceed Node's default heap limit.
            // If either file exceeds 1 GB and we haven't already re-spawned,
            // re-spawn with --max-old-space-size so that the full IR can be
            // parsed and validated in memory.
            if (process.env.__FERN_DIFF_HEAP_RESPAWNED == null) {
                const fs = await import("node:fs");
                const ONE_GB = 1024 * 1024 * 1024;
                const fromPath = resolve(cwd(), argv.from);
                const toPath = resolve(cwd(), argv.to);
                const fromSize = fs.statSync(fromPath, { throwIfNoEntry: false })?.size ?? 0;
                const toSize = fs.statSync(toPath, { throwIfNoEntry: false })?.size ?? 0;

                if (fromSize > ONE_GB || toSize > ONE_GB) {
                    const { spawnSync } = await import("child_process");
                    const HEAP_SIZE_MB = 8192;
                    const child = spawnSync(
                        process.execPath,
                        [`--max-old-space-size=${HEAP_SIZE_MB}`, ...process.execArgv, ...process.argv.slice(1)],
                        {
                            env: { ...process.env, __FERN_DIFF_HEAP_RESPAWNED: "1" },
                            stdio: "inherit"
                        }
                    );
                    await cliContext.exit({ code: child.status ?? 1 });
                    return;
                }
            }

            const fromVersion = undefinedIfNullish(argv.fromVersion);
            const generatorVersions = undefinedIfSomeNullish({
                from: argv.fromGeneratorVersion,
                to: argv.toGeneratorVersion
            });

            const result = await diff({
                context: cliContext,
                from: argv.from,
                to: argv.to,
                fromVersion,
                generatorVersions
            });
            if (fromVersion != null) {
                // If the user specified the --from-version flag, we write the full
                // JSON object to stdout.
                const { errors, ...rest } = result;
                cliContext.logger.info(JSON.stringify(rest));
            }
            if (!argv.quiet && result.errors.length > 0) {
                cliContext.stderr.info(result.errors.join("\n"));
            }
            const code = result.bump === "major" ? 1 : 0;
            await cliContext.exit({ code });
        }
    );
}

function addSdkDiffCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command(
        "sdk-diff <from-dir> <to-dir>",
        false,
        (yargs) =>
            yargs
                .positional("from-dir", {
                    type: "string",
                    demandOption: true,
                    description: "Path to the directory containing the previous version of the SDK"
                })
                .positional("to-dir", {
                    type: "string",
                    demandOption: true,
                    description: "Path to the directory containing the next version of the SDK"
                })
                .option("json", {
                    boolean: true,
                    default: false,
                    description: "Output result as JSON"
                }),
        async (argv) => {
            cliContext.instrumentPostHogEvent({
                command: "fern sdk-diff"
            });

            const project = await loadProjectAndRegisterWorkspacesWithContext(cliContext, {
                commandLineApiWorkspace: undefined,
                defaultToAllApiWorkspaces: true
            });

            const result = await sdkDiffCommand({
                context: cliContext,
                project,
                fromDir: argv.fromDir,
                toDir: argv.toDir
            });

            if (argv.json) {
                // Output as JSON
                cliContext.logger.info(JSON.stringify(result, null, 2));
            } else {
                // Output as formatted text
                cliContext.logger.info("\n" + result.message);
                cliContext.logger.info(`\nVersion Bump: ${result.version_bump}`);
            }
        }
    );
}

function addTokenCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command(
        "token",
        "Generate a Fern Token",
        (yargs) =>
            yargs.option("organization", {
                alias: "org",
                type: "string",
                description: "The organization to create a token for. Defaults to the one in `fern.config.json`"
            }),
        async (argv) => {
            await cliContext.runTask(async (context) => {
                await generateToken({
                    orgId:
                        argv.organization ??
                        (
                            await loadProjectAndRegisterWorkspacesWithContext(cliContext, {
                                commandLineApiWorkspace: undefined,
                                defaultToAllApiWorkspaces: true
                            })
                        ).config.organization,
                    taskContext: context
                });
            });
        }
    );
}

function addAddCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command(
        "add <generator>",
        `Add a code generator to ${GENERATORS_CONFIGURATION_FILENAME}`,
        (yargs) =>
            yargs
                .positional("generator", {
                    type: "string",
                    demandOption: true
                })
                .option("api", {
                    string: true,
                    description: "Only run the command on the provided API"
                })
                .option("group", {
                    string: true,
                    description: "Add the generator to the specified group"
                }),
        async (argv) => {
            const generatorName = warnAndCorrectIncorrectDockerOrg(argv.generator, cliContext);
            await addGeneratorToWorkspaces({
                project: await loadProjectAndRegisterWorkspacesWithContext(cliContext, {
                    commandLineApiWorkspace: argv.api,
                    defaultToAllApiWorkspaces: false
                }),
                generatorName,
                groupName: argv.group,
                cliContext
            });
        }
    );
}

function addGenerateCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command(
        ["generate"],
        "Generate SDKs or docs from legacy generator groups and SDK Config targets",
        (yargs) =>
            yargs
                .option("api", {
                    type: "string",
                    array: true,
                    description:
                        "If multiple APIs, specify the name with --api <name>. Pass --api multiple times to generate for several APIs at once."
                })
                .option("docs", {
                    string: true,
                    description: "If multiple docs sites, specify the name with --docs <name>. Otherwise just --docs."
                })
                .option("instance", {
                    string: true,
                    description: "The url for the instance of docs (e.g. --instance acme.docs.buildwithfern.com)"
                })
                .option("preview", {
                    boolean: true,
                    default: false,
                    description: "Whether to generate a preview link for the docs"
                })
                .option("id", {
                    type: "string",
                    description:
                        "A stable identifier for the preview. Reusing the same ID overwrites the previous preview, keeping the URL stable."
                })
                .option("group", {
                    type: "string",
                    array: true,
                    description:
                        "A legacy group from generators.yml or generators.legacy.yml. Pass --group multiple times to generate several groups."
                })
                .option("target", {
                    type: "string",
                    array: true,
                    description:
                        "A target language from sdk-config.yml or --sdk-config. Pass --target multiple times to generate several targets."
                })
                .option("generator", {
                    type: "string",
                    description:
                        "A specific generator within selected legacy groups. With --sdk-config and no --target, filters the explicit SDK Config for backward compatibility."
                })
                .option("mode", {
                    choices: Object.values(GenerationMode),
                    description: "Defaults to the mode specified in generators.yml"
                })
                .option("version", {
                    type: "string",
                    description: "The version for the generated packages"
                })
                .option("printZipUrl", {
                    boolean: true,
                    hidden: true,
                    default: false
                })
                .option("local", {
                    boolean: true,
                    default: false,
                    description:
                        "Run the generator(s) locally using Docker. SDK Config targets run on the on-prem generator."
                })
                .option("keepDocker", {
                    boolean: true,
                    default: false,
                    description: "Prevent auto-deletion of the Docker containers."
                })
                .option("force", {
                    boolean: true,
                    default: false,
                    description: "Ignore prompts to confirm generation, defaults to false"
                })
                .option("broken-links", {
                    boolean: true,
                    description: "Log a warning if there are broken links in the docs.",
                    default: false
                })
                .option("strict-broken-links", {
                    boolean: true,
                    description:
                        "Throw an error (rather than logging a warning) if there are broken links in the docs.",
                    default: false
                })
                .option("disable-snippets", {
                    boolean: true,
                    description: "Disable snippets in docs generation.",
                    default: false
                })
                .option("runner", {
                    choices: ["docker", "podman"],
                    description: "Choose the container runtime to use for local generation.",
                    default: undefined
                })
                .option("lfs-override", {
                    type: "string",
                    hidden: true,
                    description: "Override output mode to local-file-system with the specified path"
                })
                .option("sdk-config", {
                    type: "string",
                    description:
                        "Path to the SDK Config v1 YAML or JSON file to use instead of sdk-config.yml discovered for the selected API"
                })
                .option("disable-dynamic-snippets", {
                    boolean: true,
                    description: "Disable dynamic SDK snippets in docs generation",
                    default: false
                })
                .option("prompt", {
                    boolean: true,
                    description: "Prompt for confirmation before generating (use --no-prompt to skip)",
                    default: true
                })
                .option("skip-upload", {
                    boolean: true,
                    description: "Skip asset upload step and generate fake links for preview",
                    default: false
                })
                .option("fernignore", {
                    type: "string",
                    description:
                        "Path to a custom .fernignore file. For generators with local file system output, the .fernignore in the output directory is used automatically if not specified"
                })
                .option("dynamic-ir-only", {
                    boolean: true,
                    description:
                        "Only upload dynamic IR for specified version, skip SDK generation (remote generation only)",
                    default: false
                })
                .option("output", {
                    type: "string",
                    description: "Custom output directory (currently only supported with --preview for SDK generation)"
                })
                .option("replay", {
                    boolean: true,
                    default: true,
                    hidden: true,
                    description: "Run replay after generation (use --no-replay to skip)"
                })
                .option("verify", {
                    boolean: true,
                    default: false,
                    hidden: true,
                    description:
                        "Run the generator's verify.sh script in a validator container after generation (local generation only)"
                })
                .option("retry-rate-limited", {
                    boolean: true,
                    default: true,
                    description:
                        "Automatically retry with exponential backoff when receiving 429 Too Many Requests responses. Disable with --no-retry-rate-limited"
                })
                .option("require-env-vars", {
                    boolean: true,
                    default: true,
                    description:
                        "Require all referenced environment variables to be defined (use --no-require-env-vars to substitute empty strings for missing variables)"
                })
                .option("skip-fernignore", {
                    boolean: true,
                    default: false,
                    description:
                        "Skip the .fernignore file and generate all files. For remote generation, uploads an empty .fernignore. For local generation, skips reading .fernignore from the output directory."
                })
                .option("changelog-entry", {
                    type: "string",
                    description:
                        "Markdown body for the changelog entry of the version passed with --version (explicit versions only)."
                })
                .option("skip-if-no-diff", {
                    boolean: true,
                    default: false,
                    description:
                        "Skip opening a PR / pushing when the generated output has no diff from the base branch."
                })
                .option("auto-merge", {
                    boolean: true,
                    default: false,
                    description:
                        "Enable GitHub auto-merge on the pull request opened by Fern (github mode: pull-request). " +
                        "Skipped when breaking changes (MAJOR bump) are detected. Equivalent to `github.auto-merge: true` in generators.yml."
                })
                .option("generate-tests", {
                    boolean: true,
                    default: false,
                    description:
                        "Generate test files even when generating to a local file system (tests are normally only generated for GitHub output modes)"
                })
                .option("package", {
                    boolean: true,
                    default: false,
                    description:
                        "After generating to the local file system, build distributable package artifacts (npm tarball, wheel, JAR, NuGet package, gem, etc.) into a fern-dist/ folder inside the output directory."
                })
                .option("package-mode", {
                    choices: ["host", "docker"] as const,
                    default: "host" as const,
                    description:
                        "Where --package runs the packaging toolchain: 'host' uses toolchains installed on this machine; 'docker' runs each toolchain inside an official Docker image (node, python, gradle, dotnet/sdk, ruby, composer, rust) with the output directory mounted, so no local toolchains are needed. Docker mode forwards HTTP(S)_PROXY/NO_PROXY and, for Java, gives Gradle a persistent cache under ~/.fern/gradle-docker-home plus the host's gradle.properties and init.d (from GRADLE_USER_HOME or ~/.gradle)."
                })
                .option("package-only", {
                    boolean: true,
                    default: false,
                    description:
                        "Like --package, but only the fern-dist/ artifact is kept in the output directory — the generated SDK source is removed after the package is built."
                })
                .option("private", {
                    boolean: true,
                    default: false,
                    description:
                        "Include OpenAPI elements marked `x-twilio.libraryVisibility: private` (SDKs) or `x-twilio.docsVisibility: private` (--docs) in the output. By default only `public` elements are generated; `hidden` elements are always excluded."
                })
                .option("guest", {
                    boolean: true,
                    default: false,
                    description:
                        "Run without a Fern account: start (or reuse) a temporary guest session and generate under its guest organization. SDKs are written to their output paths (download only, with a 7-day build link; generated code keeps the fern.config.json organization's names); --docs publishes a temporary site. Claim the session from the printed link (or fern claim) to move the work into an organization, where SDKs can be published to GitHub from the dashboard. Cannot be combined with FERN_TOKEN or a saved login."
                })
                .option("source", {
                    boolean: true,
                    default: true,
                    description:
                        "Only with --guest --docs (ignored otherwise): upload the fern/ folder with the site, so connecting a GitHub repo after claiming adds it there. Pass --no-source to publish without it."
                })
                .option("new-session", {
                    boolean: true,
                    default: false,
                    description:
                        "With --guest: ignore the guest session recorded for this repo and start a new one (a new guest organization, so earlier guest output is not carried over). Use when the session was claimed, revoked or otherwise stopped working."
                })
                .example(
                    "$0 generate --api my-api",
                    "Generate the legacy default group and every target in the API's default sdk-config.yml"
                )
                .example("$0 generate --api my-api --group python-sdk", "Generate one legacy group")
                .example("$0 generate --api my-api --target typescript", "Generate one SDK Config target")
                .example(
                    "$0 generate --api my-api --group python-sdk --target typescript",
                    "Generate legacy and SDK Config selections together"
                )
                .example(
                    "$0 generate --api my-api --sdk-config ./internal-sdk-config.yml --target typescript",
                    "Generate a target from an alternate SDK Config file"
                ),
        async (argv) => {
            if (argv.api != null && argv.api.length > 0 && argv.docs != null) {
                return cliContext.failWithoutThrowing(
                    "Cannot specify both --api and --docs. Please choose one.",
                    undefined,
                    { code: CliError.Code.ConfigError }
                );
            }
            if (argv.id != null && !argv.preview) {
                return cliContext.failWithoutThrowing("The --id flag can only be used with --preview.", undefined, {
                    code: CliError.Code.ConfigError
                });
            }
            if (argv.id != null && argv.docs == null) {
                return cliContext.failWithoutThrowing("The --id flag can only be used with --docs.", undefined, {
                    code: CliError.Code.ConfigError
                });
            }
            if (argv.skipUpload && !argv.preview) {
                return cliContext.failWithoutThrowing(
                    "The --skip-upload flag can only be used with --preview.",
                    undefined,
                    { code: CliError.Code.ConfigError }
                );
            }
            if (argv.skipUpload && argv.docs == null) {
                return cliContext.failWithoutThrowing(
                    "The --skip-upload flag can only be used with --docs.",
                    undefined,
                    { code: CliError.Code.ConfigError }
                );
            }
            if (argv.guest && (argv.local || argv.runner != null)) {
                return cliContext.failWithoutThrowing(
                    "The --guest flag is not supported with local generation (--local or --runner); local generation needs no login.",
                    undefined,
                    { code: CliError.Code.ConfigError }
                );
            }
            if (argv.newSession && !argv.guest) {
                return cliContext.failWithoutThrowing(
                    "The --new-session flag can only be used with --guest.",
                    undefined,
                    { code: CliError.Code.ConfigError }
                );
            }
            if (argv.fernignore != null && (argv.local || argv.runner != null)) {
                return cliContext.failWithoutThrowing(
                    "The --fernignore flag is not supported with local generation (--local or --runner). It can only be used with remote generation.",
                    undefined,
                    { code: CliError.Code.ConfigError }
                );
            }
            if (argv["skip-fernignore"] && argv.fernignore != null) {
                return cliContext.failWithoutThrowing(
                    "The --skip-fernignore and --fernignore flags cannot be used together.",
                    undefined,
                    { code: CliError.Code.ConfigError }
                );
            }
            if (argv["dynamic-ir-only"] && (argv.local || argv.runner != null)) {
                return cliContext.failWithoutThrowing(
                    "The --dynamic-ir-only flag is not supported with local generation (--local or --runner). It can only be used with remote generation.",
                    undefined,
                    { code: CliError.Code.ConfigError }
                );
            }
            if (argv["dynamic-ir-only"] && argv.version == null) {
                return cliContext.failWithoutThrowing(
                    "The --dynamic-ir-only flag requires a version to be specified with --version.",
                    undefined,
                    { code: CliError.Code.ConfigError }
                );
            }
            if (
                argv["changelog-entry"] != null &&
                (argv.version == null || argv.version.trim().toLowerCase() === "auto")
            ) {
                return cliContext.failWithoutThrowing(
                    "The --changelog-entry flag requires an explicit version with --version (not AUTO).",
                    undefined,
                    { code: CliError.Code.ConfigError }
                );
            }
            if (argv["dynamic-ir-only"] && argv.docs != null) {
                return cliContext.failWithoutThrowing(
                    "The --dynamic-ir-only flag can only be used for API generation, not docs generation.",
                    undefined,
                    { code: CliError.Code.ConfigError }
                );
            }
            if (argv.output != null && !argv.preview) {
                return cliContext.failWithoutThrowing(
                    "The --output flag currently only works with --preview.",
                    undefined,
                    { code: CliError.Code.ConfigError }
                );
            }
            const shouldPackage = argv.package || argv.packageOnly;
            if (shouldPackage && argv.preview) {
                return cliContext.failWithoutThrowing("The --package flag cannot be used with --preview.", undefined, {
                    code: CliError.Code.ConfigError
                });
            }
            if (shouldPackage && argv.docs != null) {
                return cliContext.failWithoutThrowing(
                    "The --package flag can only be used for API generation, not docs generation.",
                    undefined,
                    { code: CliError.Code.ConfigError }
                );
            }
            if (argv.packageMode !== "host" && !shouldPackage) {
                return cliContext.failWithoutThrowing(
                    "The --package-mode flag can only be used with --package.",
                    undefined,
                    { code: CliError.Code.ConfigError }
                );
            }
            if (argv.output != null && argv.docs != null) {
                return cliContext.failWithoutThrowing(
                    "The --output flag is not supported for docs generation.",
                    undefined,
                    { code: CliError.Code.ConfigError }
                );
            }
            if (argv.sdkConfig != null && argv.docs != null) {
                return cliContext.failWithoutThrowing(
                    "The --sdk-config flag can only be used for API generation, not docs generation.",
                    undefined,
                    { code: CliError.Code.ConfigError }
                );
            }
            if (argv.target != null && argv.target.length > 0 && argv.docs != null) {
                return cliContext.failWithoutThrowing(
                    "The --target flag can only be used for API generation, not docs generation.",
                    undefined,
                    { code: CliError.Code.ConfigError }
                );
            }
            const correctedGeneratorFilter =
                argv.generator != null ? warnAndCorrectIncorrectDockerOrg(argv.generator, cliContext) : undefined;
            const { generatorName, generatorIndex } = parseGeneratorArg(correctedGeneratorFilter);
            if (argv.api != null && argv.api.length > 0) {
                return await generateAPIWorkspaces({
                    project: await loadProjectAndRegisterWorkspacesWithContext(cliContext, {
                        commandLineApiWorkspace: argv.api,
                        defaultToAllApiWorkspaces: false,
                        skipApiWorkspaces: argv.sdkConfig != null && argv.group == null
                    }),
                    cliContext,
                    version: argv.version,
                    groupNames: argv.group,
                    targetNames: argv.target,
                    generatorName,
                    generatorIndex,
                    shouldLogS3Url: argv.printZipUrl,
                    keepDocker: argv.keepDocker,
                    useLocalDocker: argv.local || argv.runner != null,
                    preview: argv.preview,
                    mode: argv.mode,
                    force: argv.force,
                    runner: argv.runner as ContainerRunner,
                    inspect: false,
                    lfsOverride: argv.lfsOverride,
                    sdkConfigPath: argv.sdkConfig,
                    fernignorePath: argv.fernignore,
                    skipFernignore: argv["skip-fernignore"],
                    dynamicIrOnly: argv["dynamic-ir-only"],
                    outputDir: argv.output,
                    noReplay: !argv.replay,
                    verify: argv.verify,
                    retryRateLimited: argv["retry-rate-limited"],
                    requireEnvVars: argv["require-env-vars"],
                    skipIfNoDiff: argv["skip-if-no-diff"],
                    changelogEntry: argv["changelog-entry"],
                    autoMerge: argv["auto-merge"],
                    generateTests: argv["generate-tests"],
                    pack: shouldPackage,
                    packMode: argv.packageMode,
                    packOnly: argv.packageOnly,
                    includePrivate: argv.private,
                    guest: argv.guest,
                    newSession: argv.newSession
                });
            }
            if (argv.docs != null) {
                if (argv.group != null && argv.group.length > 0) {
                    cliContext.logger.warn("--group is ignored when generating docs");
                }
                if (argv.generator != null) {
                    cliContext.logger.warn("--generator is ignored when generating docs");
                }
                if (argv.version != null) {
                    cliContext.logger.warn("--version is ignored when generating docs");
                }
                return await generateDocsWorkspace({
                    project: await loadProjectAndRegisterWorkspacesWithContext(
                        cliContext,
                        {
                            commandLineApiWorkspace: undefined,
                            defaultToAllApiWorkspaces: true
                        },
                        true
                    ),
                    cliContext,
                    instance: argv.instance,
                    preview: argv.preview,
                    previewId: argv.id,
                    force: argv.force,
                    brokenLinks: argv.brokenLinks,
                    strictBrokenLinks: argv.strictBrokenLinks,
                    disableTemplates: argv.disableSnippets,
                    noPrompt: !argv.prompt,
                    skipUpload: argv.skipUpload,
                    includePrivate: argv.private,
                    guest: argv.guest,
                    newSession: argv.newSession,
                    uploadSource: argv.source
                });
            }
            // default to loading api workspace to preserve legacy behavior
            return await generateAPIWorkspaces({
                project: await loadProjectAndRegisterWorkspacesWithContext(cliContext, {
                    commandLineApiWorkspace: argv.api,
                    defaultToAllApiWorkspaces: false,
                    skipApiWorkspaces: argv.sdkConfig != null && argv.group == null
                }),
                cliContext,
                version: argv.version,
                groupNames: argv.group,
                targetNames: argv.target,
                generatorName,
                generatorIndex,
                shouldLogS3Url: argv.printZipUrl,
                keepDocker: argv.keepDocker,
                useLocalDocker: argv.local,
                preview: argv.preview,
                mode: argv.mode,
                force: argv.force,
                runner: argv.runner as ContainerRunner,
                inspect: false,
                lfsOverride: argv.lfsOverride,
                sdkConfigPath: argv.sdkConfig,
                fernignorePath: argv.fernignore,
                skipFernignore: argv["skip-fernignore"],
                dynamicIrOnly: argv["dynamic-ir-only"],
                outputDir: argv.output,
                noReplay: !argv.replay,
                verify: argv.verify,
                retryRateLimited: argv["retry-rate-limited"],
                requireEnvVars: argv["require-env-vars"],
                skipIfNoDiff: argv["skip-if-no-diff"],
                changelogEntry: argv["changelog-entry"],
                autoMerge: argv["auto-merge"],
                generateTests: argv["generate-tests"],
                pack: shouldPackage,
                packMode: argv.packageMode,
                packOnly: argv.packageOnly,
                includePrivate: argv.private,
                guest: argv.guest,
                newSession: argv.newSession
            });
        }
    );
}

function addIrCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command(
        "ir <path-to-output>",
        "Generate IR (Intermediate Representation)",
        (yargs) =>
            yargs
                .positional("path-to-output", {
                    type: "string",
                    description: "Path to write intermediate representation (IR)",
                    demandOption: true
                })
                .option("api", {
                    string: true,
                    description: "Only run the command on the provided API"
                })
                .option("version", {
                    string: true,
                    description: "The version of IR to produce"
                })
                .option("language", {
                    choices: Object.values(generatorsYml.GenerationLanguage),
                    description: "Generate IR for a particular language"
                })
                .option("audience", {
                    type: "array",
                    string: true,
                    default: [] as string[],
                    description: "Filter the IR for certain audiences"
                })
                .option("smart-casing", {
                    boolean: true,
                    description: "Whether to use smart casing"
                })
                .option("from-openapi", {
                    boolean: true,
                    description: "Whether to use the new parser and go directly from OpenAPI to IR",
                    default: false
                })
                .option("disable-examples", {
                    boolean: true,
                    description: "Whether to disable automatic example generation in the IR",
                    default: false
                }),
        async (argv) => {
            await generateIrForWorkspaces({
                project: await loadProjectAndRegisterWorkspacesWithContext(cliContext, {
                    commandLineApiWorkspace: argv.api,
                    defaultToAllApiWorkspaces: false,
                    sdkLanguage: argv.language
                }),
                irFilepath: resolve(cwd(), argv.pathToOutput),
                cliContext,
                generationLanguage: argv.language,
                audiences: argv.audience.length > 0 ? { type: "select", audiences: argv.audience } : { type: "all" },
                version: argv.version,
                keywords: undefined,
                smartCasing: argv.smartCasing ?? false,
                readme: undefined,
                directFromOpenapi: argv.fromOpenapi,
                disableExamples: argv.disableExamples
            });
        }
    );
}

function addOpenAPIIrCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command(
        "openapi-ir <path-to-output>",
        false,
        (yargs) =>
            yargs
                .positional("path-to-output", {
                    type: "string",
                    description: "Path to write intermediate representation (IR)",
                    demandOption: true
                })
                .option("language", {
                    choices: Object.values(generatorsYml.GenerationLanguage),
                    description: "Generate IR for a particular language"
                })
                .option("api", {
                    string: true,
                    description: "Only run the command on the provided API"
                }),
        async (argv) => {
            await generateOpenAPIIrForWorkspaces({
                project: await loadProjectAndRegisterWorkspacesWithContext(cliContext, {
                    commandLineApiWorkspace: argv.api,
                    defaultToAllApiWorkspaces: false,
                    sdkLanguage: argv.language
                }),
                irFilepath: resolve(cwd(), argv.pathToOutput),
                cliContext,
                sdkLanguage: argv.language
            });
        }
    );
}

function addResolveSpecsCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command(
        "resolve-specs <path-to-output>",
        false,
        (yargs) =>
            yargs
                .positional("path-to-output", {
                    type: "string",
                    description: "Path to write resolved specs",
                    demandOption: true
                })
                .option("api", {
                    string: true,
                    description: "Only run the command on the provided API"
                }),
        async (argv) => {
            await resolveSpecsForWorkspaces({
                project: await loadProjectAndRegisterWorkspacesWithContext(cliContext, {
                    commandLineApiWorkspace: argv.api,
                    defaultToAllApiWorkspaces: true
                }),
                outputDir: AbsoluteFilePath.of(resolve(cwd(), argv.pathToOutput)),
                cliContext
            });
        }
    );
}

function addDynamicIrCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command(
        "dynamic-ir <path-to-output>",
        false,
        (yargs) =>
            yargs
                .positional("path-to-output", {
                    type: "string",
                    description: "Path to write intermediate representation (IR)",
                    demandOption: true
                })
                .option("api", {
                    string: true,
                    description: "Only run the command on the provided API"
                })
                .option("version", {
                    string: true,
                    description: "The version of IR to produce"
                })
                .option("language", {
                    choices: Object.values(generatorsYml.GenerationLanguage),
                    description: "Generate IR for a particular language"
                })
                .option("audience", {
                    type: "array",
                    string: true,
                    default: [] as string[],
                    description: "Filter the IR for certain audiences"
                })
                .option("smart-casing", {
                    boolean: true,
                    description: "Whether to use smart casing"
                })
                .option("disable-examples", {
                    boolean: true,
                    description: "Whether to suppress examples from being included in the IR"
                }),
        async (argv) => {
            await generateDynamicIrForWorkspaces({
                project: await loadProjectAndRegisterWorkspacesWithContext(cliContext, {
                    commandLineApiWorkspace: argv.api,
                    defaultToAllApiWorkspaces: false,
                    sdkLanguage: argv.language
                }),
                irFilepath: resolve(cwd(), argv.pathToOutput),
                cliContext,
                generationLanguage: argv.language,
                audiences: { type: "all" },
                version: argv.version,
                keywords: undefined,
                smartCasing: argv.smartCasing ?? false,
                disableDynamicExamples: argv.disableExamples ?? false
            });
        }
    );
}

function addFdrCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command(
        "fdr <path-to-output>",
        false, // hide from help message
        (yargs) =>
            yargs
                .positional("path-to-output", {
                    type: "string",
                    description: "Path to write FDR API definition",
                    demandOption: true
                })
                .option("api", {
                    string: true,
                    description: "Only run the command on the provided API"
                })
                .option("audience", {
                    type: "array",
                    string: true,
                    default: [] as string[],
                    description: "Filter the FDR API definition for certain audiences"
                })
                .option("from-openapi", {
                    boolean: true,
                    description: "Whether to use the new parser and go directly from OpenAPI to IR",
                    default: false
                }),
        async (argv) => {
            if (argv.fromOpenapi) {
                await generateOpenApiToFdrApiDefinitionForWorkspaces({
                    project: await loadProjectAndRegisterWorkspacesWithContext(cliContext, {
                        commandLineApiWorkspace: argv.api,
                        defaultToAllApiWorkspaces: false
                    }),
                    outputFilepath: resolve(cwd(), argv.pathToOutput),
                    cliContext,
                    audiences: argv.audience.length > 0 ? { type: "select", audiences: argv.audience } : { type: "all" }
                });
            } else {
                await generateFdrApiDefinitionForWorkspaces({
                    project: await loadProjectAndRegisterWorkspacesWithContext(cliContext, {
                        commandLineApiWorkspace: argv.api,
                        defaultToAllApiWorkspaces: false
                    }),
                    outputFilepath: resolve(cwd(), argv.pathToOutput),
                    cliContext,
                    audiences: argv.audience.length > 0 ? { type: "select", audiences: argv.audience } : { type: "all" }
                });
            }
        }
    );
}

function addRegisterCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command(
        ["register"],
        false, // hide from help message
        (yargs) =>
            yargs
                .option("version", {
                    type: "string",
                    description: "The version for the registered api"
                })
                .option("api", {
                    string: true,
                    description: "Only run the command on the provided API"
                }),
        async (argv) => {
            const project = await loadProjectAndRegisterWorkspacesWithContext(cliContext, {
                commandLineApiWorkspace: argv.api,
                defaultToAllApiWorkspaces: false
            });

            const token = await cliContext.runTask((context) => {
                return askToLogin(context);
            });
            await registerWorkspacesV1({
                project,
                cliContext,
                token,
                version: argv.version
            });
        }
    );
}

function addRegisterV2Command(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command(
        ["register-v2"],
        false, // hide from help message
        (yargs) =>
            yargs.option("api", {
                string: true,
                description: "Only run the command on the provided API"
            }),
        async (argv) => {
            const project = await loadProjectAndRegisterWorkspacesWithContext(cliContext, {
                commandLineApiWorkspace: argv.api,
                defaultToAllApiWorkspaces: false
            });

            const token = await cliContext.runTask((context) => {
                return askToLogin(context);
            });
            await registerWorkspacesV2({
                project,
                cliContext,
                token
            });
        }
    );
}

function addValidateCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command(
        "check",
        "Validates your Fern Definition. Logs errors.",
        (yargs) =>
            yargs
                .option("api", {
                    string: true,
                    description: "Only run the command on the provided API"
                })
                .option("warnings", {
                    boolean: true,
                    description: "Log warnings in addition to errors.",
                    default: false
                })
                .option("broken-links", {
                    boolean: true,
                    description: "Log a warning if there are broken links in the docs.",
                    default: false,
                    deprecated: "Use docs.yml `check.rules.broken-links: warn` instead."
                })
                .option("strict-broken-links", {
                    boolean: true,
                    description:
                        "Throw an error (rather than logging a warning) if there are broken links in the docs.",
                    default: false,
                    deprecated: "Use docs.yml `check.rules.broken-links: error` instead."
                })
                .option("local", {
                    boolean: true,
                    description: "Run validation locally without sending data to Fern API.",
                    default: false
                })
                .option("from-openapi", {
                    boolean: true,
                    description: "Whether to use the new parser and go directly from OpenAPI to IR",
                    default: false
                })
                .option("json", {
                    boolean: true,
                    description: "Output results as JSON to stdout.",
                    default: false
                }),
        async (argv) => {
            let project: Project | undefined;
            try {
                // Docs validation may reference APIs outside `--api`; apply the filter
                // only to API-level validation.
                project = await loadProjectAndRegisterWorkspacesWithContext(cliContext, {
                    commandLineApiWorkspace: undefined,
                    defaultToAllApiWorkspaces: true
                });

                if (
                    argv.api != null &&
                    !project.apiWorkspaces.some((workspace) => workspace.workspaceName === argv.api) &&
                    !project.sdkConfigWorkspaces?.some((workspace) => workspace.workspaceName === argv.api)
                ) {
                    cliContext.instrumentPostHogEvent({
                        command: "fern check",
                        properties: {
                            passed: false,
                            abortReason: `API does not exist: ${argv.api}`
                        }
                    });
                    cliContext.failAndThrow(`API does not exist: ${argv.api}`, undefined, {
                        code: CliError.Code.ConfigError
                    });
                }

                await validateWorkspaces({
                    project,
                    cliContext,
                    logWarnings: argv.warnings,
                    brokenLinks: argv.brokenLinks,
                    errorOnBrokenLinks: argv.strictBrokenLinks,
                    directFromOpenapi: argv.fromOpenapi,
                    commandLineApiWorkspace: argv.api
                });
            } catch (error) {
                if (project == null) {
                    const reason = error instanceof Error ? error.message.slice(0, 100) : "project load failed";
                    cliContext.instrumentPostHogEvent({
                        command: "fern check",
                        properties: {
                            passed: false,
                            abortReason: reason
                        }
                    });
                }
                throw error;
            }
        }
    );
}

function addUpgradeCommand({
    cli,
    cliContext,
    onRun
}: {
    cli: Argv<GlobalCliOptions>;
    cliContext: CliContext;
    onRun: () => void;
}) {
    cli.command(
        "upgrade",
        `Upgrades Fern CLI version in ${PROJECT_CONFIG_FILENAME}`,
        (yargs) =>
            yargs
                .option("rc", {
                    boolean: true,
                    hidden: true,
                    default: false
                })
                .option("version", {
                    string: true,
                    description: "The version to upgrade to. Defaults to the latest release."
                })
                .option("to", {
                    string: true,
                    hidden: true
                })
                .option("from", {
                    string: true,
                    description:
                        "The version to migrate from. Use this to manually run migrations when upgrading from an older CLI version."
                })
                .option("from-git", {
                    boolean: true,
                    hidden: true
                })
                .option("yes", {
                    alias: "y",
                    boolean: true,
                    default: false,
                    description: "Automatically answer yes to migration prompts."
                }),
        async (argv) => {
            await upgrade({
                cliContext,
                includePreReleases: argv.rc,
                targetVersion: argv.to ?? argv.version,
                fromVersion: argv.from,
                fromGit: argv["from-git"],
                yes: argv.yes
            });
            onRun();
        }
    );
}

function addDowngradeCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command(
        "downgrade <version>",
        `Downgrades Fern CLI version in ${PROJECT_CONFIG_FILENAME}`,
        (yargs) =>
            yargs.positional("version", {
                type: "string",
                description: "The version to downgrade to",
                demandOption: true
            }),
        async (argv) => {
            await downgrade({
                cliContext,
                targetVersion: argv.version
            });
        }
    );
}

function addApiCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command("api", "Commands for managing your API specs", (yargs) => {
        addUpdateApiSpecCommand(yargs, cliContext);
        addEnrichCommand(yargs, cliContext);
        return yargs;
    });
}

function addUpdateApiSpecCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command(
        "update",
        `Pulls the latest OpenAPI spec from the specified origin in ${GENERATORS_CONFIGURATION_FILENAME} and updates the local spec.`,
        (yargs) =>
            yargs
                .option("api", {
                    string: true,
                    description:
                        "The API to update the spec for. If not specified, all APIs with a declared origin will be updated."
                })
                .option("indent", {
                    type: "number",
                    description: "Indentation width in spaces (default: 2)",
                    default: 2
                }),
        async (argv) => {
            cliContext.instrumentPostHogEvent({
                command: "fern api update"
            });
            await updateApiSpec({
                cliContext,
                project: await loadProjectAndRegisterWorkspacesWithContext(cliContext, {
                    commandLineApiWorkspace: argv.api,
                    defaultToAllApiWorkspaces: true
                }),
                indent: argv.indent
            });
        }
    );
}

function addSelfUpdateCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command(
        "self-update [version]",
        "Updates the globally installed Fern CLI to the latest version or the specified version",
        (yargs) =>
            yargs
                .positional("version", {
                    type: "string",
                    description: "The version to update to (e.g., 0.85.0, 10). Defaults to latest."
                })
                .option("dry-run", {
                    type: "boolean",
                    description: "Show what would be executed without actually running the update",
                    default: false
                }),
        async (argv) => {
            cliContext.instrumentPostHogEvent({
                command: "fern self-update"
            });
            await selfUpdate({
                cliContext,
                version: argv.version,
                dryRun: argv.dryRun
            });
        }
    );
}

function addLoginCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command(
        "login",
        "Log in to Fern via GitHub",
        (yargs) =>
            yargs
                .option("device-code", {
                    boolean: true,
                    default: false,
                    description: "Use device code authorization"
                })
                .option("email", {
                    string: true,
                    description: "Log in via enterprise SSO using your email address"
                }),
        async (argv) => {
            await cliContext.runTask(async (context) => {
                cliContext.instrumentPostHogEvent({
                    command: "fern login"
                });
                await login(context, { useDeviceCodeFlow: argv.deviceCode, email: argv.email });
            });
        }
    );
}

function addMcpCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command("mcp", "Manage the Fern MCP server", (yargs) => {
        yargs
            .command(
                "install",
                "Connect your coding agent to the Fern MCP server using your Fern login",
                (installYargs) =>
                    installYargs
                        .option("client", {
                            type: "string",
                            array: true,
                            choices: MCP_CLIENTS,
                            description:
                                "The coding agent(s) to configure. Defaults to every one found on this machine."
                        })
                        .option("organization", {
                            alias: "org",
                            type: "string",
                            description: "The organization to connect to. Defaults to the one in `fern.config.json`."
                        }),
                async (argv) => {
                    cliContext.instrumentPostHogEvent({ command: "fern mcp install" });
                    await cliContext.runTask(async (context) => {
                        await installMcpServer({
                            clients: argv.client as McpClient[] | undefined,
                            organization: argv.organization ?? (await getOrganization(cliContext)),
                            context
                        });
                    });
                }
            )
            .demandCommand(1, "Specify a subcommand, e.g. `fern mcp install`.");
    });
}

function addClaimCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command(
        "claim",
        "Claim this repo's guest session (from `fern generate --guest`) into your Fern organization",
        (yargs) =>
            yargs
                .option("org", {
                    alias: "organization",
                    string: true,
                    description:
                        "Move the guest session's docs sites and SDK builds into an organization you administer. Defaults to turning the guest organization into your own."
                })
                .option("docs-url", {
                    string: true,
                    description:
                        "Give the claimed docs site this address (<name>.docs.buildwithfern.com, or just <name>) instead of its drop-<id> address."
                })
                .option("sdk-name", {
                    string: true,
                    description:
                        "Name the claimed SDK builds' SDK in the organization. Defaults to the name they were built with."
                }),
        async (argv) => {
            cliContext.instrumentPostHogEvent({ command: "fern claim" });
            await claimGuestSession({
                cliContext,
                organization: argv.org,
                docsUrl: argv.docsUrl,
                sdkName: argv.sdkName
            });
        }
    );
}

function addInstructionsCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command(
        "instructions [topic..]",
        "Print task-scoped instructions for coding agents working in a Fern project. Run without a topic to list topics",
        (yargs) =>
            yargs
                .positional("topic", {
                    type: "string",
                    array: true,
                    description: "Topic to print, for example `docs publish domain`"
                })
                .example("$0 instructions", "List topics and when to use each one")
                .example("$0 instructions docs publish domain", "Set up a custom domain"),
        async (argv) => {
            cliContext.instrumentPostHogEvent({ command: "fern instructions" });
            await instructions({ cliContext, topic: argv.topic ?? [] });
        }
    );
}

function addWhoamiCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command(
        "whoami",
        "Show the login, FERN_TOKEN or guest session the CLI is using here",
        (yargs) =>
            yargs.option("json", {
                boolean: true,
                default: false,
                description: "Print the report as JSON"
            }),
        async (argv) => {
            cliContext.instrumentPostHogEvent({ command: "fern whoami" });
            await whoami({ cliContext, json: argv.json });
        }
    );
}

function addLogoutCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command(
        "logout",
        "Log out of Fern",
        (yargs) => yargs,
        async () => {
            await cliContext.runTask(async (context) => {
                cliContext.instrumentPostHogEvent({
                    command: "fern logout"
                });
                await logout(context);
            });
        }
    );
}

function addFormatCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command(
        "format",
        "Formats your Fern Definition",
        (yargs) =>
            yargs
                .option("ci", {
                    boolean: true,
                    default: false,
                    description: "Fail with non-zero exit status if files are not formatted correctly."
                })
                .option("api", {
                    string: true,
                    description: "Only run the command on the provided API"
                }),
        async (argv) => {
            cliContext.instrumentPostHogEvent({
                command: "fern format"
            });
            await formatWorkspaces({
                project: await loadProjectAndRegisterWorkspacesWithContext(cliContext, {
                    commandLineApiWorkspace: argv.api,
                    defaultToAllApiWorkspaces: true
                }),
                cliContext,
                shouldFix: !argv.ci
            });
        }
    );
}

function addTestCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command(
        "test",
        false,
        (yargs) =>
            yargs
                .option("api", {
                    string: true,
                    description: "The API to mock."
                })
                .option("command", {
                    string: true,
                    description: "The command to run to test your SDK."
                })
                .option("language", {
                    choices: Object.values(generatorsYml.GenerationLanguage),
                    description: "Run the tests configured to a specific language"
                }),
        async (argv) => {
            cliContext.instrumentPostHogEvent({
                command: "fern test"
            });
            await testOutput({
                cliContext,
                project: await loadProjectAndRegisterWorkspacesWithContext(cliContext, {
                    commandLineApiWorkspace: argv.api,
                    defaultToAllApiWorkspaces: false,
                    nameOverride: ".mock",
                    sdkLanguage: argv.language
                }),
                testCommand: argv.command,
                generationLanguage: argv.language
            });
        }
    );
}

function addMockCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command(
        "mock",
        false,
        (yargs) =>
            yargs
                .option("port", {
                    number: true,
                    description: "The port the server binds to."
                })
                .option("api", {
                    string: true,
                    description: "The API to mock."
                }),
        async (argv) => {
            cliContext.instrumentPostHogEvent({
                command: "fern mock"
            });
            await mockServer({
                cliContext,
                project: await loadProjectAndRegisterWorkspacesWithContext(cliContext, {
                    commandLineApiWorkspace: argv.api,
                    defaultToAllApiWorkspaces: false
                }),
                port: argv.port
            });
        }
    );
}

function addOverridesCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command("overrides", "Commands for managing OpenAPI overrides", (yargs) => {
        addOverridesCompareCommand(yargs, cliContext);
        addOverridesWriteCommand(yargs, cliContext);
        return yargs;
    });
}

function addOverridesCompareCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command(
        "compare <original> <modified>",
        "Compare two OpenAPI specs and generate an overrides file from the differences.",
        (yargs) =>
            yargs
                .positional("original", {
                    type: "string",
                    description: "Path to the original OpenAPI spec",
                    demandOption: true
                })
                .positional("modified", {
                    type: "string",
                    description: "Path to the modified OpenAPI spec",
                    demandOption: true
                })
                .option("output", {
                    type: "string",
                    alias: "o",
                    description: "Path to write the overrides file (defaults to <original>-overrides.yml)"
                }),
        async (argv) => {
            cliContext.instrumentPostHogEvent({
                command: "fern overrides compare"
            });
            const originalPath = resolve(cwd(), argv.original as string);
            const modifiedPath = resolve(cwd(), argv.modified as string);
            const outputPath = argv.output != null ? resolve(cwd(), argv.output) : undefined;
            await compareOpenAPISpecs({
                originalPath: AbsoluteFilePath.of(originalPath),
                modifiedPath: AbsoluteFilePath.of(modifiedPath),
                outputPath: outputPath != null ? AbsoluteFilePath.of(outputPath) : undefined,
                cliContext
            });
        }
    );
}

function addOverridesWriteCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command(
        "write",
        "Generate a basic openapi overrides file.",
        (yargs) => [
            yargs.option("api", {
                string: true,
                description: "Only run the command on the provided API"
            }),
            yargs.option("exclude-models", {
                boolean: true,
                description:
                    "When generating the initial overrides, also stub the models (in addition to the endpoints)",
                default: false
            })
        ],
        async (argv) => {
            cliContext.instrumentPostHogEvent({
                command: "fern overrides write"
            });
            await writeOverridesForWorkspaces({
                project: await loadProjectAndRegisterWorkspacesWithContext(cliContext, {
                    commandLineApiWorkspace: argv.api as string,
                    defaultToAllApiWorkspaces: true
                }),
                includeModels: !(argv.excludeModels as boolean),
                cliContext
            });
        }
    );
}

/**
 * @deprecated Use `fern overrides write` instead
 */
function addWriteOverridesCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command(
        "write-overrides",
        false, // Hidden from help - deprecated in favor of `fern overrides write`
        (yargs) => [
            yargs.option("api", {
                string: true,
                description: "Only run the command on the provided API"
            }),
            yargs.option("exclude-models", {
                boolean: true,
                description:
                    "When generating the initial overrides, also stub the models (in addition to the endpoints)",
                default: false
            })
        ],
        async (argv) => {
            cliContext.logger.warn("The 'write-overrides' command is deprecated. Use 'fern overrides write' instead.");
            cliContext.instrumentPostHogEvent({
                command: "fern write-overrides"
            });
            await writeOverridesForWorkspaces({
                project: await loadProjectAndRegisterWorkspacesWithContext(cliContext, {
                    commandLineApiWorkspace: argv.api as string,
                    defaultToAllApiWorkspaces: true
                }),
                includeModels: !(argv.excludeModels as boolean),
                cliContext
            });
        }
    );
}

function addWriteDefinitionCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command(
        "write-definition",
        "Write underlying Fern Definition for OpenAPI specs and API Dependencies.",
        (yargs) =>
            yargs
                .option("api", {
                    string: true,
                    description: "Only run the command on the provided API"
                })
                .option("language", {
                    choices: Object.values(generatorsYml.GenerationLanguage),
                    description: "Write the definition for a particular SDK language"
                })
                .option("preserve-schemas", {
                    string: true,
                    description: "Preserve potentially unsafe schema Ids in the generated fern definition"
                }),
        async (argv) => {
            const preserveSchemaIds = argv.preserveSchemas != null;
            cliContext.instrumentPostHogEvent({
                command: "fern write-definition"
            });
            await writeDefinitionForWorkspaces({
                project: await loadProjectAndRegisterWorkspacesWithContext(cliContext, {
                    commandLineApiWorkspace: argv.api,
                    defaultToAllApiWorkspaces: true,
                    sdkLanguage: argv.language,
                    preserveSchemaIds
                }),
                cliContext,
                sdkLanguage: argv.language,
                preserveSchemaIds
            });
        }
    );
}

function addDocsCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command("docs", "Commands for managing your docs", (yargs) => {
        addDocsDevCommand(yargs, cliContext);
        addDocsBrokenLinksCommand(yargs, cliContext);
        addDocsLinkCommand(yargs, cliContext);
        addDocsPreviewCommand(yargs, cliContext);
        addDocsDiffCommand(yargs, cliContext);
        addDocsMdCommand(yargs, cliContext);
        addDocsExportCommand(yargs, cliContext);
        addDocsThemeCommand(yargs, cliContext);
        addDocsBrandCommand(yargs, cliContext);
        addDocsUrlCommand(yargs, cliContext);
        return yargs;
    });
}

function addDocsBrandCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command(
        "brand <company>",
        "Use a company's logo, favicon, and accent color in your docs",
        (yargs) =>
            yargs
                .positional("company", {
                    type: "string",
                    demandOption: true,
                    description: "The company's name or website, like stripe.com"
                })
                .option("yes", {
                    boolean: true,
                    default: false,
                    description: "Use the exact match without asking"
                })
                .option("json", {
                    boolean: true,
                    default: false,
                    description: "Print the brand as JSON instead of applying it"
                }),
        async (argv) => {
            cliContext.instrumentPostHogEvent({ command: "fern docs brand" });
            await applyDocsBrand({ cliContext, query: argv.company, yes: argv.yes, json: argv.json });
        }
    );
}

function addDocsUrlCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command("url", "Check docs URLs on docs.buildwithfern.com", (yargs) =>
        yargs
            .command(
                "check <name>",
                "Check whether <name>.docs.buildwithfern.com is free to publish to",
                (checkYargs) =>
                    checkYargs
                        .positional("name", {
                            type: "string",
                            demandOption: true,
                            description: "A name like acme, or a full URL like acme.docs.buildwithfern.com"
                        })
                        .option("json", { boolean: true, default: false, description: "Print the result as JSON" }),
                async (argv) => {
                    cliContext.instrumentPostHogEvent({ command: "fern docs url check" });
                    await checkDocsUrl({ cliContext, name: argv.name, json: argv.json });
                }
            )
            .demandCommand(1, "Specify a url command, e.g. `fern docs url check acme`.")
    );
}

function addDocsThemeCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command("theme", "Manage org-level themes for your documentation", (yargs) => {
        addDocsThemeDeleteCommand(yargs, cliContext);
        addDocsThemeDownloadCommand(yargs, cliContext);
        addDocsThemeExportCommand(yargs, cliContext);
        addDocsThemeListCommand(yargs, cliContext);
        addDocsThemeRebuildCommand(yargs, cliContext);
        addDocsThemeUploadCommand(yargs, cliContext);
        return yargs;
    });
}

function addDocsThemeDeleteCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command(
        "delete",
        "Delete a theme from Fern's cloud",
        (yargs) =>
            yargs
                .option("name", {
                    alias: "n",
                    type: "string",
                    description: "Name of the theme to delete",
                    demandOption: true
                })
                .option("force", {
                    alias: "f",
                    type: "boolean",
                    description: "Skip the confirmation prompt"
                })
                .example("$0 docs theme delete --name dark", "Delete the theme named 'dark'")
                .example("$0 docs theme delete --name dark --force", "Delete without confirmation"),
        async (argv) => {
            cliContext.instrumentPostHogEvent({ command: "fern docs theme delete" });
            await deleteDocsTheme({ cliContext, name: argv.name, force: argv.force });
        }
    );
}

function addDocsThemeDownloadCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command(
        "download",
        "Download a theme from Fern's cloud into a local theme directory (theme.yml + assets)",
        (yargs) =>
            yargs
                .option("name", {
                    alias: "n",
                    type: "string",
                    description: 'Theme name (default: "default")',
                    default: "default"
                })
                .option("org", {
                    type: "string",
                    description: "Override the org ID from fern.config.json"
                })
                .option("output", {
                    alias: "o",
                    type: "string",
                    description: "Directory to write the theme into (default: ./fern/theme)"
                })
                .example("$0 docs theme download --name dark", "Download the theme named 'dark' to ./fern/theme")
                .example(
                    "$0 docs theme download --name dark --output ./themes/dark",
                    "Download to a custom directory, e.g. to vendor into a self-hosted image"
                ),
        async (argv) => {
            cliContext.instrumentPostHogEvent({ command: "fern docs theme download" });
            await downloadDocsTheme({ cliContext, name: argv.name, org: argv.org, output: argv.output });
        }
    );
}

function addDocsThemeExportCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command(
        "export",
        "Export theme-eligible fields from docs.yml into a standalone theme directory",
        (yargs) =>
            yargs
                .option("output", {
                    alias: "o",
                    type: "string",
                    description: "Directory to export the theme into (default: ./fern/theme)"
                })
                .example("$0 docs theme export", "Export theme from docs.yml to ./fern/theme")
                .example("$0 docs theme export --output ./my-theme", "Export to a custom directory"),
        async (argv) => {
            cliContext.instrumentPostHogEvent({ command: "fern docs theme export" });
            await exportDocsTheme({ cliContext, output: argv.output });
        }
    );
}

function addDocsThemeListCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command(
        "list",
        "List all themes for an org",
        (yargs) =>
            yargs
                .option("org", {
                    type: "string",
                    description: "Override the org ID from fern.config.json"
                })
                .option("json", {
                    type: "boolean",
                    description: "Output themes as a JSON array (includes updatedAt)"
                })
                .example("$0 docs theme list", "List all themes for the current org")
                .example("$0 docs theme list --json", "Output themes as JSON"),
        async (argv) => {
            cliContext.instrumentPostHogEvent({ command: "fern docs theme list" });
            await listDocsThemes({ cliContext, org: argv.org, json: argv.json });
        }
    );
}

function addDocsThemeRebuildCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command(
        "rebuild",
        "Rebuild docs sites built with an older version of an org theme",
        (yargs) =>
            yargs
                .option("name", {
                    alias: "n",
                    type: "string",
                    description: "Only rebuild sites using this theme (default: every theme)"
                })
                .option("org", {
                    type: "string",
                    description: "Override the org ID from fern.config.json"
                })
                .option("dry-run", {
                    type: "boolean",
                    default: false,
                    description: "List the sites that would be rebuilt without rebuilding them"
                })
                .example("$0 docs theme rebuild --dry-run", "List sites built with an older theme version")
                .example("$0 docs theme rebuild --name dark", "Rebuild sites using the theme named 'dark'"),
        async (argv) => {
            cliContext.instrumentPostHogEvent({ command: "fern docs theme rebuild" });
            await rebuildDocsThemeSites({ cliContext, name: argv.name, org: argv.org, dryRun: argv.dryRun });
        }
    );
}

function addDocsThemeUploadCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command(
        "upload",
        "Upload a theme to Fern's cloud (creates or updates)",
        (yargs) =>
            yargs
                .option("name", {
                    alias: "n",
                    type: "string",
                    description: 'Theme name (default: "default")',
                    default: "default"
                })
                .option("org", {
                    type: "string",
                    description: "Override the org ID from fern.config.json"
                })
                .example("$0 docs theme upload", 'Upload theme from ./fern/theme as "default"')
                .example("$0 docs theme upload --name dark", "Upload a named theme variant"),
        async (argv) => {
            cliContext.instrumentPostHogEvent({ command: "fern docs theme upload" });
            await uploadDocsTheme({ cliContext, name: argv.name, org: argv.org });
        }
    );
}

function addDocsMdCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    // Hidden command - pass false as description to hide from help output
    // This command is in beta and not yet ready for general use
    cli.command("md", false, (yargs) => {
        addDocsMdGenerateCommand(yargs, cliContext);
        addDocsMdCheckCommand(yargs, cliContext);
        return yargs;
    });
}

function addDocsMdGenerateCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command(
        "generate",
        "[Beta] Generate MDX documentation from library source code. Requires 'libraries' config in docs.yml.",
        (yargs) =>
            yargs
                .option("library", {
                    type: "string",
                    description: "Name of a specific library defined in docs.yml to generate docs for"
                })
                .option("remote", {
                    boolean: true,
                    default: false,
                    description: "Run the library parser(s) on Fern's servers instead of locally using Docker"
                })
                .option("local", {
                    boolean: true,
                    hidden: true,
                    description: "Deprecated: local generation is the default"
                })
                .option("keep-logs", {
                    boolean: true,
                    default: false,
                    description:
                        "Keep the parser logs under <fern folder>/.fern/library-docs-logs/<library>.log instead of a temporary file"
                }),
        async (argv) => {
            cliContext.instrumentPostHogEvent({
                command: "fern docs md generate"
            });

            const project = await loadProjectAndRegisterWorkspacesWithContext(cliContext, {
                commandLineApiWorkspace: undefined,
                defaultToAllApiWorkspaces: true
            });

            await generateLibraryDocs({
                project,
                cliContext,
                library: argv.library,
                local: !argv.remote,
                keepLogs: argv.keepLogs
            });
        }
    );
}

function addDocsExportCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command(
        "export",
        "Download a copy of your live Fern-hosted docs site as static HTML, a folder of Markdown, or one PDF",
        (yargs) =>
            yargs
                .option("format", {
                    choices: ["html", "md", "pdf"] as const,
                    default: "html" as const,
                    description:
                        "html: the full site, including each page's .md copy, served with any static file server. md: only the per-page Markdown and llms.txt. pdf: one PDF of the site"
                })
                .option("output", {
                    type: "string",
                    description:
                        "Folder to write the export into, by default named after the site and format (docs-acme-com-html). Emptied first (except .git); must not contain the current folder. For pdf, the file to write (.pdf is added if missing)"
                })
                .option("instance", {
                    type: "string",
                    description: "The docs.yml instance url to export. Required when docs.yml has more than one"
                })
                .option("cover", {
                    type: "boolean",
                    description: "pdf: include the cover page (default). Use --no-cover to leave it out"
                })
                .option("toc", {
                    type: "boolean",
                    description: "pdf: include the table of contents (default). Use --no-toc to leave it out"
                })
                .option("cover-title", { type: "string", description: "pdf: title on the cover page" })
                .option("cover-subtitle", { type: "string", description: "pdf: subtitle on the cover page" })
                .option("header-left", {
                    type: "string",
                    description: "pdf: text at the top left of each page. Supports {pageIndex} and {totalPages}"
                })
                .option("header-right", { type: "string", description: "pdf: text at the top right of each page" })
                .option("footer-left", { type: "string", description: "pdf: text at the bottom left of each page" })
                .option("footer-right", { type: "string", description: "pdf: text at the bottom right of each page" }),
        async (argv) => {
            cliContext.instrumentPostHogEvent({
                command: "fern docs export",
                properties: { format: argv.format }
            });
            await exportDocs({
                cliContext,
                format: argv.format,
                output: argv.output,
                instance: argv.instance,
                pdf: {
                    cover: argv.cover,
                    toc: argv.toc,
                    coverTitle: argv.coverTitle,
                    coverSubtitle: argv.coverSubtitle,
                    headerLeft: argv.headerLeft,
                    headerRight: argv.headerRight,
                    footerLeft: argv.footerLeft,
                    footerRight: argv.footerRight
                }
            });
        }
    );
}

function addDocsDiffCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command(
        "diff <preview-url> <files..>",
        "Generate visual diffs between preview and production docs pages",
        (yargs) =>
            yargs
                .positional("preview-url", {
                    type: "string",
                    description: "The preview deployment URL (e.g. acme-preview-abc123.docs.buildwithfern.com)",
                    demandOption: true
                })
                .positional("files", {
                    type: "string",
                    array: true,
                    description: "File paths to generate diffs for (e.g. fern/pages/intro.mdx)",
                    demandOption: true
                })
                .option("output", {
                    type: "string",
                    default: ".fern/diff",
                    description: "Output directory for diff images"
                }),
        async (argv) => {
            cliContext.instrumentPostHogEvent({
                command: "fern docs diff"
            });

            const project = await loadProjectAndRegisterWorkspacesWithContext(cliContext, {
                commandLineApiWorkspace: undefined,
                defaultToAllApiWorkspaces: true
            });

            const result = await docsDiff({
                cliContext,
                project,
                previewUrl: argv.previewUrl,
                files: argv.files ?? [],
                outputDir: argv.output
            });

            cliContext.logger.info(JSON.stringify(result, null, 2));
        }
    );
}

function addDocsPreviewCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command("preview", "Commands for managing preview deployments", (yargs) => {
        addDocsPreviewListCommand(yargs, cliContext);
        addDocsPreviewDeleteCommand(yargs, cliContext);
        return yargs;
    });
}

function addDocsPreviewListCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command(
        "list",
        "List preview deployments",
        (yargs) =>
            yargs
                .option("limit", {
                    type: "string",
                    requiresArg: true,
                    description:
                        'Maximum number of preview deployments to show (default: 100). Pass "none" to list all.'
                })
                .option("page", {
                    type: "number",
                    requiresArg: true,
                    description:
                        "Show a single page of preview deployments (starts at 1). Use --limit to set the page size."
                }),
        async (argv) => {
            cliContext.instrumentPostHogEvent({
                command: "fern docs preview list"
            });
            const parsedLimit = parsePreviewListLimit(argv.limit);
            if (!parsedLimit.ok) {
                return cliContext.failAndThrow(parsedLimit.error, undefined, {
                    code: CliError.Code.ConfigError
                });
            }
            if (argv.page != null && (!Number.isInteger(argv.page) || argv.page < 1)) {
                return cliContext.failAndThrow("--page must be a positive integer.", undefined, {
                    code: CliError.Code.ConfigError
                });
            }
            if (argv.page != null && parsedLimit.value == null) {
                return cliContext.failAndThrow("Cannot use --limit none with --page.", undefined, {
                    code: CliError.Code.ConfigError
                });
            }
            await listDocsPreview({
                cliContext,
                limit: parsedLimit.value,
                page: argv.page
            });
        }
    );
}

function addDocsPreviewDeleteCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command(
        "delete [target]",
        "Delete a preview deployment",
        (yargs) =>
            yargs
                .positional("target", {
                    type: "string",
                    description: "A preview URL or ID (auto-detected)"
                })
                .option("url", {
                    type: "string",
                    description:
                        "The FQDN of the preview deployment to delete (e.g. acme-preview-abc123.docs.buildwithfern.com)"
                })
                .option("id", {
                    type: "string",
                    description:
                        "The preview ID to delete. Resolves the URL from the organization in fern.config.json and the instance basepaths in docs.yml."
                })
                .check((argv) => {
                    const sources = [argv.target, argv.url, argv.id].filter(Boolean);
                    if (sources.length === 0) {
                        throw new CliError({
                            message: "Must provide a preview URL or --id.",
                            code: CliError.Code.ConfigError
                        });
                    }
                    if (sources.length > 1) {
                        throw new CliError({
                            message: "Provide only one of: [target], --url, or --id.",
                            code: CliError.Code.ConfigError
                        });
                    }
                    return true;
                }),
        async (argv) => {
            cliContext.instrumentPostHogEvent({
                command: "fern docs preview delete"
            });
            await deleteDocsPreview({
                cliContext,
                target: argv.target,
                previewUrl: argv.url,
                previewId: argv.id
            });
        }
    );
}

function addDocsDevCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command(
        "dev",
        "Run a local development server to preview your docs",
        (yargs) =>
            yargs
                .option("port", {
                    number: true,
                    description: "Run the development server on the following port"
                })
                .option("bundle-path", {
                    string: true,
                    hidden: true,
                    description: "Path of the local docs bundle to use"
                })
                .option("broken-links", {
                    boolean: true,
                    default: false,
                    description: "Check for broken links in your docs"
                })
                .option("beta", {
                    boolean: true,
                    default: false,
                    hidden: true,
                    description: "Deprecated alias for --legacy"
                })
                .option("legacy", {
                    boolean: true,
                    default: false,
                    description: "Run the legacy Next.js docs preview server instead of the default Astro one"
                })
                .option("astro", {
                    boolean: true,
                    default: false,
                    hidden: true,
                    description: "No-op: Astro is now the default docs preview server"
                })
                .option("backend-port", {
                    number: true,
                    description: "Run the development backend server on the following port"
                })
                .option("force-download", {
                    boolean: true,
                    default: false,
                    description: "Force re-download of the docs preview bundle by deleting the cached bundle"
                })
                .option("private", {
                    boolean: true,
                    default: false,
                    description:
                        "Include OpenAPI elements marked `x-twilio.docsVisibility: private` in the previewed API reference. By default only `public` elements are shown; `hidden` elements are always excluded."
                })
                .option("skip-api", {
                    boolean: true,
                    default: false,
                    description:
                        "Skip building API reference sections for a much faster preview. Endpoint and schema pages are left out; overview and hand-written pages in API sections are kept."
                })
                .option("skip-validation", {
                    boolean: true,
                    default: false,
                    description:
                        "Skip validating the docs while previewing, so the preview is ready sooner on large sites. Docs errors will not be reported."
                })
                .option("timeout", {
                    string: true,
                    description:
                        "Stop the server cleanly this long after it is ready, e.g. 30s, 10m, 1h (a plain number means seconds). Off by default."
                })
                .option("idle-timeout", {
                    string: true,
                    description:
                        "Stop the server cleanly after this long with no HTTP requests, e.g. 30s, 10m, 1h (a plain number means seconds). Off by default."
                })
                .option("json", {
                    boolean: true,
                    default: false,
                    description:
                        "Write ready/reload/stopped events to stdout as one JSON object per line; logs go to stderr."
                })
                .command(
                    "stop",
                    "Cleanly stop the local docs development server on a port",
                    (yargs) =>
                        yargs
                            .option("port", {
                                number: true,
                                description: `Port of the server to stop (default: ${DEFAULT_DOCS_DEV_PORT}). Use the port from the "ready on" log line or the --json ready event.`
                            })
                            .option("json", {
                                boolean: true,
                                default: false,
                                description: "Write the result to stdout as JSON; logs go to stderr."
                            }),
                    async (argv) => {
                        const port = argv.port ?? DEFAULT_DOCS_DEV_PORT;
                        if (!Number.isInteger(port) || port < 1 || port > 65535) {
                            throw new CliError({
                                message: `--port must be a whole number between 1 and 65535, got ${argv.port}.`,
                                code: CliError.Code.ConfigError
                            });
                        }
                        cliContext.instrumentPostHogEvent({ command: "fern docs dev stop" });
                        await runDocsDevStop({ cliContext, port });
                    }
                ),
        async (argv) => {
            if (argv.beta) {
                cliContext.logger.warn(
                    "--beta is deprecated and is now an alias for --legacy (the Next.js docs preview server). Use --legacy instead."
                );
            }
            const legacy = argv.legacy || argv.beta;
            if (legacy && argv.astro) {
                throw new CliError({
                    message:
                        "--astro and --legacy cannot be used together. Astro is the default; pass --legacy for Next.js.",
                    code: CliError.Code.ConfigError
                });
            }
            if (legacy && (argv.timeout != null || argv.idleTimeout != null || argv.json)) {
                throw new CliError({
                    message: "--timeout, --idle-timeout and --json are not supported with --legacy.",
                    code: CliError.Code.ConfigError
                });
            }
            const timeoutMs = argv.timeout != null ? parseDocsDevDuration("timeout", argv.timeout) : undefined;
            const idleTimeoutMs =
                argv.idleTimeout != null ? parseDocsDevDuration("idle-timeout", argv.idleTimeout) : undefined;

            let port: number;
            let backendPort: number;
            try {
                if (argv.port != null) {
                    port = argv.port;
                } else {
                    port = await getPort({
                        port: [3000, 3001, 3002, 3003, 3004, 3005, 3006, 3007, 3008, 3009, 3010]
                    });
                }

                if (argv.backendPort != null) {
                    backendPort = argv.backendPort;
                } else {
                    backendPort = await getPort({
                        port: [3001, 3002, 3003, 3004, 3005, 3006, 3007, 3008, 3009, 3010, 3011]
                    });
                }
            } catch (error) {
                throw new CliError({
                    message: `Failed to find an available port: ${errorMessageOrString(error)}`,
                    code: CliError.Code.EnvironmentError
                });
            }
            const bundlePath: string | undefined = argv.bundlePath;
            await previewDocsWorkspace({
                loadProject: () =>
                    loadProjectAndRegisterWorkspacesWithContext(cliContext, {
                        defaultToAllApiWorkspaces: true,
                        commandLineApiWorkspace: undefined
                    }),
                cliContext,
                port,
                bundlePath,
                brokenLinks: argv.brokenLinks,
                legacy,
                backendPort,
                forceDownload: argv.forceDownload,
                includePrivate: argv.private,
                skipApi: argv.skipApi,
                skipValidation: argv.skipValidation,
                timeoutMs,
                idleTimeoutMs,
                json: argv.json
            });
        }
    );
}

function addDocsBrokenLinksCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command(
        "broken-links",
        "Check for broken links in your docs",
        (yargs) =>
            yargs.option("strict", { boolean: true, default: false, description: "Fail with non-zero exit status" }),
        async (argv) => {
            const project = await loadProjectAndRegisterWorkspacesWithContext(cliContext, {
                commandLineApiWorkspace: undefined,
                defaultToAllApiWorkspaces: true
            });
            await validateDocsBrokenLinks({
                project,
                cliContext,
                errorOnBrokenLinks: argv.strict
            });
        }
    );
}

function addDocsLinkCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command("link", "Manage and validate links on live docs sites", (yargs) => {
        addDocsLinkCheckCommand(yargs, cliContext);
        return yargs;
    });
}

function addDocsLinkCheckCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command(
        "check",
        "Check for broken links on a live docs site",
        (yargs) =>
            yargs
                .option("url", {
                    type: "string",
                    description: "Docs site URL to check (e.g. buildwithfern.com/learn)"
                })
                .option("output", {
                    type: "string",
                    description: "Output format: text, json, or csv",
                    choices: ["text", "json", "csv"] as const,
                    default: "text" as const
                })
                .option("ignore", {
                    type: "string",
                    array: true,
                    description:
                        "URL pattern to leave out of the results (repeatable). `*` matches any characters, e.g. --ignore 'https://mcp.example.com/*'"
                }),
        async (argv) => {
            cliContext.instrumentPostHogEvent({ command: "fern docs link check" });

            const { domain, docsConfigDir } = await resolveDocsLinkCheckContext(cliContext, argv.url);
            const dashboardUrl = getDashboardBaseUrl();

            const token = await cliContext.runTask((context) => askToLogin(context));

            cliContext.stderr.info(`${chalk.cyan("\u25c6")} Checking links on ${chalk.cyan(domain)}...`);
            cliContext.stderr.info("");

            const client = new LinkCheckClient({
                dashboardUrl,
                token: token.value
            });

            const progress = new ProgressRenderer(process.stderr);

            let streamInterrupted = false;

            try {
                const result = await client.run(domain, {
                    onSitemapFetched: (data) => {
                        progress.onSitemapFetched(data.totalPages);
                    },
                    onPageScraped: (data) => {
                        progress.onPageScraped(data.pageIndex, data.totalPages);
                    },
                    onLinkChecked: (data) => {
                        progress.onLinkChecked(data.linksChecked, data.totalLinks);
                    },
                    onStreamInterrupted: (data) => {
                        streamInterrupted = true;
                        progress.finish();
                        cliContext.stderr.warn(
                            `\u26a0 Connection lost while ${data.phase} ` +
                                `(${data.pagesScraped} pages scraped, ${data.linksChecked}/${data.totalLinks} links checked). ` +
                                "Showing partial results."
                        );
                    }
                });

                const resolver = new SourceResolver(docsConfigDir);
                const resolved = new LinkIgnoreFilter(argv.ignore ?? []).apply(resolver.resolve(result));

                progress.finish();

                const formatter = new LinkCheckFormatter(domain);
                const output = formatter.format(resolved, argv.output as OutputFormat, {
                    interrupted: streamInterrupted
                });

                if (argv.output === "json" || argv.output === "csv") {
                    await cliContext.withRealStdout(() => writeAndDrain(process.stdout, output + "\n"));
                } else {
                    await writeAndDrain(process.stderr, output + "\n");
                }

                if (resolved.brokenLinks.length > 0) {
                    cliContext.failWithoutThrowing(undefined, undefined, {
                        code: CliError.Code.ValidationError
                    });
                } else if (resolved.blockedLinks.length === 0 && !streamInterrupted) {
                    cliContext.stderr.info(`${chalk.green("\u2713")} ${chalk.green("All links valid")}`);
                }
            } catch (error) {
                progress.finish();
                if (error instanceof LinkCheckError) {
                    let code: CliError.Code;
                    if (error.statusCode === 401 || error.statusCode === 403) {
                        code = CliError.Code.AuthError;
                    } else if (error.statusCode === 404) {
                        code = CliError.Code.ConfigError;
                    } else {
                        code = CliError.Code.InternalError;
                    }
                    const message =
                        code === CliError.Code.InternalError ? `Link check failed: ${error.message}` : error.message;
                    cliContext.stderr.error(message);
                    cliContext.failAndThrow(undefined, undefined, { code });
                }
                throw error;
            } finally {
                progress.finish();
            }
        }
    );
}

interface DocsLinkCheckContext {
    domain: string;
    docsConfigDir?: string;
}

async function resolveDocsLinkCheckContext(
    cliContext: CliContext,
    url: string | undefined
): Promise<DocsLinkCheckContext> {
    const normalizeDomain = (u: string): string => u.replace(/^https?:\/\//i, "").replace(/\/$/, "");

    if (url != null) {
        let docsConfigDir: string | undefined;
        try {
            const project = await loadProjectAndRegisterWorkspacesWithContext(cliContext, {
                commandLineApiWorkspace: undefined,
                defaultToAllApiWorkspaces: true
            });
            docsConfigDir = project.docsWorkspaces?.absoluteFilePath;
        } catch {
            // Not in a fern project — that's fine, just skip local file resolution
        }
        return { domain: normalizeDomain(url), docsConfigDir };
    }

    const project = await loadProjectAndRegisterWorkspacesWithContext(cliContext, {
        commandLineApiWorkspace: undefined,
        defaultToAllApiWorkspaces: true
    });

    if (project.docsWorkspaces == null) {
        cliContext.stderr.error(
            "No docs configuration found.\n\n  Either add a 'docs:' section to your fern.yml, or use --url <url>."
        );
        return cliContext.failAndThrow(undefined, undefined, { code: CliError.Code.ConfigError });
    }

    const instances = project.docsWorkspaces.config.instances;
    if (instances == null || instances.length === 0) {
        cliContext.stderr.error(
            "No docs instances configured.\n\n  Add an instance to the 'docs:' section of your fern.yml, or use --url <url>."
        );
        return cliContext.failAndThrow(undefined, undefined, { code: CliError.Code.ConfigError });
    }

    const docsConfigDir = project.docsWorkspaces.absoluteFilePath;

    if (instances.length === 1 && instances[0] != null) {
        return { domain: normalizeDomain(instances[0].url), docsConfigDir };
    }

    const available = instances.map((inst) => `  - ${inst.url}`).join("\n");
    cliContext.stderr.error(
        `Multiple docs instances configured. Please specify which one to check.\n\nAvailable instances:\n${available}\n\n  Use --url <url> to select one.`
    );
    return cliContext.failAndThrow(undefined, undefined, { code: CliError.Code.ConfigError });
}

function writeAndDrain(stream: NodeJS.WriteStream, data: string): Promise<void> {
    return new Promise((resolve, reject) => {
        const onError = (err: Error): void => {
            stream.removeListener("drain", onDrain);
            reject(err);
        };
        const onDrain = (): void => {
            stream.removeListener("error", onError);
            resolve();
        };
        if (stream.write(data)) {
            resolve();
        } else {
            stream.once("error", onError);
            stream.once("drain", onDrain);
        }
    });
}

function addDocsMdCheckCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command(
        "check",
        "Validate MDX syntax in your docs",
        () => {
            // No additional options for this command
        },
        async () => {
            cliContext.instrumentPostHogEvent({
                command: "fern docs md check"
            });

            const project = await loadProjectAndRegisterWorkspacesWithContext(cliContext, {
                commandLineApiWorkspace: undefined,
                defaultToAllApiWorkspaces: true
            });

            if (project.docsWorkspaces == null) {
                cliContext.failAndThrow("No docs workspace found", undefined, { code: CliError.Code.ConfigError });
            }

            const docsWorkspace = project.docsWorkspaces;
            let hasErrors = false;
            await cliContext.runTaskForWorkspace(docsWorkspace, async (context) => {
                const { errors, totalFiles } = await validateMdxFiles({
                    workspace: docsWorkspace,
                    context
                });

                logMdxValidationResults({ errors, totalFiles, context });

                if (errors.length > 0) {
                    hasErrors = true;
                }
            });

            if (hasErrors) {
                cliContext.failWithoutThrowing(undefined, undefined, { code: CliError.Code.ValidationError });
            }
        }
    );
}

function addGenerateJsonschemaCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command(
        "jsonschema <path-to-output>",
        "Generate JSON Schema for a specific type",
        (yargs) =>
            yargs
                .option("api", {
                    string: true,
                    description: "Only run the command on the provided API"
                })
                .positional("path-to-output", {
                    type: "string",
                    description: "Path to write JSON Schema",
                    demandOption: true
                })
                .option("type", {
                    string: true,
                    demandOption: true,
                    description: "The type to generate JSON Schema for (e.g. 'MySchema' or 'mypackage.MySchema')"
                }),
        async (argv) => {
            cliContext.instrumentPostHogEvent({
                command: "fern jsonschema",
                properties: {
                    output: argv.output
                }
            });
            await generateJsonschemaForWorkspaces({
                typeLocator: argv.type,
                project: await loadProjectAndRegisterWorkspacesWithContext(cliContext, {
                    commandLineApiWorkspace: argv.api,
                    defaultToAllApiWorkspaces: false
                }),
                jsonschemaFilepath: resolve(cwd(), argv.pathToOutput),
                cliContext
            });
        }
    );
}

function addWriteDocsDefinitionCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command(
        "write-docs-definition <output-path>",
        false, // hide from help message
        (yargs) =>
            yargs.positional("output-path", {
                type: "string",
                description: "Path to write the docs definition",
                demandOption: true
            }),
        async (argv) => {
            cliContext.instrumentPostHogEvent({
                command: "fern write-docs-definition",
                properties: {
                    outputPath: argv.outputPath
                }
            });

            await writeDocsDefinitionForProject({
                project: await loadProjectAndRegisterWorkspacesWithContext(cliContext, {
                    defaultToAllApiWorkspaces: true,
                    commandLineApiWorkspace: undefined
                }),
                outputPath: resolve(cwd(), argv.outputPath),
                cliContext
            });
        }
    );
}

function addExportCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command(
        "export <output-path>",
        "Export your API to an OpenAPI spec",
        (yargs) =>
            yargs
                .positional("output-path", {
                    type: "string",
                    description: "Path to write the OpenAPI spec",
                    demandOption: true
                })
                .option("api", {
                    string: true,
                    description: "Only run the command on the provided API"
                })
                .option("indent", {
                    type: "number",
                    description: "Indentation width in spaces (default: 2)",
                    default: 2
                })
                .option("audience", {
                    type: "array",
                    string: true,
                    default: [] as string[],
                    description: "Only export endpoints, webhooks, and types for the provided audiences"
                }),
        async (argv) => {
            cliContext.instrumentPostHogEvent({
                command: "fern export",
                properties: {
                    outputPath: argv.outputPath
                }
            });

            await generateOpenAPIForWorkspaces({
                project: await loadProjectAndRegisterWorkspacesWithContext(cliContext, {
                    commandLineApiWorkspace: argv.api,
                    defaultToAllApiWorkspaces: false
                }),
                cliContext,
                outputPath: resolve(cwd(), argv.outputPath),
                indent: argv.indent,
                audiences: argv.audience.length > 0 ? { type: "select", audiences: argv.audience } : { type: "all" }
            });
        }
    );
}

function addEnrichCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command(
        "enrich <openapi>",
        "Enrich an OpenAPI spec with AI-generated examples",
        (yargs) =>
            yargs
                .positional("openapi", {
                    type: "string",
                    description: "Path to the OpenAPI spec",
                    demandOption: true
                })
                .option("file", {
                    type: "string",
                    alias: "f",
                    description: "Path to the overrides file containing x-fern-examples"
                })
                .option("output", {
                    type: "string",
                    alias: "o",
                    description: "Path to write the output file (defaults to in-place update)"
                })
                .option("split", {
                    type: "boolean",
                    default: false,
                    description: "Extract only the enriched examples instead of the full spec"
                })
                .option("ai-examples", {
                    type: "boolean",
                    description: "Generate examples using AI (coming soon)"
                }),
        async (argv) => {
            cliContext.instrumentPostHogEvent({
                command: "fern api enrich"
            });
            const openapiPath = resolve(cwd(), argv.openapi as string);
            if (argv.file == null) {
                if (argv["ai-examples"] === true) {
                    cliContext.failAndThrow(
                        "AI example generation is not yet available. Provide an overrides file with --file in the meantime.",
                        undefined,
                        { code: CliError.Code.ConfigError }
                    );
                }
                cliContext.failAndThrow(
                    "Provide an overrides file with --file (-f), or pass --ai-examples to generate examples with AI.",
                    undefined,
                    { code: CliError.Code.ConfigError }
                );
            }
            if (argv.split === true && argv.output == null) {
                cliContext.failAndThrow(
                    "--split requires --output (-o) to specify where to write the extracted examples.",
                    undefined,
                    { code: CliError.Code.ConfigError }
                );
            }
            const overridesPath = resolve(cwd(), argv.file);
            const outputPath = argv.output != null ? resolve(cwd(), argv.output) : openapiPath;
            await mergeOpenAPIWithOverrides({
                openapiPath: AbsoluteFilePath.of(openapiPath),
                overridesPath: AbsoluteFilePath.of(overridesPath),
                outputPath: AbsoluteFilePath.of(outputPath),
                split: argv.split === true,
                cliContext
            });
        }
    );
}

function addSdkCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command("sdk", "Configure and generate SDKs", (yargs) => {
        addSdkMigrateCommand(yargs, cliContext);
        addSdkPreviewCommand(yargs, cliContext);
        addSdkAddToolCommand(yargs, cliContext);
        addSdkAddHookCommand(yargs, cliContext);
        return yargs.demandCommand();
    });
}

function addSdkAddToolCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext): void {
    cli.command(
        "add-tool <name>",
        "Scaffold an MCP custom tool module and register it in sdk-config.yml",
        (yargs) =>
            yargs
                .positional("name", {
                    type: "string",
                    demandOption: true,
                    description: "Tool name (letters, digits, and underscores; starts with a letter)"
                })
                .option("api", {
                    type: "string",
                    description: "API workspace to target when the project has more than one sdk-config.yml"
                })
                .option("force", {
                    type: "boolean",
                    default: false,
                    description: "Overwrite the tool file and config entry if they already exist"
                }),
        async (argv) => {
            cliContext.instrumentPostHogEvent({ command: "fern sdk add-tool" });
            await addCustomTool({ name: argv.name, api: argv.api, force: argv.force, cliContext });
        }
    );
}

function addSdkAddHookCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext): void {
    cli.command(
        "add-hook",
        "Scaffold the MCP hooks module and register it in sdk-config.yml",
        (yargs) =>
            yargs
                .option("api", {
                    type: "string",
                    description: "API workspace to target when the project has more than one sdk-config.yml"
                })
                .option("force", {
                    type: "boolean",
                    default: false,
                    description: "Overwrite the hooks file and config entry if they already exist"
                }),
        async (argv) => {
            cliContext.instrumentPostHogEvent({ command: "fern sdk add-hook" });
            await addHook({ api: argv.api, force: argv.force, cliContext });
        }
    );
}

function addSdkMigrateCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext): void {
    cli.command(
        "migrate",
        "Migrate legacy Fern SDK generator groups to SDK Config v1",
        (yargs) =>
            yargs
                .option("group", {
                    type: "string",
                    array: true,
                    description:
                        "SDK group to migrate; repeat --group for groups that resolve to the same API and use distinct target languages"
                })
                .option("language", {
                    type: "string",
                    array: true,
                    description:
                        "SDK language to migrate from the selected groups; repeat --language to migrate multiple languages, or omit to migrate every compatible language"
                })
                .option("api", {
                    type: "string",
                    description: "The API to migrate when the project contains multiple APIs"
                })
                .option("output", {
                    type: "string",
                    alias: "o",
                    nargs: 1,
                    description:
                        "SDK Config v1 path to create or merge; defaults to sdk-config.yml beside the legacy generators configuration"
                })
                .option("dry-run", {
                    type: "boolean",
                    default: false,
                    description: "Validate and display the proposed file operations without changing files"
                })
                .option("strict", {
                    type: "boolean",
                    default: false,
                    description: "Treat mapping diagnostics as errors"
                }),
        async (argv) => {
            cliContext.instrumentPostHogEvent({ command: "fern sdk migrate" });
            const project = await loadProjectAndRegisterWorkspacesWithContext(cliContext, {
                commandLineApiWorkspace: undefined,
                defaultToAllApiWorkspaces: true
            });
            await sdkMigrate({
                project,
                cliContext,
                args: {
                    api: argv.api,
                    dryRun: argv.dryRun,
                    group: argv.group,
                    language: argv.language,
                    output: argv.output,
                    strict: argv.strict
                }
            });
        }
    );
}

function addAutomationsCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command("automations", false, (yargs) => {
        addAutomationsGenerateCommand(yargs, cliContext);
        addAutomationsPreviewCommand(yargs, cliContext);
        addAutomationsUpgradeCommand(yargs, cliContext);
        return yargs.demandCommand();
    });
}

/**
 * `fern automations preview`
 *
 * Runs SDK preview for all previewable generator groups in the project.
 * Discovers eligible groups using the same criteria as `listPreviewGroups`,
 * then calls `sdkPreview` for each one, aggregating results.
 *
 * A generator is considered previewable when:
 * - It is a supported TypeScript/npm generator (fern-typescript-sdk, node-sdk, browser-sdk)
 * - `automation.preview` is not false in generators.yml
 *
 * One preview is run per unique (groupName, apiName) pair. Errors are
 * isolated per group — a failure in one group does not block the others.
 *
 * JSON output format (--json):
 *   {
 *     "results": [
 *       {
 *         "groupName": "ts-sdk",
 *         "apiName": null,
 *         "status": "success",
 *         "org": "acme",
 *         "previews": [{ "preview_id": "...", "install": "...", ... }]
 *       },
 *       { "groupName": "node", "apiName": "bar", "status": "error", "error": "..." }
 *     ]
 *   }
 *
 * Example GitHub Actions usage:
 *   - run: fern automations preview --json --push-diff
 *     env:
 *       FERN_TOKEN: ${{ secrets.FERN_TOKEN }}
 */
interface AutomationsPreviewGroupResult {
    groupName: string;
    apiName: string | null;
    status: "success" | "error";
    org?: string;
    previews?: SdkPreviewSuccess["previews"];
    error?: string;
}

function addAutomationsPreviewCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command(
        "preview",
        false, // hidden
        (yargs) =>
            yargs
                .option("group", {
                    type: "string",
                    description:
                        "Filter to a specific generator group (e.g. 'sdk'). Omit to preview all eligible groups."
                })
                .option("json", {
                    boolean: true,
                    default: false,
                    description: "Output results as JSON (for machine consumption)."
                })
                .option("push-diff", {
                    boolean: true,
                    default: false,
                    description:
                        "Push a preview diff branch (fern-preview-{version}) to each SDK repo " +
                        "in addition to publishing to the preview registry."
                }),
        async (argv) => {
            cliContext.instrumentPostHogEvent({
                command: "fern automations preview"
            });

            const project = await loadProjectAndRegisterWorkspacesWithContext(cliContext, {
                commandLineApiWorkspace: undefined,
                defaultToAllApiWorkspaces: true
            });

            const groups = listPreviewGroups({
                workspaces: project.apiWorkspaces,
                groupFilter: argv.group
            });

            if (groups.length === 0) {
                if (argv.json) {
                    process.stdout.write(JSON.stringify({ results: [] }, null, 2) + "\n");
                } else {
                    cliContext.logger.info("No eligible generator groups found for preview.");
                }
                return;
            }

            cliContext.logger.info(
                `Found ${groups.length} previewable group(s): ${groups.map((g) => g.groupName).join(", ")}`
            );

            const results: AutomationsPreviewGroupResult[] = [];

            for (const group of groups) {
                const apiLabel = group.apiName != null ? ` (api: ${group.apiName})` : "";
                cliContext.logger.info(`Running preview for ${group.groupName}${apiLabel}...`);

                try {
                    const result = await sdkPreview({
                        cliContext,
                        groupName: group.groupName,
                        generatorFilter: undefined,
                        apiName: group.apiName ?? undefined,
                        output: undefined,
                        local: false,
                        pushDiff: argv["push-diff"]
                    });

                    if (result.status === "success") {
                        results.push({
                            groupName: group.groupName,
                            apiName: group.apiName,
                            status: "success",
                            org: result.org,
                            previews: result.previews
                        });
                    } else {
                        results.push({
                            groupName: group.groupName,
                            apiName: group.apiName,
                            status: "error",
                            error: result.message
                        });
                    }
                } catch (error) {
                    const message = errorMessageOrString(error);
                    cliContext.logger.warn(`Preview failed for group '${group.groupName}': ${message}`);
                    results.push({
                        groupName: group.groupName,
                        apiName: group.apiName,
                        status: "error",
                        error: message
                    });
                }
            }

            if (argv.json) {
                process.stdout.write(JSON.stringify({ results }, null, 2) + "\n");
            } else {
                for (const groupResult of results) {
                    if (groupResult.status === "success" && groupResult.previews != null) {
                        for (const preview of groupResult.previews) {
                            if (preview.install) {
                                cliContext.logger.info(`${groupResult.groupName}: ${preview.install}`);
                            }
                        }
                    } else if (groupResult.status === "error") {
                        cliContext.logger.warn(`${groupResult.groupName}: ${groupResult.error}`);
                    }
                }
            }

            const hasErrors = results.some((r) => r.status === "error");
            if (hasErrors) {
                process.exitCode = 1;
            }
        }
    );
}

/**
 * `fern automations generate`
 *
 * Runs SDK generation for every eligible generator across every API × group in the project,
 * aggregating per-generator outcomes into a single summary. Designed to be invoked as one
 * step inside the `fern-api/fern-generate` GitHub Action.
 *
 * Targeting (all optional — omit to fan out across everything):
 *   - `--api`       Restrict to one API in a multi-API repo.
 *   - `--group`     Restrict to one generator group. `default-group` in generators.yml is
 *                   intentionally ignored — automation fan-out means "all groups" by default.
 *   - `--generator` Restrict to one generator, by 0-based index or name. Indexes reject with
 *                   an error if the targeted generator opts out of automation; names silently
 *                   filter opted-out matches (a name can match multiple generators).
 *
 * Opt-out: generators with `automations.generate: false`, `autorelease: false`, or local-file-system
 * output are silently skipped during fan-out (they never appear in the summary).
 *
 * Automation-mode behaviors (inherited from `automationMode: true`, driven by Fiddle):
 *   - Separate PRs: each invocation creates its own PR, preserving 1:1 spec→SDK mapping.
 *   - No-diff detection: identical-to-default-branch output skips the PR/push.
 *   - Breaking-change detection: MAJOR bumps (via `--version AUTO`) surface in the PR body
 *     and disable automerge.
 *   - Automerge (with `--auto-merge`): enables GitHub automerge; SDK-repo branch protection
 *     still governs actual merge.
 *
 * Reporting:
 *   - stdout: one `X succeeded · Y skipped · Z failed` line at the end.
 *   - Markdown summary: auto-appended to `$GITHUB_STEP_SUMMARY` when that env var is set
 *     (GitHub Actions sets it; any other CI can opt in by setting it to a writable path).
 *   - `--json-file-output <path>`: CI-neutral JSON file with per-generator status, version, and error.
 *   - Exit code: non-zero iff any generator fails. Siblings keep running past a failure.
 *
 * Environment:
 *   - FERN_TOKEN: required. Authenticates with Fern services.
 *   - FERN_RUN_ID: optional. Correlation ID for cross-repo tracing. Typically set to
 *     `${{ github.run_id }}-${{ strategy.job-index }}` in GitHub Actions.
 *
 * Examples:
 *   # Fan out across every eligible generator in the project.
 *   fern automations generate --version AUTO --auto-merge
 *
 *   # Restrict to one API and emit a JSON summary for a non-GitHub CI.
 *   fern automations generate --api payments --version AUTO --json-file-output ./fern-report.json
 */
function addAutomationsGenerateCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command(
        "generate",
        false, // hidden
        (yargs) =>
            yargs
                .option("api", {
                    type: "string",
                    description:
                        "Filter to a specific API in a multi-API repo (e.g. 'foo' for fern/apis/foo/). " +
                        "Omit to fan out across every API in the project."
                })
                .option("group", {
                    type: "string",
                    description:
                        "Filter to a specific generator group (e.g. 'sdk'). " +
                        "Omit to fan out across every group. The default-group field in generators.yml " +
                        "is intentionally ignored."
                })
                .option("generator", {
                    type: "string",
                    description:
                        "Target a specific generator by 0-based index (e.g. '0', '1') or by name. " +
                        "When targeting an opted-out generator by index, the command rejects with an " +
                        "error rather than silently skipping. Omit to fan out across every eligible " +
                        "generator in the selected APIs and groups."
                })
                .option("version", {
                    type: "string",
                    description:
                        "Version for generated packages. Use 'AUTO' for AI-based semantic versioning " +
                        "that analyzes the diff and determines MAJOR/MINOR/PATCH automatically."
                })
                .option("auto-merge", {
                    boolean: true,
                    default: false,
                    description:
                        "Enable GitHub automerge on generated PRs. Automerge is skipped when " +
                        "breaking changes (MAJOR bump) are detected, regardless of this flag."
                })
                .option("json-file-output", {
                    type: "string",
                    description:
                        "Write a JSON summary of per-generator results to the given path. " +
                        "CI-neutral companion to the markdown summary auto-written to $GITHUB_STEP_SUMMARY."
                }),
        async (argv) => {
            await executeAutomationsGenerate({
                cliContext,
                options: {
                    api: argv.api,
                    group: argv.group,
                    generator: argv.generator,
                    version: argv.version,
                    autoMerge: argv["auto-merge"],
                    jsonOutputPath: argv["json-file-output"]
                }
            });
        }
    );
}

/**
 * `fern automations upgrade`
 *
 * Wraps `fern upgrade` (CLI version) and `fern generator upgrade` (generator
 * versions) into a single command that outputs structured JSON to stdout.
 *
 * Designed for consumption by the fern-upgrade GitHub Action, replacing the
 * previous snapshot.js / diff.js approach with a single CLI invocation.
 *
 * Flags:
 *   --include-major   Include major version bumps for generators (default: false).
 *   --json            Output structured JSON to stdout (for machine consumption).
 *
 * JSON output format (--json):
 *   {
 *     "cli": { "from": "4.66.0", "to": "4.96.0", "upgraded": true },
 *     "generators": [
 *       {
 *         "name": "fernapi/fern-typescript-sdk",
 *         "group": "ts-sdk",
 *         "api": "api",
 *         "from": "3.63.4",
 *         "to": "3.65.5",
 *         "changelog": "https://buildwithfern.com/learn/sdks/generators/typescript/changelog",
 *         "migrationsApplied": 1
 *       }
 *     ],
 *     "skippedMajor": [{ "name": "...", "current": "0.28.0", "latest": "1.37.0" }],
 *     "alreadyUpToDate": [{ "name": "...", "version": "3.65.5" }],
 *     "pr": {
 *       "title": "chore(fern): upgrade CLI 4.66.0 → 4.96.0 and 1 generator",
 *       "body": "## Fern Upgrade\n...",
 *       "commitMessage": "chore: upgrade fern cli 4.66.0 -> 4.96.0, typescript-sdk 3.63.4 -> 3.65.5"
 *     }
 *   }
 *
 * Example GitHub Actions usage:
 *   - run: |
 *       UPGRADE_JSON=$(fern automations upgrade --json --include-major)
 *       echo "upgrade-json=$UPGRADE_JSON" >> "$GITHUB_OUTPUT"
 *     env:
 *       FERN_TOKEN: ${{ secrets.FERN_TOKEN }}
 */
function addAutomationsUpgradeCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command(
        "upgrade",
        false, // hidden
        (yargs) =>
            yargs
                .option("include-major", {
                    boolean: true,
                    default: true,
                    description:
                        "Whether to include major version upgrades for generators. " +
                        "When true (default), all upgrades including major versions are applied."
                })
                .option("json", {
                    boolean: true,
                    default: false,
                    description: "Output results as JSON to stdout (for machine consumption)."
                }),
        async (argv) => {
            cliContext.instrumentPostHogEvent({
                command: "fern automations upgrade"
            });

            const result = await executeAutomationsUpgrade({
                cliContext,
                options: {
                    includeMajor: argv["include-major"]
                }
            });

            if (argv.json) {
                cliContext.writeJsonToStdout(result);
            } else {
                // Human-readable summary
                const { cli: cliResult, generators, skippedMajor, alreadyUpToDate } = result;
                if (cliResult.upgraded) {
                    cliContext.logger.info(`CLI: ${cliResult.from} -> ${cliResult.to}`);
                } else {
                    cliContext.logger.info(`CLI: ${cliResult.from} (already up to date)`);
                }
                if (generators.length > 0) {
                    cliContext.logger.info(`Generators upgraded: ${generators.length}`);
                    for (const gen of generators) {
                        cliContext.logger.info(`  ${gen.name}: ${gen.from} -> ${gen.to}`);
                    }
                }
                if (alreadyUpToDate.length > 0) {
                    cliContext.logger.info(`Generators already up to date: ${alreadyUpToDate.length}`);
                }
                if (skippedMajor.length > 0) {
                    cliContext.logger.info(`Major upgrades available (skipped): ${skippedMajor.length}`);
                    for (const skip of skippedMajor) {
                        cliContext.logger.info(`  ${skip.name}: ${skip.current} -> ${skip.latest}`);
                    }
                }
            }
        }
    );
}

function addSdkPreviewCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command(
        "preview",
        false, // hidden
        (yargs) =>
            yargs
                .option("group", {
                    type: "string",
                    description: "The generator group to preview"
                })
                .option("generator", {
                    type: "string",
                    description: "The name of a specific generator to run"
                })
                .option("api", {
                    type: "string",
                    description: "Only run the command on the provided API"
                })
                .option("json", {
                    boolean: true,
                    default: false,
                    description: "Output result as JSON"
                })
                .option("output", {
                    type: "array",
                    string: true,
                    description:
                        "Output targets: filesystem paths and/or registry URLs. " +
                        "When omitted, publishes to the default preview registry via remote generation. " +
                        "Examples: --output ./out (disk only), --output https://registry.example.com (registry only), " +
                        "--output ./out --output https://registry.example.com (both)."
                })
                .option("local", {
                    boolean: true,
                    default: false,
                    description:
                        "Run generation locally via Docker instead of remotely through Fiddle. " +
                        "Requires Docker to be installed. " +
                        "Can be combined with --output for local disk output."
                })
                .option("push-diff", {
                    boolean: true,
                    default: false,
                    description:
                        "Push a preview diff branch (fern-preview-{version}) to the SDK repo " +
                        "in addition to publishing to the preview registry. " +
                        "Requires the generator to have github output configuration " +
                        "and the Fern GitHub App installed on the target repo. " +
                        "Cannot be combined with --local."
                }),
        async (argv) => {
            cliContext.instrumentPostHogEvent({
                command: "fern sdk preview"
            });
            const generatorFilter =
                argv.generator != null ? warnAndCorrectIncorrectDockerOrg(argv.generator, cliContext) : undefined;
            const result = await sdkPreview({
                cliContext,
                groupName: argv.group,
                generatorFilter,
                apiName: argv.api,
                output: argv.output,
                local: argv.local,
                pushDiff: argv.pushDiff
            });
            writeSdkPreviewOutput({ result, json: argv.json, cliContext });
        }
    );
}

function writeSdkPreviewOutput({
    result,
    json,
    cliContext
}: {
    result: SdkPreviewResult;
    json: boolean;
    cliContext: CliContext;
}): void {
    if (json) {
        process.stdout.write(JSON.stringify(toSerializableSdkPreviewResult(result), null, 2) + "\n");
        if (result.status === "error") {
            process.exitCode = 1;
        }
        return;
    }

    if (result.status === "error") {
        if (result.messageAlreadyLogged === true) {
            process.exitCode = 1;
            return;
        }
        return cliContext.failAndThrow(
            result.message,
            undefined,
            result.code != null ? { code: result.code } : undefined
        );
    }

    if (result.previews.length > 0) {
        cliContext.logger.info("");
        const hasRegistry = result.previews.some((p) => p.registry_url !== "");
        if (hasRegistry) {
            cliContext.logger.info(
                `Published ${result.previews.length} preview package${result.previews.length > 1 ? "s" : ""}:`
            );
            for (const preview of result.previews) {
                cliContext.logger.info("");
                cliContext.logger.info(`  ${preview.package_name}@${preview.version}`);
                cliContext.logger.info(`  Install: ${preview.install}`);
                if (preview.diff_url) {
                    cliContext.logger.info(`  Diff: ${preview.diff_url}`);
                }
                if (preview.output_path) {
                    cliContext.logger.info(`  Output: ${preview.output_path}`);
                }
            }
        } else {
            cliContext.logger.info(
                `Generated ${result.previews.length} preview SDK${result.previews.length > 1 ? "s" : ""}:`
            );
            for (const preview of result.previews) {
                cliContext.logger.info("");
                cliContext.logger.info(`  ${preview.package_name}@${preview.version}`);
                if (preview.diff_url) {
                    cliContext.logger.info(`  Diff: ${preview.diff_url}`);
                }
                cliContext.logger.info(`  Output: ${preview.output_path}`);
            }
        }
    }
}

function addBetaCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command(
        "beta",
        false, // Hidden from --help while in-development.
        (yargs) =>
            yargs.help(false).version(false).strict(false).parserConfiguration({
                "unknown-options-as-args": true
            }),
        async (argv) => {
            try {
                // Pass through all arguments after "v2" to the v2 CLI
                const v2Args = argv._.slice(1).map(String);
                await runCliV2(v2Args);
            } catch (error) {
                cliContext.logger.error("CLI v2 failed:", String(error));
                cliContext.failWithoutThrowing(undefined, error, { code: CliError.Code.InternalError });
            }
        }
    );
}

function addProtocGenFernCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command(
        "protoc-gen-fern",
        false,
        // biome-ignore lint/suspicious/noEmptyBlockStatements: allow
        (yargs) => {},
        async () => {
            const plugin = protocGenFern;
            const data = await readBytes(process.stdin);
            const req = fromBinary(CodeGeneratorRequestSchema, data);
            const res = plugin.run(req);
            await writeBytes(process.stdout, toBinary(CodeGeneratorResponseSchema, res));
            process.exit(0);
        }
    );
}

function readBytes(stream: ReadStream): Promise<Uint8Array> {
    return new Promise<Uint8Array>((resolve, reject) => {
        const chunks: Uint8Array[] = [];
        stream.on("data", (chunk: Uint8Array) => chunks.push(chunk));
        stream.on("end", () => {
            resolve(new Uint8Array(Buffer.concat(chunks)));
        });
        stream.on("error", (err) => {
            reject(err);
        });
    });
}

/**
 * Corrects the incorrect "fern-api/" Docker org prefix to "fernapi/" and logs a warning.
 * Used for CLI arguments that accept generator names.
 */
function warnAndCorrectIncorrectDockerOrg(generatorName: string, cliContext: CliContext): string {
    const corrected = correctIncorrectDockerOrg(generatorName);
    if (corrected !== generatorName) {
        cliContext.logger.warn(
            `"${generatorName}" is not a valid generator name. Using "${corrected}" instead — the Docker org is "fernapi", not "${INCORRECT_DOCKER_ORG}".`
        );
    }
    return corrected;
}

function writeBytes(stream: WriteStream, data: Uint8Array): Promise<void> {
    return new Promise<void>((resolve, reject) => {
        stream.write(data, (err) => {
            if (err) {
                reject(err);
            } else {
                resolve();
            }
        });
    });
}

function addInstallDependenciesCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command(
        "install-dependencies",
        false, // hidden from --help
        // biome-ignore lint/suspicious/noEmptyBlockStatements: allow
        (yargs) => {},
        async () => {
            await installDependencies({ cliContext });
        }
    );
}

function addReplayCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command({
        command: "replay",
        describe: false, // hidden from --help
        builder: (yargs) => {
            addReplayInitCommand(yargs, cliContext);
            addReplayResolveCommand(yargs, cliContext);
            addReplayStatusCommand(yargs, cliContext);
            addReplayForgetCommand(yargs, cliContext);
            return yargs;
        },
        handler: () => {
            // parent command — subcommands handle execution
        }
    });
}

function addReplayInitCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command(
        "init",
        false, // hidden from --help
        (yargs) =>
            yargs
                .option("group", {
                    type: "string",
                    description: "Generator group from generators.yml (reads github config automatically)"
                })
                .option("api", {
                    type: "string",
                    description: "If multiple APIs, specify which API workspace to use"
                })
                .option("github", {
                    type: "string",
                    description: "GitHub repository (e.g., owner/repo). Overrides --group config."
                })
                .option("token", {
                    type: "string",
                    description: "GitHub token. Overrides --group config."
                })
                .option("dry-run", {
                    type: "boolean",
                    default: false,
                    description: "Report what would happen without making changes"
                })
                .option("max-commits", {
                    type: "number",
                    description: "Max commits to scan for generation history"
                })
                .option("force", {
                    type: "boolean",
                    default: false,
                    description: "Overwrite existing lockfile if Replay is already initialized"
                }),
        async (argv) => {
            cliContext.instrumentPostHogEvent({
                command: "fern replay init"
            });

            let githubRepo: string | undefined = argv.github;
            let token: string | undefined = argv.token;

            // If --group is provided, load config from generators.yml
            if (argv.group != null) {
                const resolved = await resolveGroupGithubConfig(cliContext, argv.group, argv.api);
                // Use group config as defaults, allow --github/--token to override
                githubRepo = githubRepo ?? resolved.githubRepo;
                token = token ?? resolved.token;
            }

            if (githubRepo == null) {
                return cliContext.failAndThrow(
                    "Missing required github config. Either use --group to read from generators.yml, or provide --github directly.",
                    undefined,
                    {
                        code: CliError.Code.ConfigError
                    }
                );
            }

            if (token == null) {
                cliContext.logger.warn(
                    "No GitHub token found. Clone may fail for private repos. Set GITHUB_TOKEN or pass --token."
                );
            }

            cliContext.logger.info(`Initializing Replay for: ${githubRepo}`);
            if (argv.dryRun) {
                cliContext.logger.info("(dry-run mode)");
            }

            try {
                const result = await replayInit({
                    githubRepo,
                    token,
                    dryRun: argv.dryRun,
                    maxCommitsToScan: argv.maxCommits,
                    force: argv.force
                });

                const logEntries = formatBootstrapSummary(result);
                for (const entry of logEntries) {
                    if (entry.level === "warn") {
                        cliContext.logger.warn(entry.message);
                    } else {
                        cliContext.logger.info(entry.message);
                    }
                }

                if (!result.bootstrap.generationCommit) {
                    return;
                }

                if (argv.dryRun) {
                    cliContext.logger.info("\nDry run complete. No changes made.");
                    return;
                }

                if (result.lockfileContent == null) {
                    return cliContext.failAndThrow("Bootstrap succeeded but lockfile content is missing.", undefined, {
                        code: CliError.Code.InternalError
                    });
                }

                // Send lockfile to Fiddle for server-side PR creation
                const fernToken = await cliContext.runTask((context) => askToLogin(context));

                const { owner, repo } = parseOwnerRepo(githubRepo);
                const fiddleOrigin = getFiddleOrigin();

                const response = await fetch(`${fiddleOrigin}/api/remote-gen/replay/init`, {
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json",
                        Authorization: `Bearer ${fernToken.value}`
                    },
                    body: JSON.stringify({
                        owner,
                        repo,
                        lockfileContents: result.lockfileContent,
                        fernignoreEntries: result.fernignoreEntries,
                        gitattributesEntries: result.gitattributesEntries,
                        prBody: result.prBody
                    })
                });

                if (!response.ok) {
                    if (response.status === 404) {
                        return cliContext.failAndThrow(
                            "The Fern GitHub App is not installed on this repository. " +
                                "Install it at https://github.com/apps/fern-api to enable server-side PR creation.",
                            undefined,
                            { code: CliError.Code.ConfigError }
                        );
                    }
                    const body = await response.text();
                    return cliContext.failAndThrow(`Failed to create PR via Fern: ${body}`, undefined, {
                        code: CliError.Code.NetworkError
                    });
                }

                const data = (await response.json()) as { prUrl: string };
                cliContext.logger.info(`\nPR created: ${data.prUrl}`);
                cliContext.logger.info("Merge the PR to enable Replay for this repository.");
            } catch (error) {
                cliContext.failAndThrow(`Failed to initialize Replay: ${extractErrorMessage(error)}`, error, {
                    code: CliError.Code.NetworkError
                });
            }
        }
    );
}

function addReplayResolveCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command(
        "resolve [directory]",
        false, // hidden from --help
        (yargs) =>
            yargs
                .positional("directory", {
                    type: "string",
                    default: ".",
                    description: "SDK directory containing .fern/replay.lock"
                })
                .option("no-check-markers", {
                    type: "boolean",
                    default: false,
                    description: "Skip checking for remaining conflict markers before committing"
                }),
        async (argv) => {
            cliContext.instrumentPostHogEvent({
                command: "fern replay resolve"
            });

            const outputDir = resolve(cwd(), argv.directory ?? ".");

            try {
                const result = await replayResolve({
                    outputDir,
                    checkMarkers: !argv.noCheckMarkers
                });

                switch (result.phase) {
                    case "applied":
                        cliContext.logger.info(
                            `Applied ${result.patchesApplied} unresolved patch(es) to your working tree.`
                        );
                        if (result.unresolvedFiles && result.unresolvedFiles.length > 0) {
                            cliContext.logger.info(`\nFiles with conflict markers:`);
                            for (const file of result.unresolvedFiles) {
                                cliContext.logger.info(`  ${file}`);
                            }
                            cliContext.logger.info(
                                `\nResolve the conflicts in your editor, then run \`fern replay resolve\` again to finalize.`
                            );
                        }
                        break;
                    case "committed":
                        cliContext.logger.info(
                            `Resolved ${result.patchesResolved} patch(es) and committed. Push when ready.`
                        );
                        break;
                    case "nothing-to-resolve":
                        cliContext.logger.info("No unresolved patches found.");
                        break;
                    default:
                        if (!result.success) {
                            if (result.reason === "unresolved-conflicts" && result.unresolvedFiles) {
                                cliContext.logger.warn(`Some files still have conflict markers:`);
                                for (const file of result.unresolvedFiles) {
                                    cliContext.logger.warn(`  ${file}`);
                                }
                                cliContext.logger.warn(`Resolve them first, then run \`fern replay resolve\` again.`);
                            } else {
                                cliContext.failAndThrow(
                                    `Resolve failed: ${result.reason ?? "unknown error"}`,
                                    undefined,
                                    { code: CliError.Code.UserError }
                                );
                            }
                        }
                }
            } catch (error) {
                cliContext.failAndThrow(`Failed to resolve: ${extractErrorMessage(error)}`, error, {
                    code: CliError.Code.InternalError
                });
            }
        }
    );
}

function addReplayStatusCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command(
        "status [directory]",
        false, // hidden from --help
        (yargs) =>
            yargs
                .positional("directory", {
                    type: "string",
                    default: ".",
                    description: "SDK directory containing .fern/replay.lock"
                })
                .option("verbose", {
                    type: "boolean",
                    alias: "v",
                    default: false,
                    description: "Show all patches with full details"
                }),
        async (argv) => {
            await cliContext.instrumentPostHogEvent({
                command: "fern replay status"
            });

            const outputDir = resolve(cwd(), argv.directory ?? ".");

            try {
                const result = replayStatus({ outputDir });

                if (!result.initialized) {
                    cliContext.logger.info("Replay is not initialized. Run `fern replay init` to get started.");
                    return;
                }

                // Header
                cliContext.logger.info(
                    `Replay: ${result.patches.length} customization(s) tracked, ${result.generationCount} generation(s)`
                );

                if (result.lastGeneration) {
                    cliContext.logger.info(
                        `Last generation: ${result.lastGeneration.sha} (${result.lastGeneration.timestamp})`
                    );
                }

                if (result.patches.length === 0) {
                    cliContext.logger.info("No customizations tracked.");
                    return;
                }

                // Patches
                const patchesToShow = argv.verbose ? result.patches : result.patches.slice(0, 10);
                for (const patch of patchesToShow) {
                    const statusTag = patch.status ? ` [${patch.status}]` : "";
                    if (argv.verbose) {
                        cliContext.logger.info(
                            `\n  ${patch.id} (${patch.type})${statusTag}\n` +
                                `    ${patch.message}\n` +
                                `    Author: ${patch.author} (${patch.sha})\n` +
                                `    Files (${patch.fileCount}): ${patch.files.join(", ")}`
                        );
                    } else {
                        cliContext.logger.info(
                            `  ${patch.id}: ${patch.message} (${patch.fileCount} file(s))${statusTag}`
                        );
                    }
                }

                if (!argv.verbose && result.patches.length > 10) {
                    cliContext.logger.info(`  ... and ${result.patches.length - 10} more (use --verbose to see all)`);
                }

                if (result.unresolvedCount > 0) {
                    cliContext.logger.warn(
                        `\n${result.unresolvedCount} patch(es) have unresolved conflicts. Run \`fern replay resolve\` to fix.`
                    );
                }

                if (result.excludePatterns.length > 0) {
                    cliContext.logger.info(`\nExclude patterns: ${result.excludePatterns.join(", ")}`);
                }
            } catch (error) {
                cliContext.failAndThrow(`Failed to get Replay status: ${extractErrorMessage(error)}`);
            }
        }
    );
}

function addReplayForgetCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command(
        "forget [args..]",
        false, // hidden from --help
        (yargs) =>
            yargs
                .positional("args", {
                    type: "string",
                    array: true,
                    description: "Patch IDs (e.g. patch-abc12345) or a search pattern"
                })
                .option("dry-run", {
                    type: "boolean",
                    default: false,
                    description: "Show what would be removed without actually removing"
                })
                .option("yes", {
                    type: "boolean",
                    alias: "y",
                    default: false,
                    description: "Skip confirmation prompts"
                })
                .option("all", {
                    type: "boolean",
                    default: false,
                    description: "Remove all tracked patches"
                }),
        async (argv) => {
            await cliContext.instrumentPostHogEvent({
                command: "fern replay forget"
            });

            const outputDir = resolve(cwd(), ".");
            const args = argv.args ?? [];
            const dryRun = argv.dryRun;

            try {
                // --all mode
                if (argv.all) {
                    const result = await replayForget({ outputDir, options: { all: true, dryRun } });

                    if (!result.initialized) {
                        cliContext.logger.info("Replay is not initialized. Nothing to forget.");
                        return;
                    }

                    if (result.removed.length === 0) {
                        cliContext.logger.info("No patches to remove.");
                        return;
                    }

                    if (dryRun) {
                        cliContext.logger.info(`Would remove ${result.removed.length} patch(es):`);
                    } else {
                        cliContext.logger.info(`Removed ${result.removed.length} patch(es):`);
                    }
                    for (const patch of result.removed) {
                        cliContext.logger.info(`  ${patch.id}: ${patch.message}`);
                    }
                    for (const warning of result.warnings) {
                        cliContext.logger.warn(warning);
                    }
                    return;
                }

                // Patch ID mode: all args start with "patch-"
                if (args.length > 0 && args.every((a) => a.startsWith("patch-"))) {
                    const result = await replayForget({ outputDir, options: { patchIds: args, dryRun } });

                    if (!result.initialized) {
                        cliContext.logger.info("Replay is not initialized. Nothing to forget.");
                        return;
                    }

                    if (result.removed.length > 0) {
                        const verb = dryRun ? "Would remove" : "Removed";
                        for (const patch of result.removed) {
                            cliContext.logger.info(`${verb}: ${patch.id} — ${patch.message}`);
                        }
                    }
                    for (const id of result.alreadyForgotten) {
                        cliContext.logger.info(`Already forgotten: ${id}`);
                    }
                    for (const warning of result.warnings) {
                        cliContext.logger.warn(warning);
                    }
                    return;
                }

                // Search/pattern mode or no-args mode
                const pattern = args.length === 1 ? args[0] : undefined;
                const result = await replayForget({ outputDir, options: { pattern } });

                if (!result.initialized) {
                    cliContext.logger.info("Replay is not initialized. Nothing to forget.");
                    return;
                }

                const matched = result.matched ?? [];
                if (matched.length === 0) {
                    if (pattern) {
                        cliContext.logger.info(`No patches matching "${pattern}".`);
                    } else {
                        cliContext.logger.info("No patches tracked.");
                    }
                    return;
                }

                // Show matched patches
                cliContext.logger.info(`${matched.length} patch(es) matched:`);
                for (const patch of matched) {
                    const stat = `+${patch.diffstat.additions}/-${patch.diffstat.deletions}`;
                    cliContext.logger.info(`  ${patch.id}: ${patch.message} (${stat})`);
                }

                if (dryRun) {
                    cliContext.logger.info("\nDry run — no patches removed.");
                    return;
                }

                if (!argv.yes) {
                    if (!process.stdout.isTTY) {
                        cliContext.failAndThrow(
                            "Confirmation required. Use --yes to skip confirmation in non-interactive mode."
                        );
                        return;
                    }

                    // Simple y/N confirmation
                    const readline = await import("readline");
                    const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
                    const answer = await new Promise<string>((resolvePrompt) => {
                        rl.question(`\nRemove ${matched.length} patch(es)? [y/N] `, resolvePrompt);
                    });
                    rl.close();

                    if (answer.toLowerCase() !== "y") {
                        cliContext.logger.info("Cancelled.");
                        return;
                    }
                }

                // Actually remove the matched patches
                const patchIds = matched.map((p) => p.id);
                const removeResult = await replayForget({ outputDir, options: { patchIds, dryRun: false } });

                cliContext.logger.info(
                    `Removed ${removeResult.removed.length} patch(es). ${removeResult.remaining} remaining.`
                );
                for (const warning of removeResult.warnings) {
                    cliContext.logger.warn(warning);
                }
            } catch (error) {
                cliContext.failAndThrow(`Failed to forget patches: ${extractErrorMessage(error)}`);
            }
        }
    );
}

function addOrgCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command("org", "Manage org-level configuration", (yargs) => {
        yargs.command(
            "set",
            "Set an org-level config value (admin only)",
            (setYargs) =>
                setYargs
                    .command(
                        "cli-version [version]",
                        "Set the org's Fern CLI version policy: pin an exact version, or set a min/max range",
                        (y) =>
                            y
                                .positional("version", {
                                    type: "string",
                                    description: "Pin to an exact version (sets both the floor and ceiling)"
                                })
                                .option("min", {
                                    type: "string",
                                    description: "Minimum allowed CLI version (floor)"
                                })
                                .option("max", {
                                    type: "string",
                                    description: "Maximum allowed CLI version (ceiling)"
                                })
                                .option("org", { type: "string", description: "Override org ID" }),
                        async (argv) => {
                            cliContext.instrumentPostHogEvent({ command: "fern org set cli-version" });
                            const { version, min, max } = argv;
                            if (version != null && (min != null || max != null)) {
                                cliContext.failAndThrow(
                                    "Pass either an exact version to pin (e.g. `fern org set cli-version 5.45.0`) or --min/--max to set a range, not both."
                                );
                                return;
                            }
                            if (version == null && min == null && max == null) {
                                cliContext.failAndThrow(
                                    "Nothing to set. Pass a version to pin (e.g. `fern org set cli-version 5.45.0`) or --min/--max to set a range."
                                );
                                return;
                            }
                            if (version != null) {
                                await setOrgCliVersion({ cliContext, min: version, max: version, org: argv.org });
                            } else {
                                await setOrgCliVersion({ cliContext, min, max, org: argv.org });
                            }
                        }
                    )
                    .demandCommand(1, "Specify what to set, e.g. `fern org set cli-version 5.45.0`."),
            () => {
                /* handled by subcommand */
            }
        );

        yargs.command(
            "get",
            "View org-level config",
            (y) =>
                y
                    .option("org", { type: "string", description: "Override org ID" })
                    .option("json", { type: "boolean", description: "Output as JSON" }),
            async (argv) => {
                cliContext.instrumentPostHogEvent({ command: "fern org get" });
                await getOrgConfig({ cliContext, org: argv.org, json: argv.json });
            }
        );

        yargs.command(
            "unset",
            "Remove an org-level config value (admin only)",
            (unsetYargs) =>
                unsetYargs
                    .command(
                        "cli-version",
                        "Clear the org's Fern CLI version policy (both bounds by default, or --min/--max for one end)",
                        (y) =>
                            y
                                .option("min", { type: "boolean", description: "Clear only the floor" })
                                .option("max", { type: "boolean", description: "Clear only the ceiling" })
                                .option("org", { type: "string", description: "Override org ID" }),
                        async (argv) => {
                            cliContext.instrumentPostHogEvent({ command: "fern org unset cli-version" });
                            const field = argv.min && !argv.max ? "min" : argv.max && !argv.min ? "max" : "all";
                            await unsetOrgCliVersion({ cliContext, org: argv.org, field });
                        }
                    )
                    .demandCommand(1, "Specify what to unset, e.g. `fern org unset cli-version`."),
            () => {
                /* handled by subcommand */
            }
        );

        yargs.command(
            "token",
            "Manage organization API keys",
            (tokenYargs) =>
                tokenYargs
                    .command(
                        "list",
                        "List API keys for the organization",
                        (y) =>
                            y
                                .option("org", {
                                    type: "string",
                                    description: "Override org ID (defaults to the org in fern.config.json)"
                                })
                                .option("json", { type: "boolean", description: "Output as JSON" })
                                .option("csv", { type: "boolean", description: "Output as CSV" }),
                        async (argv) => {
                            cliContext.instrumentPostHogEvent({ command: "fern org token list" });
                            await listOrgTokens({ cliContext, org: argv.org, json: argv.json, csv: argv.csv });
                        }
                    )
                    .command(
                        "create",
                        "Create an API key for the organization",
                        (y) =>
                            y
                                .option("org", {
                                    type: "string",
                                    description: "Override org ID (defaults to the org in fern.config.json)"
                                })
                                .option("description", {
                                    type: "string",
                                    description: "Name/description for the key"
                                })
                                .option("role", {
                                    type: "string",
                                    choices: ["admin", "viewer"] as const,
                                    description: "Role for the key (admin or viewer; defaults to admin)"
                                })
                                .option("json", { type: "boolean", description: "Output as JSON" }),
                        async (argv) => {
                            cliContext.instrumentPostHogEvent({ command: "fern org token create" });
                            await createOrgToken({
                                cliContext,
                                org: argv.org,
                                description: argv.description,
                                role: argv.role,
                                json: argv.json
                            });
                        }
                    )
                    .command(
                        "revoke <tokenId>",
                        "Revoke an organization API key",
                        (y) =>
                            y
                                .positional("tokenId", {
                                    type: "string",
                                    demandOption: true,
                                    description: "Token ID to revoke"
                                })
                                .option("json", { type: "boolean", description: "Output as JSON" }),
                        async (argv) => {
                            cliContext.instrumentPostHogEvent({ command: "fern org token revoke" });
                            await revokeOrgToken({ cliContext, tokenId: argv.tokenId, json: argv.json });
                        }
                    )
                    .demandCommand(1, "Specify a token command, e.g. `fern org token list`."),
            () => {
                /* handled by subcommand */
            }
        );

        yargs.command(
            "check <name>",
            "Check whether a Fern organization name is yours, free, or another team's",
            (checkYargs) =>
                checkYargs
                    .positional("name", { type: "string", demandOption: true, description: "The organization name" })
                    .option("json", { boolean: true, default: false, description: "Print the result as JSON" }),
            async (argv) => {
                cliContext.instrumentPostHogEvent({ command: "fern org check" });
                await checkOrganization({ cliContext, name: argv.name, json: argv.json });
            }
        );

        yargs.command(
            "create <name>",
            "Create a Fern organization, with you as its first member",
            (createYargs) =>
                createYargs
                    .positional("name", { type: "string", demandOption: true, description: "The organization name" })
                    .option("json", { boolean: true, default: false, description: "Print the result as JSON" }),
            async (argv) => {
                cliContext.instrumentPostHogEvent({ command: "fern org create" });
                await createOrganization({ cliContext, name: argv.name, json: argv.json });
            }
        );

        return yargs;
    });
}

function addAgentCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command("agent", "Set up coding agents to work with Fern", (yargs) =>
        yargs
            .command(
                "setup",
                "Add the Fern and fern-docs skills for your coding agents",
                (setupYargs) =>
                    setupYargs
                        .option("mcp", {
                            boolean: true,
                            default: false,
                            description: "Also connect Fern's MCP server (signs you in to Fern)"
                        })
                        .option("skip-skill", {
                            boolean: true,
                            default: false,
                            description: "Don't add the fern-docs skill"
                        }),
                async (argv) => {
                    cliContext.instrumentPostHogEvent({ command: "fern agent setup" });
                    await setupAgent({
                        cliContext,
                        organization: await getOrganization(cliContext),
                        mcp: argv.mcp,
                        skipSkill: argv["skip-skill"]
                    });
                }
            )
            .demandCommand(1, "Specify an agent command, e.g. `fern agent setup`.")
    );
}

function addDetectCommand(cli: Argv<GlobalCliOptions>, cliContext: CliContext) {
    cli.command(
        "detect",
        "Show the API specs, frameworks, docs tools, and coding agents Fern finds here",
        (yargs) => yargs.option("json", { boolean: true, default: false, description: "Print the result as JSON" }),
        async (argv) => {
            cliContext.instrumentPostHogEvent({ command: "fern detect" });
            await detect({ cliContext, json: argv.json });
        }
    );
}

function parseOwnerRepo(githubRepo: string): { owner: string; repo: string } {
    const cleaned = githubRepo
        .replace(/^https?:\/\//, "")
        .replace(/\.git$/, "")
        .replace(/^github\.com\//, "");
    const parts = cleaned.split("/");
    const owner = parts[parts.length - 2];
    const repo = parts[parts.length - 1];
    if (owner == null || repo == null) {
        throw new CliError({
            message: `Could not parse owner/repo from: ${githubRepo}`,
            code: CliError.Code.ParseError
        });
    }
    return { owner, repo };
}
