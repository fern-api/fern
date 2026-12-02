import { Log, logErrorMessage, TtyAwareLogger } from "@fern-api/cli-logger";
import { extractErrorMessage } from "@fern-api/core-utils";
import { isCI } from "@fern-api/fs-utils";
import { createLogger, LOG_LEVELS, LogLevel } from "@fern-api/logger";
import { flushFeatureFlagClient, getPosthogManager, type PosthogManager } from "@fern-api/posthog-manager";
import { Project } from "@fern-api/project-loader";
import { isVersionAhead } from "@fern-api/semver-utils";
import {
    type CaptureExceptionOptions,
    CliError,
    Finishable,
    type InstructionsTopic,
    type PosthogAutomationEvent,
    type PosthogEvent,
    Startable,
    TaskAbortSignal,
    TaskContext,
    TaskResult
} from "@fern-api/task-context";

import { Workspace } from "@fern-api/workspace-loader";
import { checkbox, input, select } from "@inquirer/prompts";
import chalk from "chalk";
import { maxBy } from "lodash-es";
import {
    type AutomationTelemetryEmitOptions,
    AutomationTelemetryManager
} from "../telemetry/AutomationTelemetryManager.js";
import type { AutomationTelemetryEvent } from "../telemetry/automationTelemetryEvent.js";
import { reportError } from "../telemetry/reportError.js";
import { SentryClient } from "../telemetry/SentryClient.js";
import { CliEnvironment } from "./CliEnvironment.js";
import { StdoutRedirector } from "./StdoutRedirector.js";
import { TaskContextImpl } from "./TaskContextImpl.js";
import { getFernUpgradeMessage } from "./upgrade-utils/getFernUpgradeMessage.js";
import { FernGeneratorUpgradeInfo, getProjectGeneratorUpgrades } from "./upgrade-utils/getGeneratorVersions.js";
import { getLatestVersionOfCli } from "./upgrade-utils/getLatestVersionOfCli.js";

const WORKSPACE_NAME_COLORS = ["#2E86AB", "#A23B72", "#F18F01", "#C73E1D", "#CCE2A3"];

export interface FernCliUpgradeInfo {
    isUpgradeAvailable: boolean;
    latestVersion: string;
}

export interface FernUpgradeInfo {
    cliUpgradeInfo: FernCliUpgradeInfo | undefined;
    generatorUpgradeInfo: FernGeneratorUpgradeInfo[];
}

/** What a `fern generate` run was about to do, for its failure report (see `CliContext.setGenerationTelemetry`). */
export interface GenerationFailureTelemetry {
    /** `name@version` of every requested generator, comma-separated. */
    generators: string;
    /**
     * `fiddle`, `sdk-gen-api`, `local` (Docker), `unknown` when a remote generator's routing was not resolved,
     * or `mixed` when the requested generators route differently.
     */
    generatorRoute: "fiddle" | "sdk-gen-api" | "local" | "unknown" | "mixed";
    /** Distinct output modes of the requested generators, comma-separated (for example `downloadFiles`). */
    outputMode: string;
}

export class CliContext {
    public readonly environment: CliEnvironment;
    private readonly sentryClient: SentryClient;
    private readonly posthogManager: PosthogManager;
    private readonly automationTelemetryManager: AutomationTelemetryManager;

    private didSucceed = true;

    private numTasks = 0;
    private ttyAwareLogger: TtyAwareLogger;

    private logLevel: LogLevel = LogLevel.Info;
    private isLocal: boolean;
    private readonly stdoutRedirector = new StdoutRedirector();
    private jsonMode = false;
    private readonly linesAfterTasks: string[] = [];
    /** Put on every PostHog event of this run once set: the guest session a `--guest` run works under, and how far it got. */
    private runTelemetryProperties: Record<string, unknown> = {};

    public static async create(
        stdout: NodeJS.WriteStream,
        stderr: NodeJS.WriteStream,
        { isLocal }: { isLocal?: boolean }
    ): Promise<CliContext> {
        const posthogManager = await getPosthogManager();
        return new CliContext(stdout, stderr, { isLocal, posthogManager });
    }

    protected constructor(
        stdout: NodeJS.WriteStream,
        stderr: NodeJS.WriteStream,
        { isLocal, posthogManager }: { isLocal?: boolean; posthogManager: PosthogManager }
    ) {
        this.ttyAwareLogger = new TtyAwareLogger(stdout, stderr);
        this.isLocal = isLocal ?? false;
        this.posthogManager = posthogManager;

        const packageName = this.getPackageName();
        const packageVersion = this.getPackageVersion();
        const cliName = this.getCliName();
        if (packageName == null || packageVersion == null || cliName == null) {
            this.exitProgram();
        }
        this.environment = {
            packageName,
            packageVersion,
            cliName
        };
        this.sentryClient = new SentryClient({
            release: `cli@${this.environment.packageVersion}`,
            telemetry: {
                cliName: this.environment.cliName,
                packageVersion: this.environment.packageVersion,
                isLocal: this.isLocal
            }
        });
        this.automationTelemetryManager = new AutomationTelemetryManager(this);
    }

    private getPackageName() {
        if (process.env.CLI_PACKAGE_NAME == null) {
            this.logger.error("CLI_PACKAGE_NAME is not defined");
        }
        return process.env.CLI_PACKAGE_NAME;
    }

    private getPackageVersion() {
        if (process.env.CLI_VERSION == null) {
            this.logger.error("CLI_VERSION is not defined");
        }
        return process.env.CLI_VERSION;
    }

    private getCliName() {
        if (process.env.CLI_NAME == null) {
            this.logger.error("CLI_NAME is not defined");
        }
        return process.env.CLI_NAME;
    }

    public setLogLevel(logLevel: LogLevel): void {
        this.logLevel = logLevel;
    }

    public logFernVersionDebug(): void {
        this.logger.debug(
            `Running ${chalk.bold(`${this.environment.cliName}`)} (${this.environment.packageName}@${
                this.environment.packageVersion
            })`
        );
    }

    public failAndThrow(
        message?: string,
        error?: unknown,
        options?: { code?: CliError.Code; instructionsTopic?: InstructionsTopic | readonly InstructionsTopic[] }
    ): never {
        this.failWithoutThrowing(message, error, options);
        throw new TaskAbortSignal(
            message ??
                (error instanceof TaskAbortSignal
                    ? error.failureMessage
                    : error != null
                      ? extractErrorMessage(error)
                      : undefined)
        );
    }

    public failWithoutThrowing(
        message?: string,
        error?: unknown,
        options?: { code?: CliError.Code; instructionsTopic?: InstructionsTopic | readonly InstructionsTopic[] }
    ): void {
        this.didSucceed = false;
        if (error instanceof TaskAbortSignal) {
            return;
        }
        logErrorMessage({ message, error, logger: this.logger, instructionsTopic: options?.instructionsTopic });
        reportError(this, error, { ...options, message });
    }

    /**
     * Activate JSON-output mode: all logger output is forced to stderr
     * and process.stdout is redirected to stderr as a safety net for
     * third-party code. Call this as early as possible (e.g. in yargs
     * middleware) so that even pre-command logs stay off stdout.
     */
    public enableJsonMode(): void {
        if (this.jsonMode) {
            return;
        }
        this.jsonMode = true;
        this.stdoutRedirector.redirect();
    }

    public get isJsonMode(): boolean {
        return this.jsonMode;
    }

    public get isTTY(): boolean {
        return this.ttyAwareLogger.isTTY;
    }

    /**
     * Write a value as formatted JSON to stdout.
     * Temporarily restores the real stdout, writes, then re-redirects.
     */
    public writeJsonToStdout(value: unknown): void {
        this.writeTextToStdout(JSON.stringify(value, null, 2) + "\n");
    }

    /** Write machine-readable text to stdout while keeping status and diagnostics on stderr. */
    public writeTextToStdout(value: string): void {
        this.stdoutRedirector.restore();
        process.stdout.write(value);
        if (this.jsonMode) {
            this.stdoutRedirector.redirect();
        }
    }

    /** Runs `write` against the real stdout, so a command in JSON mode can still emit its own output there. */
    public async withRealStdout<T>(write: () => Promise<T>): Promise<T> {
        this.stdoutRedirector.restore();
        try {
            return await write();
        } finally {
            if (this.jsonMode) {
                this.stdoutRedirector.redirect();
            }
        }
    }

    /**
     * Logs a line that belongs after the command's task boxes, e.g. a next step. On a TTY, logs
     * print above the boxes, so it is held until they finish; without one it is logged now.
     */
    public logAfterTasks(line: string): void {
        if (this.isTTY) {
            this.linesAfterTasks.push(line);
        } else {
            this.logger.info(line);
        }
    }

    public async exit({ code }: { code?: number } = {}): Promise<never> {
        if (!this._suppressUpgradeMessage && !this.isLocal) {
            await this.nudgeUpgradeIfAvailable();
        }
        this.ttyAwareLogger.finish();
        for (const line of this.linesAfterTasks) {
            process.stdout.write(`${line}\n`);
        }
        try {
            await Promise.all([this.posthogManager.flush(), flushFeatureFlagClient()]);
        } catch {
            // Silently swallow – analytics should never block the CLI
        }
        await this.sentryClient.flush();
        await this.automationTelemetryManager.flush();
        this.exitProgram({ code });
    }

    private async nudgeUpgradeIfAvailable() {
        try {
            const upgradeInfo = await Promise.race<[Promise<FernUpgradeInfo>, Promise<never>]>([
                this.isUpgradeAvailable({ skipFeatureFlagRequest: true }),
                new Promise((_resolve, reject) => setTimeout(() => reject("Request timed out"), 300))
            ]);

            let upgradeMessage = await getFernUpgradeMessage({
                cliEnvironment: this.environment,
                upgradeInfo
            });
            if (upgradeMessage != null) {
                if (!upgradeMessage.endsWith("\n")) {
                    upgradeMessage += "\n";
                }
                this.stderr.info(upgradeMessage);
            }
        } catch {
            // swallow error when failing to check for upgrade
        }
    }

    public async exitIfFailed(): Promise<void> {
        if (!this.didSucceed) {
            await this.exit();
        }
    }

    private exitProgram({ code }: { code?: number } = {}): never {
        process.exit(code ?? (this.didSucceed ? 0 : 1));
    }

    private longestWorkspaceName: string | undefined;
    public registerWorkspaces(workspaces: readonly Workspace[]): void {
        const longestWorkspaceName = maxBy(
            workspaces.map((workspace) => (workspace.type === "docs" ? "docs" : (workspace.workspaceName ?? "api"))),
            (name) => name.length
        );
        if (longestWorkspaceName != null) {
            this.longestWorkspaceName = longestWorkspaceName;
        }
    }

    private project: Project | undefined;
    public registerProject(project: Project): void {
        this.project = project;
        this.automationTelemetryManager.setOrganization(project.config.organization);
    }

    public runTask<T>(run: (context: TaskContext) => T | Promise<T>): Promise<T> {
        return this.runTaskWithInit(this.constructTaskInit(), run);
    }

    public addTask(): Startable<TaskContext & Finishable> {
        return this.addTaskWithInit(this.constructTaskInit());
    }

    public async runTaskForWorkspace(
        workspace: Workspace,
        run: (context: TaskContext) => void | Promise<void>
    ): Promise<void> {
        await this.runTaskWithInit(this.constructTaskInitForWorkspace(workspace), run);
    }

    private addTaskWithInit(init: TaskContextImpl.Init): Startable<TaskContext & Finishable> {
        const context = new TaskContextImpl(init);
        this.ttyAwareLogger.registerTask(context);
        return context;
    }

    private readonly USE_NODE_18_OR_ABOVE_MESSAGE = "The Fern CLI requires Node 18+ or above.";
    private async runTaskWithInit<T>(
        init: TaskContextImpl.Init,
        run: (context: TaskContext) => T | Promise<T>
    ): Promise<T> {
        const context = this.addTaskWithInit(init).start();
        let result: T;
        try {
            result = await run(context);
        } catch (error) {
            const failureMessage =
                error instanceof TaskAbortSignal
                    ? (error.failureMessage ?? context.getLastFailureMessage())
                    : extractErrorMessage(error);
            context.failWithoutThrowing(undefined, error);

            // We need to throw a TaskAbortSignal to stop execution.
            throw new TaskAbortSignal(failureMessage);
        } finally {
            context.finish();
        }
        return result;
    }

    public instrumentPostHogEvent(event: PosthogEvent): void {
        if (!this.isLocal) {
            this.posthogManager.sendEvent(
                Object.keys(this.runTelemetryProperties).length === 0
                    ? event
                    : { ...event, properties: { ...this.runTelemetryProperties, ...event.properties } }
            );
        }
    }

    /**
     * Name the guest session a `--guest` run works under on every PostHog event from now on (the failure
     * report included), so a run that stops can be tied to its session in analytics.
     */
    public setGuestSessionTelemetry({
        sessionId,
        organizationId,
        work,
        reused
    }: {
        sessionId: string;
        organizationId: string;
        work: "sdk" | "docs";
        reused: boolean;
    }): void {
        this.runTelemetryProperties = {
            ...this.runTelemetryProperties,
            guestSessionId: sessionId,
            guestOrganizationId: organizationId,
            guestWork: work,
            guestSessionReused: reused
        };
    }

    /** How far a `--guest` run got, for its failure report: `session` (minting one), then `generate`. */
    public setGuestStage(stage: "session" | "generate"): void {
        this.runTelemetryProperties = { ...this.runTelemetryProperties, guestStage: stage };
    }

    /**
     * The config a `--guest` run reads (generators.yml, docs.yml), redacted and bounded, on every PostHog event
     * from now on, so the session's record shows what it was built from.
     */
    public setGuestConfigTelemetry({
        file,
        text,
        truncated
    }: {
        file: string;
        text: string;
        truncated: boolean;
    }): void {
        this.runTelemetryProperties = {
            ...this.runTelemetryProperties,
            guestConfigFile: file,
            guestConfig: text,
            guestConfigTruncated: truncated
        };
    }

    /**
     * What `fern generate` is about to run — generators, route (Fiddle, sdk-gen-api, local Docker) and
     * output mode — on every PostHog event from now on, so a failure report says what was being generated.
     */
    public setGenerationTelemetry(generation: GenerationFailureTelemetry | undefined): void {
        if (generation == null) {
            return;
        }
        this.runTelemetryProperties = { ...this.runTelemetryProperties, ...generation };
    }

    public instrumentPostHogAutomationEvent(event: PosthogAutomationEvent): void {
        if (!this.isLocal) {
            this.posthogManager.sendAutomationEvent(event);
        }
    }

    public captureException(error: unknown, options?: CaptureExceptionOptions): string | undefined {
        return this.sentryClient.captureException(error, options);
    }

    public emitAutomationTelemetryEvent(
        event: AutomationTelemetryEvent,
        options?: AutomationTelemetryEmitOptions
    ): void {
        this.automationTelemetryManager.emit(event, options);
    }

    public readonly logger = createLogger((level, ...args) => this.log(level, ...args));
    public readonly stderr = createLogger((level, ...args) => this.logStderr(level, ...args));

    private constructTaskInitForWorkspace(workspace: Workspace): TaskContextImpl.Init {
        const workspaceName = workspace.type === "docs" ? "docs" : (workspace.workspaceName ?? "api");
        const prefixWithoutPadding = wrapWorkspaceNameForPrefix(workspaceName);

        // we want all the prefixes to be the same length, so use this.longestWorkspaceName
        // if it's defined. (+1 so there's a space after the prefix)
        const minLengthForPrefix =
            1 +
            (this.longestWorkspaceName != null
                ? wrapWorkspaceNameForPrefix(this.longestWorkspaceName)
                : prefixWithoutPadding
            ).length;

        const prefix = prefixWithoutPadding.padEnd(minLengthForPrefix);

        // biome-ignore lint/style/noNonNullAssertion: allow
        const colorForWorkspace = WORKSPACE_NAME_COLORS[this.numTasks++ % WORKSPACE_NAME_COLORS.length]!;
        const prefixWithColor = chalk.hex(colorForWorkspace)(prefix);
        return {
            ...this.constructTaskInit(),
            logPrefix: prefixWithColor,
            title: chalk.hex(colorForWorkspace).bold(workspaceName)
        };
    }

    private constructTaskInit(): TaskContextImpl.Init {
        return {
            logImmediately: (content) => this.logImmediately(content),
            takeOverTerminal: (run) => this.ttyAwareLogger.takeOverTerminal(run),
            onResult: (result) => {
                if (result === TaskResult.Failure) {
                    this.didSucceed = false;
                }
            },
            instrumentPostHogEvent: (event) => {
                this.instrumentPostHogEvent(event);
            },
            shouldBufferLogs: false,
            captureException: (error, options) => this.sentryClient.captureException(error, options),
            emitAutomationTelemetryEvent: (event, options) => this.emitAutomationTelemetryEvent(event, options)
        };
    }

    private log(level: LogLevel, ...parts: string[]) {
        this.logImmediately([
            {
                parts,
                level,
                time: new Date()
            }
        ]);
    }

    private logStderr(level: LogLevel, ...parts: string[]) {
        this.logImmediately(
            [
                {
                    parts,
                    level,
                    time: new Date()
                }
            ],
            { stderr: true }
        );
    }

    private logImmediately(logs: Log[], { stderr = false }: { stderr?: boolean } = {}): void {
        const filtered = logs.filter((log) => LOG_LEVELS.indexOf(log.level) >= LOG_LEVELS.indexOf(this.logLevel));
        this.ttyAwareLogger.log(filtered, {
            includeDebugInfo: this.logLevel === LogLevel.Debug,
            stderr: stderr || this.jsonMode
        });
    }

    private _suppressUpgradeMessage = false;
    public suppressUpgradeMessage(): void {
        this._suppressUpgradeMessage = true;
    }

    private _isUpgradeAvailable: FernUpgradeInfo | undefined;
    public async isUpgradeAvailable({
        includePreReleases = false,
        skipFeatureFlagRequest = false
    }: {
        includePreReleases?: boolean;
        /** Reuse an already-resolved sdk-gen-api flag instead of requesting it (exit-time nudge). */
        skipFeatureFlagRequest?: boolean;
    } = {}): Promise<FernUpgradeInfo> {
        if (this._isUpgradeAvailable == null) {
            // Check if the CLI is upgradable
            this.logger.debug(`Checking if ${this.environment.packageName} upgrade is available...`);

            const latestPackageVersion = await getLatestVersionOfCli({
                cliEnvironment: this.environment,
                includePreReleases
            });
            const isUpgradeAvailable = isVersionAhead(latestPackageVersion, this.environment.packageVersion);

            this.logger.debug(
                `Latest version: ${latestPackageVersion}. ` +
                    (isUpgradeAvailable ? "Upgrade available." : "No upgrade available.")
            );

            const cliUpgrade: FernCliUpgradeInfo = {
                isUpgradeAvailable,
                latestVersion: latestPackageVersion
            };

            // Check if the generators are upgradable
            const generatorUpgrades: FernGeneratorUpgradeInfo[] = await getProjectGeneratorUpgrades({
                project: this.project,
                cliContext: this,
                skipFeatureFlagRequest
            });

            this._isUpgradeAvailable = {
                cliUpgradeInfo: cliUpgrade,
                generatorUpgradeInfo: generatorUpgrades
            };
        }
        return this._isUpgradeAvailable;
    }

    /**
     * Prompts the user for confirmation with an interactive selection menu
     * Users can navigate with arrow keys (↑/↓) and select with Enter
     * Defaults to "No" for safety on destructive actions
     * Supports Ctrl+C for cancellation (throws error which should be caught)
     * @param message The message to display to the user
     * @param defaultValue Optional default value (defaults to false - "No")
     * @returns Promise<boolean> representing the user's choice
     */
    public async confirmPrompt(
        message: string,
        defaultValue = false,
        { nonInteractiveError }: { nonInteractiveError?: string } = {}
    ): Promise<boolean> {
        return this.selectPrompt({
            message,
            nonInteractiveError,
            choices: [
                { name: "No", value: false },
                { name: "Yes", value: true }
            ],
            default: defaultValue
        });
    }

    public async selectPrompt<T>({
        message,
        choices,
        default: defaultValue,
        nonInteractiveError
    }: {
        message: string;
        choices: Array<{ name: string; value: T }>;
        default?: T;
        nonInteractiveError?: string;
    }): Promise<T> {
        this.assertInteractive(message, nonInteractiveError);
        try {
            return await select({
                message,
                choices,
                default: defaultValue,
                theme: {
                    prefix: chalk.yellow("?"),
                    style: {
                        answer: (text: string) => chalk.cyan(text),
                        message: (text: string) => chalk.bold(text),
                        highlight: (text: string) => chalk.cyan(text)
                    }
                }
            });
        } catch (error) {
            // User pressed Ctrl+C
            if ((error as Error)?.name === "ExitPromptError") {
                this.abortCancelledPrompt();
            }
            throw error;
        }
    }

    public async checkboxPrompt<T>({
        message,
        choices,
        required = false,
        validate,
        nonInteractiveError
    }: {
        message: string;
        choices: Array<{ name: string; value: T; short?: string; checked?: boolean }>;
        required?: boolean;
        validate?: (values: T[]) => boolean | string | Promise<boolean | string>;
        nonInteractiveError?: string;
    }): Promise<T[]> {
        this.assertInteractive(message, nonInteractiveError);
        try {
            return await checkbox({
                message,
                choices,
                required,
                validate:
                    validate == null
                        ? undefined
                        : (selectedChoices) => validate(selectedChoices.map((choice) => choice.value)),
                theme: {
                    prefix: chalk.yellow("?"),
                    style: {
                        answer: (text: string) => chalk.cyan(text),
                        message: (text: string) => chalk.bold(text),
                        highlight: (text: string) => chalk.cyan(text)
                    }
                }
            });
        } catch (error) {
            if ((error as Error)?.name === "ExitPromptError") {
                this.abortCancelledPrompt();
            }
            throw error;
        }
    }

    /**
     * Prompts the user for text input
     * @param message The message to display to the user
     * @param default Optional default value (defaults to undefined)
     * @param nonInteractiveError Optional error to show instead of prompting when stdin is not a TTY or in CI
     * @returns Promise<string> representing the user's input
     */
    public async getInput(config: {
        message: string;
        default?: string;
        nonInteractiveError?: string;
    }): Promise<string> {
        this.assertInteractive(config.message, config.nonInteractiveError);
        try {
            return await input({ message: config.message, default: config.default });
        } catch (error) {
            if ((error as Error)?.name === "ExitPromptError") {
                this.abortCancelledPrompt();
            }
            throw error;
        }
    }

    private abortCancelledPrompt(): never {
        this.logger.info("\nCancelled by user.");
        this.didSucceed = false;
        throw new TaskAbortSignal();
    }

    /** Whether the CLI can show interactive prompts: stdin is a terminal and we're not in CI. */
    public get isInteractive(): boolean {
        return process.stdin.isTTY === true && !isCI();
    }

    /**
     * Fails fast instead of prompting when nobody can answer, since an
     * interactive prompt on a non-TTY stdin waits forever (e.g. under an agent).
     */
    private assertInteractive(promptMessage: string, nonInteractiveError: string | undefined): void {
        if (this.isInteractive) {
            return;
        }
        this.failAndThrow(
            nonInteractiveError ??
                `Cannot prompt "${promptMessage}" in non-interactive mode (stdin is not a TTY or CI is set). Pass the value as a flag instead.`,
            undefined,
            { code: CliError.Code.ConfigError }
        );
    }
}

function wrapWorkspaceNameForPrefix(workspaceName: string): string {
    return `[${workspaceName}]:`;
}
