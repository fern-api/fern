import { execFileSync } from "child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { PipelineLogger } from "../pipeline/PipelineLogger.js";
import { GithubStep } from "../pipeline/steps/GithubStep.js";

// Regression: when replay reports conflicts, GithubStep used to build a synthetic off-branch
// `[fern-generated]` commit and force-push it as a moving `fern-generation-base--<generator>` tag.
// SDK repos whose CI publishes on any tag push treated that as a release. Current generator-cli
// never reads the tag, so the step must not write it, nor create the synthetic commit.

const silentLogger: PipelineLogger = {
    debug: () => undefined,
    info: () => undefined,
    warn: () => undefined,
    error: () => undefined
};

function git(cwd: string, ...args: string[]): string {
    return execFileSync("git", args, {
        cwd,
        encoding: "utf-8",
        env: {
            ...process.env,
            GIT_AUTHOR_NAME: "test",
            GIT_AUTHOR_EMAIL: "test@example.com",
            GIT_COMMITTER_NAME: "test",
            GIT_COMMITTER_EMAIL: "test@example.com"
        }
    }).trim();
}

function commitFile(cwd: string, fileName: string, contents: string, message: string): string {
    writeFileSync(join(cwd, fileName), contents);
    git(cwd, "add", "-A");
    git(cwd, "commit", "-q", "-m", message);
    return git(cwd, "rev-parse", "HEAD");
}

describe("GithubStep pull-request mode after a replay with conflicts", () => {
    let repoDir: string;

    beforeEach(() => {
        repoDir = mkdtempSync(join(tmpdir(), "github-step-replay-conflicts-"));
        git(repoDir, "init", "-q", "-b", "main");
        // Repo-local identity so git commands run by the step itself (e.g. commit-tree) can succeed.
        git(repoDir, "config", "user.name", "test");
        git(repoDir, "config", "user.email", "test@example.com");
    });

    afterEach(() => {
        rmSync(repoDir, { recursive: true, force: true });
    });

    it("keeps the branch at the replay HEAD and writes no tag or extra objects", async () => {
        mkdirSync(join(repoDir, "src"));
        const previousGenerationSha = commitFile(repoDir, "src/a.txt", "v1\n", "[fern-generated] gen 1");
        const currentGenerationSha = commitFile(repoDir, "src/a.txt", "v2\n", "[fern-generated] gen 2");
        const replayHeadSha = commitFile(repoDir, "src/a.txt", "v2 + customization\n", "[fern-replay] apply patches");

        const objectsBefore = git(repoDir, "count-objects", "-v");

        const step = new GithubStep(repoDir, silentLogger, {
            enabled: true,
            uri: "owner/repo",
            token: "",
            mode: "pull-request",
            branch: "main",
            previewMode: true,
            generatorName: "fernapi/fern-python-sdk"
        });

        const result = await step.execute({
            previousStepResults: {
                replay: {
                    executed: true,
                    success: true,
                    flow: "normal-regeneration",
                    patchesWithConflicts: 2,
                    previousGenerationSha,
                    currentGenerationSha
                }
            }
        });

        expect(result.success).toBe(true);
        expect(git(repoDir, "branch", "--show-current")).toMatch(/^fern-bot\//);
        expect(git(repoDir, "rev-parse", "HEAD")).toBe(replayHeadSha);
        expect(git(repoDir, "tag", "--list")).toBe("");
        expect(git(repoDir, "count-objects", "-v")).toBe(objectsBefore);
    });
});
