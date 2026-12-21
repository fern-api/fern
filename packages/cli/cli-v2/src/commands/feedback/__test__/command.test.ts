import { AbsoluteFilePath } from "@fern-api/fs-utils";

import { describe, expect, it, vi } from "vitest";

import { createTestContextWithCapture } from "../../../__test__/utils/createTestContext.js";
import { FEEDBACK_URL, FeedbackCommand } from "../command.js";

async function run({ open }: { open: boolean }, openUrl = vi.fn(async (_url: string): Promise<void> => undefined)) {
    const { context, getStdout, getStderr } = await createTestContextWithCapture({
        cwd: AbsoluteFilePath.of(process.cwd())
    });
    const cmd = new FeedbackCommand(openUrl);
    await cmd.handle(context, { open } as unknown as FeedbackCommand.Args);
    return { stdout: getStdout(), stderr: getStderr(), openUrl };
}

describe("FeedbackCommand", () => {
    it("prints the Fern feedback URL to stdout so it is pipeable", async () => {
        const { stdout } = await run({ open: false });
        expect(stdout).toContain(FEEDBACK_URL);
    });

    it("opens the browser by default", async () => {
        const { openUrl } = await run({ open: true });
        expect(openUrl).toHaveBeenCalledWith(FEEDBACK_URL);
    });

    it("does not open the browser with --no-open", async () => {
        const { openUrl } = await run({ open: false });
        expect(openUrl).not.toHaveBeenCalled();
    });

    it("still prints the URL to stdout and does not throw if opening the browser fails", async () => {
        const failing = vi.fn(async (_url: string): Promise<void> => {
            throw new Error("no display");
        });
        const { stdout } = await run({ open: true }, failing);
        expect(stdout).toContain(FEEDBACK_URL);
    });
});
