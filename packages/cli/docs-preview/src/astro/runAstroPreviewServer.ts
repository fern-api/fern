import { extractErrorMessage, getProfileVarNames, stripTrailingSlashes } from "@fern-api/core-utils";
import { wrapWithHttps } from "@fern-api/docs-resolver";
import { AbsoluteFilePath, dirname, doesPathExist, join, RelativeFilePath } from "@fern-api/fs-utils";
import { runExeca } from "@fern-api/logging-execa";
import { Project } from "@fern-api/project-loader";
import { CliError, TaskContext } from "@fern-api/task-context";
import chalk from "chalk";
import { readFile, rm } from "fs/promises";
import http from "http";
import net from "net";
import type { Duplex } from "stream";
import { createDocsPreviewWatcher } from "../createDocsPreviewWatcher.js";
import { downloadBundle, getPathToBundleFolder, getPathToPreviewFolder } from "../downloadLocalDocsBundle.js";
import { getExternalDocsWatchPaths } from "../getExternalDocsWatchPaths.js";
import { getPreviewDocsDefinition, PreviewDocsResult } from "../previewDocs.js";
import { isContentOnlyEdit } from "../reloadUtils.js";
import { SnippetDependencyTracker } from "../SnippetDependencyTracker.js";
import { buildAstroPreviewModel } from "./buildAstroPreviewModel.js";
import { DevServerLifetime, DocsDevLifecycleEvent, DocsDevStopReason } from "./DevServerLifetime.js";
import {
    DOCS_DEV_CONTROL_HEADER,
    DOCS_DEV_SERVER_INFO_PATH,
    DOCS_DEV_SHUTDOWN_PATH,
    DocsDevServerInfo,
    formatDocsDevStopInstructions,
    getControlRequestRejection,
    getDocsDevStopInstructions
} from "./devServerControl.js";
import { handleExplorerProxyRequest, handleExplorerProxyUpgrade } from "./explorerProxy.js";
import { LocalLedgerMirror } from "./LocalLedgerMirror.js";
import { getMirroredFilePath } from "./mirroredFilePath.js";

const RELOAD_DEBOUNCE_MS = 500;
const RENDERER_READY_TIMEOUT_MS = 60_000;
const RENDERER_KILL_GRACE_MS = 2_000;
const SHUTDOWN_SIGNALS = ["SIGTERM", "SIGINT", "SIGHUP"] as const;
/** Written by fern-platform's `make-local-bundle` next to the renderer. */
const BUNDLE_MANIFEST_FILENAME = "fern-local-bundle.json";
const DEFAULT_RENDERER_ENTRY = "dist/server/entry.mjs";
/** The renderer scopes every request to this header (fern-platform `HEADER_X_FERN_HOST`). */
const X_FERN_HOST_HEADER = "x-fern-host";
/**
 * The renderer's purge route: drops its site + render caches for the `x-fern-host`.
 * Matched on path alone, so GET sidesteps Astro's same-origin check on POSTs.
 */
const RENDERER_INVALIDATE_PATH = "/api/fern-docs/invalidate";
/** Browser live-reload: the proxy injects a listener into HTML and emits here after a reload. */
const RELOAD_EVENTS_PATH = "/__fern/reload-events";
const RELOAD_SCRIPT = `<script>(function(){var s=new EventSource(${JSON.stringify(RELOAD_EVENTS_PATH)});s.onmessage=function(){location.reload()};s.onerror=function(){s.close();setTimeout(function(){location.reload()},1500)}})();</script>`;

interface AstroBundle {
    root: AbsoluteFilePath;
    entry: AbsoluteFilePath;
}

/**
 * `fern docs dev` (the default; `--legacy` runs Next.js instead): renders the docs to the ledger read model the Astro
 * app consumes in production, serves it from a loopback mirror, and runs the
 * prebuilt Astro preview-SSR renderer (downloaded from S3 and cached like the
 * Next bundle) against it. A loopback proxy on `port` stamps the `x-fern-host`
 * the renderer scopes requests by and injects a live-reload listener into HTML.
 * Reloads rebuild the model, purge the renderer, and reload the browser; a
 * failed reload keeps serving the last successful model.
 *
 * By default it runs until it receives SIGTERM/SIGINT/SIGHUP. `timeoutMs` / `idleTimeoutMs` let callers
 * (agents, CI) have it stop itself the same way, and `onLifecycleEvent` reports ready/reload/stopped
 * for `--json` output.
 */
export async function runAstroPreviewServer({
    initialProject,
    reloadProject,
    validateProject,
    context,
    port,
    bundlePath,
    backendPort,
    forceDownload = false,
    cacheDir,
    includePrivate,
    skipApi,
    timeoutMs,
    idleTimeoutMs,
    cliName = "fern",
    onLifecycleEvent
}: {
    initialProject: Project;
    reloadProject: () => Promise<Project>;
    validateProject: (project: Project) => Promise<void>;
    context: TaskContext;
    port: number;
    bundlePath?: string;
    backendPort: number;
    forceDownload?: boolean;
    cacheDir?: AbsoluteFilePath;
    /** Include `x-twilio.docsVisibility: private` elements in the previewed API reference. */
    includePrivate?: boolean;
    /** Skip building API reference sections (much faster; API reference pages are empty). */
    skipApi?: boolean;
    /** Stop this long after the server becomes ready. Unset: no limit. */
    timeoutMs?: number;
    /** Stop after this long with no HTTP requests (the live-reload stream doesn't count). Unset: no limit. */
    idleTimeoutMs?: number;
    /** Command name used in the printed stop instructions (e.g. `fern docs dev stop`). */
    cliName?: string;
    onLifecycleEvent?: (event: DocsDevLifecycleEvent) => void;
}): Promise<void> {
    const docsWorkspace = initialProject.docsWorkspaces;
    if (docsWorkspace == null) {
        return context.failAndThrow("No docs workspace found. Add a docs.yml to your fern folder.");
    }
    const bundle = await resolveAstroBundle({ bundlePath, forceDownload, cacheDir, context });

    const instance = new URL(wrapWithHttps(docsWorkspace.config.instances[0]?.url ?? `http://localhost:${port}`));
    const domain = instance.host;
    const basepath = stripTrailingSlashes(instance.pathname);
    const orgId = initialProject.config.organization;
    // The renderer only accepts generated preview hosts (`<org>-preview-<id>.docs…`).
    const rendererHost = `${orgId.toLowerCase()}-preview-local.docs.buildwithfern.com`;
    const absoluteFilePathToFern = dirname(initialProject.config._absolutePath);

    const mirror = new LocalLedgerMirror();
    await mirror.listen(backendPort);
    const mirrorEndpoint = `http://127.0.0.1:${backendPort}`;
    context.logger.debug(`Ledger mirror listening on ${mirrorEndpoint}`);

    let project = initialProject;
    let previewResult: PreviewDocsResult | undefined;
    const snippetTracker = new SnippetDependencyTracker(context);
    await snippetTracker.buildDependencyMap(project);
    // Lifecycle events are only emitted between `ready` and `stopped`; the initial build is part of startup,
    // and a rebuild still running at shutdown must not report after `stopped`.
    let isReady = false;

    const reloadDocsDefinition = async (editedAbsoluteFilepaths?: AbsoluteFilePath[]): Promise<boolean> => {
        context.logger.info("Reloading docs...");
        const startTime = Date.now();
        try {
            if (isContentOnlyEdit(editedAbsoluteFilepaths)) {
                await snippetTracker.updateDependencyMapForFiles(editedAbsoluteFilepaths ?? [], project);
            } else {
                project = await reloadProject();
                await snippetTracker.buildDependencyMap(project);
                void validateProject(project).catch((err) => {
                    context.logger.error(`Validation failed: ${extractErrorMessage(err)}`);
                });
            }

            const newPreviewResult = await getPreviewDocsDefinition({
                domain: `${instance.host}${instance.pathname}`,
                project,
                context,
                previousDocsDefinition: previewResult?.docsDefinition,
                editedAbsoluteFilepaths,
                previousPreviewResult: previewResult,
                includePrivate,
                skipApi
            });
            const model = await buildAstroPreviewModel({
                previewResult: newPreviewResult,
                orgId,
                domain,
                basepath,
                substituteEnvVars: project.docsWorkspaces?.config.settings?.substituteEnvVars ?? false,
                profileVarNames: getProfileVarNames(project.docsWorkspaces?.config.profiles),
                context
            });

            previewResult = newPreviewResult;
            mirror.replaceModel(model);
            const durationMs = Date.now() - startTime;
            context.logger.info(`Reload completed in ${durationMs}ms`);
            if (isReady) {
                onLifecycleEvent?.({ event: "reload", ok: true, durationMs });
            }
            return true;
        } catch (err) {
            if (mirror.getModel() == null) {
                context.logger.error("Failed to read docs configuration. Rendering blank page.");
            } else {
                context.logger.error("Failed to read docs configuration. Rendering last successful configuration.");
            }
            context.logger.error(extractErrorMessage(err));
            if (err instanceof Error && err.stack != null) {
                context.logger.debug(`Stack Trace:\n${err.stack}`);
            }
            if (isReady) {
                onLifecycleEvent?.({
                    event: "reload",
                    ok: false,
                    durationMs: Date.now() - startTime,
                    error: extractErrorMessage(err)
                });
            }
            return false;
        }
    };

    await reloadDocsDefinition();

    const additionalFilepaths = project.apiWorkspaces.flatMap((workspace) => workspace.getAbsoluteFilePaths());
    if (previewResult != null) {
        additionalFilepaths.push(
            ...getExternalDocsWatchPaths(absoluteFilePathToFern, previewResult.docsDefinition, [
                ...(project.docsWorkspaces?.config._absoluteFilepathsToRedirectsFiles ?? []),
                ...(project.docsWorkspaces?.config._absoluteFilepathsToProfileVarsFiles ?? [])
            ])
        );
    }
    let watcher: Awaited<ReturnType<typeof createDocsPreviewWatcher>>;
    try {
        watcher = await createDocsPreviewWatcher({ absoluteFilePathToFern, additionalFilepaths, context });
    } catch (err) {
        await mirror.close();
        throw err;
    }

    const rendererPort = await getFreePort();
    const rendererProcess = runExeca(context.logger, process.execPath, [bundle.entry], {
        cwd: bundle.root,
        env: {
            ...process.env,
            HOST: "127.0.0.1",
            PORT: rendererPort.toString(),
            NODE_ENV: "production",
            // Same contract as fern-platform's scripts/preview-ssr/entrypoint.sh, with the
            // CLI's mirror standing in for the credentialed mirror proxy.
            FERN_PREVIEW_SSR: "true",
            PROD_MODE_OVERRIDE: "true",
            LOCAL_MODE_OVERRIDE: "true",
            NEXT_PUBLIC_IS_LOCAL: "1",
            MIRROR_MODE: "true",
            MIRROR_ENDPOINT: mirrorEndpoint,
            MIRROR_FILES_ENDPOINT: `${mirrorEndpoint}/files`,
            EDGE_CONFIG: `${mirrorEndpoint}/edge-config`,
            DISABLE_IMAGE_OPTIMIZATION: "true",
            MIRROR_ALLOW_ASSET_MISS: "true",
            NEXT_PUBLIC_DOCS_DOMAIN: domain,
            SITE_DOMAIN: domain,
            SITE_BASEPATH: basepath
        },
        doNotPipeOutput: true
    });
    rendererProcess.catch(() => undefined);
    const rendererExited = new Promise<void>((resolve) => rendererProcess.once("exit", () => resolve()));
    rendererProcess.stdout?.on("data", (data: Buffer) => context.logger.debug(`[Astro] ${data.toString().trimEnd()}`));
    rendererProcess.stderr?.on("data", (data: Buffer) => context.logger.debug(`[Astro] ${data.toString().trimEnd()}`));

    const reloadClients = new Set<http.ServerResponse>();
    const lifetime = new DevServerLifetime({
        timeoutMs,
        idleTimeoutMs,
        onExpire: (reason) => {
            context.logger.info(
                reason === "timeout"
                    ? "--timeout reached; shutting down server..."
                    : "--idle-timeout reached with no requests; shutting down server..."
            );
            stop(reason);
        }
    });
    const url = `http://localhost:${port}${basepath}`;
    const proxy = createFrontProxy({
        port,
        rendererPort,
        rendererHost,
        mirrorPort: backendPort,
        basepath,
        reloadClients,
        lifetime,
        serverInfo: {
            fernDocsDev: true,
            pid: process.pid,
            port,
            backendPort,
            url,
            fernDirectory: absoluteFilePathToFern
        },
        onShutdownRequest: () => {
            context.logger.info(`Received POST ${DOCS_DEV_SHUTDOWN_PATH}; shutting down server...`);
            stop("shutdown-request");
        }
    });

    let cleanedUp = false;
    let reloadTimer: NodeJS.Timeout | undefined;
    // Settles when the server stops: resolves on a clean stop so the CLI leaves through its normal exit path
    // (which stops the terminal spinner and flushes telemetry), and rejects if the renderer crashes.
    let resolveRun: () => void = () => undefined;
    let rejectRun: (err: Error) => void = () => undefined;
    const runUntilShutdown = new Promise<void>((resolve, reject) => {
        resolveRun = resolve;
        rejectRun = reject;
    });
    const onSignal = (): void => {
        context.logger.debug("Shutting down server...");
        stop("signal");
    };
    const stop = (reason: DocsDevStopReason): void => {
        if (cleanedUp) {
            return;
        }
        if (isReady) {
            onLifecycleEvent?.({ event: "stopped", reason });
            isReady = false;
        }
        cleanup();
        if (reason !== "renderer-exit") {
            // The CLI calls process.exit() once this resolves, so wait for the renderer first or it could be orphaned.
            void rendererExited.then(resolveRun);
        }
    };
    const cleanup = (): void => {
        if (cleanedUp) {
            return;
        }
        cleanedUp = true;
        lifetime.dispose();
        if (reloadTimer != null) {
            clearTimeout(reloadTimer);
        }
        for (const signal of SHUTDOWN_SIGNALS) {
            process.off(signal, onSignal);
        }
        process.off("exit", cleanup);
        void watcher.close();
        void mirror.close();
        for (const client of reloadClients) {
            client.end();
        }
        proxy.close();
        // `.killed` turns true as soon as a signal is sent, so check whether the child has actually exited.
        const rendererRunning = () => rendererProcess.exitCode == null && rendererProcess.signalCode == null;
        if (rendererRunning()) {
            rendererProcess.kill();
            const forceKill = setTimeout(() => {
                if (rendererRunning()) {
                    rendererProcess.kill("SIGKILL");
                }
            }, RENDERER_KILL_GRACE_MS);
            void rendererExited.then(() => clearTimeout(forceKill));
        }
    };
    for (const signal of SHUTDOWN_SIGNALS) {
        process.on(signal, onSignal);
    }
    process.on("exit", cleanup);

    void rendererProcess.on("exit", (code, signal) => {
        if (cleanedUp) {
            return;
        }
        stop("renderer-exit");
        rejectRun(
            new CliError({
                message:
                    `Astro preview server exited unexpectedly (${code != null ? `code ${code}` : `signal ${signal}`}). ` +
                    "Run with --log-level debug for its output.",
                code: CliError.Code.EnvironmentError
            })
        );
    });

    try {
        await waitForPort(rendererPort, rendererProcess, RENDERER_READY_TIMEOUT_MS);
        await new Promise<void>((resolve, reject) => {
            proxy.once("error", reject);
            proxy.listen(port, () => resolve());
        });
    } catch (err) {
        cleanup();
        context.failAndThrow(`Astro preview server failed to start: ${extractErrorMessage(err)}`, undefined, {
            code: CliError.Code.EnvironmentError
        });
    }

    const notifyRenderer = async (): Promise<void> => {
        try {
            const response = await fetch(`http://127.0.0.1:${rendererPort}${RENDERER_INVALIDATE_PATH}`, {
                headers: { [X_FERN_HOST_HEADER]: rendererHost }
            });
            if (!response.ok) {
                context.logger.warn(`Astro invalidate endpoint returned ${response.status}`);
            }
        } catch (err) {
            context.logger.warn(`Failed to notify Astro of reload: ${extractErrorMessage(err)}`);
        }
        for (const client of reloadClients) {
            client.write("data: reload\n\n");
        }
    };

    const editedAbsoluteFilepaths: AbsoluteFilePath[] = [];
    let isReloading = false;
    watcher.on("all", (event: string, targetPath: string) => {
        context.logger.info(chalk.dim(`[${event}] ${targetPath}`));
        if (isReloading) {
            return;
        }
        editedAbsoluteFilepaths.push(AbsoluteFilePath.of(targetPath));
        if (reloadTimer != null) {
            clearTimeout(reloadTimer);
        }
        reloadTimer = setTimeout(() => {
            void (async () => {
                isReloading = true;
                try {
                    const filesToReload = snippetTracker.getFilesToReload(editedAbsoluteFilepaths);
                    if (await reloadDocsDefinition(filesToReload)) {
                        await notifyRenderer();
                    }
                } finally {
                    editedAbsoluteFilepaths.length = 0;
                    isReloading = false;
                }
            })();
        }, RELOAD_DEBOUNCE_MS);
    });

    if (cleanedUp) {
        // Stopped during startup: don't announce it, but still wait for the renderer to exit.
        await runUntilShutdown;
        return;
    }
    const stopInstructions = getDocsDevStopInstructions({ cliName, port, pid: process.pid });
    context.logger.info(`Docs preview server (Astro) ready on ${url}`);
    context.logger.info(formatDocsDevStopInstructions(stopInstructions));
    isReady = true;
    onLifecycleEvent?.({ event: "ready", url, port, backendPort, pid: process.pid, stop: stopInstructions });
    lifetime.start();

    await runUntilShutdown;
}

/**
 * Locates the prebuilt renderer: an explicit `--bundle-path` (a directory holding
 * `fern-local-bundle.json` or `dist/server/entry.mjs`), else the S3 bundle,
 * downloaded through the same cache/ETag flow as the Next app bundle.
 */
async function resolveAstroBundle({
    bundlePath,
    forceDownload,
    cacheDir,
    context
}: {
    bundlePath: string | undefined;
    forceDownload: boolean;
    cacheDir: AbsoluteFilePath | undefined;
    context: TaskContext;
}): Promise<AstroBundle> {
    if (bundlePath != null) {
        context.logger.info(`Using Astro bundle from path: ${bundlePath}`);
        return await readBundle(AbsoluteFilePath.of(bundlePath));
    }

    if (forceDownload) {
        const previewFolder = getPathToPreviewFolder({ astro: true, cacheDir });
        if (await doesPathExist(previewFolder)) {
            context.logger.info("Force download requested. Deleting cached Astro bundle...");
            await rm(previewFolder, { recursive: true });
        }
    }

    const bucketUrl = process.env.APP_DOCS_ASTRO_PREVIEW_BUCKET;
    if (bucketUrl == null) {
        throw new CliError({
            message: "Failed to connect to the docs preview server. Please contact support@buildwithfern.com",
            code: CliError.Code.InternalError
        });
    }
    const bundleFolder = getPathToBundleFolder({ astro: true, cacheDir });
    const result = await downloadBundle({
        bucketUrl,
        logger: context.logger,
        preferCached: true,
        astro: true,
        tryTar: true,
        cacheDir
    });
    if (result.type === "failure") {
        if (await doesPathExist(bundleFolder)) {
            context.logger.warn("Falling back to cached Astro bundle...");
        } else {
            throw new CliError({
                message:
                    "Failed to download the Astro docs preview bundle. Please reach out to support@buildwithfern.com.",
                code: CliError.Code.NetworkError
            });
        }
    }
    return await readBundle(bundleFolder);
}

async function readBundle(root: AbsoluteFilePath): Promise<AstroBundle> {
    const manifestPath = join(root, RelativeFilePath.of(BUNDLE_MANIFEST_FILENAME));
    let entry = DEFAULT_RENDERER_ENTRY;
    if (await doesPathExist(manifestPath)) {
        const manifest = JSON.parse(await readFile(manifestPath, "utf-8")) as { entry?: string };
        if (typeof manifest.entry === "string") {
            entry = manifest.entry;
        }
    }
    const entryPath = join(root, RelativeFilePath.of(entry));
    if (!(await doesPathExist(entryPath))) {
        throw new CliError({
            message: `${root} does not contain the Astro preview server (missing ${entry}).`,
            code: CliError.Code.UserError
        });
    }
    return { root, entry: entryPath };
}

/**
 * Loopback proxy in front of the renderer. Adds `x-fern-host`, serves the
 * live-reload event stream and the local control routes used by `fern docs dev stop`,
 * and appends the reload listener to HTML responses.
 */
function createFrontProxy({
    port,
    rendererPort,
    rendererHost,
    mirrorPort,
    basepath,
    reloadClients,
    lifetime,
    serverInfo,
    onShutdownRequest
}: {
    port: number;
    rendererPort: number;
    rendererHost: string;
    mirrorPort: number;
    basepath: string;
    reloadClients: Set<http.ServerResponse>;
    lifetime: DevServerLifetime;
    serverInfo: DocsDevServerInfo;
    onShutdownRequest: () => void;
}): http.Server {
    const server = http.createServer((req, res) => {
        const pathname = req.url?.split("?")[0];
        if (pathname === DOCS_DEV_SERVER_INFO_PATH || pathname === DOCS_DEV_SHUTDOWN_PATH) {
            handleControlRequest({ req, res, pathname, port, serverInfo, onShutdownRequest });
            return;
        }
        if (req.url === RELOAD_EVENTS_PATH) {
            res.writeHead(200, {
                "content-type": "text/event-stream",
                "cache-control": "no-store",
                connection: "keep-alive"
            });
            res.write(": connected\n\n");
            reloadClients.add(res);
            req.on("close", () => reloadClients.delete(res));
            return;
        }

        // The live-reload stream above stays open for as long as a tab is, so it doesn't count as activity.
        lifetime.requestStarted();
        res.once("close", () => lifetime.requestFinished());

        if (handleExplorerProxyRequest(req, res)) {
            return;
        }

        const mirroredFilePath = getMirroredFilePath(req.url, basepath);
        const upstream = http.request(
            mirroredFilePath != null
                ? {
                      host: "127.0.0.1",
                      port: mirrorPort,
                      method: req.method,
                      path: mirroredFilePath,
                      headers: req.headers
                  }
                : {
                      host: "127.0.0.1",
                      port: rendererPort,
                      method: req.method,
                      path: req.url,
                      headers: { ...req.headers, [X_FERN_HOST_HEADER]: rendererHost }
                  },
            (upstreamRes) => {
                const headers = { ...upstreamRes.headers };
                const isHtml =
                    (headers["content-type"] ?? "").includes("text/html") && headers["content-encoding"] == null;
                if (!isHtml) {
                    res.writeHead(upstreamRes.statusCode ?? 502, headers);
                    upstreamRes.pipe(res);
                    return;
                }
                const chunks: Buffer[] = [];
                upstreamRes.on("data", (chunk: Buffer) => chunks.push(chunk));
                upstreamRes.on("end", () => {
                    const html = Buffer.concat(chunks).toString("utf-8");
                    const closeBody = html.lastIndexOf("</body>");
                    const injected =
                        closeBody >= 0
                            ? `${html.slice(0, closeBody)}${RELOAD_SCRIPT}${html.slice(closeBody)}`
                            : `${html}${RELOAD_SCRIPT}`;
                    const body = Buffer.from(injected, "utf-8");
                    delete headers["transfer-encoding"];
                    headers["content-length"] = body.byteLength.toString();
                    res.writeHead(upstreamRes.statusCode ?? 502, headers);
                    res.end(body);
                });
                upstreamRes.on("error", () => res.destroy());
            }
        );
        upstream.on("error", (err) => {
            if (!res.headersSent) {
                res.writeHead(502, { "content-type": "text/plain" });
            }
            res.end(`Astro preview server unavailable: ${err.message}\n`);
        });
        req.pipe(upstream);
    });
    server.on("upgrade", (req, socket: Duplex, head: Buffer) => {
        if (!handleExplorerProxyUpgrade(req, socket, head)) {
            socket.destroy();
        }
    });
    return server;
}

/** Serves the control routes in `devServerControl.ts`. They never reach the renderer or count as idle activity. */
function handleControlRequest({
    req,
    res,
    pathname,
    port,
    serverInfo,
    onShutdownRequest
}: {
    req: http.IncomingMessage;
    res: http.ServerResponse;
    pathname: string;
    port: number;
    serverInfo: DocsDevServerInfo;
    onShutdownRequest: () => void;
}): void {
    const sendJson = (status: number, body: unknown, headers: http.OutgoingHttpHeaders = {}): void => {
        res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", ...headers });
        res.end(`${JSON.stringify(body)}\n`);
    };
    const rejection = getControlRequestRejection({
        remoteAddress: req.socket.remoteAddress,
        host: req.headers.host,
        origin: req.headers.origin,
        controlHeader: req.headers[DOCS_DEV_CONTROL_HEADER],
        serverPort: port
    });
    if (rejection != null) {
        sendJson(403, { error: rejection });
        return;
    }
    if (pathname === DOCS_DEV_SERVER_INFO_PATH) {
        if (req.method !== "GET") {
            sendJson(405, { error: "use GET" }, { allow: "GET" });
            return;
        }
        sendJson(200, serverInfo);
        return;
    }
    if (req.method !== "POST") {
        sendJson(405, { error: "use POST" }, { allow: "POST" });
        return;
    }
    // Stop only once the response is fully sent, and close the connection so a keep-alive client
    // doesn't hold the server open.
    res.once("finish", onShutdownRequest);
    sendJson(202, { stopping: true }, { connection: "close" });
}

function getFreePort(): Promise<number> {
    return new Promise((resolve, reject) => {
        const server = net.createServer();
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => {
            const address = server.address();
            const port = typeof address === "object" && address != null ? address.port : undefined;
            server.close(() => (port != null ? resolve(port) : reject(new Error("could not allocate a port"))));
        });
    });
}

function waitForPort(port: number, child: ReturnType<typeof runExeca>, timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    return new Promise((resolve, reject) => {
        let exited = false;
        void child.on("exit", (code) => {
            exited = true;
            reject(new Error(`Astro preview server exited with code ${code} before becoming ready`));
        });
        const attempt = (): void => {
            if (exited) {
                return;
            }
            if (Date.now() > deadline) {
                reject(new Error("timed out waiting for the Astro preview server to become ready"));
                return;
            }
            const socket = net.connect(port, "127.0.0.1");
            socket.once("connect", () => {
                socket.destroy();
                resolve();
            });
            socket.once("error", () => {
                socket.destroy();
                setTimeout(attempt, 200);
            });
        };
        attempt();
    });
}
