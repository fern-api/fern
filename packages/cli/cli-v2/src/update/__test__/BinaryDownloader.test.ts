import { AbsoluteFilePath } from "@fern-api/fs-utils";
import { randomUUID } from "crypto";
import { mkdir, readdir, readFile, rm } from "fs/promises";
import { tmpdir } from "os";
import { join as pathJoin } from "path";
import { ReadableStream } from "stream/web";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BinaryDownloader } from "../BinaryDownloader.js";

function responseWithBody(body: ReadableStream<Uint8Array>): BinaryDownloader.FetchResponse {
    return { ok: true, status: 200, statusText: "OK", body };
}

describe("BinaryDownloader", () => {
    let testDir: AbsoluteFilePath;

    beforeEach(async () => {
        testDir = AbsoluteFilePath.of(pathJoin(tmpdir(), `fern-binary-downloader-test-${randomUUID()}`));
        await mkdir(testDir, { recursive: true });
    });

    afterEach(async () => {
        await rm(testDir, { recursive: true, force: true });
    });

    it("writes the downloaded bytes to the destination", async () => {
        const downloader = new BinaryDownloader({
            fetcher: async () =>
                responseWithBody(
                    new ReadableStream<Uint8Array>({
                        start(controller) {
                            controller.enqueue(new TextEncoder().encode("hello"));
                            controller.close();
                        }
                    })
                )
        });

        const path = await downloader.download({
            url: "https://example.com/fern",
            destinationDir: testDir,
            binaryName: "fern"
        });

        expect(await readFile(path, "utf-8")).toBe("hello");
        expect(await readdir(testDir)).toEqual(["fern"]);
    });

    it("rejects and removes the partial file when the connection drops mid-download", async () => {
        const downloader = new BinaryDownloader({
            fetcher: async () =>
                responseWithBody(
                    new ReadableStream<Uint8Array>({
                        start(controller) {
                            controller.enqueue(new TextEncoder().encode("partial"));
                            controller.error(new Error("connection reset"));
                        }
                    })
                )
        });

        await expect(
            downloader.download({ url: "https://example.com/fern", destinationDir: testDir, binaryName: "fern" })
        ).rejects.toThrow("connection reset");
        expect(await readdir(testDir)).toEqual([]);
    });
});
