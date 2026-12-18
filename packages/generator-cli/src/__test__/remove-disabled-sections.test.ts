import { generateReadme } from "../api/generate-readme.js";
import { FernGeneratorCli } from "../configuration/sdk/index.js";
import { default as CONFIG } from "./fixtures/remove-disabled-sections/readme.js";
import { testGenerateReadme } from "./testGenerateReadme.js";

describe("remove-disabled-sections", () => {
    testGenerateReadme({
        fixtureName: "remove-disabled-sections",
        config: CONFIG,
        originalReadme: "README.md"
    });

    it("keeps the registry badge but omits disabled installation instructions", async () => {
        const readme = await generateReadme({
            readmeConfig: {
                organization: "example",
                language: FernGeneratorCli.LanguageInfo.ruby({ publishInfo: { packageName: "example-sdk" } }),
                disabledFeatures: ["INSTALLATION"]
            }
        });

        expect(readme).toContain("https://img.shields.io/gem/v/example-sdk");
        expect(readme).not.toContain("## Installation");
        expect(readme).not.toContain("[Installation](#installation)");
    });
});
