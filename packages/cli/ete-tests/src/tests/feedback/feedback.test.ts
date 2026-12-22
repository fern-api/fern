import tmp from "tmp-promise";

import { runFernCli } from "../../utils/runFernCli.js";

const FEEDBACK_URL = "https://buildwithfern.com/contact";

describe("feedback", () => {
    // cli-v2 commands are reached via `fern beta <command>` until v2 becomes the default top-level CLI.
    it("prints the feedback URL and exits cleanly with --no-open", async ({ signal }) => {
        const { stdout, stderr, exitCode } = await runFernCli(["beta", "feedback", "--no-open"], {
            cwd: (await tmp.dir()).path,
            reject: false,
            signal
        });
        expect(exitCode).toBe(0);
        expect(stdout + stderr).toContain(FEEDBACK_URL);
    }, 60_000);
});
