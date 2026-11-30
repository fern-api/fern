import { delay } from "@fern-api/core-utils";
import { Logger } from "@fern-api/logger";

/**
 * How long one `finish` request may wait before the CLI drops it and calls `finish` again.
 * AWS Global Accelerator in front of FDR closes a connection that has been silent for 340s,
 * and a production `finish` stays silent until the static build ends.
 */
export const FINISH_ATTEMPT_TIMEOUT_MS = 280_000;

/** Longer than FDR's 120-minute static build timeout, so a build that runs to its timeout still reports. */
export const FINISH_MAX_WAIT_MS = 130 * 60_000;

/** Connections dropped in a row (before the attempt timeout) that the CLI rides out. */
const DROPPED_CONNECTION_MAX_RETRIES = 3;

const REATTACH_DELAY_MS = 2_000;

const DROPPED_CONNECTION_CODES = new Set([
    "ECONNRESET",
    "EPIPE",
    "ETIMEDOUT",
    "UND_ERR_SOCKET",
    "UND_ERR_CLOSED",
    "UND_ERR_HEADERS_TIMEOUT",
    "UND_ERR_BODY_TIMEOUT"
]);

/** Whether `error` is a connection that closed without an HTTP response, which is how undici reports `fetch failed`. */
export function isDroppedConnectionError(error: unknown): boolean {
    if (!(error instanceof Error)) {
        return false;
    }
    if (error.name === "TypeError" && (error.message === "fetch failed" || error.message === "terminated")) {
        return true;
    }
    const code = "code" in error ? error.code : undefined;
    if (typeof code === "string" && DROPPED_CONNECTION_CODES.has(code)) {
        return true;
    }
    return error.cause != null && isDroppedConnectionError(error.cause);
}

export interface FinishLedgerWithReattachOptions<T> {
    finish: (signal: AbortSignal) => Promise<T>;
    logger: Logger;
    attemptTimeoutMs?: number;
    maxWaitMs?: number;
    delayFn?: (ms: number) => Promise<unknown>;
    now?: () => number;
}

/**
 * Calls the ledger `finish` endpoint until it returns, without holding any one request open
 * long enough for a proxy to close it.
 *
 * A repeated `finish` of the same publish is safe: FDR names the static build Job after the
 * deployment, so the next call attaches to the build the previous call started and waits for
 * it, rather than starting another. Each attempt is cut at `attemptTimeoutMs` and retried, as
 * is a connection that drops on its own, until `maxWaitMs` has passed.
 */
export async function finishLedgerWithReattach<T>({
    finish,
    logger,
    attemptTimeoutMs = FINISH_ATTEMPT_TIMEOUT_MS,
    maxWaitMs = FINISH_MAX_WAIT_MS,
    delayFn = delay,
    now = Date.now
}: FinishLedgerWithReattachOptions<T>): Promise<T> {
    const startedAt = now();
    let droppedInARow = 0;
    for (let attempt = 1; ; attempt++) {
        const controller = new AbortController();
        const remainingMs = Math.max(0, maxWaitMs - (now() - startedAt));
        const timer = setTimeout(() => controller.abort(), Math.min(attemptTimeoutMs, remainingMs));
        try {
            return await finish(controller.signal);
        } catch (error) {
            const cutByCli = controller.signal.aborted;
            if (!cutByCli && !isDroppedConnectionError(error)) {
                throw error;
            }
            droppedInARow = cutByCli ? 0 : droppedInARow + 1;
            if (droppedInARow > DROPPED_CONNECTION_MAX_RETRIES) {
                throw error;
            }
            const elapsedMs = now() - startedAt;
            if (elapsedMs >= maxWaitMs) {
                throw new Error(
                    `FDR did not finish the publish within ${Math.round(maxWaitMs / 60_000)} minutes. The static build may still be running.`,
                    { cause: error }
                );
            }
            logger.debug(
                cutByCli
                    ? `[ledger] Finish still waiting on the static build after ${Math.round(elapsedMs / 1000)}s, reconnecting (attempt ${attempt + 1})`
                    : `[ledger] Finish connection dropped after ${Math.round(elapsedMs / 1000)}s, reconnecting (attempt ${attempt + 1})`
            );
            await delayFn(REATTACH_DELAY_MS);
        } finally {
            clearTimeout(timer);
        }
    }
}
