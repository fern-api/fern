import { AbsoluteFilePath, join, RelativeFilePath } from "@fern-api/fs-utils";
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from "fs/promises";
import { tmpdir } from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { hashFilesWithLocalRefs, PersistentResultCache } from "../utils/PersistentResultCache.js";

describe("PersistentResultCache", () => {
    let workdir: AbsoluteFilePath;

    beforeEach(async () => {
        workdir = AbsoluteFilePath.of(await mkdtemp(path.join(tmpdir(), "fern-result-cache-")));
    });

    afterEach(async () => {
        await rm(workdir, { recursive: true, force: true });
    });

    function file(name: string): AbsoluteFilePath {
        return join(workdir, RelativeFilePath.of(name));
    }

    it("reads back what it wrote and misses unknown keys", async () => {
        const cache = new PersistentResultCache({ directory: file("cache") });
        await cache.write("a", "contents");

        expect(await cache.read("a")).toEqual("contents");
        expect(await cache.read("b")).toBeUndefined();
    });

    it("evicts the least recently used entries beyond the size limit", async () => {
        const directory = file("cache");
        const cache = new PersistentResultCache({ directory, maxBytes: 2 });
        await cache.write("old", "1");
        await utimes(path.join(directory, "old.json"), new Date(0), new Date(0));
        await cache.write("middle", "2");
        await cache.write("new", "3");

        expect((await readdir(directory)).sort()).toEqual(["middle.json", "new.json"]);
    });

    it("keeps the newest entry even when it exceeds the size limit", async () => {
        const directory = file("cache");
        const cache = new PersistentResultCache({ directory, maxBytes: 1 });
        await cache.write("old", "1");
        await utimes(path.join(directory, "old.json"), new Date(0), new Date(0));
        await cache.write("large", "large contents");

        expect(await readdir(directory)).toEqual(["large.json"]);
    });

    it("removes temporary files left behind by a process that died mid-write", async () => {
        const directory = file("cache");
        await mkdir(directory, { recursive: true });
        await writeFile(path.join(directory, "stale.json.1.tmp"), "partial");
        await utimes(path.join(directory, "stale.json.1.tmp"), new Date(0), new Date(0));
        await writeFile(path.join(directory, "inflight.json.2.tmp"), "partial");

        await new PersistentResultCache({ directory }).write("a", "contents");

        expect((await readdir(directory)).sort()).toEqual(["a.json", "inflight.json.2.tmp"]);
    });

    it("removes the temporary file when a write fails", async () => {
        const directory = file("cache");
        const cache = new PersistentResultCache({ directory });
        await mkdir(path.join(directory, "blocked.json"), { recursive: true });

        await expect(cache.write("blocked", "contents")).rejects.toThrow();
        expect(await readdir(directory)).toEqual(["blocked.json"]);
    });

    describe("hashFilesWithLocalRefs", () => {
        it("changes when an override selected by x-fern-overrides-filepath changes", async () => {
            await writeFile(file("openapi.yml"), "x-fern-overrides-filepath: ./overrides.yml\npaths: {}\n");
            await writeFile(file("overrides.yml"), "info:\n  title: Before\n");
            const before = await hashFilesWithLocalRefs([file("openapi.yml")]);

            await writeFile(file("overrides.yml"), "info:\n  title: After\n");
            const after = await hashFilesWithLocalRefs([file("openapi.yml")]);

            expect(after).not.toEqual(before);
        });

        it("hashes spec-relative targets of refs in a subdirectory override", async () => {
            await mkdir(file("overrides"));
            await mkdir(file("schemas"));
            await writeFile(file("openapi.yml"), "paths: {}\n");
            await writeFile(
                file("overrides/overrides.yml"),
                "components:\n  schemas:\n    User:\n      $ref: ./schemas/user.yml\n"
            );
            await writeFile(file("schemas/user.yml"), "type: object\n");
            const inputs = [file("openapi.yml"), file("overrides/overrides.yml")];
            const before = await hashFilesWithLocalRefs(inputs);

            await writeFile(file("schemas/user.yml"), "type: string\n");
            const after = await hashFilesWithLocalRefs(inputs);

            expect(after).not.toEqual(before);
        });

        it("changes when a locally referenced file changes", async () => {
            await mkdir(file("schemas"));
            await writeFile(
                file("openapi.yml"),
                "components:\n  schemas:\n    User:\n      $ref: ./schemas/user.yml\n"
            );
            await writeFile(file("schemas/user.yml"), "type: object\n");
            const before = await hashFilesWithLocalRefs([file("openapi.yml")]);

            await writeFile(file("schemas/user.yml"), "type: string\n");
            const after = await hashFilesWithLocalRefs([file("openapi.yml")]);

            expect(before).toBeDefined();
            expect(after).not.toEqual(before);
        });

        it("follows refs in JSON with fragments and ignores internal refs", async () => {
            await writeFile(
                file("openapi.json"),
                JSON.stringify({ a: { $ref: "#/components/schemas/A" }, b: { $ref: "other.json#/B" } })
            );
            await writeFile(file("other.json"), "{}");
            const before = await hashFilesWithLocalRefs([file("openapi.json")]);

            await writeFile(file("other.json"), '{"B":{}}');

            expect(await hashFilesWithLocalRefs([file("openapi.json")])).not.toEqual(before);
        });

        it("returns undefined for remote refs", async () => {
            await writeFile(file("openapi.yml"), "x:\n  $ref: https://example.com/schema.yml\n");

            expect(await hashFilesWithLocalRefs([file("openapi.yml")])).toBeUndefined();
        });

        it("terminates on circular refs", async () => {
            await writeFile(file("a.yml"), "$ref: ./b.yml\n");
            await writeFile(file("b.yml"), "$ref: ./a.yml\n");

            expect(await hashFilesWithLocalRefs([file("a.yml")])).toBeDefined();
        });
    });
});
