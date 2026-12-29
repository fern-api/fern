import type { FieldTreatment } from "./fieldTreatments.js";
import { HOSTED_FIELD_TREATMENTS } from "./hostedFieldTreatments.js";
import { CLI_GENERATION_PATHS, DISTRIBUTION_PATHS } from "./rules/cliConfig.js";

const LOCAL_GITHUB_FIELDS = new Set(["output.github.repository", "output.github.mode", "output.github.branch"]);

/** Other GitHub delivery settings have no equivalent in the translated generators.yml. */
const GITHUB_WARNINGS: Record<string, FieldTreatment> = Object.fromEntries(
    Object.keys(HOSTED_FIELD_TREATMENTS)
        .filter((path) => path.startsWith("output.github.") && !LOCAL_GITHUB_FIELDS.has(path))
        .map((path) => [
            path,
            {
                treatment: "Warn",
                note: "Not written: the translated github output block has repository, mode and branch only."
            }
        ])
);

const NPM_PUBLISH_FIELDS: Record<string, FieldTreatment> = {
    "output.publish.registry": {
        treatment: "Map",
        note: "npm only: a generator `output` block with `location: npm` next to `github`, named by package.packageName."
    },
    "output.publish.trustedPublishing": { treatment: "Map", note: "`token: OIDC` on the npm output block." },
    "output.publish.tokenEnvironmentVariable": {
        treatment: "Map",
        note: "`token: ${NAME}` on the npm output block; `${NPM_TOKEN}` when unset."
    },
    "output.publish.url": { treatment: "Map", note: "`url` on the npm output block." },
    "output.publish.releaseBranch": {
        treatment: "Warn",
        note: "Not written: the generated workflow publishes on version tags, from any branch."
    },
    "output.publish.tolerateRepublish": {
        treatment: "Warn",
        note: "Not written: the generated publish workflow decides how an already-published version is handled."
    },
    "output.publish.publishToJsr": {
        treatment: "Warn",
        note: "Not written: the cli target publishes to npm only, so nothing is published to JSR."
    },
    "output.publish.isPackagePrivate": {
        treatment: "Reject",
        note: "The generated npm packages cannot be marked private, so they would be published publicly."
    },
    "output.publish.version": {
        treatment: "Reject",
        note: "The npm packages take their version from the release tag; a separate npm version cannot be written."
    },
    "output.publish.shouldGeneratePublishWorkflow": {
        treatment: "Reject",
        note: "The publish workflow is generated whenever output.publish is set; remove output.publish to turn it off."
    },
    "output.publish.credentialsRef": {
        treatment: "Reject",
        note: "Credential references are resolved by the hosted path only; set output.publish.token to ${NAME}."
    },
    ...Object.fromEntries(
        ["apiKey", "password", "token", "username"].map((field) => [
            `output.publish.credentials.${field}`,
            {
                treatment: "Reject",
                note: "Literal credentials are not written to generators.yml; set output.publish.token to ${NAME}."
            }
        ])
    )
};

/** Fields of the other registries; SDK Config allows only npm for `cli`. */
const NON_NPM_PUBLISH_REJECTIONS: Record<string, FieldTreatment> = Object.fromEntries(
    Object.keys(HOSTED_FIELD_TREATMENTS)
        .filter((path) => path.startsWith("output.publish.") && NPM_PUBLISH_FIELDS[path] == null)
        .map((path) => [path, { treatment: "Reject", note: "Not an npm field; the cli target publishes to npm only." }])
);

const CLI_GENERATION_SETTINGS: Record<string, FieldTreatment> = Object.fromEntries(
    CLI_GENERATION_PATHS.map((path) => [
        path,
        { treatment: "Map", note: "The fern-cli-generator `config` key of the same name." }
    ])
);

const DISTRIBUTION_FIELDS: Record<string, FieldTreatment> = Object.fromEntries(
    DISTRIBUTION_PATHS.map((path) => [
        path,
        {
            treatment: "Map",
            note: "`config.distribution`; *SecretName fields are written to the generator's secret-name keys unchanged, and githubAttestations as-is."
        }
    ])
);

/** OAuth flow settings the oauth rule does not write yet; dropping them would change how login behaves. */
const OAUTH_UNMAPPED_FIELDS: Record<string, FieldTreatment> = Object.fromEntries(
    [
        "redirectUri",
        "redirectUriBackupPorts",
        "successRedirectUrl",
        "errorRedirectUrl",
        "authorizationParameters.*",
        "tokenParameters.*",
        "refreshParameters.*",
        "deviceAuthorizationUrl",
        "deviceAuthorizationParameters.*",
        "environmentTokenUrls.*"
    ].map((field) => [
        `api.auth.schemes[].flows[].${field}`,
        {
            treatment: "Reject",
            note: "Not written yet: the oauth rule does not translate this OAuth flow setting, so the login would behave differently."
        }
    ])
);

/** Token endpoint property names: the oauth rule infers them from RFC 6749 names, so custom ones are not honored. */
const OAUTH_TOKEN_ENDPOINT_FIELDS: Record<string, FieldTreatment> = Object.fromEntries(
    [
        "token.requestProperties.clientId",
        "token.requestProperties.clientSecret",
        "token.requestProperties.scopes",
        "token.responseProperties.accessToken",
        "token.responseProperties.expiresIn",
        "token.responseProperties.refreshToken",
        "refresh.requestProperties.refreshToken",
        "refresh.responseProperties.accessToken",
        "refresh.responseProperties.expiresIn",
        "refresh.responseProperties.refreshToken"
    ].map((field) => [
        `generation.language.cli.oauthTokenEndpoints.*.${field}`,
        {
            treatment: "Reject",
            note: "Not written: get-token and refresh-token property names are inferred from the spec by RFC 6749 names."
        }
    ])
);

/**
 * Where the translation treats a field differently from the hosted bridge (see README.md). The hosted
 * table assumes sdk-gen-api owns delivery and that the generator version is pinned; locally, the translation
 * writes the output block, reads local spec paths and maps a few auth fields the hosted path cannot.
 */
export const FIELD_TREATMENT_OVERRIDES: Record<string, FieldTreatment> = {
    "source.specs[].specUrl": { treatment: "Map", note: "A local path, written relative to generators.yml." },
    "output.delivery": { treatment: "Map", note: "The generator's output block: local files or GitHub." },
    "output.path": { treatment: "Map", note: "`output.path` of the local-file-system output block." },
    "output.github.repository": { treatment: "Map", note: "GitHub output block (untested)." },
    "output.github.mode": { treatment: "Map", note: "GitHub output block (untested)." },
    "output.github.branch": { treatment: "Map", note: "GitHub output block (untested)." },
    ...GITHUB_WARNINGS,
    "output.fileName": { treatment: "Warn", note: "Zip delivery is hosted-only; the cli target writes files." },
    ...NON_NPM_PUBLISH_REJECTIONS,
    ...NPM_PUBLISH_FIELDS,
    "api.auth.schemes[].flows[].authorizationUrl": {
        treatment: "Map",
        note: "`authorization-url` on an authorization-code OAuth scheme."
    },
    "api.auth.schemes[].tokenHeader": { treatment: "Map", note: "`token-header` on the OAuth scheme." },
    "api.auth.schemes[].tokenPrefix": { treatment: "Map", note: "`token-prefix` on the OAuth scheme." },
    "api.auth.schemes[].flows[].refreshUrl": {
        treatment: "Map",
        note: "Client credentials: `refresh-token`, matched to a spec POST operation. Authorization code: `refresh-url`."
    },
    "api.auth.endpointSecurity": {
        treatment: "Map",
        note: "`api.auth: { endpoint-security: {} }`, with a warning that the CLI loses its auth registration."
    },
    "target.generatorVersion": {
        treatment: "Map",
        note: "An exact fern-cli-generator version; unset, the generator is written as `version: latest`."
    },
    "target.sdkVersion": { treatment: "Ignore", note: "Passed to the generation as its version." },
    "target.apiName": { treatment: "Ignore", note: "Set for validation; the Fern CLI names the workspace." }
};

/** The install channels the Fern CLI generator does not write: it publishes to Homebrew and Scoop only. */
const UNSUPPORTED_DISTRIBUTION_FIELDS: Record<string, FieldTreatment> = Object.fromEntries(
    [
        "docker.image",
        "docker.usernameSecretName",
        "docker.passwordSecretName",
        "winget.identifier",
        "winget.tokenSecretName",
        "rpm.repository",
        "rpm.gpgKeySecretName",
        "rpm.gpgPassphraseSecretName",
        "rpm.tokenSecretName",
        "apt.repository",
        "apt.gpgKeySecretName",
        "apt.gpgPassphraseSecretName",
        "apt.tokenSecretName"
    ].map((field) => [
        `output.distribution.${field}`,
        {
            treatment: "Reject",
            note: `Not written: the Fern CLI generator has no ${field.split(".")[0]} channel; it publishes to Homebrew and Scoop only.`
        }
    ])
);

/** CLI settings that only the sdk-gen Rust CLI generator reads; the Fern CLI generator would build a different CLI. */
const SDK_GEN_ONLY_CLI_SETTINGS: Record<string, FieldTreatment> = Object.fromEntries(
    [
        "profiles.updateCommand",
        "profiles.regions.*",
        "profiles.activateRemaining",
        "profiles.requireCredential",
        "profiles.revokeHint",
        "profiles.listStyle",
        "profiles.accountParameter",
        "listItemFields",
        "pipedFormat",
        "errors.credentialHints",
        "errors.credentialHints.accountEnvironmentVariable",
        "errors.credentialHints.accountParameter",
        "bodyFlags",
        "requiredFlags.*",
        "missingRequiredStyle",
        "nonInteractive",
        "flags.*.name",
        "flags.*.short",
        "flags.*.values.*",
        "flags.*.only"
    ].map((field) => [
        `generation.language.cli.${field}`,
        {
            treatment: "Reject",
            note: "Not written: the Fern CLI generator has no such setting, so the generated CLI would behave differently. Use sdk-gen generation."
        }
    ])
);

const ERROR_RESPONSE_FIELDS: Record<string, FieldTreatment> = Object.fromEntries(
    ["source.apiImportSettings", "source.specs[].apiImportSettings"].flatMap((prefix) =>
        ["schema", "schema.*", "name", "applyTo", "ensure[].statusCode", "ensure[].methods"].map((field) => [
            `${prefix}.errorResponses.${field}`,
            {
                treatment: "Map",
                note: "Written to the equivalent `error-responses` import setting."
            }
        ])
    )
);

const NAMESPACED_ERRORS_FIELDS: Record<string, FieldTreatment> = Object.fromEntries(
    ["source.apiImportSettings", "source.specs[].apiImportSettings"].map((prefix) => [
        `${prefix}.namespacedErrors`,
        { treatment: "Map", note: "Written to the equivalent `namespaced-errors` import setting." }
    ])
);

const WEBHOOK_ALGORITHM_HEADER_FIELDS: Record<string, FieldTreatment> = Object.fromEntries(
    ["header", "keyIdDelimiter", "keyIdParameter", "algorithmParameter", "algorithms.*"].map((field) => [
        `api.webhookSignature.algorithmHeader.${field}`,
        { treatment: "Warn", note: "Webhook verification has no meaning for a CLI." }
    ])
);

const SDK_TYPE_NAMING_FIELDS: Record<string, FieldTreatment> = Object.fromEntries(
    ["timeoutErrorName", "environmentUrlsTypeName", "versionTypeName"].map((field) => [
        `generation.naming.${field}`,
        { treatment: "Warn", note: "No FCG input." }
    ])
);

/** Fields newer than the hosted table's @postman/sdk-config version, which the hosted copy does not list. */
export const LOCAL_FIELD_ADDITIONS: Record<string, FieldTreatment> = {
    ...CLI_GENERATION_SETTINGS,
    ...DISTRIBUTION_FIELDS,
    ...UNSUPPORTED_DISTRIBUTION_FIELDS,
    ...SDK_GEN_ONLY_CLI_SETTINGS,
    ...ERROR_RESPONSE_FIELDS,
    ...NAMESPACED_ERRORS_FIELDS,
    ...WEBHOOK_ALGORITHM_HEADER_FIELDS,
    ...SDK_TYPE_NAMING_FIELDS,
    "api.auth.schemes[].tokenPresentation": {
        treatment: "Reject",
        note: "Not written: the Fern OAuth scheme has no DPoP setting, so the generated client would send a bearer token instead of signed proofs."
    },
    "docs.includeAgentsMd": {
        treatment: "Warn",
        note: "Not written: the Fern CLI generator writes no AGENTS.md file."
    },
    "client.preferExplicitAuth": {
        treatment: "Reject",
        note: "Not written: generators.yml has no equivalent client setting, so the generated auth selection would differ."
    },
    "client.includeProblemJsonAccept": {
        treatment: "Reject",
        note: "Not written: generators.yml has no equivalent client setting, so the generated Accept header would differ."
    },
    "api.auth.schemes[].flows[].clientId": {
        treatment: "Map",
        note: "`client-id` on an authorization-code OAuth scheme: the public client ID browser login sends."
    },
    ...OAUTH_UNMAPPED_FIELDS,
    ...OAUTH_TOKEN_ENDPOINT_FIELDS,
    "api.auth.schemes[].omitTokenPrefix": {
        treatment: "Reject",
        note: "Not written: the OAuth scheme always sends a token prefix (`token-prefix`, `Bearer` by default)."
    },
    "generation.language.cli.crateName": {
        treatment: "Warn",
        note: "Not written: the generator names the Cargo package after the binary."
    },
    "package.extraPeerDependenciesMeta.*": { treatment: "Reject", note: "npm-only; no Cargo equivalent." },
    ...Object.fromEntries(
        ["source.apiImportSettings", "source.specs[].apiImportSettings"].map((prefix) => [
            `${prefix}.filter.endpoints`,
            { treatment: "Map", note: "`filter.endpoints` in the spec and root `settings`." }
        ])
    ),
    ...Object.fromEntries(
        ["source.apiImportSettings", "source.specs[].apiImportSettings"].map((prefix) => [
            `${prefix}.inferDiscriminatedUnionBaseProperties`,
            { treatment: "Map", note: "`infer-discriminated-union-base-properties` in the spec and root `settings`." }
        ])
    ),
    "generation.language.cli.specUrls.*": {
        treatment: "Reject",
        note: "Not written: the Fern CLI generator has no `spec` command. Use hosted generation for `specUrls`."
    },
    "source.specs[].origin": {
        treatment: "Reject",
        note: "Protobuf sources are not supported by the cli target yet; the expansion rejects them first."
    },
    ...Object.fromEntries(
        ["source.apiImportSettings", "source.specs[].apiImportSettings"].map((prefix) => [
            `${prefix}.respectByteFormat`,
            { treatment: "Warn", note: "Not written: generators.yml has no respect-byte-format setting." }
        ])
    ),
    "package.bugs.url": {
        treatment: "Warn",
        note: "Not written: fern-cli-generator's packageIdentity has no bugs field."
    },
    "package.bugs.email": {
        treatment: "Warn",
        note: "Not written: fern-cli-generator's packageIdentity has no bugs field."
    },
    "output.github.workflows": {
        treatment: "Warn",
        note: "Not written: the translated github output block has repository, mode and branch only."
    }
};
