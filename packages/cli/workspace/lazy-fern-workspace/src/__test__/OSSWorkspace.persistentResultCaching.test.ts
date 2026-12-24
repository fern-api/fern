import { getOpenAPISettings, type OpenAPISpec } from "@fern-api/api-workspace-commons";
import { AbsoluteFilePath, join, RelativeFilePath } from "@fern-api/fs-utils";
import { IntermediateRepresentation, serialization } from "@fern-api/ir-sdk";
import { cp, mkdtemp, readdir, readFile, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import path from "path";
import { fileURLToPath } from "url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OSSWorkspace } from "../OSSWorkspace.js";
import { createMockTaskContext } from "./helpers/createMockTaskContext.js";

const FIXTURE = join(
    AbsoluteFilePath.of(path.dirname(fileURLToPath(import.meta.url))),
    RelativeFilePath.of("fixtures/composed-workspace/users-api")
);

const IR_ARGS = {
    context: createMockTaskContext(),
    audiences: { type: "all" as const },
    enableUniqueErrorsPerEndpoint: true,
    generateV1Examples: false,
    logWarnings: false,
    cacheResult: true
};

function serialize(ir: IntermediateRepresentation): unknown {
    return serialization.IntermediateRepresentation.jsonOrThrow(ir, { unrecognizedObjectKeys: "passthrough" });
}

function findVisitors(value: unknown, at = ""): string[] {
    if (value == null || typeof value !== "object") {
        return [];
    }
    const own = "_visit" in value && typeof value._visit === "function" ? [at] : [];
    return [...own, ...Object.entries(value).flatMap(([key, entry]) => findVisitors(entry, `${at}/${key}`))];
}

interface Internals {
    buildIntermediateRepresentation: OSSWorkspace["getIntermediateRepresentation"];
    getDefinition: (...args: unknown[]) => Promise<unknown>;
}

function internals(workspace: OSSWorkspace): Internals {
    return workspace as unknown as Internals;
}

describe("OSSWorkspace.enablePersistentResultCaching", () => {
    let workdir: AbsoluteFilePath;
    let apiDirectory: AbsoluteFilePath;
    let specPath: AbsoluteFilePath;
    let cacheDirectory: AbsoluteFilePath;

    beforeEach(async () => {
        workdir = AbsoluteFilePath.of(await mkdtemp(path.join(tmpdir(), "fern-persistent-cache-")));
        apiDirectory = join(workdir, RelativeFilePath.of("api"));
        cacheDirectory = join(workdir, RelativeFilePath.of("cache"));
        await cp(FIXTURE, apiDirectory, { recursive: true });
        specPath = join(apiDirectory, RelativeFilePath.of("users-openapi.json"));
    });

    afterEach(async () => {
        await rm(workdir, { recursive: true, force: true });
    });

    // Each call creates a fresh workspace, like a new CLI process would.
    function createWorkspace(settings?: OpenAPISpec["settings"]): OSSWorkspace {
        const spec: OpenAPISpec = {
            type: "openapi",
            absoluteFilepath: specPath,
            absoluteFilepathToOverrides: undefined,
            absoluteFilepathToOverlays: undefined,
            source: { type: "openapi", file: specPath },
            settings
        };
        const workspace = new OSSWorkspace({
            absoluteFilePath: apiDirectory,
            allSpecs: [spec],
            specs: [spec],
            generatorsConfiguration: undefined,
            workspaceName: undefined,
            cliVersion: "0.0.0"
        });
        workspace.enablePersistentResultCaching({ directory: cacheDirectory });
        return workspace;
    }

    async function waitForCacheEntries(count: number): Promise<string[]> {
        return vi.waitFor(async () => {
            const entries = (await readdir(cacheDirectory)).filter((name) => name.endsWith(".json"));
            if (entries.length !== count) {
                throw new Error(`Expected ${count} cache entries, found ${entries.length}`);
            }
            return entries;
        });
    }

    it("reuses the IR built by an earlier workspace", async () => {
        const first = await createWorkspace().getIntermediateRepresentation(IR_ARGS);
        await waitForCacheEntries(1);

        const workspace = createWorkspace();
        const build = vi.spyOn(internals(workspace), "buildIntermediateRepresentation");
        const second = await workspace.getIntermediateRepresentation(IR_ARGS);

        expect(build).not.toHaveBeenCalled();
        expect(serialize(second)).toEqual(serialize(first));
        // Union values must come back with their visitors, which a plain JSON round trip would drop.
        expect(findVisitors(first).length).toBeGreaterThan(0);
        expect(findVisitors(second)).toEqual(findVisitors(first));
    });

    it("rebuilds when the spec changes", async () => {
        await createWorkspace().getIntermediateRepresentation(IR_ARGS);
        await waitForCacheEntries(1);

        const spec = JSON.parse(await readFile(specPath, "utf-8"));
        spec.info.title = "Renamed API";
        await writeFile(specPath, JSON.stringify(spec));

        const workspace = createWorkspace();
        const build = vi.spyOn(internals(workspace), "buildIntermediateRepresentation");
        await workspace.getIntermediateRepresentation(IR_ARGS);

        expect(build).toHaveBeenCalledTimes(1);
        await waitForCacheEntries(2);
    });

    it("keeps separate entries for different arguments", async () => {
        await createWorkspace().getIntermediateRepresentation(IR_ARGS);
        await waitForCacheEntries(1);

        const workspace = createWorkspace();
        const build = vi.spyOn(internals(workspace), "buildIntermediateRepresentation");
        await workspace.getIntermediateRepresentation(IR_ARGS, { docsVisibility: "private" });

        expect(build).toHaveBeenCalledTimes(1);
    });

    it("rebuilds when a parser option changes", async () => {
        await createWorkspace().getIntermediateRepresentation(IR_ARGS);
        await waitForCacheEntries(1);

        const workspace = createWorkspace(getOpenAPISettings({ options: { respectReadonlySchemas: true } }));
        const build = vi.spyOn(internals(workspace), "buildIntermediateRepresentation");
        await workspace.getIntermediateRepresentation(IR_ARGS);

        expect(build).toHaveBeenCalledTimes(1);
    });

    it("rebuilds when the error-responses schema file changes", async () => {
        const schemaPath = join(apiDirectory, RelativeFilePath.of("error-schema.yml"));
        await writeFile(schemaPath, "type: object\nproperties:\n  message:\n    type: string\n");
        const settings = { ...getOpenAPISettings(), errorResponses: { schema: schemaPath } };
        await createWorkspace(settings).getIntermediateRepresentation(IR_ARGS);
        await waitForCacheEntries(1);

        await writeFile(schemaPath, "type: object\nproperties:\n  code:\n    type: integer\n");
        const workspace = createWorkspace(settings);
        const build = vi.spyOn(internals(workspace), "buildIntermediateRepresentation");
        await workspace.getIntermediateRepresentation(IR_ARGS);

        expect(build).toHaveBeenCalledTimes(1);
    });

    it("rebuilds when the cache entry is corrupt", async () => {
        await createWorkspace().getIntermediateRepresentation(IR_ARGS);
        const [entry] = await waitForCacheEntries(1);
        await writeFile(path.join(cacheDirectory, entry ?? ""), "{not json");

        const workspace = createWorkspace();
        const build = vi.spyOn(internals(workspace), "buildIntermediateRepresentation");
        await workspace.getIntermediateRepresentation(IR_ARGS);

        expect(build).toHaveBeenCalledTimes(1);
    });

    it("does not persist a failed build", async () => {
        const workspace = createWorkspace();
        vi.spyOn(internals(workspace), "buildIntermediateRepresentation").mockRejectedValueOnce(new Error("boom"));

        await expect(workspace.getIntermediateRepresentation(IR_ARGS)).rejects.toThrow("boom");
        await expect(readdir(cacheDirectory)).rejects.toThrow();
    });

    it("ignores calls that don't ask for caching", async () => {
        await createWorkspace().getIntermediateRepresentation({ ...IR_ARGS, cacheResult: false });
        await expect(readdir(cacheDirectory)).rejects.toThrow();
    });

    it("does not persist specs that reference remote files", async () => {
        const ir = await createWorkspace().getIntermediateRepresentation({ ...IR_ARGS, cacheResult: false });
        const spec = JSON.parse(await readFile(specPath, "utf-8"));
        spec["x-remote"] = { $ref: "https://example.com/schema.yml" };
        await writeFile(specPath, JSON.stringify(spec));

        const workspace = createWorkspace();
        const build = vi.spyOn(internals(workspace), "buildIntermediateRepresentation").mockResolvedValue(ir);
        await workspace.getIntermediateRepresentation(IR_ARGS);

        expect(build).toHaveBeenCalledTimes(1);
        await expect(readdir(cacheDirectory)).rejects.toThrow();
    });

    it("reuses the Fern definition behind toFernWorkspace", async () => {
        const first = await createWorkspace().toFernWorkspace({ context: createMockTaskContext() });
        await waitForCacheEntries(1);

        const workspace = createWorkspace();
        const getDefinition = vi.spyOn(internals(workspace), "getDefinition");
        const second = await workspace.toFernWorkspace({ context: createMockTaskContext() });

        expect(getDefinition).not.toHaveBeenCalled();
        expect(JSON.parse(JSON.stringify(second.definition))).toEqual(JSON.parse(JSON.stringify(first.definition)));
        expect(second.definition.sourceDerivedGlobalHeaderNames).toEqual(
            first.definition.sourceDerivedGlobalHeaderNames
        );
    });
});
