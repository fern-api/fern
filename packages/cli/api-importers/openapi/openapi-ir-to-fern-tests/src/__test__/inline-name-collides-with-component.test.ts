import { RawSchemas } from "@fern-api/fern-definition-schema";
import { AbsoluteFilePath, join, RelativeFilePath } from "@fern-api/fs-utils";
import { createMockTaskContext } from "@fern-api/task-context";
import { loadAPIWorkspace } from "@fern-api/workspace-loader";

const FIXTURE_DIR = join(
    AbsoluteFilePath.of(__dirname),
    RelativeFilePath.of("fixtures/inline-name-collides-with-component/fern")
);

describe("inline schema whose generated name equals a component schema", () => {
    let types: Record<string, RawSchemas.TypeDeclarationSchema>;

    beforeAll(async () => {
        const context = createMockTaskContext();
        const workspace = await loadAPIWorkspace({
            absolutePathToWorkspace: FIXTURE_DIR,
            context,
            cliVersion: "0.0.0",
            workspaceName: "inline-name-collides-with-component"
        });
        if (!workspace.didSucceed) {
            throw new Error(`Failed to load fixture: ${JSON.stringify(workspace.failures)}`);
        }
        const definition = await workspace.workspace.getDefinition({
            context,
            absoluteFilePath: AbsoluteFilePath.of("/DUMMY_PATH")
        });
        const packageFile = definition.namedDefinitionFiles[RelativeFilePath.of("__package__.yml")];
        if (packageFile == null) {
            throw new Error("Expected __package__.yml in definition");
        }
        types = packageFile.contents.types ?? {};
    }, 90_000);

    it("keeps the component schema as declared", () => {
        // Judge.output is an inline union that is also generated as "JudgeOutput".
        expect(types.JudgeOutput).toEqual({
            properties: { score: "optional<integer>" },
            source: { openapi: "../openapi.yml" }
        });
    });

    it("declares the inline union under a different name", () => {
        const inlineUnion = types.JudgeOutputInline;
        expect(inlineUnion).toMatchObject({ union: { text: "TextOut", num: "NumOut" } });
    });

    it("points each property at its own type", () => {
        expect(types.Judge).toMatchObject({
            properties: { output: "optional<JudgeOutputInline>", result: "optional<JudgeOutput>" }
        });
    });
});
