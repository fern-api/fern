import type { FernDefinition } from "@fern-api/api-workspace-commons";
import type { generatorsYml } from "@fern-api/configuration-loader";
import { AbsoluteFilePath } from "@fern-api/fs-utils";
import { FernFiddle } from "@fern-fern/fiddle-sdk";
import { describe, expect, it } from "vitest";

import { mapFernGroupToSdkConfig } from "../mapFernGroupToSdkConfig.js";

const TWILIO_WEBHOOK_SIGNATURE = {
    type: "hmac",
    header: "X-Twilio-Signature",
    algorithm: "sha1",
    "algorithm-header": {
        header: "X-Twilio-Webhooks-Signature-Settings",
        "key-id-delimiter": ",",
        "key-id-parameter": "key",
        "algorithm-parameter": "algorithm",
        algorithms: { HMAC_SHA1: "sha1", HMAC_SHA256: "sha256" }
    },
    encoding: "base64",
    "payload-format": { components: ["notification-url", "body"], delimiter: "", "body-sort": "alphabetical" },
    "body-hash-binding": {
        algorithm: "sha256",
        encoding: "hex",
        location: { type: "query-parameter", name: "bodySHA256" }
    },
    "url-normalization": { "port-variants": true, "legacy-query-encoding": true }
};

describe("fern sdk migrate webhook signature", () => {
    it("maps api.settings.webhook-signature to api.webhookSignature", () => {
        const mapped = migrate(TWILIO_WEBHOOK_SIGNATURE);

        expect(mapped.sdkConfig.api?.webhookSignature).toEqual({
            type: "hmac",
            header: "X-Twilio-Signature",
            algorithm: "sha1",
            algorithmHeader: {
                header: "X-Twilio-Webhooks-Signature-Settings",
                keyIdDelimiter: ",",
                keyIdParameter: "key",
                algorithmParameter: "algorithm",
                algorithms: { HMAC_SHA1: "sha1", HMAC_SHA256: "sha256" }
            },
            encoding: "base64",
            payloadFormat: { components: ["notification-url", "body"], delimiter: "", bodySort: "alphabetical" },
            bodyHashBinding: {
                algorithm: "sha256",
                encoding: "hex",
                location: { type: "query-parameter", name: "bodySHA256" }
            },
            urlNormalization: { portVariants: true, legacyQueryEncoding: true }
        });
        expect(mapped.diagnostics).toEqual([]);
    });

    it("leaves api.webhookSignature unset when the legacy config has none", () => {
        expect(migrate(undefined).sdkConfig.api?.webhookSignature).toBeUndefined();
    });

    it("reports a scheme SDK Config cannot represent instead of dropping it silently", () => {
        const mapped = migrate({ type: "asymmetric", header: "X-Signature" });

        expect(mapped.sdkConfig.api?.webhookSignature).toBeUndefined();
        expect(mapped.diagnostics).toContainEqual(
            expect.objectContaining({ code: "FERN_WEBHOOK_SIGNATURE_TYPE_UNSUPPORTED" })
        );
    });
});

function migrate(webhookSignatureConfig: unknown): ReturnType<typeof mapFernGroupToSdkConfig> {
    return mapFernGroupToSdkConfig({
        fernWorkspace: { definition: createDefinition() },
        group: {
            audiences: { type: "select", audiences: [] },
            generators: [createGenerator(webhookSignatureConfig)],
            groupName: "cli",
            reviewers: undefined
        },
        source: { specs: [{ id: "api", type: "openapi" as const, path: "./openapi.yml" }] }
    });
}

function createDefinition(): FernDefinition {
    return {
        absoluteFilePath: AbsoluteFilePath.of("/tmp/fern/definition"),
        importedDefinitions: {},
        namedDefinitionFiles: {},
        packageMarkers: {},
        rootApiFile: { defaultUrl: "https://api.example.com", rawContents: "", contents: { name: "acme" } }
    };
}

function createGenerator(webhookSignatureConfig: unknown): generatorsYml.GeneratorInvocation {
    return {
        absolutePathToLocalOutput: undefined,
        absolutePathToLocalSnippets: undefined,
        automation: { generate: true, preview: true, upgrade: true, verify: true },
        config: {},
        containerImage: undefined,
        disableExamples: false,
        idempotencyKeyGenerationConfig: undefined,
        irVersionOverride: undefined,
        keywords: undefined,
        language: "typescript",
        name: "fernapi/fern-typescript-sdk",
        outputMode: FernFiddle.remoteGen.OutputMode.downloadFiles({}),
        publishMetadata: undefined,
        raw: { name: "fernapi/fern-typescript-sdk", version: "0.49.0" } as generatorsYml.GeneratorInvocationSchema,
        readme: undefined,
        settings: undefined,
        smartCasing: true,
        smartCasingDigitWordBoundary: false,
        version: "0.49.0",
        webhookSignatureConfig
    };
}
