import { describe, expect, it, vi } from "vitest";
import { finishLedgerWithReattach, isDroppedConnectionError } from "../finishLedgerWithReattach.js";

function createMockLogger() {
    return {
        disable: vi.fn(),
        enable: vi.fn(),
        debug: vi.fn(),
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
        log: vi.fn(),
        trace: vi.fn()
    };
}

const noDelay = async (_ms: number) => {
    // no-op: skip the reattach delay in tests
};

/** A finish that never answers on its own, like FDR waiting on a long static build. */
function hangUntilAborted(signal: AbortSignal): Promise<never> {
    return new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(new DOMException("This operation was aborted", "AbortError")));
    });
}

function fetchFailed(code = "UND_ERR_SOCKET"): TypeError {
    return new TypeError("fetch failed", { cause: Object.assign(new Error("other side closed"), { code }) });
}

describe("finishLedgerWithReattach", () => {
    it("returns the first answer without retrying", async () => {
        const finish = vi.fn(async () => "done");
        const result = await finishLedgerWithReattach({ finish, logger: createMockLogger(), delayFn: noDelay });
        expect(result).toBe("done");
        expect(finish).toHaveBeenCalledTimes(1);
    });

    it("cuts a finish that outlasts the attempt timeout and calls finish again", async () => {
        const finish = vi
            .fn<(signal: AbortSignal) => Promise<string>>()
            .mockImplementationOnce(hangUntilAborted)
            .mockImplementationOnce(hangUntilAborted)
            .mockResolvedValueOnce("built");
        const result = await finishLedgerWithReattach({
            finish,
            logger: createMockLogger(),
            attemptTimeoutMs: 5,
            delayFn: noDelay
        });
        expect(result).toBe("built");
        expect(finish).toHaveBeenCalledTimes(3);
    });

    it("rides out a connection a proxy closes, as undici's fetch failed", async () => {
        const finish = vi
            .fn<(signal: AbortSignal) => Promise<string>>()
            .mockRejectedValueOnce(fetchFailed())
            .mockResolvedValueOnce("built");
        const result = await finishLedgerWithReattach({ finish, logger: createMockLogger(), delayFn: noDelay });
        expect(result).toBe("built");
        expect(finish).toHaveBeenCalledTimes(2);
    });

    it("gives up after repeated dropped connections", async () => {
        const error = fetchFailed("ECONNRESET");
        const finish = vi.fn(async () => {
            throw error;
        });
        await expect(finishLedgerWithReattach({ finish, logger: createMockLogger(), delayFn: noDelay })).rejects.toBe(
            error
        );
        expect(finish).toHaveBeenCalledTimes(4);
    });

    it("does not retry an error FDR answered with", async () => {
        const error = Object.assign(new Error("STATIC_BUILD_FAILED"), { status: 422 });
        const finish = vi.fn(async () => {
            throw error;
        });
        await expect(finishLedgerWithReattach({ finish, logger: createMockLogger(), delayFn: noDelay })).rejects.toBe(
            error
        );
        expect(finish).toHaveBeenCalledTimes(1);
    });

    it("stops reattaching once the overall wait has passed", async () => {
        let clock = 0;
        const finish = vi.fn((signal: AbortSignal) => {
            clock += 60_000;
            return hangUntilAborted(signal);
        });
        await expect(
            finishLedgerWithReattach({
                finish,
                logger: createMockLogger(),
                attemptTimeoutMs: 5,
                maxWaitMs: 150_000,
                delayFn: noDelay,
                now: () => clock
            })
        ).rejects.toThrow("FDR did not finish the publish within 3 minutes");
        expect(finish).toHaveBeenCalledTimes(3);
    });
});

describe("isDroppedConnectionError", () => {
    it("matches undici's fetch failed and socket codes", () => {
        expect(isDroppedConnectionError(fetchFailed())).toBe(true);
        expect(isDroppedConnectionError(new TypeError("fetch failed"))).toBe(true);
        expect(isDroppedConnectionError(Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }))).toBe(true);
    });

    it("does not match HTTP or validation errors", () => {
        expect(isDroppedConnectionError(new Error("Bad Request"))).toBe(false);
        expect(isDroppedConnectionError(new TypeError("Cannot read properties of undefined"))).toBe(false);
        expect(isDroppedConnectionError("fetch failed")).toBe(false);
    });
});
