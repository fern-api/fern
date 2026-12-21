import { rm } from "fs/promises";
import path from "path";
import stripAnsi from "strip-ansi";

import { createTempFixture } from "../../utils/createTempFixture.js";
import { runFernCli } from "../../utils/runFernCli.js";

const FIXTURES_DIR = path.join(__dirname, "fixtures");
const FERN_CONFIG_JSON = `{
  "version": "*",
  "organization": "fern"
}
`;
const DOCS_WITH_MULTIPLE_APIS = `instances:
  - url: test.docs.buildwithfern.com

check:
  rules:
    broken-links: error

navigation:
  - page: Home
    path: home.mdx
  - api: First API
    api-name: first
  - api: Second API
    api-name: second
`;
const API_GENERATORS_YML = `api:
  specs:
    - openapi: openapi.yml
groups: {}
`;
const OPENAPI_YML = `openapi: 3.0.3
info:
  title: Test API
  version: 1.0.0
paths:
  /health:
    get:
      operationId: healthCheck
      responses:
        "200":
          description: OK
`;

describe("validate", () => {
    itFixture("simple");
    itFixture("docs");
    itFixture("no-api");
    itFixture("no-generator");

    // Docs lint rules (duplicate-h1, foreign-syntax, void-tags) are warnings, which `fern check` hides
    // by default, so this runs with `--warnings` to assert they fire end-to-end on a real project.
    // Targeted assertions (not a snapshot) because the missing-redirects rule reaches FDR and its output
    // is environment-dependent; `includeAuthToken: false` keeps that network path out of the run.
    it("docs lint rules fire with --warnings", async ({ signal }) => {
        const fixturePath = path.join(FIXTURES_DIR, "docs-lint");
        const { stdout } = await runFernCli(["check", "--warnings"], {
            cwd: fixturePath,
            includeAuthToken: false,
            reject: false,
            signal
        });
        const output = stripAnsi(stdout);
        // duplicate-h1: the first H1 repeats the frontmatter title.
        expect(output).toContain('The first heading is an H1 ("# Getting Started") that repeats the page title');
        // foreign-syntax: Docusaurus admonition and wiki link.
        expect(output).toContain("`:::` admonition syntax");
        expect(output).toContain("wiki-style links");
        // void-tags: unclosed <br>.
        expect(output).toContain("The HTML void element <br> is not self-closed");
        // katex: broken block math.
        expect(output).toContain("cannot be rendered by KaTeX");
        // undefined-variable: {{ ... }} interpolation.
        expect(output).toContain("which Fern does not substitute");
        // package-import: bare npm import.
        expect(output).toContain('imports from the npm package "some-ui-lib"');
        // unknown-component: capitalized component that is not known or imported.
        expect(output).toContain("<MadeUpComponent> is not a known Fern component");
        // Negative: the capitalized <Link> component on link.mdx must NOT be reported as a void element.
        // Lowercase the output so this catches a regression whether the diagnostic echoes `<link>` or `<Link>`.
        expect(output.toLowerCase()).not.toContain("void element <link>");
    }, 90_000);

    it("check with --api resolves all APIs referenced by docs", async ({ signal }) => {
        const fixture = await createTempFixture({
            "fern/fern.config.json": FERN_CONFIG_JSON,
            "fern/docs.yml": DOCS_WITH_MULTIPLE_APIS,
            "fern/home.mdx": "# Home\n",
            "fern/apis/first/generators.yml": API_GENERATORS_YML,
            "fern/apis/first/openapi.yml": OPENAPI_YML,
            "fern/apis/second/generators.yml": API_GENERATORS_YML,
            "fern/apis/second/openapi.yml": OPENAPI_YML
        });

        try {
            const checkAll = await runFernCli(["check"], {
                cwd: fixture.path,
                reject: false,
                signal
            });
            const checkScoped = await runFernCli(["check", "--api", "first"], {
                cwd: fixture.path,
                reject: false,
                signal
            });

            expect(checkAll.exitCode).toBe(0);
            expect(checkScoped.exitCode).toBe(0);
            expect(stripAnsi(checkScoped.stdout)).not.toContain('Rule "valid-markdown-links" failed to initialize');
        } finally {
            await fixture.cleanup();
        }
    }, 90_000);
});

function itFixture(fixtureName: string) {
    it(// eslint-disable-next-line jest/valid-title
    fixtureName, async ({ signal }) => {
        const fixturePath = path.join(FIXTURES_DIR, fixtureName);
        const irOutputPath = path.join(fixturePath, "api", "ir.json");
        await rm(irOutputPath, { force: true, recursive: true });

        const { stdout } = await runFernCli(["check"], {
            cwd: fixturePath,
            reject: false,
            signal
        });

        const trimmed = stripAnsi(stdout)
            // for some reason, locally the output contains a newline that Circle doesn't
            .trim()
            // Replace variable elapsed time (e.g. "in 0.039 seconds") with a
            // stable placeholder so snapshots don't flake.
            .replace(/in \d+\.\d+ seconds/g, "in __ELAPSED__ seconds");

        expect(trimmed).toMatchSnapshot();
    }, 90_000);
}
