import { AbsoluteFilePath } from "@fern-api/fs-utils";
import { Logger } from "@fern-api/logger";
import { mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { dropUnmatchedOverrideOperations } from "../loaders/dropUnmatchedOverrideOperations.js";
import { mergeWithOverrides } from "../loaders/mergeWithOverrides.js";
import { createMockTaskContext } from "./helpers/createMockTaskContext.js";

const PAGINATION = { "x-fern-pagination": { cursor: "$request.pageToken", results: "$response.items" } };

function spyLogger(): { logger: Logger; warnings: string[] } {
    const warnings: string[] = [];
    const logger = { ...createMockTaskContext().logger, warn: (...args: string[]) => warnings.push(args.join(" ")) };
    return { logger: logger as Logger, warnings };
}

function drop(data: object, overrides: object): { overrides: object; warnings: string[] } {
    const { logger, warnings } = spyLogger();
    dropUnmatchedOverrideOperations({ data, overrides, overridesFilePath: "overrides.yml", logger });
    return { overrides, warnings };
}

const base = { paths: { "/sessions": { get: { operationId: "listSessions", responses: { "200": {} } } } } };

describe("dropUnmatchedOverrideOperations", () => {
    it("drops an operation on a path the spec does not have, and names the override file", () => {
        const { overrides, warnings } = drop(base, { paths: { "/observations": { get: PAGINATION } } });
        expect(overrides).toEqual({ paths: { "/observations": {} } });
        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toContain("GET /observations");
        expect(warnings[0]).toContain("overrides.yml");
    });

    it("drops a method the existing path does not have, and keeps the one it does", () => {
        const { overrides, warnings } = drop(base, {
            paths: { "/sessions": { get: PAGINATION, post: PAGINATION } }
        });
        expect(overrides).toEqual({ paths: { "/sessions": { get: PAGINATION } } });
        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toContain("POST /sessions");
    });

    it("keeps an operation that names an SDK method or group, and warns about it", () => {
        const named = { "x-fern-sdk-method-name": "list" };
        const { overrides, warnings } = drop(base, {
            paths: { "/observations": { get: named }, "/sessions": { post: { "x-fern-sdk-group-name": ["sessions"] } } }
        });
        expect(overrides).toEqual({
            paths: { "/observations": { get: named }, "/sessions": { post: { "x-fern-sdk-group-name": ["sessions"] } } }
        });
        expect(warnings).toHaveLength(2);
        expect(warnings[0]).toContain("GET /observations");
        expect(warnings[0]).toContain("generated from the override alone");
    });

    it("keeps an operation that declares responses: that is a deliberate addition", () => {
        const added = { operationId: "createThing", responses: { "200": { description: "ok" } } };
        const { overrides, warnings } = drop(base, { paths: { "/things": { post: added } } });
        expect(overrides).toEqual({ paths: { "/things": { post: added } } });
        expect(warnings).toEqual([]);
    });

    it("leaves path-level keys alone", () => {
        const { overrides } = drop(base, { paths: { "/observations": { parameters: [], get: PAGINATION } } });
        expect(overrides).toEqual({ paths: { "/observations": { parameters: [] } } });
    });

    it("does not judge a path item that is still a $ref", () => {
        const { overrides, warnings } = drop(
            { paths: { "/shared": { $ref: "#/components/pathItems/Shared" } } },
            { paths: { "/shared": { get: PAGINATION } } }
        );
        expect(overrides).toEqual({ paths: { "/shared": { get: PAGINATION } } });
        expect(warnings).toEqual([]);
    });

    it("ignores overrides without paths", () => {
        expect(drop(base, { info: { title: "x" } }).warnings).toEqual([]);
    });
});

describe("mergeWithOverrides with dropUnmatchedOperations", () => {
    let tempDir: string;
    beforeEach(async () => {
        tempDir = join(tmpdir(), `drop-unmatched-${Date.now()}`);
        await mkdir(tempDir, { recursive: true });
        await writeFile(
            join(tempDir, "overrides.yml"),
            "paths:\n  /observations:\n    get:\n      x-fern-pagination:\n        cursor: $request.pageToken\n"
        );
    });
    afterEach(async () => {
        await rm(tempDir, { recursive: true, force: true });
    });

    const merge = (dropUnmatchedOperations?: boolean) =>
        mergeWithOverrides({
            absoluteFilePathToOverrides: AbsoluteFilePath.of(join(tempDir, "overrides.yml")),
            data: structuredClone(base) as { paths: Record<string, unknown> },
            context: createMockTaskContext(),
            dropUnmatchedOperations
        });

    it("no longer invents an endpoint from the override alone", async () => {
        expect(Object.keys((await merge(true)).paths)).not.toContain("/observations/get");
        expect((await merge(true)).paths["/observations"]).toEqual({});
    });

    it("still merges it when the option is off (AsyncAPI and OpenRPC)", async () => {
        expect((await merge()).paths["/observations"]).toEqual({
            get: { "x-fern-pagination": { cursor: "$request.pageToken" } }
        });
    });
});
