import { SourceResolverImpl } from "@fern-api/cli-source-resolver";
import { AbsoluteFilePath, join, RelativeFilePath } from "@fern-api/fs-utils";
import { generateIntermediateRepresentation } from "@fern-api/ir-generator";
import { getOriginalName, getWireValue } from "@fern-api/ir-utils";
import { OSSWorkspace } from "@fern-api/lazy-fern-workspace";
import { createMockTaskContext } from "@fern-api/task-context";
import { loadAPIWorkspace } from "@fern-api/workspace-loader";
import { mkdir, mkdtemp, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { afterEach, describe, expect, it } from "vitest";
import { convertIrToFdrApi } from "../convertIrToFdrApi.js";

const OPENAPI_SPEC = `openapi: 3.1.0
info:
  title: Transcriptions API
  version: 1.0.0
paths:
  /v2/audio/transcriptions:
    post:
      operationId: createTranscription
      requestBody:
        required: true
        content:
          multipart/form-data:
            schema:
              type: object
              required:
                - model
                - file
                - timestamp_granularities
                - ref_granularities
              properties:
                model:
                  type: string
                file:
                  type: string
                  format: binary
                attachments:
                  type: array
                  items:
                    type: string
                    format: binary
                timestamp_granularities:
                  type: array
                  items:
                    type: string
                    enum:
                      - word
                      - segment
                unexploded_tags:
                  type: array
                  items:
                    type: string
                already_bracketed[]:
                  type: array
                  items:
                    type: string
                scalar_exploded:
                  type: string
                ref_granularities:
                  $ref: "#/components/schemas/TimestampGranularities"
                renamed_field:
                  type: string
                  x-fern-property-name: customRenamedField
            encoding:
              timestamp_granularities:
                explode: true
              ref_granularities:
                explode: true
              already_bracketed[]:
                explode: true
              scalar_exploded:
                explode: true
      responses:
        "200":
          description: OK
          content:
            application/json:
              schema:
                type: object
                properties:
                  text:
                    type: string
components:
  schemas:
    TimestampGranularities:
      type: array
      items:
        type: string
        enum:
          - word
          - segment
`;

async function createTempWorkspace(explodeWithBrackets: boolean | undefined): Promise<string> {
    const dir = await mkdtemp(join(AbsoluteFilePath.of(tmpdir()), RelativeFilePath.of("fern-multipart-brackets-")));
    const settingsBlock =
        explodeWithBrackets != null
            ? `\n      settings:\n        explode-multipart-arrays-with-brackets: ${explodeWithBrackets}`
            : "";
    const generatorsYml = `api:\n  specs:\n    - openapi: openapi.yml${settingsBlock}\n`;
    await mkdir(dir, { recursive: true });
    await writeFile(join(AbsoluteFilePath.of(dir), RelativeFilePath.of("openapi.yml")), OPENAPI_SPEC, "utf-8");
    await writeFile(join(AbsoluteFilePath.of(dir), RelativeFilePath.of("generators.yml")), generatorsYml, "utf-8");
    return dir;
}

describe("explode-multipart-arrays-with-brackets", () => {
    const tempDirs: string[] = [];

    afterEach(async () => {
        while (tempDirs.length > 0) {
            const dir = tempDirs.pop();
            if (dir != null) {
                await rm(dir, { recursive: true, force: true });
            }
        }
    });

    it("appends [] to wire key while preserving display/SDK name in v3 (IR + FDR) when enabled", async () => {
        const dir = await createTempWorkspace(true);
        tempDirs.push(dir);

        const context = createMockTaskContext();
        const loaded = await loadAPIWorkspace({
            absolutePathToWorkspace: AbsoluteFilePath.of(dir),
            context,
            cliVersion: "0.0.0",
            workspaceName: "transcriptions"
        });
        expect(loaded.didSucceed).toBe(true);
        if (!loaded.didSucceed || !(loaded.workspace instanceof OSSWorkspace)) {
            throw new Error("Expected OSSWorkspace");
        }

        const ir = await loaded.workspace.getIntermediateRepresentation({
            context,
            audiences: { type: "all" },
            enableUniqueErrorsPerEndpoint: true,
            generateV1Examples: false,
            logWarnings: false
        });

        const service = Object.values(ir.services)[0];
        const endpoint = service?.endpoints[0];
        expect(endpoint?.requestBody?.type).toBe("fileUpload");
        if (endpoint?.requestBody?.type !== "fileUpload") {
            throw new Error("Expected fileUpload request body");
        }

        const bodyProps = endpoint.requestBody.properties.filter((p) => p.type === "bodyProperty");
        const byOriginal = new Map(bodyProps.map((p) => [getOriginalName(p.name), p]));

        // Exploded array property gets [] on wireValue, keeps unbracketed originalName
        const granularities = byOriginal.get("timestamp_granularities");
        expect(granularities).toBeDefined();
        expect(granularities != null && getWireValue(granularities.name)).toBe("timestamp_granularities[]");
        expect(granularities?.style).toBe("exploded");

        // Exploded $ref'd component array schema also gets [] on wireValue, keeps unbracketed originalName
        const refGranularities = byOriginal.get("ref_granularities");
        expect(refGranularities).toBeDefined();
        expect(refGranularities != null && getWireValue(refGranularities.name)).toBe("ref_granularities[]");
        expect(refGranularities?.style).toBe("exploded");

        // Non-exploded array property stays unbracketed
        const unexploded = byOriginal.get("unexploded_tags");
        expect(unexploded).toBeDefined();
        expect(unexploded != null && getWireValue(unexploded.name)).toBe("unexploded_tags");

        // Property already ending in [] does not double-append [][]
        const alreadyBracketed = byOriginal.get("already_bracketed[]");
        expect(alreadyBracketed).toBeDefined();
        expect(alreadyBracketed != null && getWireValue(alreadyBracketed.name)).toBe("already_bracketed[]");

        // Exploded scalar property does not get []
        const scalar = byOriginal.get("scalar_exploded");
        expect(scalar).toBeDefined();
        expect(scalar != null && getWireValue(scalar.name)).toBe("scalar_exploded");

        // File array stays a file property without []
        const fileProps = endpoint.requestBody.properties.filter((p) => p.type === "file");
        const attachments = fileProps.find((p) => p.value.type === "fileArray");
        expect(attachments).toBeDefined();
        expect(attachments != null && getWireValue(attachments.value.key)).toBe("attachments");

        // FDR conversion emits wire key with [] and displayName without []
        const fdr = convertIrToFdrApi({
            ir,
            snippetsConfig: {
                typescriptSdk: undefined,
                pythonSdk: undefined,
                javaSdk: undefined,
                goSdk: undefined,
                rubySdk: undefined,
                csharpSdk: undefined,
                phpSdk: undefined,
                swiftSdk: undefined,
                rustSdk: undefined
            },
            playgroundConfig: { oauth: true },
            context
        });

        const fdrEndpoint = fdr.rootPackage.endpoints[0];
        expect(fdrEndpoint?.request?.type.type).toBe("fileUpload");
        if (fdrEndpoint?.request?.type.type !== "fileUpload") {
            throw new Error("Expected fileUpload request");
        }
        const fdrGranularities = fdrEndpoint.request.type.value?.properties.find(
            (p) => p.type === "bodyProperty" && p.key === "timestamp_granularities[]"
        );
        expect(fdrGranularities).toMatchObject({
            type: "bodyProperty",
            key: "timestamp_granularities[]",
            displayName: "timestamp_granularities",
            exploded: true,
            contentType: undefined
        });
        const fdrRefGranularities = fdrEndpoint.request.type.value?.properties.find(
            (p) => p.type === "bodyProperty" && p.key === "ref_granularities[]"
        );
        expect(fdrRefGranularities).toMatchObject({
            type: "bodyProperty",
            key: "ref_granularities[]",
            displayName: "ref_granularities",
            exploded: true
        });
        const fdrRenamed = fdrEndpoint.request.type.value?.properties.find(
            (p) => p.type === "bodyProperty" && p.key === "renamed_field"
        );
        expect(fdrRenamed).toBeDefined();
        expect(fdrRenamed && "displayName" in fdrRenamed ? fdrRenamed.displayName : undefined).toBeUndefined();
        const fdrUnexploded = fdrEndpoint.request.type.value?.properties.find(
            (p) => p.type === "bodyProperty" && p.key === "unexploded_tags"
        );
        expect(fdrUnexploded).toBeDefined();
        expect(fdrUnexploded && "displayName" in fdrUnexploded ? fdrUnexploded.displayName : undefined).toBeUndefined();
    });

    it("appends [] to wire key while preserving SDK name in v2 (Fern Definition -> IR) when enabled", async () => {
        const dir = await createTempWorkspace(true);
        tempDirs.push(dir);

        const context = createMockTaskContext();
        const loaded = await loadAPIWorkspace({
            absolutePathToWorkspace: AbsoluteFilePath.of(dir),
            context,
            cliVersion: "0.0.0",
            workspaceName: "transcriptions"
        });
        expect(loaded.didSucceed).toBe(true);
        if (!loaded.didSucceed || !(loaded.workspace instanceof OSSWorkspace)) {
            throw new Error("Expected OSSWorkspace");
        }

        const fernWorkspace = await loaded.workspace.toFernWorkspace({ context });
        const ir = generateIntermediateRepresentation({
            workspace: fernWorkspace,
            generationLanguage: undefined,
            keywords: undefined,
            smartCasing: false,
            exampleGeneration: { disabled: false },
            audiences: { type: "all" },
            readme: undefined,
            version: undefined,
            packageName: undefined,
            context,
            sourceResolver: new SourceResolverImpl(context, fernWorkspace)
        });

        const service = Object.values(ir.services)[0];
        const endpoint = service?.endpoints[0];
        expect(endpoint?.requestBody?.type).toBe("fileUpload");
        if (endpoint?.requestBody?.type !== "fileUpload") {
            throw new Error("Expected fileUpload request body");
        }

        const bodyProps = endpoint.requestBody.properties.filter((p) => p.type === "bodyProperty");
        const byOriginal = new Map(bodyProps.map((p) => [getOriginalName(p.name), p]));

        const granularities = byOriginal.get("timestamp_granularities");
        expect(granularities).toBeDefined();
        expect(granularities != null && getWireValue(granularities.name)).toBe("timestamp_granularities[]");
        expect(granularities?.style).toBe("exploded");

        const refGranularities = byOriginal.get("ref_granularities");
        expect(refGranularities).toBeDefined();
        expect(refGranularities != null && getWireValue(refGranularities.name)).toBe("ref_granularities[]");
        expect(refGranularities?.style).toBe("exploded");

        const unexploded = byOriginal.get("unexploded_tags");
        expect(unexploded != null && getWireValue(unexploded.name)).toBe("unexploded_tags");

        const alreadyBracketed = byOriginal.get("already_bracketed[]");
        expect(alreadyBracketed != null && getWireValue(alreadyBracketed.name)).toBe("already_bracketed[]");

        const scalar = byOriginal.get("scalar_exploded");
        expect(scalar != null && getWireValue(scalar.name)).toBe("scalar_exploded");

        // Legacy endpoint examples are preserved with bracketed wire keys
        expect(endpoint.userSpecifiedExamples.length).toBeGreaterThan(0);
        const exampleRequest = endpoint.userSpecifiedExamples[0]?.example?.request;
        expect(exampleRequest?.type).toBe("inlinedRequestBody");
        if (exampleRequest?.type === "inlinedRequestBody") {
            const exampleByWire = new Map(exampleRequest.properties.map((p) => [getWireValue(p.name), p]));
            expect(exampleByWire.get("timestamp_granularities[]")).toBeDefined();
            expect(exampleByWire.get("ref_granularities[]")).toBeDefined();
        }
    });

    it("leaves exploded multipart array keys unbracketed by default (setting omitted)", async () => {
        const dir = await createTempWorkspace(undefined);
        tempDirs.push(dir);

        const context = createMockTaskContext();
        const loaded = await loadAPIWorkspace({
            absolutePathToWorkspace: AbsoluteFilePath.of(dir),
            context,
            cliVersion: "0.0.0",
            workspaceName: "transcriptions"
        });
        expect(loaded.didSucceed).toBe(true);
        if (!loaded.didSucceed || !(loaded.workspace instanceof OSSWorkspace)) {
            throw new Error("Expected OSSWorkspace");
        }

        // v3 path
        const v3Ir = await loaded.workspace.getIntermediateRepresentation({
            context,
            audiences: { type: "all" },
            enableUniqueErrorsPerEndpoint: true,
            generateV1Examples: false,
            logWarnings: false
        });
        const v3Endpoint = Object.values(v3Ir.services)[0]?.endpoints[0];
        if (v3Endpoint?.requestBody?.type !== "fileUpload") {
            throw new Error("Expected fileUpload");
        }
        const v3Granularities = v3Endpoint.requestBody.properties.find(
            (p) => p.type === "bodyProperty" && getOriginalName(p.name) === "timestamp_granularities"
        );
        expect(v3Granularities?.type === "bodyProperty" && getWireValue(v3Granularities.name)).toBe(
            "timestamp_granularities"
        );

        // v2 path
        const fernWorkspace = await loaded.workspace.toFernWorkspace({ context });
        const v2Ir = generateIntermediateRepresentation({
            workspace: fernWorkspace,
            generationLanguage: undefined,
            keywords: undefined,
            smartCasing: false,
            exampleGeneration: { disabled: true },
            audiences: { type: "all" },
            readme: undefined,
            version: undefined,
            packageName: undefined,
            context,
            sourceResolver: new SourceResolverImpl(context, fernWorkspace)
        });
        const v2Endpoint = Object.values(v2Ir.services)[0]?.endpoints[0];
        if (v2Endpoint?.requestBody?.type !== "fileUpload") {
            throw new Error("Expected fileUpload");
        }
        const v2Granularities = v2Endpoint.requestBody.properties.find(
            (p) => p.type === "bodyProperty" && getOriginalName(p.name) === "timestamp_granularities"
        );
        expect(v2Granularities?.type === "bodyProperty" && getWireValue(v2Granularities.name)).toBe(
            "timestamp_granularities"
        );
    });
});
