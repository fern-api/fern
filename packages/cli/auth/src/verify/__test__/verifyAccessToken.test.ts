import { beforeEach, describe, expect, it, vi } from "vitest";

import { verifyAccessToken } from "../verifyAccessToken.js";

vi.mock("@fern-api/core", () => ({
    createVenusService: vi.fn()
}));

describe("verifyAccessToken", () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it("validates fern_scoped_ keys via apiKeys.getTokenMetadata", async () => {
        const { createVenusService } = await import("@fern-api/core");
        const getTokenMetadata = vi.fn().mockResolvedValue({
            ok: true,
            body: { status: { type: "active" } }
        });
        const getMyOrganizationFromScopedToken = vi.fn();
        vi.mocked(createVenusService).mockReturnValue({
            apiKeys: { getTokenMetadata },
            organization: { getMyOrganizationFromScopedToken }
        } as unknown as ReturnType<typeof createVenusService>);

        const ok = await verifyAccessToken({ type: "organization", value: "fern_scoped_abc123" });

        expect(ok).toBe(true);
        expect(getTokenMetadata).toHaveBeenCalledWith({ token: "fern_scoped_abc123" });
        expect(getMyOrganizationFromScopedToken).not.toHaveBeenCalled();
    });

    it("returns false for a revoked fern_scoped_ key", async () => {
        const { createVenusService } = await import("@fern-api/core");
        const getTokenMetadata = vi.fn().mockResolvedValue({
            ok: true,
            body: { status: { type: "revoked" } }
        });
        vi.mocked(createVenusService).mockReturnValue({
            apiKeys: { getTokenMetadata },
            organization: { getMyOrganizationFromScopedToken: vi.fn() }
        } as unknown as ReturnType<typeof createVenusService>);

        const ok = await verifyAccessToken({ type: "organization", value: "fern_scoped_revoked" });

        expect(ok).toBe(false);
    });

    it("validates plain fern_ keys via organization.getMyOrganizationFromScopedToken", async () => {
        const { createVenusService } = await import("@fern-api/core");
        const getMyOrganizationFromScopedToken = vi.fn().mockResolvedValue({ ok: true });
        const getTokenMetadata = vi.fn();
        vi.mocked(createVenusService).mockReturnValue({
            apiKeys: { getTokenMetadata },
            organization: { getMyOrganizationFromScopedToken }
        } as unknown as ReturnType<typeof createVenusService>);

        const ok = await verifyAccessToken({ type: "organization", value: "fern_abc123" });

        expect(ok).toBe(true);
        expect(getMyOrganizationFromScopedToken).toHaveBeenCalledTimes(1);
        expect(getTokenMetadata).not.toHaveBeenCalled();
    });
});
