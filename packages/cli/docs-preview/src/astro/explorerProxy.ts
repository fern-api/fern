import { extractErrorMessage } from "@fern-api/core-utils";
import http from "http";
import type { Duplex } from "stream";
import { Readable } from "stream";
import { type RawData, WebSocket, WebSocketServer } from "ws";

/**
 * `fern docs dev` serves the API Explorer's proxy itself: on a loopback page the Explorer sends
 * `/__proxy/<target URL>` to the page's own origin (as self-hosted docs do), because proxy.ferndocs.com
 * only serves published docs sites.
 */
export const EXPLORER_PROXY_PATH = "/__proxy/";

const REQUEST_HEADERS = "x-fern-proxy-request-headers";
const RESPONSE_HEADERS = "X-Fern-Proxy-Response-Headers";
const RESPONSE_TIME = "X-Fern-Proxy-Response-Time";

/** Never forwarded: they describe the local hop, or carry the dev server's own cookies. */
const DROPPED_REQUEST_HEADERS = new Set([
    "host",
    "origin",
    "referer",
    "cookie",
    "connection",
    "keep-alive",
    "transfer-encoding",
    "upgrade",
    "content-length"
]);
/** `fetch` decodes the body and sets its own framing, so the upstream's values no longer apply. */
const DROPPED_RESPONSE_HEADERS = new Set([
    "connection",
    "keep-alive",
    "transfer-encoding",
    "content-encoding",
    "content-length",
    "set-cookie",
    "clear-site-data"
]);

export function isExplorerProxyPath(url: string | undefined): boolean {
    return url?.startsWith(EXPLORER_PROXY_PATH) ?? false;
}

/** Returns the target of `/__proxy/<target URL>` if it uses one of `protocols`. */
export function parseExplorerProxyTarget(url: string | undefined, protocols: readonly string[]): URL | undefined {
    if (!isExplorerProxyPath(url)) {
        return undefined;
    }
    // Some clients collapse the `//` after the scheme once it's inside a path.
    const raw = (url ?? "").slice(EXPLORER_PROXY_PATH.length).replace(/^([a-z]+:)\/*/i, "$1//");
    try {
        const target = new URL(raw);
        return protocols.includes(target.protocol) ? target : undefined;
    } catch {
        return undefined;
    }
}

function isLoopbackHost(hostname: string): boolean {
    return (
        hostname === "localhost" || hostname.endsWith(".localhost") || hostname === "127.0.0.1" || hostname === "[::1]"
    );
}

function isLoopbackAddress(address: string | undefined): boolean {
    return address != null && (address.startsWith("127.") || address === "::1" || address.startsWith("::ffff:127."));
}

/**
 * Only the docs page itself may use the proxy. Otherwise any website open in the browser (or a LAN peer, since the
 * dev server listens on every interface) could relay through it into the developer's network.
 */
export function isAllowedExplorerProxyCaller(req: http.IncomingMessage): boolean {
    if (!isLoopbackAddress(req.socket.remoteAddress)) {
        return false;
    }
    const host = req.headers.host;
    if (host == null) {
        return false;
    }
    let hostname: string;
    try {
        hostname = new URL(`http://${host}`).hostname;
    } catch {
        return false;
    }
    if (!isLoopbackHost(hostname)) {
        return false;
    }
    const fetchSite = req.headers["sec-fetch-site"];
    if (fetchSite != null && fetchSite !== "same-origin" && fetchSite !== "none") {
        return false;
    }
    const origin = req.headers.origin;
    return origin == null || origin === `http://${host}` || origin === `https://${host}`;
}

function sendError(res: http.ServerResponse, status: number, error: string): void {
    const body = JSON.stringify({ error });
    res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
    res.end(body);
}

function getForwardedHeaders(req: http.IncomingMessage): Headers {
    const allowed = new Set(
        (typeof req.headers[REQUEST_HEADERS] === "string" ? req.headers[REQUEST_HEADERS] : "")
            .toLowerCase()
            .split(",")
            .map((name) => name.trim())
            .filter((name) => name.length > 0)
    );
    const headers = new Headers();
    for (const [name, value] of Object.entries(req.headers)) {
        if (value == null || DROPPED_REQUEST_HEADERS.has(name) || name.startsWith("x-fern-proxy-")) {
            continue;
        }
        if (allowed.size > 0 && !allowed.has(name)) {
            continue;
        }
        headers.set(name, Array.isArray(value) ? value.join(", ") : value);
    }
    return headers;
}

async function readBody(req: http.IncomingMessage): Promise<Uint8Array<ArrayBuffer> | undefined> {
    if (req.method === "GET" || req.method === "HEAD") {
        return undefined;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
        chunks.push(chunk as Buffer);
    }
    return chunks.length > 0 ? new Uint8Array(Buffer.concat(chunks)) : undefined;
}

/** Handles `/__proxy/` HTTP requests; returns false for any other path. */
export function handleExplorerProxyRequest(req: http.IncomingMessage, res: http.ServerResponse): boolean {
    if (!isExplorerProxyPath(req.url)) {
        return false;
    }
    void proxyRequest(req, res);
    return true;
}

async function proxyRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!isAllowedExplorerProxyCaller(req)) {
        sendError(res, 403, "The local API Explorer proxy only serves requests from this docs preview.");
        return;
    }
    const target = parseExplorerProxyTarget(req.url, ["http:", "https:"]);
    if (target == null) {
        sendError(res, 400, "Expected /__proxy/<http or https URL>.");
        return;
    }
    const abort = new AbortController();
    res.once("close", () => abort.abort());
    const startTime = Date.now();
    let upstream: Response;
    try {
        upstream = await fetch(target, {
            method: req.method,
            headers: getForwardedHeaders(req),
            body: await readBody(req),
            signal: abort.signal
        });
    } catch (err) {
        if (!res.headersSent && !abort.signal.aborted) {
            sendError(res, 502, `Failed to reach ${target.host}: ${extractErrorMessage(err)}`);
        }
        return;
    }
    const headers: Record<string, string> = {};
    upstream.headers.forEach((value, name) => {
        if (!DROPPED_RESPONSE_HEADERS.has(name)) {
            headers[name] = value;
        }
    });
    // The response is served from the preview's origin, so never let it run as a page there.
    headers["content-security-policy"] = "sandbox";
    headers["x-content-type-options"] = "nosniff";
    headers[RESPONSE_HEADERS] = [...new Set(upstream.headers.keys())].join(",");
    headers[RESPONSE_TIME] = `${Date.now() - startTime}`;
    res.writeHead(upstream.status, upstream.statusText, headers);
    if (upstream.body == null) {
        res.end();
        return;
    }
    const body = Readable.fromWeb(upstream.body as Parameters<typeof Readable.fromWeb>[0]);
    body.on("error", () => res.destroy());
    body.pipe(res);
}

/** The subprotocol the upstream accepted, so the browser is answered with the same one. */
const upstreamProtocols = new WeakMap<http.IncomingMessage, string>();
const webSocketServer = new WebSocketServer({
    noServer: true,
    handleProtocols: (_offered, req) => upstreamProtocols.get(req) || false
});

/** Handles `/__proxy/` WebSocket upgrades; returns false for any other path. */
export function handleExplorerProxyUpgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer): boolean {
    if (!isExplorerProxyPath(req.url)) {
        return false;
    }
    const target = parseExplorerProxyTarget(req.url, ["ws:", "wss:"]);
    if (!isAllowedExplorerProxyCaller(req) || target == null) {
        socket.end(`HTTP/1.1 ${target == null ? "400 Bad Request" : "403 Forbidden"}\r\nConnection: close\r\n\r\n`);
        return true;
    }
    const protocols = (req.headers["sec-websocket-protocol"] ?? "")
        .split(",")
        .map((protocol) => protocol.trim())
        .filter((protocol) => protocol.length > 0);
    // Connect upstream first so the browser's handshake can echo the subprotocol the API picked.
    let upstream: WebSocket;
    try {
        upstream = new WebSocket(target, protocols);
    } catch {
        socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
        return true;
    }
    const early: Array<{ data: RawData; isBinary: boolean }> = [];
    let client: WebSocket | undefined;
    upstream.on("message", (data, isBinary) => {
        if (client != null) {
            client.send(data, { binary: isBinary });
        } else {
            early.push({ data, isBinary });
        }
    });
    let handshakeDone = false;
    const failHandshake = (): void => {
        if (handshakeDone) {
            return;
        }
        handshakeDone = true;
        socket.end("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n");
        upstream.terminate();
    };
    const cancelHandshake = (): void => {
        if (handshakeDone) {
            return;
        }
        handshakeDone = true;
        socket.destroy();
        upstream.terminate();
    };
    upstream.on("error", failHandshake);
    upstream.once("unexpected-response", (_request, response) => {
        response.resume();
        failHandshake();
    });
    socket.on("error", cancelHandshake);
    socket.once("end", cancelHandshake);
    socket.once("close", cancelHandshake);
    upstream.once("open", () => {
        if (handshakeDone) {
            return;
        }
        handshakeDone = true;
        upstream.off("error", failHandshake);
        socket.off("error", cancelHandshake);
        socket.off("end", cancelHandshake);
        socket.off("close", cancelHandshake);
        const abortUpgrade = (): void => {
            if (client == null) {
                early.length = 0;
                upstream.terminate();
            }
        };
        upstream.on("error", abortUpgrade);
        socket.once("close", abortUpgrade);
        upstreamProtocols.set(req, upstream.protocol);
        webSocketServer.handleUpgrade(req, socket, head, (accepted) => {
            client = accepted;
            upstream.off("error", abortUpgrade);
            socket.off("close", abortUpgrade);
            for (const { data, isBinary } of early.splice(0)) {
                accepted.send(data, { binary: isBinary });
            }
            accepted.on("message", (data, isBinary) => upstream.send(data, { binary: isBinary }));
            const closeBoth = (code?: number, reason?: Buffer): void => {
                const hasForwardableCode =
                    code != null && code >= 1000 && code < 5000 && code !== 1005 && code !== 1006;
                for (const ws of [accepted, upstream]) {
                    if (ws.readyState === WebSocket.OPEN) {
                        if (hasForwardableCode) {
                            ws.close(code, reason);
                        } else if (code === 1005) {
                            ws.close();
                        } else {
                            ws.close(1011);
                        }
                    } else if (ws.readyState === WebSocket.CONNECTING) {
                        ws.terminate();
                    }
                }
            };
            accepted.on("close", (code, reason) => closeBoth(code, reason));
            upstream.on("close", (code, reason) => closeBoth(code, reason));
            accepted.on("error", () => closeBoth());
            upstream.on("error", () => closeBoth());
        });
    });
    return true;
}
