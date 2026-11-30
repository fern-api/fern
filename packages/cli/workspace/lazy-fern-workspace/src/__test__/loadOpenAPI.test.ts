import { AbsoluteFilePath } from "@fern-api/fs-utils";
import { mkdir, rm, writeFile } from "fs/promises";
import yaml from "js-yaml";
import { tmpdir } from "os";
import { join } from "path";
import { vi } from "vitest";

import { loadOpenAPI } from "../utils/loadOpenAPI.js";
import { createMockTaskContext } from "./helpers/createMockTaskContext.js";

const BASE_SPEC = {
    openapi: "3.0.0",
    info: {
        title: "Pet Store",
        version: "1.0.0"
    },
    paths: {
        "/pets": {
            get: {
                operationId: "listPets",
                responses: {
                    "200": {
                        description: "OK"
                    }
                }
            }
        }
    }
};

describe("loadOpenAPI", () => {
    let tempDir: string;
    const context = createMockTaskContext();

    beforeEach(async () => {
        tempDir = join(tmpdir(), `load-openapi-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
        await mkdir(tempDir, { recursive: true });
    });

    afterEach(async () => {
        await rm(tempDir, { recursive: true, force: true });
    });

    it("ignores an override for an operation the spec does not define, with a warning", async () => {
        const specPath = join(tempDir, "openapi.yml");
        const overridesPath = join(tempDir, "overrides.yml");
        await writeFile(specPath, yaml.dump(BASE_SPEC));
        await writeFile(
            overridesPath,
            yaml.dump({
                paths: {
                    "/pets": { get: { "x-fern-sdk-method-name": "list" } },
                    "/owners": { get: { "x-fern-pagination": { cursor: "$request.after" } } }
                }
            })
        );
        const warn = vi.fn();

        const result = (await loadOpenAPI({
            context: { ...context, logger: { ...context.logger, warn } },
            absolutePathToOpenAPI: AbsoluteFilePath.of(specPath),
            absolutePathToOpenAPIOverrides: AbsoluteFilePath.of(overridesPath),
            absolutePathToOpenAPIOverlays: undefined
        })) as { paths: Record<string, Record<string, unknown>> };

        expect(result.paths["/pets"]?.get).toMatchObject({ "x-fern-sdk-method-name": "list" });
        expect(result.paths["/owners"]?.get).toBeUndefined();
        expect(warn).toHaveBeenCalledWith(expect.stringContaining("GET /owners"));
    });

    it("still generates an override-only operation that names an SDK method, and warns", async () => {
        const specPath = join(tempDir, "openapi.yml");
        const overridesPath = join(tempDir, "overrides.yml");
        await writeFile(specPath, yaml.dump(BASE_SPEC));
        await writeFile(
            overridesPath,
            yaml.dump({ paths: { "/owners": { get: { "x-fern-sdk-method-name": "listOwners" } } } })
        );
        const warn = vi.fn();

        const result = (await loadOpenAPI({
            context: { ...context, logger: { ...context.logger, warn } },
            absolutePathToOpenAPI: AbsoluteFilePath.of(specPath),
            absolutePathToOpenAPIOverrides: AbsoluteFilePath.of(overridesPath),
            absolutePathToOpenAPIOverlays: undefined
        })) as { paths: Record<string, Record<string, unknown>> };

        expect(result.paths["/owners"]?.get).toMatchObject({ "x-fern-sdk-method-name": "listOwners" });
        expect(warn).toHaveBeenCalledWith(expect.stringContaining("GET /owners"));
    });

    it("keeps a later override for an operation an earlier override added", async () => {
        const specPath = join(tempDir, "openapi.yml");
        const addPath = join(tempDir, "add.yml");
        const annotatePath = join(tempDir, "annotate.yml");
        await writeFile(specPath, yaml.dump(BASE_SPEC));
        await writeFile(
            addPath,
            yaml.dump({
                paths: {
                    "/owners": { get: { operationId: "listOwners", responses: { "200": { description: "OK" } } } }
                }
            })
        );
        await writeFile(
            annotatePath,
            yaml.dump({ paths: { "/owners": { get: { "x-fern-sdk-method-name": "list" } } } })
        );
        const warn = vi.fn();

        const result = (await loadOpenAPI({
            context: { ...context, logger: { ...context.logger, warn } },
            absolutePathToOpenAPI: AbsoluteFilePath.of(specPath),
            absolutePathToOpenAPIOverrides: [AbsoluteFilePath.of(addPath), AbsoluteFilePath.of(annotatePath)],
            absolutePathToOpenAPIOverlays: undefined
        })) as { paths: Record<string, Record<string, unknown>> };

        expect(result.paths["/owners"]?.get).toMatchObject({
            operationId: "listOwners",
            "x-fern-sdk-method-name": "list"
        });
        expect(warn).not.toHaveBeenCalled();
    });

    it("loads a spec without overrides", async () => {
        const specPath = join(tempDir, "openapi.yml");
        await writeFile(specPath, yaml.dump(BASE_SPEC));

        const result = await loadOpenAPI({
            context,
            absolutePathToOpenAPI: AbsoluteFilePath.of(specPath),
            absolutePathToOpenAPIOverrides: undefined,
            absolutePathToOpenAPIOverlays: undefined
        });

        expect(result).toMatchObject({
            openapi: "3.0.0",
            info: {
                title: "Pet Store",
                version: "1.0.0"
            }
        });
        expect(result.paths).toHaveProperty("/pets");
    });

    it("applies a single override", async () => {
        const specPath = join(tempDir, "openapi.yml");
        await writeFile(specPath, yaml.dump(BASE_SPEC));

        const overridePath = join(tempDir, "override.yml");
        await writeFile(
            overridePath,
            yaml.dump({
                info: {
                    title: "Overridden Pet Store"
                }
            })
        );

        const result = await loadOpenAPI({
            context,
            absolutePathToOpenAPI: AbsoluteFilePath.of(specPath),
            absolutePathToOpenAPIOverrides: AbsoluteFilePath.of(overridePath),
            absolutePathToOpenAPIOverlays: undefined
        });

        expect(result.info.title).toBe("Overridden Pet Store");
        expect(result.info.version).toBe("1.0.0");
    });

    it("applies multiple overrides sequentially", async () => {
        const specPath = join(tempDir, "openapi.yml");
        await writeFile(specPath, yaml.dump(BASE_SPEC));

        const override1Path = join(tempDir, "override1.yml");
        await writeFile(
            override1Path,
            yaml.dump({
                info: {
                    title: "First Override",
                    description: "Added by first"
                }
            })
        );

        const override2Path = join(tempDir, "override2.yml");
        await writeFile(
            override2Path,
            yaml.dump({
                info: {
                    title: "Second Override",
                    contact: { name: "Support" }
                }
            })
        );

        const result = await loadOpenAPI({
            context,
            absolutePathToOpenAPI: AbsoluteFilePath.of(specPath),
            absolutePathToOpenAPIOverrides: [AbsoluteFilePath.of(override1Path), AbsoluteFilePath.of(override2Path)],
            absolutePathToOpenAPIOverlays: undefined
        });

        expect(result.info.title).toBe("Second Override");
        expect((result.info as Record<string, unknown>).description).toBe("Added by first");
        expect((result.info as Record<string, unknown>).contact).toEqual({ name: "Support" });
        expect(result.info.version).toBe("1.0.0");
    });

    it("adds a new path via override", async () => {
        const specPath = join(tempDir, "openapi.yml");
        await writeFile(specPath, yaml.dump(BASE_SPEC));

        const overridePath = join(tempDir, "override.yml");
        await writeFile(
            overridePath,
            yaml.dump({
                paths: {
                    "/pets/{petId}": {
                        get: {
                            operationId: "getPet",
                            parameters: [
                                {
                                    name: "petId",
                                    in: "path",
                                    required: true,
                                    schema: { type: "string" }
                                }
                            ],
                            responses: {
                                "200": {
                                    description: "OK"
                                }
                            }
                        }
                    }
                }
            })
        );

        const result = await loadOpenAPI({
            context,
            absolutePathToOpenAPI: AbsoluteFilePath.of(specPath),
            absolutePathToOpenAPIOverrides: AbsoluteFilePath.of(overridePath),
            absolutePathToOpenAPIOverlays: undefined
        });

        expect(result.paths).toHaveProperty("/pets");
        expect(result.paths).toHaveProperty("/pets/{petId}");
        const petIdPath = (result.paths as Record<string, Record<string, unknown>>)["/pets/{petId}"];
        expect(petIdPath).toHaveProperty("get");
    });

    it("handles empty overrides array", async () => {
        const specPath = join(tempDir, "openapi.yml");
        await writeFile(specPath, yaml.dump(BASE_SPEC));

        const result = await loadOpenAPI({
            context,
            absolutePathToOpenAPI: AbsoluteFilePath.of(specPath),
            absolutePathToOpenAPIOverrides: [],
            absolutePathToOpenAPIOverlays: undefined
        });

        expect(result).toMatchObject({
            openapi: "3.0.0",
            info: {
                title: "Pet Store",
                version: "1.0.0"
            }
        });
        expect(result.paths).toHaveProperty("/pets");
    });

    it("handles a null overlay document without throwing an internal error", async () => {
        const specPath = join(tempDir, "openapi.yml");
        await writeFile(specPath, yaml.dump(BASE_SPEC));

        const overlayPath = join(tempDir, "overlay.yml");
        await writeFile(overlayPath, "null\n");

        const contextWithError = createMockTaskContext();
        const error = vi.fn();
        contextWithError.logger.error = error;

        const result = await loadOpenAPI({
            context: contextWithError,
            absolutePathToOpenAPI: AbsoluteFilePath.of(specPath),
            absolutePathToOpenAPIOverrides: undefined,
            absolutePathToOpenAPIOverlays: AbsoluteFilePath.of(overlayPath)
        });

        expect(result).toMatchObject(BASE_SPEC);
        expect(error).toHaveBeenCalledWith("Overlay file must be a YAML or JSON object");
    });

    it("uses x-fern-overrides-filepath extension as fallback", async () => {
        const specPath = join(tempDir, "openapi.yml");
        const specWithExtension = {
            ...BASE_SPEC,
            "x-fern-overrides-filepath": "./fallback-override.yml"
        };
        await writeFile(specPath, yaml.dump(specWithExtension));

        const fallbackPath = join(tempDir, "fallback-override.yml");
        await writeFile(
            fallbackPath,
            yaml.dump({
                info: {
                    title: "Fallback Override"
                }
            })
        );

        const result = await loadOpenAPI({
            context,
            absolutePathToOpenAPI: AbsoluteFilePath.of(specPath),
            absolutePathToOpenAPIOverrides: undefined,
            absolutePathToOpenAPIOverlays: undefined
        });

        expect(result.info.title).toBe("Fallback Override");
        expect(result.info.version).toBe("1.0.0");
    });

    it("explicit overrides take precedence over x-fern-overrides-filepath extension", async () => {
        const specPath = join(tempDir, "openapi.yml");
        const specWithExtension = {
            ...BASE_SPEC,
            "x-fern-overrides-filepath": "./fallback-override.yml"
        };
        await writeFile(specPath, yaml.dump(specWithExtension));

        const fallbackPath = join(tempDir, "fallback-override.yml");
        await writeFile(
            fallbackPath,
            yaml.dump({
                info: {
                    title: "Fallback Override"
                }
            })
        );

        const explicitPath = join(tempDir, "explicit-override.yml");
        await writeFile(
            explicitPath,
            yaml.dump({
                info: {
                    title: "Explicit Override"
                }
            })
        );

        const result = await loadOpenAPI({
            context,
            absolutePathToOpenAPI: AbsoluteFilePath.of(specPath),
            absolutePathToOpenAPIOverrides: AbsoluteFilePath.of(explicitPath),
            absolutePathToOpenAPIOverlays: undefined
        });

        expect(result.info.title).toBe("Explicit Override");
        expect(result.info.version).toBe("1.0.0");
    });

    it("multiple overrides each modify different paths", async () => {
        const specPath = join(tempDir, "openapi.yml");
        await writeFile(specPath, yaml.dump(BASE_SPEC));

        const override1Path = join(tempDir, "override1.yml");
        await writeFile(
            override1Path,
            yaml.dump({
                paths: {
                    "/pets": {
                        get: {
                            summary: "List all pets"
                        }
                    }
                }
            })
        );

        const override2Path = join(tempDir, "override2.yml");
        await writeFile(
            override2Path,
            yaml.dump({
                paths: {
                    "/owners": {
                        get: {
                            operationId: "listOwners",
                            responses: {
                                "200": {
                                    description: "OK"
                                }
                            }
                        }
                    }
                }
            })
        );

        const result = await loadOpenAPI({
            context,
            absolutePathToOpenAPI: AbsoluteFilePath.of(specPath),
            absolutePathToOpenAPIOverrides: [AbsoluteFilePath.of(override1Path), AbsoluteFilePath.of(override2Path)],
            absolutePathToOpenAPIOverlays: undefined
        });

        expect(result.paths).toHaveProperty("/pets");
        expect(result.paths).toHaveProperty("/owners");

        const petsPath = (result.paths as Record<string, Record<string, Record<string, unknown>>>)["/pets"];
        expect(petsPath?.get?.summary).toBe("List all pets");
        expect(petsPath?.get?.operationId).toBe("listPets");

        const ownersPath = (result.paths as Record<string, Record<string, Record<string, unknown>>>)["/owners"];
        expect(ownersPath?.get?.operationId).toBe("listOwners");
    });

    it("inlines description $refs pointing at markdown files", async () => {
        const specPath = join(tempDir, "openapi.yml");
        await mkdir(join(tempDir, "descriptions"), { recursive: true });
        await writeFile(join(tempDir, "intro.md"), "Intro markdown for the API.");
        await writeFile(join(tempDir, "descriptions", "listPets.md"), "Lists every pet in the store.");

        await writeFile(
            specPath,
            yaml.dump({
                openapi: "3.0.0",
                info: {
                    title: "Pet Store",
                    version: "1.0.0",
                    description: { $ref: "./intro.md" }
                },
                paths: {
                    "/pets": {
                        get: {
                            operationId: "listPets",
                            description: { $ref: "./descriptions/listPets.md" },
                            responses: {
                                "200": { description: "OK" }
                            }
                        }
                    }
                }
            })
        );

        const result = await loadOpenAPI({
            context,
            absolutePathToOpenAPI: AbsoluteFilePath.of(specPath),
            absolutePathToOpenAPIOverrides: undefined,
            absolutePathToOpenAPIOverlays: undefined
        });

        expect(result.info.description).toBe("Intro markdown for the API.");
        const listPetsOp = (result.paths as Record<string, Record<string, Record<string, unknown>>>)["/pets"]?.get;
        expect(listPetsOp?.description).toBe("Lists every pet in the store.");
    });

    it("inlines description $refs introduced by an override, relative to the override's directory", async () => {
        const specPath = join(tempDir, "openapi.yml");
        await writeFile(specPath, yaml.dump(BASE_SPEC));

        const overrideDir = join(tempDir, "overrides");
        await mkdir(overrideDir, { recursive: true });
        await writeFile(join(overrideDir, "intro.md"), "Intro from override.");

        const overridePath = join(overrideDir, "override.yml");
        await writeFile(
            overridePath,
            yaml.dump({
                info: {
                    description: { $ref: "./intro.md" }
                }
            })
        );

        const result = await loadOpenAPI({
            context,
            absolutePathToOpenAPI: AbsoluteFilePath.of(specPath),
            absolutePathToOpenAPIOverrides: AbsoluteFilePath.of(overridePath),
            absolutePathToOpenAPIOverlays: undefined
        });

        expect(result.info.description).toBe("Intro from override.");
    });
});
