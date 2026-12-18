import { FernGeneratorCli } from "../configuration/sdk/index.js";
import { default as CONFIG } from "./fixtures/basic-swift/readme.js";
import { testGenerateReadme } from "./testGenerateReadme.js";

describe("basic-swift", () => {
    testGenerateReadme({
        fixtureName: "basic-swift",
        config: CONFIG
    });

    testGenerateReadme({
        fixtureName: "basic-swift-live-badge",
        config: {
            ...CONFIG,
            language: FernGeneratorCli.LanguageInfo.swift({
                publishInfo: {
                    gitUrl: "https://github.com/fern-api/basic-swift-sdk",
                    minVersion: "0.1.0",
                    githubOwner: "fern-api",
                    githubRepo: "basic-swift-sdk"
                }
            })
        }
    });
});
