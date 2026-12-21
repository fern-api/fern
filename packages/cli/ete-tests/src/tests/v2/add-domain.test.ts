import * as fs from "fs/promises";
import * as path from "path";
import { describe, expect, it } from "vitest";

import { createTempFixture } from "../../utils/createTempFixture.js";
import { runCliV2 } from "../../utils/runCliV2.js";

const FERN_YML = `org: test-org
docs:
  instances:
    - url: test.docs.buildwithfern.com
`;

describe("fern docs add-domain", () => {
    it("adds a custom domain to the docs instance", async () => {
        const fixture = await createTempFixture({ "fern.yml": FERN_YML });
        try {
            const result = await runCliV2({
                args: ["docs", "add-domain", "docs.example.com"],
                cwd: fixture.path,
                authToken: null,
                expectError: false
            });
            expect(result.exitCode).toBe(0);
            const written = await fs.readFile(path.join(fixture.path, "fern.yml"), "utf-8");
            expect(written).toContain("custom-domain: docs.example.com");
        } finally {
            await fixture.cleanup();
        }
    }, 60_000);
});
