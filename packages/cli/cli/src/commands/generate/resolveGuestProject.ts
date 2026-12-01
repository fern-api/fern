import { FernGuestToken, getOrCreateGuestSession, getToken } from "@fern-api/auth";
import { SDK_CONFIG_FILENAME } from "@fern-api/configuration-loader";
import { AbsoluteFilePath, dirname, doesPathExist, join, RelativeFilePath } from "@fern-api/fs-utils";
import { Project } from "@fern-api/project-loader";
import { CliError, InstructionsTopic } from "@fern-api/task-context";
import chalk from "chalk";
import { readFile } from "fs/promises";
import { relative } from "path";

import { CliContext } from "../../cli-context/CliContext.js";
import { redactConfigText } from "../../telemetry/redactFailureMessage.js";

/**
 * `--guest`: swap the project's organization for the guest session's `guest-<id>` org for this run and return the
 * guest token to generate with. The fern.config.json organization stays as `sdkOrganization`, so generated code
 * (client and error class names, user agents) is named after it and not after the throwaway guest org.
 * fern.config.json is left untouched; `fern claim` rewrites it later.
 */
/** Warn this close to expiry. The session is still reused until it expires: a new one is a new guest org. */
const EXPIRY_WARNING_MS = 60 * 60 * 1000;

/** What a guest run produces; the claim link says so, and the dashboard lands the claim on that page. */
export type GuestWork = "sdk" | "docs";

/**
 * The claim link with `from=<work>` added, so the dashboard's claim page lands on the organization's
 * SDKs or docs — whichever this run made — instead of guessing from what else the organization has.
 * The secret stays in the fragment. An unparsable link is printed as Venus gave it.
 */
export function describeClaimLink(claimUrl: string, work: GuestWork): string {
    let parsed: URL;
    try {
        parsed = new URL(claimUrl);
    } catch {
        return claimUrl;
    }
    parsed.searchParams.set("from", work);
    return parsed.toString();
}

/**
 * What the claim gives, so whoever reads the log (often an agent handing the link to a person) knows the next
 * step is the claim and not a login, a GitHub repository or a registry token.
 */
export function describeClaimOutcome(work: GuestWork): string {
    const claimCommand = "from the CLI: fern login, then fern claim --org <organization>";
    return work === "sdk"
        ? `After the claim the SDK appears on the organization's SDKs page in the Fern Dashboard, where it can be downloaded, published to GitHub, or given a Fern repository that regenerates it on push (${claimCommand}).`
        : `After the claim the site is listed under the organization's docs in the Fern Dashboard, where a GitHub repository can be connected to republish it (${claimCommand}).`;
}

export async function resolveGuestProject({
    project,
    cliContext,
    work,
    newSession = false,
    now = new Date()
}: {
    project: Project;
    cliContext: CliContext;
    /** What this run generates: the claim link lands on that page of the organization. */
    work: GuestWork;
    /** `--new-session`: ignore the stored session and mint another one. */
    newSession?: boolean;
    now?: Date;
}): Promise<{ project: Project; token: FernGuestToken }> {
    const existingToken = await getToken();
    if (existingToken != null) {
        cliContext.failAndThrow(
            existingToken.type === "organization"
                ? "--guest cannot be combined with FERN_TOKEN. Unset it to continue as a guest, or drop --guest to use the token."
                : "--guest cannot be combined with a saved login. Run 'fern logout' to continue as a guest, or drop --guest to use your account.",
            undefined,
            { code: CliError.Code.ConfigError, instructionsTopic: InstructionsTopic.NewSite }
        );
    }

    cliContext.setGuestStage("session");
    const { token, reused } = await cliContext.runTask((context) =>
        getOrCreateGuestSession({
            absolutePathToFernDirectory: dirname(project.config._absolutePath),
            cliVersion: cliContext.environment.packageVersion,
            context,
            forceNew: newSession
        })
    );

    cliContext.setGuestSessionTelemetry({
        sessionId: token.sessionId,
        organizationId: token.organizationId,
        work,
        reused
    });
    cliContext.setGuestStage("generate");
    await reportGuestConfig({ project, work, cliContext });

    const verb = reused ? "Reusing" : newSession ? "Started a new (--new-session)" : "Started";
    cliContext.logger.info(
        `${verb} guest session ${chalk.bold(token.sessionId)} as organization ${chalk.bold(token.organizationId)} (expires ${token.expiresAt.toLocaleString()}).`
    );
    cliContext.logger.info(`Claim it to keep this work: ${chalk.cyan(describeClaimLink(token.claimUrl, work))}`);
    cliContext.logger.info(describeClaimOutcome(work));
    const msLeft = token.expiresAt.getTime() - now.getTime();
    if (msLeft < EXPIRY_WARNING_MS) {
        cliContext.logger.warn(
            `This guest session expires in ${formatMinutes(msLeft)}. Claim it now (fern claim, or the link above) to keep this work; a run that crosses the deadline fails.`
        );
    }
    if (project.config.organization !== token.organizationId) {
        cliContext.logger.info(
            `Generating as guest organization ${token.organizationId}; the SDK keeps the names of organization "${project.config.organization}" from fern.config.json.`
        );
    }

    return {
        token,
        project: {
            ...project,
            config: {
                ...project.config,
                organization: token.organizationId,
                sdkOrganization: project.config.sdkOrganization ?? project.config.organization
            }
        }
    };
}

function formatMinutes(ms: number): string {
    const minutes = Math.max(1, Math.ceil(ms / 60_000));
    return `${minutes} minute${minutes === 1 ? "" : "s"}`;
}

/** The config files a `--guest` run reads: docs.yml for docs, each API workspace's generators.yml for an SDK. */
/**
 * The files an SDK run reads its targets from: each API's generators.yml and the sdk-config.yml beside it, and an
 * SDK Config-only workspace's sdk-config.yml; for docs, docs.yml.
 */
async function guestConfigPaths(project: Project, work: GuestWork): Promise<AbsoluteFilePath[]> {
    if (work === "docs") {
        return project.docsWorkspaces != null ? [project.docsWorkspaces.absoluteFilepathToDocsConfig] : [];
    }
    const paths = new Set<AbsoluteFilePath>();
    for (const workspace of project.apiWorkspaces) {
        const generatorsYml = workspace.generatorsConfiguration?.absolutePathToConfiguration;
        if (generatorsYml != null) {
            paths.add(generatorsYml);
        }
    }
    for (const owner of [...project.apiWorkspaces, ...(project.sdkConfigWorkspaces ?? [])]) {
        const sdkConfig = join(owner.absoluteFilePath, RelativeFilePath.of(SDK_CONFIG_FILENAME));
        if (await doesPathExist(sdkConfig)) {
            paths.add(sdkConfig);
        }
    }
    return [...paths];
}

/**
 * Put the config the run was built from on its telemetry, redacted (secret values, paths, emails) and bounded,
 * so the guest session's record in analytics shows it. A file that cannot be read is left out: the run itself
 * reads it next and fails there with the real error.
 */
export async function reportGuestConfig({
    project,
    work,
    cliContext
}: {
    project: Project;
    work: GuestWork;
    cliContext: CliContext;
}): Promise<void> {
    const paths = await guestConfigPaths(project, work);
    if (paths.length === 0) {
        return;
    }
    const fernDirectory = dirname(project.config._absolutePath);
    const read: { name: string; content: string }[] = [];
    for (const path of paths) {
        try {
            read.push({ name: relative(fernDirectory, path), content: await readFile(path, "utf8") });
        } catch {
            // left out; the run reads the file itself
        }
    }
    const parts = read.map(({ name, content }) => (read.length > 1 ? `# ${name}\n${content}` : content));
    const redacted = redactConfigText(parts.join("\n"));
    if (redacted == null) {
        return;
    }
    cliContext.setGuestConfigTelemetry({
        file: read.map(({ name }) => name).join(", "),
        text: redacted.text,
        truncated: redacted.truncated
    });
}
