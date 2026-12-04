import { AbsoluteFilePath, dirname, join, RelativeFilePath } from "@fern-api/fs-utils";
import { createHash, randomUUID } from "crypto";
import { mkdir, readdir, readFile, rename, rm, stat, utimes, writeFile } from "fs/promises";
import path from "path";

const CACHE_FILE_EXTENSION = ".json";
const TEMPORARY_FILE_EXTENSION = ".tmp";
// One large spec's IR and Fern definition take about 20 MB, so this keeps a dozen or so large APIs.
const DEFAULT_MAX_BYTES = 256 * 1024 * 1024;
// A temporary file this old belongs to a process that died mid-write.
const STALE_TEMPORARY_FILE_MS = 60 * 60 * 1000;
const LOCAL_REF_PATTERN = /["']?\$ref["']?\s*:\s*["']?([^"'\s,}\]]+)/g;
const OVERRIDES_FILEPATH_PATTERN = /["']?x-fern-overrides-filepath["']?\s*:\s*["']?([^"'\s,}\]]+)/g;

/**
 * Stores serialized results on disk under content-addressed keys, so they survive across CLI processes.
 * Reads and writes never throw: a missing, corrupt or unwritable entry is treated as a cache miss.
 */
export class PersistentResultCache {
    private readonly directory: AbsoluteFilePath;
    private readonly maxBytes: number;

    constructor({ directory, maxBytes = DEFAULT_MAX_BYTES }: { directory: AbsoluteFilePath; maxBytes?: number }) {
        this.directory = directory;
        this.maxBytes = maxBytes;
    }

    public getDirectory(): AbsoluteFilePath {
        return this.directory;
    }

    public async read(key: string): Promise<string | undefined> {
        const filepath = this.getFilepath(key);
        try {
            const contents = await readFile(filepath, "utf-8");
            const now = new Date();
            // Marking the entry as recently used is best effort, e.g. on a read-only file system.
            await utimes(filepath, now, now).catch(() => undefined);
            return contents;
        } catch {
            // A missing or unreadable entry is a cache miss.
            return undefined;
        }
    }

    public async write(key: string, contents: string): Promise<void> {
        await mkdir(this.directory, { recursive: true });
        const filepath = this.getFilepath(key);
        const temporaryFilepath = `${filepath}.${randomUUID()}${TEMPORARY_FILE_EXTENSION}`;
        try {
            await writeFile(temporaryFilepath, contents);
            await rename(temporaryFilepath, filepath);
        } catch (error) {
            await rm(temporaryFilepath, { force: true });
            throw error;
        }
        await this.prune();
    }

    private getFilepath(key: string): AbsoluteFilePath {
        return join(this.directory, RelativeFilePath.of(`${key}${CACHE_FILE_EXTENSION}`));
    }

    /** Evicts the least recently used entries beyond `maxBytes`, always keeping the newest one. */
    private async prune(): Promise<void> {
        const now = Date.now();
        const entries: { filepath: AbsoluteFilePath; mtimeMs: number; size: number }[] = [];
        for (const filename of await readdir(this.directory)) {
            const filepath = join(this.directory, RelativeFilePath.of(filename));
            const stats = await stat(filepath).catch(() => undefined);
            if (stats == null) {
                // Another process removed it in the meantime.
                continue;
            }
            if (filename.endsWith(TEMPORARY_FILE_EXTENSION)) {
                if (now - stats.mtimeMs > STALE_TEMPORARY_FILE_MS) {
                    await rm(filepath, { force: true });
                }
            } else if (filename.endsWith(CACHE_FILE_EXTENSION)) {
                entries.push({ filepath, mtimeMs: stats.mtimeMs, size: stats.size });
            }
        }
        entries.sort((a, b) => b.mtimeMs - a.mtimeMs);
        let totalBytes = 0;
        const evicted = entries.filter((entry, index) => {
            totalBytes += entry.size;
            return index > 0 && totalBytes > this.maxBytes;
        });
        await Promise.all(evicted.map(({ filepath }) => rm(filepath, { force: true })));
    }
}

export function hashCacheKey(value: unknown): string {
    return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

/**
 * Hashes the given files plus every local file they reach through `$ref`, so an edit to any of them changes the hash.
 * Returns `undefined` when a file references a remote URL, since its contents can change without a local edit.
 */
export async function hashFilesWithLocalRefs(filepaths: AbsoluteFilePath[]): Promise<string | undefined> {
    const hash = createHash("sha256");
    const visited = new Set<string>();
    const queue = [...filepaths];
    // The ref resolver falls back to resolving refs in overrides and overlays against the root
    // files' directories, so hash every candidate location a ref could load from.
    const rootDirectories = [...new Set(filepaths.map((filepath) => dirname(filepath)))];
    for (let filepath = queue.shift(); filepath != null; filepath = queue.shift()) {
        if (visited.has(filepath)) {
            continue;
        }
        visited.add(filepath);
        let contents: string;
        try {
            contents = await readFile(filepath, "utf-8");
        } catch {
            // Hash a missing ref target too, so creating the file later invalidates the cache.
            hash.update(`${filepath}\0<missing>\0`);
            continue;
        }
        hash.update(`${filepath}\0${contents}\0`);
        for (const match of contents.matchAll(OVERRIDES_FILEPATH_PATTERN)) {
            const overridesFilepath = match[1];
            if (overridesFilepath != null) {
                queue.push(AbsoluteFilePath.of(path.resolve(dirname(filepath), overridesFilepath)));
            }
        }
        for (const match of contents.matchAll(LOCAL_REF_PATTERN)) {
            const ref = match[1];
            if (ref == null || ref.startsWith("#")) {
                continue;
            }
            if (/^[a-z][a-z0-9+.-]*:\/\//i.test(ref)) {
                return undefined;
            }
            const refFilepath = safeDecodeURIComponent(ref.split("#")[0] ?? "");
            if (refFilepath.length === 0) {
                continue;
            }
            for (const baseDirectory of new Set([dirname(filepath), ...rootDirectories])) {
                queue.push(AbsoluteFilePath.of(path.resolve(baseDirectory, refFilepath)));
            }
        }
    }
    return hash.digest("hex");
}

function safeDecodeURIComponent(value: string): string {
    try {
        return decodeURIComponent(value);
    } catch {
        // Not percent-encoded; use the ref as written.
        return value;
    }
}
