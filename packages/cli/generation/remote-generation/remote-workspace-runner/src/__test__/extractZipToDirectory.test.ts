import { AbsoluteFilePath } from "@fern-api/fs-utils";
import { randomBytes } from "crypto";
import { createWriteStream } from "fs";
import { mkdir, readdir, readFile, stat } from "fs/promises";
import path from "path";
import tmp from "tmp-promise";
import yazl from "yazl";
import { extractZipToDirectory, modeWithExecuteBits } from "../RemoteTaskHandler.js";

async function createTestZip(
    tmpDir: tmp.DirectoryResult,
    entries: { name: string; content?: string; mode?: number }[]
): Promise<string> {
    const zipPath = path.join(tmpDir.path, "test.zip");
    const zipfile = new yazl.ZipFile();

    for (const entry of entries) {
        if (entry.name.endsWith("/")) {
            zipfile.addEmptyDirectory(entry.name);
        } else {
            zipfile.addBuffer(
                Buffer.from(entry.content ?? ""),
                entry.name,
                entry.mode != null ? { mode: entry.mode } : {}
            );
        }
    }

    zipfile.end();

    await new Promise<void>((resolve, reject) => {
        const writeStream = createWriteStream(zipPath);
        zipfile.outputStream.pipe(writeStream);
        writeStream.on("close", resolve);
        writeStream.on("error", reject);
    });

    return zipPath;
}

describe("extractZipToDirectory", () => {
    it.skipIf(process.platform === "win32")(
        "keeps the executable bit of an entry and leaves others plain",
        async () => {
            const tmpDir = await tmp.dir({ unsafeCleanup: true });
            const zipPath = await createTestZip(tmpDir, [
                { name: "gradlew", content: "#!/bin/sh\n", mode: 0o100755 },
                { name: "run.sh", content: "#!/bin/sh\n", mode: 0o104755 },
                { name: "README.md", content: "docs", mode: 0o100644 },
                { name: "plain.txt", content: "no mode recorded" }
            ]);

            const outputDir = AbsoluteFilePath.of(path.join(tmpDir.path, "output"));
            await mkdir(outputDir, { recursive: true });

            await extractZipToDirectory(zipPath, outputDir);

            const modeOf = async (name: string): Promise<number> =>
                (await stat(path.join(outputDir, name))).mode & 0o7777;
            // The caller's umask still applies: execute is added only where the file is readable.
            expect(await modeOf("gradlew")).toBe(modeWithExecuteBits(0o755, await modeOf("README.md")));
            expect((await modeOf("gradlew")) & 0o100).toBe(0o100);
            expect((await modeOf("run.sh")) & 0o7000).toBe(0);
            expect((await modeOf("README.md")) & 0o111).toBe(0);
            expect((await modeOf("plain.txt")) & 0o111).toBe(0);

            await tmpDir.cleanup();
        }
    );

    it("extracts every file after a large compressed one", async () => {
        const tmpDir = await tmp.dir({ unsafeCleanup: true });
        // Varied text that compresses to well over a read chunk, like a large generated source file.
        const large = Array.from(
            { length: 12_000 },
            (_, i) => `let value_${i} = compute(${(i * 7919) % 104_729});\n`
        ).join("");
        const zipPath = await createTestZip(tmpDir, [
            { name: "src/large.rs", content: large },
            { name: "src/after.rs", content: "after" }
        ]);

        const outputDir = AbsoluteFilePath.of(path.join(tmpDir.path, "output"));
        await mkdir(outputDir, { recursive: true });

        await extractZipToDirectory(zipPath, outputDir);

        expect(await readFile(path.join(outputDir, "src", "large.rs"), "utf-8")).toBe(large);
        expect(await readFile(path.join(outputDir, "src", "after.rs"), "utf-8")).toBe("after");

        await tmpDir.cleanup();
    }, 15_000);

    it("extracts files correctly", async () => {
        const tmpDir = await tmp.dir({ unsafeCleanup: true });
        const zipPath = await createTestZip(tmpDir, [{ name: "file.txt", content: "hello world" }]);

        const outputDir = AbsoluteFilePath.of(path.join(tmpDir.path, "output"));
        await mkdir(outputDir, { recursive: true });

        await extractZipToDirectory(zipPath, outputDir);

        const content = await readFile(path.join(outputDir, "file.txt"), "utf-8");
        expect(content).toBe("hello world");

        await tmpDir.cleanup();
    });

    it("extracts directories correctly", async () => {
        const tmpDir = await tmp.dir({ unsafeCleanup: true });
        const zipPath = await createTestZip(tmpDir, [
            { name: "subdir/" },
            { name: "subdir/file.txt", content: "nested content" }
        ]);

        const outputDir = AbsoluteFilePath.of(path.join(tmpDir.path, "output"));
        await mkdir(outputDir, { recursive: true });

        await extractZipToDirectory(zipPath, outputDir);

        const entries = await readdir(outputDir);
        expect(entries).toContain("subdir");

        const nestedContent = await readFile(path.join(outputDir, "subdir", "file.txt"), "utf-8");
        expect(nestedContent).toBe("nested content");

        await tmpDir.cleanup();
    });

    it("handles nested directory structures", async () => {
        const tmpDir = await tmp.dir({ unsafeCleanup: true });
        const zipPath = await createTestZip(tmpDir, [
            { name: "a/" },
            { name: "a/b/" },
            { name: "a/b/c/" },
            { name: "a/b/c/deep.txt", content: "deep file" }
        ]);

        const outputDir = AbsoluteFilePath.of(path.join(tmpDir.path, "output"));
        await mkdir(outputDir, { recursive: true });

        await extractZipToDirectory(zipPath, outputDir);

        const content = await readFile(path.join(outputDir, "a", "b", "c", "deep.txt"), "utf-8");
        expect(content).toBe("deep file");

        await tmpDir.cleanup();
    });

    it("creates parent directories for files without explicit directory entries", async () => {
        const tmpDir = await tmp.dir({ unsafeCleanup: true });
        const zipPath = await createTestZip(tmpDir, [{ name: "implicit/path/file.txt", content: "implicit dirs" }]);

        const outputDir = AbsoluteFilePath.of(path.join(tmpDir.path, "output"));
        await mkdir(outputDir, { recursive: true });

        await extractZipToDirectory(zipPath, outputDir);

        const content = await readFile(path.join(outputDir, "implicit", "path", "file.txt"), "utf-8");
        expect(content).toBe("implicit dirs");

        await tmpDir.cleanup();
    });

    // yauzl <= 3.3.0's read stream stalls partway through an entry like this one on Node 26. The extraction promise
    // never settled, so the CLI exited 0 without writing the rest of the output or running what came after it.
    it("extracts an entry that spans many read chunks", async () => {
        const tmpDir = await tmp.dir({ unsafeCleanup: true });
        // Random, so it barely compresses: about 1 MiB of entry data, read in many chunks.
        const large = randomBytes(768 * 1024).toString("base64");
        const zipPath = await createTestZip(tmpDir, [
            { name: "dist/engine.mjs", content: large },
            { name: "dist/after.txt", content: "after the large entry" }
        ]);

        const outputDir = AbsoluteFilePath.of(path.join(tmpDir.path, "output"));
        await mkdir(outputDir, { recursive: true });

        await extractZipToDirectory(zipPath, outputDir);

        expect(await readFile(path.join(outputDir, "dist", "engine.mjs"), "utf-8")).toBe(large);
        expect(await readFile(path.join(outputDir, "dist", "after.txt"), "utf-8")).toBe("after the large entry");

        await tmpDir.cleanup();
    });

    it("handles empty zip files", async () => {
        const tmpDir = await tmp.dir({ unsafeCleanup: true });
        const zipPath = await createTestZip(tmpDir, []);

        const outputDir = AbsoluteFilePath.of(path.join(tmpDir.path, "output"));
        await mkdir(outputDir, { recursive: true });

        await extractZipToDirectory(zipPath, outputDir);

        const entries = await readdir(outputDir);
        expect(entries).toHaveLength(0);

        await tmpDir.cleanup();
    });
});

describe("modeWithExecuteBits", () => {
    it("adds execute for every class that can read, as an entry with 0755 and a 022 umask", () => {
        expect(modeWithExecuteBits(0o755, 0o644)).toBe(0o755);
    });

    it("does not give group or other access that the umask removed", () => {
        expect(modeWithExecuteBits(0o755, 0o600)).toBe(0o700);
        expect(modeWithExecuteBits(0o755, 0o640)).toBe(0o750);
    });

    it("grants only the classes the entry asks for", () => {
        expect(modeWithExecuteBits(0o700, 0o644)).toBe(0o744);
    });
});
