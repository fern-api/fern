import { FernGeneratorCli } from "../configuration/sdk/index.js";
import { default as CONFIG } from "./fixtures/basic-go/readme.js";
import { testGenerateReadme } from "./testGenerateReadme.js";

describe("basic-go", () => {
    testGenerateReadme({
        fixtureName: "basic-go",
        config: CONFIG
    });

    testGenerateReadme({
        fixtureName: "basic-go-live-badge",
        config: {
            ...CONFIG,
            language: FernGeneratorCli.LanguageInfo.go({
                publishInfo: {
                    owner: "basic",
                    repo: "basic-go",
                    version: "0.0.1",
                    modulePath: "github.com/basic/basic-go/sdk/v2"
                }
            })
        }
    });
});
