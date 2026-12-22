# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [v67.39.0] - 2026-12-18

- Add optional `total` and `start` response properties to offset pagination.

## [v67.38.0] - 2026-12-09

- Add optional `deprecation` (`commons.Deprecation`: `announced`, `sunset`, `successor`) to `HttpEndpoint`
  and `Webhook`, populated from the `x-fern-deprecation` OpenAPI extension and used by the docs
  Markdown output.

## [v67.37.0] - 2026-11-13

- Add `dynamic.TypeSnippetRequest` / `TypeSnippetResponse` / `TypeSnippetSerialization`: a dynamic
  snippet request that constructs a value of a named type (`typeId`, `value`) with the SDK instead of
  calling an endpoint, optionally serializing it (`serializeAs: xml`). Used by the docs' standalone
  type pages.

## [v67.36.0] - 2026-10-22

- Add `OpenRpcSourceInfo` to the `openrpc` variant of `HttpEndpointSource`, with an optional
  `paramStructure` (`OpenRpcParamStructure`: `BY_NAME` / `BY_POSITION` / `EITHER`) carried over from
  the OpenRPC method. Lets consumers send JSON-RPC `params` as a named object for `by-name` methods.

## [v67.35.0] - 2026-10-21

- Add `dynamic.Endpoint.hasResponseBody` (optional `boolean`), `false` when an endpoint has no
  response body (previously every endpoint was reported as `response: json`). Dynamic snippet
  generators can use it to tell `(response, error)` methods apart from `error`-only methods (Go).

## [v67.34.0] - 2026-10-19

- Add `dynamic.FileUploadRequestBodyFileProperty.isOptional` (optional `boolean`) to the `file` and
  `fileArray` variants of `dynamic.FileUploadRequestBodyProperty`, so dynamic snippet generators can
  tell required files from optional ones. Populated from `FilePropertySingle.isOptional` /
  `FilePropertyArray.isOptional`.

## [v67.33.0] - 2026-10-16

- Add optional `WebhookAlgorithmHeader.keyIdParameter` / `algorithmParameter` so verifiers can parse
  `<name>=<value>` settings headers (Twilio's `key=<id>,algorithm=HMAC_SHA256`) and hand the bare key
  ID to the caller.

## [v67.32.0] - 2026-10-15

- Add `dynamic.BaseAuth.requirement` (optional `dynamic.AuthRequirement`: `ALL` / `ANY` /
  `ENDPOINT_SECURITY`): the API's auth requirement. Lets dynamic snippet generators tell `auth: any`
  apart from endpoint-level security, since both set `wrapperProperty`.

## [v67.30.0] - 2026-10-06

- Add `InferredAuthSchemeTokenEndpoint.grantType` (optional `InferredAuthGrantType`): a token endpoint
  request property and the fixed value the SDK sends for it instead of exposing it as a client option.
  Populated with `grant_type` / `refresh_token` when an inferred bearer auth scheme sets
  `type: refresh-token`.

## [v67.31.0] - 2026-10-05

- Add `HmacSignatureVerification.algorithmHeader` (optional `WebhookAlgorithmHeader`): a request
  header whose value selects the HMAC algorithm per request (optionally prefixed by a key ID,
  e.g. Twilio's `X-Twilio-Webhook-Signature-Settings: <key_id>;HMAC_SHA256`). Populated from
  `algorithm-header` on an HMAC `webhook-signature` block (definition file, webhook, or
  `api.settings.webhook-signature`). Generators expose the configured wire values as the
  verifier's algorithm enum and surface the key ID so callers can resolve the secret.

## [v67.29.0] - 2026-10-05

- Add `VariableDeclaration.envVar` (optional `string`): the name of an environment variable the
  generated SDK reads at client construction when the caller does not pass the SDK variable
  explicitly. When set, the variable is optional in the client constructor. Populated from `env`
  on a detailed `variables` declaration in `api.yml` and from `x-fern-env` on an
  `x-fern-sdk-variables` entry in OpenAPI specs.

## [v67.28.0] - 2026-09-24

- Add `SdkConfig.webhookSignatureVerification` (optional `webhooks.WebhookSignatureVerification`):
  an API-wide webhook signature scheme populated from `api.settings.webhook-signature` in
  `generators.yml`. Lets generators emit the shared webhook verification helper without any
  webhooks or `x-fern-*` extensions in the spec, and serves as the default scheme for modeled
  webhooks that do not declare their own.

## [v67.27.0] - 2026-09-15

- Add optional `wrapperProperty` to dynamic auth schemes so snippet generators can nest
  constructor options under the auth scheme key when the API uses multiple auth schemes.

## [v67.26.0] - 2026-09-14

- Add `EnvironmentsConfig.baseUrlEnvVar` (optional `string`): the name of an environment
  variable that generated SDKs read at client construction to override the base URL. Populated
  from `base-url-env` in `api.yml` (or the `api.environments` override in `generators.yml`) and
  from the root-level `x-fern-base-url-env` extension in OpenAPI specs. Explicitly passed base
  URLs still take precedence; when the variable is unset, SDKs fall back to the default environment.

## [v67.25.0] - 2026-09-14

- Add `Encoding.xml` (`XmlEncoding`: `name`, optional `namespace`/`prefix`) on `TypeDeclaration`
  and `ObjectProperty.xml` (`XmlPropertyEncoding`: `kind` ATTRIBUTE | TEXT | ELEMENT, optional
  `name`, `wrapped`, `listSeparator`). Populated from the OpenAPI `xml` object plus the
  `x-fern-xml-text` and `x-fern-xml-list-separator` extensions, so generators can emit XML
  document builders (e.g. Twilio TwiML) for object types that are markup elements rather than
  JSON payloads. Both fields are optional; generators that do not read them are unaffected.

## [v67.24.0] - 2026-09-04

- Add `BaseAuthScheme.playgroundDocs` (optional `string`), rendered below the auth scheme's input in
  the API playground instead of `docs`. Populated from `x-fern-playground-description` on an OpenAPI
  security scheme, or `playground-docs` on a Fern definition auth scheme.

## [v67.23.0] - 2026-08-17

- Add `WebSocketChannel.apiPlayground` (optional `boolean`) controlling whether a WebSocket
  channel is shown in the API playground. This mirrors `HttpEndpoint.apiPlayground` and is
  populated from the `x-fern-explorer` extension in AsyncAPI specs (global default, overridable
  per channel).

## [v67.22.0] - 2026-08-14

- Add `successRedirectUrl` and `errorRedirectUrl` to `OAuthAuthorizationCode`. Both are absolute
  http(s) URLs a generated CLI redirects the browser to from its loopback callback listener — on
  success once the authorization code is captured, and on failure with the `error` /
  `error_description` query parameters appended. Neither is the OAuth `redirect_uri`, so neither
  needs registering with the authorization server; they let a hosted page own the branding of the
  last screen of `auth login` instead of the CLI's built-in pages.

## [v67.21.0] - 2026-08-08

- Add optional `required` to `HttpRequestBodyReference`. Absent means required, so generators that
  do not read it are unaffected. When false, the caller may omit the body entirely and the request
  carries neither content nor a `Content-Type` header. This models omittability as a property of the
  call rather than by wrapping `requestBodyType` in `optional<T>`, so generators no longer have to
  unwrap a container before deciding how to shape the request parameter.
- Add optional `bodyRequired` to `dynamic.BodyRequest`, mirroring the field above. Snippet
  generators only ever see the dynamic IR and cannot infer omittability from `body`, since an absent
  `body` means the endpoint has no body at all rather than that the caller may skip one. Absent
  means required, so snippet output is unchanged until a generator reads it.

## [v67.20.0] - 2026-07-28

- Add `packagist` variant to `PublishTarget` (`PackagistPublishTarget` with optional `version` and
  `packageName`). This lets the CLI thread the PHP SDK's Composer package identity into
  `PublishingConfig.filesystem` for `local-file-system` output, the same way the other registry
  targets already do, so the PHP generator can stamp the package name/version into the generated
  `composer.json` instead of defaulting to `0.0.0`.

## [v67.19.0] - 2026-07-29

- Add `rubygems` variant to `PublishTarget` (`RubyGemsPublishTarget` with optional `version` and
  `packageName`). This lets the CLI thread the Ruby SDK's gem identity into
  `PublishingConfig.filesystem` for `local-file-system` output, the same way
  npm/pypi/maven/crates/go/nuget targets already do, so the Ruby generator can stamp the gem
  name/version into the generated `version.rb` and gemspec instead of defaulting to `0.0.0`.

## [v67.18.0] - 2026-07-29

- Add `OAuthAuthorizationCode.redirectUriBackupPorts` (`optional<list<integer>>`): additional
  loopback callback ports for the authorization-code (PKCE) flow, tried in order when the
  `redirectUri` port is unavailable. Each reuses `redirectUri`'s host and path (only the port
  differs) and must be pre-registered with the authorization server. Lets a generated CLI bind a
  fixed-port fallback set (e.g. 8484 → 8483 → 8482) for identity providers that bind each client to
  specific callback ports. Ignored when `redirectUri` is unset.

## [v67.17.0] - 2026-07-28

- Add `OAuthConfiguration.authorizationCode` (`OAuthAuthorizationCode`), an additive union variant
  modeling the OAuth 2.0 Authorization Code grant with required PKCE (RFC 7636) for public clients
  such as generated CLIs and native apps. No client secret is used.
  - `OAuthAuthorizationCode` carries the public `clientId` (`OAuthPublicClientId`: either a `literal`
    value or an `environmentVariable` source), `authorizationUrl`, `tokenUrl`, optional `refreshUrl`
    (defaults to `tokenUrl`), an optional loopback `redirectUri`, optional `scopes`, a required
    `pkce` configuration, optional public `authorizationParameters`/`tokenParameters`/`refreshParameters`
    maps, and optional `tokenHeader`/`tokenPrefix` for bearer application.
  - `redirectUri` is optional: when set, the CLI binds and sends that exact loopback host/port/path;
    when omitted, the CLI uses a loopback redirect on an ephemeral (OS-assigned) port with the
    `/callback` path (RFC 8252 §7.3).
  - `OAuthPkceConfiguration.method` is an `OAuthPkceMethod` enum that currently only permits `S256`.
- Add `OAuthConfiguration.deviceCode` (`OAuthDeviceCode`), an additive union variant modeling the
  OAuth 2.0 Device Authorization Grant (RFC 8628) for public clients such as generated CLIs and
  native apps on input-constrained or browserless devices. No client secret is used.
  - `OAuthDeviceCode` carries the public `clientId` (`OAuthPublicClientId`), the
    `deviceAuthorizationUrl` (device authorization endpoint), `tokenUrl` (polled for tokens),
    optional `refreshUrl` (defaults to `tokenUrl`), optional `scopes`, optional public
    `deviceAuthorizationParameters`/`tokenParameters`/`refreshParameters` maps, and optional
    `tokenHeader`/`tokenPrefix` for bearer application. PKCE does not apply to this grant.

## [v67.16.0] - 2026-07-27

- Add `nuget` variant to `PublishTarget` (`NugetPublishTarget` with optional `version` and
  `packageName`). This lets the CLI thread the C# SDK's package identity into
  `PublishingConfig.filesystem` for `local-file-system` output, the same way npm/pypi/maven/
  crates/go targets already do, so the C# generator can stamp the SDK name/version into the
  generated `Version.cs` and the structured `User-Agent` header.

>>>>>>> origin/main
## [v67.15.0] - 2026-07-21

- Add `HmacSignatureVerification.notificationUrlNormalization` (optional
  `WebhookNotificationUrlNormalization`) for webhook schemes that must verify the signature
  against several normalized forms of the notification URL and accept the request if any
  candidate matches (for example, Twilio, whose backend is inconsistent about the URL's port
  and query-string encoding).
  - `WebhookNotificationUrlNormalization` carries `portVariants` (try the URL with the
    scheme's standard port and with no port) and `legacyQueryEncoding` (additionally try each
    port variant with the query string re-encoded using legacy form-encoding).

## [v67.14.0] - 2026-07-15

- Add `CasingsConfig.smartCasingDigitWordBoundary` (`optional<boolean>`): when smart casing
  is enabled, opts snake_case into preserving the word boundary after a digit run
  (`ConversationsV2Configuration` → `conversations_v2_configuration`). Defaults to false,
  preserving the previous behavior (`conversations_v2configuration`). Driven by the
  `smart-casing-digit-word-boundary` flag in `generators.yml`.

## [v67.13.0] - 2026-07-15

- Add `HmacSignatureVerification.bodyHashBinding` (optional `WebhookBodyHashBinding`)
  for webhook schemes that do not include the raw body in the signed payload directly,
  but instead transmit a hash of the body separately (for example, Twilio's `bodySHA256`
  query parameter for JSON bodies). When present, signature verification must also
  recompute the encoded hash of the raw body and compare it to the transmitted value.
  - `WebhookBodyHashBinding` carries `algorithm` (`WebhookBodyHashAlgorithm`: `SHA256`,
    `SHA1`, `SHA384`, `SHA512`), `encoding` (`WebhookSignatureEncoding`), and `location`
    (`WebhookBodyHashLocation`). The hash algorithm/encoding are independent of the outer
    HMAC's.
  - `WebhookBodyHashLocation` is a union; the `queryParameter` variant
    (`WebhookBodyHashQueryParameterLocation` with a `name`) describes a hash carried as a
    query parameter on the notification URL.

## [v67.12.0] - 2026-07-13

- Add discriminated-union base-property dedupe facts, computed once during IR
  generation so every generator reads one source of truth instead of re-deriving
  the decision.
  - `UnionTypeDeclaration.inheritedBaseProperties` (`optional<list<NameAndWireValue>>`):
    base properties that *every* `samePropertiesAsObject` variant redeclares with a
    structurally-equal type (resolving `extends` and alias chains). For
    envelope-dropping generators (e.g. Go).
  - `ObjectTypeDeclaration.deferredUnionBaseProperties`
    (`optional<list<NameAndWireValue>>`): for an object used *exclusively* as a union
    variant, the properties every owning union also declares as a base property with a
    structurally-equal type. For leaf-dropping generators (e.g. C#).
  - Mirrored on the dynamic IR: `DiscriminatedUnionType.inheritedBaseProperties` and
    `ObjectType.deferredUnionBaseProperties` for snippet generators.
  These facts are computed regardless of any generator flag; the opt-in gating stays
  in each generator.

## [v67.11.0] - 2026-07-08

- Add `SdkConfig.idempotencyKeyGeneration` (optional `IdempotencyKeyGeneration`).
  When present, generators auto-generate an idempotency key header on retry-unsafe
  (POST/PUT) requests unless the caller supplies one; absent disables the feature
  (the default). It is configured once via the `auto-generate-idempotency-key`
  generator config key and read identically by every generator, so the behavior is
  consistent across languages instead of being re-derived per generator. Carries
  `headerName` (defaults to `Idempotency-Key`) and `methods` (the eligible HTTP
  methods, defaulting to `POST` and `PUT`), so the method-gating is centralized in
  the IR rather than hard-coded per generator.

## [v67.10.2] - 2026-07-07

- Docs: Clarify `HttpEndpoint.globalParameters` semantics — it is now the fully
  resolved set of global parameters that apply to the endpoint, computed at
  IR-generation time (explicit opt-ins ∪ matching `apply: auto` parameters, with
  body-location parameters gated on the request-body schema containing the dotted
  target path). Generators should consume it as a membership check rather than
  re-deriving applicability from `apply` modes.

## [v67.10.1] - 2026-07-02

- Docs: Clarify `GlobalParameter.name` semantics — `wireValue` is the canonical
  identifier (extension entry's `name` field, used in per-operation opt-in),
  `name` is the SDK-facing identifier (from `parameter-name` if provided,
  otherwise derived via casing rules).

## [v67.10.0] - 2026-07-01

- Feature: Add optional `globalParameters` field to `IntermediateRepresentation`.
  Introduces `GlobalParameter`, `GlobalParameterLocation`, `GlobalParameterApplyMode`,
  and `GlobalParameterId` types. Enables the new `x-fern-global-parameters` OpenAPI
  extension which lets users declare global defaults for request body, query, header,
  and path fields — set once at the SDK client / CLI config level and injected at the
  declared wire location, with per-call values winning. Subsumes the header-only
  semantics of `x-fern-global-headers` and the path-only semantics of
  `x-fern-sdk-variables`.

## [v67.9.0] - 2026-06-30

- Feature: Add optional `customProperties` field to dynamic IR `OAuth` type and
  optional `customPropertyValues` field to `OAuthValues`. Enables dynamic snippet
  generators to include custom OAuth token endpoint request properties (beyond
  clientId and clientSecret) in generated code examples, fixing compilation
  failures for SDKs with custom OAuth parameters.

## [v67.8.0] - 2026-06-29

- Feature: Add optional `payloadFormat` field to `AsymmetricKeySignatureVerification`.
  Allows the timestamp (and other components like message-id, notification-url)
  to be included in the data that the asymmetric signature is verified against,
  closing a replay-protection gap where the timestamp header was unauthenticated.

## [v67.7.0] - 2026-06-25

- Feature: Add optional `contentType` field to `V2HttpEndpointExample`. Allows
  endpoint-level examples to be tagged with the content type they belong to
  (e.g. `application/json`, `application/ld+json`), enabling the docs UI to
  filter or auto-select examples when the user switches content types.
## [v67.6.0] - 2026-06-23

- Feature: Add optional `specVersion` field to `IntermediateRepresentation`.
  Preserves the OpenAPI `info.version` value as-is through the IR, supporting
  semver, CalVer (e.g. `2026-06-23`), or any free-form version string. This
  allows downstream consumers (docs rendering, FDR) to display the original
  spec version instead of defaulting to `1.0.0`.

## [v67.5.0] - 2026-06-12

- Feature: Add optional `subtitle` field to `HttpEndpoint`. Populated from the
  `x-fern-subtitle` OpenAPI extension, rendered below the endpoint title in the
  docs UI. Defaults to `undefined` for backward compatibility.


## [v67.4.0] - 2026-05-14

- Feature: Add optional `contentType` field to `TextResponse`. Preserves the
  original media type (e.g. `text/csv`, `text/xml`) from OpenAPI specs through
  the IR so that `fern export` can emit the correct content type instead of
  always defaulting to `text/plain`.


## [v67.3.0] - 2026-05-19

- Feature: Add optional `hasWebSocketInTree` field to `Package`. When `true`, indicates
  that the package or one of its nested subpackages contains a WebSocket channel. This
  allows generators to wire WebSocket-only subpackages into the root client even when
  the WebSocket channel lives on a nested sub-resource rather than the top-level
  namespace package. Defaults to `undefined` for backward compatibility.

## [v67.2.0] - 2026-05-08

- Feature: Add optional `resumable` field to `SseStreamChunk`. When `true`, signals
  to generators that the SSE endpoint supports auto-reconnection via standard SSE
  primitives (`Last-Event-ID` request header and `retry:` directive). Populated from
  the new `x-fern-streaming.resumable` OpenAPI extension (inheritable from the
  document root) and the `resumable` field on Fern Definition `response-stream`
  blocks. Defaults to `false`; non-resumable JSON streaming endpoints always emit
  `false` since they have no `Last-Event-ID` semantics.

## [v67.1.0] - 2026-05-01

- Feature: Add optional `defaultValue` field to `HttpHeader`, `QueryParameter`,
  `ObjectProperty`, and `InlinedRequestBodyProperty`. Populated from the OpenAPI
  `default` field (or the Fern Definition `default` on a property), and used by
  docs to render "Defaults to ..." metadata. Unlike `clientDefault`, this supports
  arbitrary JSON values (e.g. arrays) and does not affect SDK generation.

## [v67.0.0] - 2026-04-27

TDB

## [v66.3.0] - 2026-04-25
- Feature: Add optional `baseProperties` field to `UndiscriminatedUnionTypeDeclaration`. When present, contains
  a list of `ObjectProperty` representing sibling properties defined alongside `oneOf`/`anyOf` in OpenAPI specs.
  Enables generators to render shared fields on undiscriminated union types. Populated by both the V3 Importer
  and Legacy Importer when sibling properties are detected.

## [v66.2.0] - 2026-04-25
- Feature: Add optional `placeholder` fields to auth schemes (`tokenPlaceholder` on bearer,
  `usernamePlaceholder`/`passwordPlaceholder` on basic, `headerPlaceholder` on header).
  When set, these values are used as example placeholders in dynamic code snippets instead
  of generic defaults like `<token>` or `<username>`. Configurable via Fern definition YAML
  and OpenAPI extensions (`x-fern-basic`, `x-fern-bearer`, `x-fern-header`).

## [v66.1.0] - 2026-04-08
- Feature: Add optional `default` field to `UnionTypeDeclaration`. When set, specifies the default union
  variant to fall back to when the discriminant field is missing from input. Populated from OpenAPI specs
  where a variant's discriminant property has a `default` value matching its `const` value.

## [v66.0.0] - 2026-04-02
- Feature: Add IR Name compression support via new `NameOrString` and `NameAndWireValueOrString` union types.
  Throughout the IR, fields previously typed as `Name` or `NameAndWireValue` are now typed as `NameOrString` or
  `NameAndWireValueOrString` respectively, allowing names to be stored as plain strings (compressed) instead of fully
  expanded casing objects. Affected fields span `FernFilepath`, auth schemes, environments, errors, HTTP types,
  webhooks, websockets, and type declarations.
- Feature: Add `CasingsConfig` type to `IntermediateRepresentation`. Stores the casing generator configuration
  (target language, reserved keywords, smart casing flag) so that IR migrations can reconstruct the correct
  `CasingsGenerator` when inflating compressed `NameOrString` values back to full `Name` objects.
- Feature: Add `NameOrString` and `NameAndWireValueOrString` union types to both the main IR and dynamic IR commons,
  enabling forward-compatible parsing of either string or structured name objects.

## [v65.7.0] - 2026-03-31
- Feature: Add optional `clientDefault` field to `HttpHeader`, `PathParameter`, and `QueryParameter`.
  When present, the parameter/header is optional in the generated SDK and the literal value is sent
  when the caller does not provide one. Populated from the `x-fern-default` OpenAPI extension.

## [v65.6.0] - 2026-03-10

## [v65.5.0] - 2026-03-10
- Feature: Add optional `forwardCompatible` field to `EnumTypeDeclaration`. When `true`, the enum is forward-compatible
  (i.e., the API may return values not listed in `values`). This is inferred from OpenAPI specs that express an enum as
  `oneOf: [enum, string]` or `anyOf: [enum, string]`, or from Fern Definition enums marked with `forward-compatible: true`.

## [v65.4.0] - 2026-02-25
- Feature: Add `originGitCommit` field to `GenerationMetadata` to track the git commit hash of the repository at generation time.
  This field is populated with the HEAD commit hash when `fern generate` is executed in a git repository, allowing generators
  to include source commit information in generated SDKs and documentation for better traceability and debugging.

## [v65.3.0] - 2026-02-24
- Feature: Add optional `connectMethodName` field to `WebSocketChannel` for custom WebSocket connection method naming.
  Supports `x-fern-sdk-method-name` extension on AsyncAPI channels to customize the generated connection method name instead of using the default "connect".
  This addresses confusing APIs where both the client wrapper creation and actual connection use "connect".

## [v65.2.1] - 2026-02-24
- Feature: Add document-level `webhook-signature` configuration to Fern definition files.
  Allows specifying a default signature verification config that applies to all webhooks in a file,
  with per-webhook `signature` overrides. The IR generator resolves defaults and stamps each webhook
  with its final `signatureVerification` config.

## [v65.2.0] - 2026-02-23
- Feature: Add `WebhookSignatureVerification` discriminated union to the `Webhook` type.
  Supports HMAC-based and asymmetric key signature verification with configurable algorithms,
  encoding, signature prefix parsing, payload format composition, and timestamp-based replay protection.
  New types: `HmacSignatureVerification`, `AsymmetricKeySignatureVerification`, `HmacAlgorithm`,
  `AsymmetricAlgorithm`, `WebhookSignatureEncoding`, `WebhookPayloadFormat`, `WebhookPayloadComponent`,
  `WebhookTimestampConfig`, `WebhookTimestampFormat`, `AsymmetricKeySource`, `JwksKeySource`, `StaticKeySource`.

## [v65.1.0] - 2026-02-23
- Feature: Add optional `signatureVerification` field to the `Webhook` type for webhook signature verification.
  Includes algorithm (SHA256/SHA1/SHA384/SHA512), encoding (base64/hex), signature header name, and payload format (bodyOnly/urlPrefixed).

## [v65.0.0] - 2026-02-03
- Feature: Add new pagination types where the cursor is to be consumed as the full URI, or full path (HATEOS-style)

## [v64.0.0] - 2026-02-06
- Internal: Bump to the latest TypeScript SDK generator. While there are no changes in the IR, the way the generated SDK exports CJS and ESM is different, hence the major version bump.
  We are not duplicating the IR to 63.x.x because there are no changes in the IR itself.

## [v63.2.0] - 2026-01-13
- Feature: Add support for min and max validation keywords:
  Added validation rules for numeric types: `FloatValidationRules`, `LongValidationRules`, `UintValidationRules`, `Uint64ValidationRules` (with min, max, exclusiveMin, exclusiveMax, multipleOf)
  Added default and validation fields to `FloatType`, `UintType`, `Uint64Type`, `LongType`
  Added `minItems`/`maxItems` to `ArraySchema` and `ArraySchemaWithExample`
  Added `minProperties`/`maxProperties` to `MapSchema`, `MapSchemaWithExample`, `ObjectSchema`, `ObjectSchemaWithExample`

## [v63.1.0] - 2026-01-12
- Feature: Add `responseHeaders` field to `HttpResponse` for capturing response headers from OpenAPI specs.
  Response headers defined on success responses (2xx) are now parsed and available in the IR for SDK generators and documentation.

## [v63.0.0] - 2025-12-18
- Feature: Add `ENDPOINT_SECURITY` value to `AuthSchemesRequirement` enum to support per-endpoint authentication configuration. 
  When `auth.requirement` is set to `ENDPOINT_SECURITY`, the API definition declares that authentication requirements are specified on individual endpoints rather than globally. 
  All defined auth schemes are included in `auth.schemes` for generators to reference when processing endpoint-specific security.

## [v62.6.0] - 2025-12-18
- Feature: Add optional `methodName` field to `WebSocketMessage` for custom SDK method naming in websocket operations
- Feature: Support `x-fern-sdk-method-name` extension in AsyncAPI v3 for custom websocket method names

## [v62.5.0] - 2025-12-14
- Feature: Add optional `docs` field to `HttpResponse` for webhook response descriptions
- Feature: Enhanced webhook response documentation support from OpenAPI specifications

## [v62.4.0] - 2025-12-14
- Feature: Add `explode` field to PathParameter and QueryParameter types for OpenAPI parameter serialization control

## [v62.3.0] - 2025-12-11
- Feature: Add parameters and values to dynamic IR `InferredAuth` to support dynamic snippet generation for inferred auth

## [v62.2.0] - 2025-12-10
- Fix: Propogate webhook responses from OpenAPI to IR

## [v62.1.0] - 2025-11-25

- Feature: Add `isWildcardStatusCode` field to IR for 4XX/5XX wildcard status code support
- Feature: Add optional `apiPlayground` field to `HttpEndpoint` to control API playground visibility via `x-fern-playground-enabled` extension
- Feature: Add support for preserving error response headers in IR
- Feature: Add refresh token endpoint option to inferred auth
- Feature: Add service-level docs support (docs field on `HttpService`)

## [v62.0.0] - 2025-11-04

- Feature: Add file upload examples support to IR (breaking change - adds new union variant to `ExampleRequestBody`)
- Feature: Add support for parsing minItems and maxItems from OpenAPI array schemas (`ListValidationRules`)
- Feature: Add optional `postmanCollectionLink` field to `EndpointSnippetRequest` for API reference configuration

## [v61.7.0] - 2025-10-31

- Feature: Add GenerationMetadata to IR

## [v61.6.0] - 2025-10-31

- Chore: BOO 🎃
- Feature: Update union example to include properties from extended types and base properties.

## [v61.4.0] - 2025-10-14

- Feature: Add `CratesPublishTarget` for Rust crates.io publishing support

## [v61.3.0] - 2025-10-10

- Feature: Add exampleStyle property to ReadmeConfig to control README usage example verbosity (minimal vs comprehensive)

## [v61.2.0] - 2025-10-10

- Feature: Add properties from `extra-properties` (aka `additionalProperties`) to inlined request body examples.

## [v61.1.0] - 2025-10-09

- Feature: Add properties from `extra-properties` (aka `additionalProperties`) to object examples.
## [v61.0.0] - 2025-10-02

- Feature: Change `Response` type in dynamic IR to support other response types (streaming, stream parameter, file download, text, bytes)

## [v60.5.0] - 2025-09-24

- Feature: Add `variable` field to `NamedParameter` in dynamic IR to track which parameters reference client-level variables

## [v60.4.0] - 2025-09-24

- Feature: Add variables support to Dynamic IR for client-level variable configuration in SDK snippet generation

## [v60.3.1] - 2025-09-23

- Fix: Pushing new version to fix ir migrations for java and python

## [v60.3.0] - 2025-09-23

- Feature: added mode to ir.GithubPublish to support pull-request mode for selfhosted sdk generation.

## [v60.2.0] - 2025-09-19

- Feature: Add `security` property to `HttpEndpoint` which mirrors OpenAPI's security requirement object.

## [v60.1.0] - 2025-09-18

- Feature: added `x-fern-retries` OpenAPI extension flag 

## [v60.0.1] - 2025-09-15

- Chore: Bump version to 60.0.1 to trigger a release

## [v60.0.0] - 2025-09-15

- Feature: Add type reference to property paths

## [v59.7.0] - 2025-09-12

- Add customSections property to ReadmeConfig

## [v59.6.1] - 2025-09-11

- Fix: Allow optional properties in Dynamic IR SDK

## [v59.6.0] - 2025-09-05

- Feature: Add propertyAccess to named parameters in Dynamic IR

## [v59.5.0] - 2025-09-05

- Feature: Add propertyAccess to object property examples

## [v59.4.0] - 2025-08-26

- Fix: Pushing new version to fix ir migrations for java and python

## [v59.3.0] - 2025-08-26

- Fix: Change readmeConfig.disabledSections type from set to list.

## [v59.2.0] - 2025-08-26

- Feature: Add support for ReadmeConfig.whiteLabel.

## [v59.1.0] - 2025-08-25

- Feature: Add support for readme config for API Name and disabled features list.

## [v59.0.0] - 2025-08-07

- Feature: Add support for inferred auth

## [v58.3.0] - 2024-05-29

- Feature: Add support for publish targets in local file system (when generating the full project).

## [v58.2.0] - 2025-05-29

- Feature: Add support for named code samples in HTTP endpoints.

## [v58.1.0] - 2025-05-22

- Feature: Add support for github mode but disabling actual push of the contents.

## [v58.0.0] - 2025-05-22

- Feature: Add support for `HEAD` method.

## [v57.15.0] - 2025-05-05

- Feature: Enable stream HTTP examples.

## [v57.14.0] - 2025-05-05

- Feature: Enable v2Examples for HttpRequestBodyReference.

## [v57.13.0] - 2025-05-05

- Feature: Add v2Examples and displayName property for Errors.

## [v57.12.0] - 2025-05-04

- Feature: Add a top level selfHosted attribute to the IR.

## [v57.11.0] - 2025-05-01

- Feature: Add support for GitHub publishing configuration in the IR, for self-hosted.

## [v57.10.0] - 2025-04-23

- Fix: `examples.yml` cannot have any recursive reference to `http.yml` in fern otherwise the Python SDK will not build.

## [v57.8.0] - 2025-04-23

- Feature: Add content type to file upload endpoints (multipart/form-data).

## [v57.7.0] - 2025-04-14

- Feature: Align Request v2Example shape with FDR shape.

## [v57.6.0] - 2025-04-14

- Feature: Add support for requestBody and response examples.

## [v57.5.0] - 2025-04-04

- Feature: Update support for property–, schema–, and parameter-level examples.

## [v57.4.0] - 2025-04-04

- Feature: Support property–, schema–, and parameter-level examples.

## [v57.3.0] - 2025-04-04

- Feature: HTTP and Websocket endpoints now support storing lightweight examples.

## [v57.2.0] - 2025-04-01

- Feature: HTTP Endpoints now support storing dynamic snippet requests as examples. (In the future, this will be the only path.)

## [v57.1.0] - 2025-03-05

- Feature: File properties can now support descriptions.

## [v57.0.0] - 2025-03-03

- Feature: The IR now supports the full generator-exec config.
- Feature: The Dynamic IR now supports the generator config, OAuth, additional properties, and root path parameters.

## [v56.0.0] - 2025-02-28

- Feature: Add custom pagination schema

## [v55.4.0] - 2025-02-26

- Feature: ObjectProperty declarations now contain an optional `propertyAccess` field (i.e. for `readOnly` or `writeOnly` properties).

## [v55.3.0] - 2025-02-19

- Feature: The Dynamic IR now supports optional list of examples in each endpoint.

## [v55.2.0] - 2025-02-18

- Feature: Add support for configuring a websocket channel URL.

## [v55.1.0] - 2025-02-18

- Feature: Support form encoding in multipart requests.

## [v55.0.0] - 2025-01-13

- Feature: The IR now supports `nullable<T>` types to distinguish if a property should support explicit `null` values.

## [v54.1.0] - 2025-01-10

- Feature: OAuthAccessTokenRequestProperties now pulls in additional request properties from the OAuth
  getToken endpoint to support custom OAuth schemas.

## [v54.0.0] - 2024-12-11

- Break: The HttpResponse type in the IR now supports bytes responses. This is useful for different languages -
  for example TypeScript can return an `ArrayBuffer` instead of `stream.Readable` in this case.

## [v53.24.0] - 2024-11-04

- Feature: The dynamic snippets IR supports a configurable baseURL and/or environment.

## [v53.23.0] - 2024-11-04

- Internal: Update the Dynamic IR discriminator so that the generated types are unaffected
  when `noSerdeLayer` is enabled.

## [v53.22.0] - 2024-11-04

- Redacted: Use v53.23.0 instead.
- Internal: Add the `dynamic` property to the IR. This should be
  made required in IRv54.

## [v53.21.0] - 2024-11-04

- Internal: Add the `includePathParameters` and `onlyPathParameters` properties to the dynamic
  IR within the `InlinedRequestMetadata` type.

## [v53.20.0] - 2024-11-04

- Internal: Add `includePathParameters` and `onlyPathParameters` property to the wrapped request.

  With this, the generator can determine whether or not the path parameters should be included in
  the wrapped request, or if the wrapped request can be omitted entirely.

## [v53.19.0] - 2024-11-04

- Internal: Add errors property to dynamic `EndpointSnippetResponse`.

## [v53.18.0] - 2024-11-04

- Internal: Add `transport` to `HttpEndpoint`. `transport` on the endpoint overrides the `transport` on the `HttpService`.

## [v53.17.0] - 2024-11-01

- Internal: Add dynamic audience to endpoint snippet request and response.

## [v53.16.0] - 2024-10-31

- Internal: Publish @fern-api/dynamic-ir-sdk

## [v53.15.0] - 2024-10-23

- Internal: Introduce dynamic IR types.

## [v53.14.0] - 2024-10-16

- Feature: Add `inline` to type declarations so that generators can nest unnamed types.

## [v53.13.0] - 2024-10-07

- Feature: Add `contentType` to file upload body properties.

## [v53.12.0] - 2024-09-13

- Feature: Add `contentType` to file upload body properties.

## [v53.11.0] - 2024-09-13

- Fix: Add `availability` to inline websocket, webhook, and http body parameter properties.

## [v53.10.0] - 2024-09-12

- Feature: Add `display-name` to discriminated union values for use with displaying docs.

## [v53.9.0] - 2024-08-29 (TODO: Make required in next major)

- Feature: Introduce a `PublishingConfig` to the IR instead of trying to go through Fiddle.

## [v53.8.0] - 2024-08-23 (TODO: Make required in next major)

- Fix: Include the raw datetime alongside the parsed datetime in `ExamplePrimitive`.

## [v53.7.2] - 2024-08-12

- Fix: Upgrade the Pydantic generator so that `enum_type` is set to `python_enums`

## [v53.7.1] - 2024-08-12

- Fix: Upgrade the Pydantic generator so that `unknown` properties that are missing do not throw.

## [v53.7.0] - 2024-08-12

- Improvement: The IR now contains a `shape` field on the `ExampleQueryParameter` type that denotes whether the parameter
  allows multiple values, and if so, whether they should be comma-separated or exploded.

## [v53.6.0] - 2024-08-05

- Internal: Bump to the latest typescript SDK generator.

## [v53.5.0] - 2024-08-05 \*\* (TODO: Make required in next major)

- Feature: Support a `hasNextPage` property for offset pagination.

## [v53.4.0] - 2024-08-05 \*\* (TODO: Make required in next major)

- Feature: Add `User-Agent` header so that SDK generators can start sending the user agent.

## [v53.3.0] - 2024-08-05

- Feature: Add gRPC/Protobuf types (defined in `proto.yml`) to generate gRPC/Protobuf mappers.

## [v53.2.0] - 2024-07-30

- Improvement: The IR now contains an `extendedProperties` field where all properties from extended types are denormalized. This removes logic
  that generator authors were consistently reimplementing.

## [v53.1.0] - 2024-07-30

- Improvement: The IR now contains the API Definition ID such that the generators may specify this ID when uploading snippet templates. This is necessary for resolving union snippets.

## [v53.0.0] - 2024-07-30

- Feature: Add `float` and `bytes` primitive types.
- Feature: Add a `PrimitiveTypeV2` variant for every `PrimitiveTypeV1`.

## [v52.0.0] - 2024-07-23

- Feature: Add `uint` and `uint64` primitive types.
- Feature: Add support for default enum values.
- Feature: Add support for in-lined type references (e.g. enums).

## [v51.0.0] - 2024-07-18

- Improvement: Add `TypeReference`s to `ExampleContainer` types, especially helpful in the case of empty container
  examples.
- Improvement: The `TypeDeclaration` type now has `userDefinedExamples` in place of the previous `example` field. It
  also now has an `autogeneratedExamples` field that will be populated with autogenerated examples in a future PR.

## [v50.2.0] - 2024-07-16

- Feature: Add `ApiVersionScheme`, which is used to model API version headers as an top-level enum.

## [v50.1.0] - 2024-07-16

- No changes.

## [v50.0.0] - 2024-06-20

- Improvement: add PrimitiveType V2 for Boolean, Long and Big Int types, allowing for default values to be specified

## [v49.0.0] - 2024-06-20

- Feature: Support generating code with `stream` param for endpoints like chat completion.

## [v48.1.0] - 2024-06-20

- Feature: Add an optional `introduction` field to the `ReadmeConfig`, which is configurable
  in the user's `generators.yml`.

## [v48.0.0] - 2024-06-17

- Fix: The unique webhook id is now required.
- Improvement: Pagination endpoints now support request body properties.
- Improvement: Offset pagination now supports a configurable `step` size request property, which
  is useful for offset values that represent the element's global index (e.g. the 500th element),
  rather than the page number (e.g the 5th page).

## [v47.1.0] - 2024-06-09

- Fix: Introduce a unique id for all generated webhooks. This is being added as optional but should
  be made required in v48.

## [v47.0.0] - 2024-06-09

- Feature: Introduce `autogeneratedExamples` and `userProvidedExamples` fields on the HTTPEndpoint. In the
  `userProvidedExample` its now possible for the user to only provide code samples and no structured
  example with input and output.

  Generators should opt to use the code sample provided from the user if that is the case.

## [v46.2.0] - 2024-06-09

- Feature: Add support for webhook examples.

## [v46.1.1] - 2024-06-09

- Fix: Generate the Python SDK for IR using just pydantic v1

## [v46] - 2024-06-04

- Feature: Add support for README.md configuration.

## [v45] - 2024-05-15

- Feature: Support `bigint` primitive types.
- Feature: Add support for default values and validation rules.

## [v44] - 2024-05-10

- Improvement: Support stream and server-sent event response examples.

## [v43] - 2024-05-08

- Improvement: Support custom status codes for success respones.

## [v42] - 2024-05-07

- Improvement: Update OAuth customizability (e.g. configurable `clientId` property).

## [v41] - 2024-05-07

- Feature: Add error examples.

## [v40] - 2024-04-23

- Feature: Add support for extra properties on objects and in-lined requests.

## [v39] - 2024-04-19

- Feature: Add support for OAuth client credentials flow.

## [v38] - 2024-04-17

- Feature: Add support for Server-Sent-Events to Streaming HTTP Responses
  Read more about SSE here: https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events/Using_server-sent_events.
