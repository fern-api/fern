import http from "http";
import type { AddressInfo } from "net";
import type { Duplex } from "stream";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebSocket, WebSocketServer } from "ws";

import {
    handleExplorerProxyRequest,
    handleExplorerProxyUpgrade,
    isAllowedExplorerProxyCaller,
    parseExplorerProxyTarget
} from "../astro/explorerProxy.js";

function listen(server: http.Server): Promise<number> {
    return new Promise((resolve) =>
        server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port))
    );
}

describe("parseExplorerProxyTarget", () => {
    it("parses the target URL after /__proxy/", () => {
        expect(parseExplorerProxyTarget("/__proxy/https://api.example.com/v1/users?x=1", ["https:"])?.href).toBe(
            "https://api.example.com/v1/users?x=1"
        );
    });

    it("restores a collapsed scheme separator", () => {
        expect(parseExplorerProxyTarget("/__proxy/https:/api.example.com/v1", ["https:"])?.href).toBe(
            "https://api.example.com/v1"
        );
    });

    it.each([
        ["/docs/page", ["https:"]],
        ["/__proxy/not a url", ["https:"]],
        ["/__proxy/file:///etc/passwd", ["http:", "https:"]],
        ["/__proxy/wss://api.example.com", ["http:", "https:"]]
    ])("rejects %s", (url, protocols) => {
        expect(parseExplorerProxyTarget(url, protocols)).toBeUndefined();
    });
});

describe("isAllowedExplorerProxyCaller", () => {
    const request = (remoteAddress: string, headers: http.IncomingHttpHeaders = { host: "localhost:3000" }) =>
        ({ socket: { remoteAddress }, headers }) as unknown as http.IncomingMessage;

    it.each(["127.0.0.1", "::1", "::ffff:127.0.0.1"])("accepts a loopback peer (%s)", (address) => {
        expect(isAllowedExplorerProxyCaller(request(address))).toBe(true);
    });

    it("refuses a LAN peer even when it sends a loopback Host", () => {
        expect(isAllowedExplorerProxyCaller(request("192.168.1.20"))).toBe(false);
        expect(isAllowedExplorerProxyCaller(request("::ffff:192.168.1.20"))).toBe(false);
    });
});

describe("explorer proxy", () => {
    let upstream: http.Server;
    let upstreamPort: number;
    let proxy: http.Server;
    let proxyPort: number;
    let echo: WebSocketServer;
    let rejecting: http.Server;
    let rejectingPort: number;
    let stalled: http.Server;
    let stalledPort: number;
    const seen: http.IncomingHttpHeaders[] = [];

    beforeAll(async () => {
        upstream = http.createServer((req, res) => {
            seen.push(req.headers);
            const chunks: Buffer[] = [];
            req.on("data", (chunk: Buffer) => chunks.push(chunk));
            req.on("end", () => {
                res.writeHead(req.url === "/missing" ? 404 : 200, {
                    "content-type": "application/json",
                    "x-upstream": "yes",
                    "set-cookie": "session=upstream"
                });
                res.end(JSON.stringify({ method: req.method, url: req.url, body: Buffer.concat(chunks).toString() }));
            });
        });
        echo = new WebSocketServer({
            server: upstream,
            handleProtocols: (offered) => (offered.has("v2") ? "v2" : false)
        });
        echo.on("connection", (socket) => socket.on("message", (data) => socket.send(`echo:${data.toString()}`)));
        upstreamPort = await listen(upstream);

        rejecting = http.createServer((_req, res) => res.writeHead(401).end());
        rejectingPort = await listen(rejecting);
        stalled = http.createServer();
        stalledPort = await listen(stalled);

        proxy = http.createServer((req, res) => {
            if (!handleExplorerProxyRequest(req, res)) {
                res.writeHead(404).end();
            }
        });
        proxy.on("upgrade", (req, socket, head) => {
            if (!handleExplorerProxyUpgrade(req, socket, head)) {
                socket.destroy();
            }
        });
        proxyPort = await listen(proxy);
    });

    afterAll(async () => {
        echo.close();
        await new Promise((resolve) => proxy.close(resolve));
        await new Promise((resolve) => upstream.close(resolve));
        rejecting.close();
        stalled.closeAllConnections();
        stalled.close();
    });

    const proxyUrl = (path: string) => `http://127.0.0.1:${proxyPort}/__proxy/http://127.0.0.1:${upstreamPort}${path}`;

    it("forwards the request and returns the upstream status, headers and body", async () => {
        const res = await fetch(proxyUrl("/v1/users?x=1"), {
            method: "POST",
            headers: {
                "content-type": "application/json",
                authorization: "Bearer token",
                "x-not-listed": "dropped",
                cookie: "local=secret",
                "X-Fern-Proxy-Request-Headers": "content-type,authorization,cookie"
            },
            body: JSON.stringify({ name: "a" })
        });
        expect(res.status).toBe(200);
        expect(res.headers.get("x-upstream")).toBe("yes");
        expect(res.headers.get("set-cookie")).toBeNull();
        expect(res.headers.get("content-security-policy")).toBe("sandbox");
        expect(res.headers.get("x-fern-proxy-response-headers")).toContain("x-upstream");
        expect(await res.json()).toEqual({ method: "POST", url: "/v1/users?x=1", body: '{"name":"a"}' });
        const headers = seen.at(-1);
        expect(headers?.authorization).toBe("Bearer token");
        expect(headers?.["content-type"]).toBe("application/json");
        expect(headers?.["x-not-listed"]).toBeUndefined();
        expect(headers?.cookie).toBeUndefined();
        expect(headers?.["x-fern-proxy-request-headers"]).toBeUndefined();
    });

    it("passes upstream error statuses through", async () => {
        const res = await fetch(proxyUrl("/missing"));
        expect(res.status).toBe(404);
    });

    it("accepts a same-origin request from the preview page", async () => {
        const res = await fetch(proxyUrl("/ok"), {
            headers: { origin: `http://127.0.0.1:${proxyPort}`, "sec-fetch-site": "same-origin" }
        });
        expect(res.status).toBe(200);
    });

    it.each([
        ["another website", { origin: "https://evil.example" }],
        ["another local port", { origin: "http://127.0.0.1:1" }],
        ["a cross-site fetch", { "sec-fetch-site": "cross-site" }],
        ["a non-loopback Host", { host: "192.168.1.20:3000" }]
    ])("refuses %s with a 403", async (_name, headers) => {
        const status = await new Promise<number | undefined>((resolve, reject) => {
            http.get(proxyUrl("/ok"), { headers }, (res) => {
                res.resume();
                resolve(res.statusCode);
            }).on("error", reject);
        });
        expect(status).toBe(403);
    });

    it("returns 400 for a target that isn't an http(s) URL", async () => {
        const res = await fetch(`http://127.0.0.1:${proxyPort}/__proxy/ftp://example.com/`);
        expect(res.status).toBe(400);
    });

    it("proxies WebSocket messages both ways", async () => {
        const socket = new WebSocket(`ws://127.0.0.1:${proxyPort}/__proxy/ws://127.0.0.1:${upstreamPort}/socket`);
        const reply = await new Promise<string>((resolve, reject) => {
            socket.on("open", () => socket.send("hello"));
            socket.on("message", (data) => resolve(data.toString()));
            socket.on("error", reject);
        });
        expect(reply).toBe("echo:hello");
        socket.close();
    });

    it("answers the browser with the subprotocol the API picked", async () => {
        const socket = new WebSocket(`ws://127.0.0.1:${proxyPort}/__proxy/ws://127.0.0.1:${upstreamPort}/socket`, [
            "v1",
            "v2"
        ]);
        const protocol = await new Promise<string>((resolve, reject) => {
            socket.on("open", () => resolve(socket.protocol));
            socket.on("error", reject);
        });
        expect(protocol).toBe("v2");
        socket.close();
    });

    it("fails the handshake when the API is unreachable", async () => {
        const socket = new WebSocket(`ws://127.0.0.1:${proxyPort}/__proxy/ws://127.0.0.1:1/socket`);
        const status = await new Promise<number | undefined>((resolve) => {
            socket.on("unexpected-response", (_req, res) => resolve(res.statusCode));
            socket.on("error", () => resolve(undefined));
        });
        expect(status).toBe(502);
    });

    it("fails the handshake when the API rejects the upgrade", async () => {
        const socket = new WebSocket(`ws://127.0.0.1:${proxyPort}/__proxy/ws://127.0.0.1:${rejectingPort}/socket`);
        const status = await new Promise<number | undefined>((resolve) => {
            socket.on("unexpected-response", (_req, res) => resolve(res.statusCode));
            socket.on("error", () => resolve(undefined));
        });
        expect(status).toBe(502);
    });

    it("cancels the upstream handshake when the browser disconnects", async () => {
        let upstreamClosed!: () => void;
        const closed = new Promise<void>((resolve) => {
            upstreamClosed = resolve;
        });
        stalled.once("upgrade", (_req, socket: Duplex) => {
            socket.once("end", () => upstreamClosed());
            socket.once("close", () => upstreamClosed());
        });
        const socket = new WebSocket(`ws://127.0.0.1:${proxyPort}/__proxy/ws://127.0.0.1:${stalledPort}/socket`);
        socket.on("error", () => undefined);
        await new Promise((resolve) => setTimeout(resolve, 50));
        socket.terminate();
        await closed;
    });

    it("refuses a WebSocket upgrade from another website", async () => {
        const socket = new WebSocket(`ws://127.0.0.1:${proxyPort}/__proxy/ws://127.0.0.1:${upstreamPort}/socket`, {
            origin: "https://evil.example"
        });
        const status = await new Promise<number | undefined>((resolve) => {
            socket.on("unexpected-response", (_req, res) => resolve(res.statusCode));
            socket.on("error", () => resolve(undefined));
        });
        expect(status).toBe(403);
    });

    it("returns 400 when WebSocket subprotocols are duplicated instead of crashing", async () => {
        const statusLine = await new Promise<string>((resolve, reject) => {
            const req = http.request({
                host: "127.0.0.1",
                port: proxyPort,
                path: `/__proxy/ws://127.0.0.1:${upstreamPort}/socket`,
                headers: {
                    Connection: "Upgrade",
                    Upgrade: "websocket",
                    "Sec-WebSocket-Version": "13",
                    "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
                    "Sec-WebSocket-Protocol": "v1, v1"
                }
            });
            req.on("response", (res) => {
                res.resume();
                resolve(`${res.statusCode}`);
            });
            req.on("error", reject);
            req.end();
        });
        expect(statusLine).toBe("400");
    });

    it("returns 400 and closes upstream when the client WebSocket handshake is invalid", async () => {
        const statusLine = await new Promise<string>((resolve, reject) => {
            const req = http.request({
                host: "127.0.0.1",
                port: proxyPort,
                path: `/__proxy/ws://127.0.0.1:${upstreamPort}/socket`,
                headers: {
                    Connection: "Upgrade",
                    Upgrade: "websocket",
                    "Sec-WebSocket-Version": "13"
                }
            });
            req.on("response", (res) => {
                res.resume();
                resolve(`${res.statusCode}`);
            });
            req.on("error", reject);
            req.end();
        });
        expect(statusLine).toBe("400");
    });
});
