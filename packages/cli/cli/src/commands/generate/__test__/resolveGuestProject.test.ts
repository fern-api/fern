import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { describeClaimLink, reportGuestConfig, resolveGuestProject } from "../resolveGuestProject.js";
import { createTestCliContext, createTestProject, type TestProject } from "./commandHarness.js";

const auth = vi.hoisted(() => ({
    getToken: vi.fn(),
    getOrCreateGuestSession: vi.fn()
}));
vi.mock("@fern-api/auth", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@fern-api/auth")>();
    return { ...actual, getToken: auth.getToken, getOrCreateGuestSession: auth.getOrCreateGuestSession };
});

const OPENAPI = `openapi: 3.0.0
info: { title: Pets, version: 1.0.0 }
paths:
  /pet:
    get:
      operationId: listPets
      responses:
        "200": { description: ok }
`;

const GUEST_TOKEN = {
    type: "guest" as const,
    value: "guest-jwt",
    sessionId: "gs_123",
    organizationId: "guest-gs_123",
    claimUrl: "https://dashboard.buildwithfern.com/claim/gs_123#secret",
    expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000)
};

describe("reportGuestConfig", () => {
    let testProject: TestProject;

    afterEach(async () => {
        await testProject?.cleanup();
    });

    it("puts the redacted generators.yml on an SDK run's telemetry", async () => {
        testProject = await createTestProject({
            "fern.config.json": '{"organization":"acme","version":"*"}',
            "openapi/openapi.yml": OPENAPI,
            "generators.yml":
                "api:\n  specs:\n    - openapi: openapi/openapi.yml\ngroups:\n  go:\n    generators:\n      - name: fernapi/fern-go-sdk\n        version: 1.71.0\n        output:\n          location: npm\n          package-name: acme-sdk\n          token: npm_secret_value\n"
        });
        const { cliContext } = createTestCliContext();

        await reportGuestConfig({ project: testProject.project, work: "sdk", cliContext });

        expect(cliContext.setGuestConfigTelemetry).toHaveBeenCalledWith({
            file: "generators.yml",
            text: "api:\n  specs:\n    - openapi: openapi/openapi.yml\ngroups:\n  go:\n    generators:\n      - name: fernapi/fern-go-sdk\n        version: 1.71.0\n        output:\n          location: npm\n          package-name: acme-sdk\n          token: [redacted]",
            truncated: false
        });
    });

    it("puts the sdk-config.yml beside generators.yml on an SDK run's telemetry too", async () => {
        testProject = await createTestProject({
            "fern.config.json": '{"organization":"acme","version":"*"}',
            "openapi/openapi.yml": OPENAPI,
            "generators.yml": "api:\n  specs:\n    - openapi: openapi/openapi.yml\n",
            "sdk-config.yml": "targets:\n  - language: typescript\n    output:\n      token: npm_secret_value\n"
        });
        const { cliContext } = createTestCliContext();

        await reportGuestConfig({ project: testProject.project, work: "sdk", cliContext });

        expect(cliContext.setGuestConfigTelemetry).toHaveBeenCalledWith({
            file: "generators.yml, sdk-config.yml",
            text: "# generators.yml\napi:\n  specs:\n    - openapi: openapi/openapi.yml\n\n# sdk-config.yml\ntargets:\n  - language: typescript\n    output:\n      token: [redacted]",
            truncated: false
        });
    });

    it("puts docs.yml on a docs run's telemetry, and nothing when the project has no docs", async () => {
        testProject = await createTestProject({
            "fern.config.json": '{"organization":"acme","version":"*"}',
            "docs.yml":
                "instances:\n  - url: acme.docs.buildwithfern.com\nnavigation:\n  - page: Home\n    path: index.md\n",
            "index.md": "# Hi\n"
        });
        const { cliContext } = createTestCliContext();

        await reportGuestConfig({ project: testProject.project, work: "docs", cliContext });
        expect(cliContext.setGuestConfigTelemetry).toHaveBeenCalledWith({
            file: "docs.yml",
            text: "instances:\n  - url: acme.docs.buildwithfern.com\nnavigation:\n  - page: Home\n    path: index.md",
            truncated: false
        });

        const sdk = createTestCliContext();
        await reportGuestConfig({ project: testProject.project, work: "sdk", cliContext: sdk.cliContext });
        expect(sdk.cliContext.setGuestConfigTelemetry).not.toHaveBeenCalled();
    });
});

describe("resolveGuestProject", () => {
    let testProject: TestProject;

    beforeEach(async () => {
        testProject = await createTestProject({
            "fern.config.json": '{"organization":"acme","version":"*"}',
            "openapi/openapi.yml": OPENAPI,
            "generators.yml": "api:\n  specs:\n    - openapi: openapi/openapi.yml\n"
        });
        auth.getToken.mockReset();
        auth.getOrCreateGuestSession.mockReset();
    });

    afterEach(async () => {
        await testProject.cleanup();
    });

    it("runs as a guest while FERN_TOKEN is set, saying the token is not used", async () => {
        auth.getToken.mockResolvedValue({ type: "organization", value: "fern_org_token" });
        auth.getOrCreateGuestSession.mockResolvedValue({ token: GUEST_TOKEN, reused: false });
        const { cliContext, logged } = createTestCliContext();

        const resolved = await resolveGuestProject({ project: testProject.project, cliContext, work: "sdk" });

        expect(resolved.token).toBe(GUEST_TOKEN);
        expect(logged("Running as a guest: FERN_TOKEN is not used for this run")).toBe(true);
        expect(auth.getOrCreateGuestSession).toHaveBeenCalledTimes(1);
    });

    it("runs as a guest while a login is saved, saying the login is not used", async () => {
        auth.getToken.mockResolvedValue({ type: "user", value: "user-jwt" });
        auth.getOrCreateGuestSession.mockResolvedValue({ token: GUEST_TOKEN, reused: false });
        const { cliContext, logged } = createTestCliContext();

        const resolved = await resolveGuestProject({ project: testProject.project, cliContext, work: "sdk" });

        expect(resolved.token).toBe(GUEST_TOKEN);
        expect(logged("Running as a guest: your saved login is not used for this run")).toBe(true);
        expect(auth.getOrCreateGuestSession).toHaveBeenCalledTimes(1);
    });

    it("swaps the organization for the guest org for this run, keeps the configured one for naming, and prints the claim link", async () => {
        auth.getToken.mockResolvedValue(undefined);
        auth.getOrCreateGuestSession.mockResolvedValue({ token: GUEST_TOKEN, reused: false });
        const { cliContext, logged } = createTestCliContext();

        const resolved = await resolveGuestProject({ project: testProject.project, cliContext, work: "sdk" });
        expect(cliContext.setGuestSessionTelemetry).toHaveBeenCalledWith({
            sessionId: resolved.token.sessionId,
            organizationId: resolved.token.organizationId,
            work: "sdk",
            reused: false
        });
        expect(cliContext.setGuestStage).toHaveBeenLastCalledWith("generate");

        expect(resolved.token).toBe(GUEST_TOKEN);
        expect(resolved.project.config.organization).toBe("guest-gs_123");
        // Generated code keeps the configured organization's names: no Guest<id>ApiClient.
        expect(resolved.project.config.sdkOrganization).toBe("acme");
        expect(resolved.project.config._absolutePath).toBe(testProject.project.config._absolutePath);
        expect(testProject.project.config.organization).toBe("acme");
        expect(auth.getOrCreateGuestSession).toHaveBeenCalledWith(
            expect.objectContaining({
                absolutePathToFernDirectory: expect.stringMatching(/\/fern$/),
                cliVersion: "0.0.0"
            })
        );
        expect(logged("Started guest session")).toBe(true);
        // The link says the run made an SDK, so the dashboard lands the claim on the organization's SDKs.
        expect(logged("https://dashboard.buildwithfern.com/claim/gs_123?from=sdk#secret")).toBe(true);
        expect(logged('the SDK keeps the names of organization "acme"')).toBe(true);
        // The next step is the claim, not a login or a registry token.
        expect(logged("published to GitHub, or given a Fern repository")).toBe(true);
        expect(logged("fern claim --org <organization>")).toBe(true);
    });

    it("says what claiming a docs run gives", async () => {
        auth.getToken.mockResolvedValue(undefined);
        auth.getOrCreateGuestSession.mockResolvedValue({ token: GUEST_TOKEN, reused: false });
        const { cliContext, logged } = createTestCliContext();

        await resolveGuestProject({ project: testProject.project, cliContext, work: "docs" });

        expect(logged("a GitHub repository can be connected to republish it")).toBe(true);
        expect(logged("published to GitHub, or given a Fern repository")).toBe(false);
    });

    it("says when it reuses the repo's existing session", async () => {
        auth.getToken.mockResolvedValue(undefined);
        auth.getOrCreateGuestSession.mockResolvedValue({ token: GUEST_TOKEN, reused: true });
        const { cliContext, logged } = createTestCliContext();

        await resolveGuestProject({ project: testProject.project, cliContext, work: "sdk" });

        expect(logged("Reusing guest session")).toBe(true);
    });

    it("mints a new session with --new-session and says so", async () => {
        auth.getToken.mockResolvedValue(undefined);
        auth.getOrCreateGuestSession.mockResolvedValue({ token: GUEST_TOKEN, reused: false });
        const { cliContext, logged } = createTestCliContext();

        await resolveGuestProject({ project: testProject.project, cliContext, work: "sdk", newSession: true });

        expect(auth.getOrCreateGuestSession).toHaveBeenCalledWith(expect.objectContaining({ forceNew: true }));
        expect(logged("Started a new (--new-session) guest session")).toBe(true);
    });

    it("warns when the session expires within the hour, without rotating it", async () => {
        auth.getToken.mockResolvedValue(undefined);
        const now = new Date("2026-10-27T12:00:00Z");
        const soon = { ...GUEST_TOKEN, expiresAt: new Date(now.getTime() + 25 * 60 * 1000) };
        auth.getOrCreateGuestSession.mockResolvedValue({ token: soon, reused: true });
        const { cliContext, logged } = createTestCliContext();

        const resolved = await resolveGuestProject({ project: testProject.project, cliContext, work: "sdk", now });

        expect(resolved.token).toBe(soon);
        expect(logged("expires in 25 minutes")).toBe(true);
        expect(auth.getOrCreateGuestSession).toHaveBeenCalledWith(expect.objectContaining({ forceNew: false }));
    });

    it("does not warn while plenty of time is left", async () => {
        auth.getToken.mockResolvedValue(undefined);
        auth.getOrCreateGuestSession.mockResolvedValue({ token: GUEST_TOKEN, reused: true });
        const { cliContext, logged } = createTestCliContext();

        await resolveGuestProject({ project: testProject.project, cliContext, work: "sdk" });

        expect(logged("expires in")).toBe(false);
    });
});

describe("describeClaimLink", () => {
    it("adds what the run made before the secret", () => {
        expect(describeClaimLink("https://dashboard.buildwithfern.com/claim/gs_123#secret", "sdk")).toBe(
            "https://dashboard.buildwithfern.com/claim/gs_123?from=sdk#secret"
        );
        expect(describeClaimLink("https://dashboard-dev.buildwithfern.com/claim/gs_123#secret", "docs")).toBe(
            "https://dashboard-dev.buildwithfern.com/claim/gs_123?from=docs#secret"
        );
    });

    it("keeps a link it cannot parse as it is", () => {
        expect(describeClaimLink("not a link", "sdk")).toBe("not a link");
    });
});
