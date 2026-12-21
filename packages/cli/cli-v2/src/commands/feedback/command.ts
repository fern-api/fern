import chalk from "chalk";
import open from "open";
import type { Argv } from "yargs";

import type { Context } from "../../context/Context.js";
import type { GlobalArgs } from "../../context/GlobalArgs.js";
import { command } from "../_internal/command.js";

/** Fern's contact page, where users can send feedback to the team. */
export const FEEDBACK_URL = "https://buildwithfern.com/contact";

export type UrlOpener = (url: string) => Promise<void>;

const defaultOpener: UrlOpener = async (url) => {
    await open(url);
};

export declare namespace FeedbackCommand {
    export interface Args extends GlobalArgs {
        open: boolean;
    }
}

export class FeedbackCommand {
    constructor(private readonly openUrl: UrlOpener = defaultOpener) {}

    public async handle(context: Context, args: FeedbackCommand.Args): Promise<void> {
        // The URL is the command's output; write it to stdout so it is pipeable (e.g. with --no-open).
        context.stdout.info(FEEDBACK_URL);
        if (!args.open) {
            return;
        }
        context.stderr.info(`Share feedback with the Fern team at ${chalk.cyan(FEEDBACK_URL)}`);
        try {
            await this.openUrl(FEEDBACK_URL);
        } catch {
            // Headless/CI or no browser: the URL is already printed, so just note it and move on.
            context.stderr.info(chalk.dim("  Could not open your browser automatically; visit the link above."));
        }
    }
}

export function addFeedbackCommand(cli: Argv<GlobalArgs>): void {
    const cmd = new FeedbackCommand();
    command<FeedbackCommand.Args>(
        cli,
        "feedback",
        "Share feedback with the Fern team",
        (context, args) => cmd.handle(context, args),
        (yargs) =>
            yargs.option("open", {
                type: "boolean",
                default: true,
                description: "Open the feedback page in your browser"
            })
    );
}
