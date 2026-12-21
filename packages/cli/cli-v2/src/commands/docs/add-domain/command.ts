import { CliError } from "@fern-api/task-context";
import chalk from "chalk";
import { readFile, writeFile } from "fs/promises";
import type { Argv } from "yargs";

import type { Context } from "../../../context/Context.js";
import type { GlobalArgs } from "../../../context/GlobalArgs.js";
import { Icons } from "../../../ui/format.js";
import { command } from "../../_internal/command.js";
import { addDomainToDocsYml } from "./addDomainToDocsYml.js";

export declare namespace AddDomainCommand {
    export interface Args extends GlobalArgs {
        domain: string;
        instance?: string;
    }
}

export class AddDomainCommand {
    public async handle(context: Context, args: AddDomainCommand.Args): Promise<void> {
        const workspace = await context.loadWorkspaceOrThrow();
        const docsPath = workspace.docs?.absoluteFilePath;
        if (docsPath == null) {
            throw new CliError({
                message: "No docs configuration found. Run this in a project that has a docs.yml.",
                code: CliError.Code.ConfigError
            });
        }

        const contents = await readFile(docsPath, "utf-8");
        const result = addDomainToDocsYml(contents, { domain: args.domain, instanceUrl: args.instance });
        switch (result.type) {
            case "invalid-domain":
                throw CliError.badRequest(
                    `"${result.domain}" is not a valid domain. Pass a bare hostname, e.g. docs.example.com.`
                );
            case "no-instances":
                throw new CliError({
                    message: "docs.yml has no instances to attach a custom domain to.",
                    code: CliError.Code.ConfigError
                });
            case "ambiguous":
                throw CliError.badRequest(
                    `docs.yml has multiple instances; choose one with --instance <url>:\n${result.instanceUrls
                        .map((url) => `  - ${url}`)
                        .join("\n")}`
                );
            case "instance-not-found":
                throw CliError.badRequest(`No instance with url "${result.instanceUrl}" in docs.yml.`);
            case "already-present":
                context.stderr.info(`${args.domain} is already configured on ${result.instanceUrl}. No changes made.`);
                return;
            case "added":
                await writeFile(docsPath, result.text);
                context.stderr.info(
                    `${Icons.success} Added custom domain ${chalk.cyan(args.domain)} to ${result.instanceUrl}.`
                );
                context.stderr.info(chalk.dim("  Point the domain's DNS at Fern and publish to go live."));
                return;
        }
    }
}

export function addAddDomainCommand(cli: Argv<GlobalArgs>): void {
    const cmd = new AddDomainCommand();
    command<AddDomainCommand.Args>(
        cli,
        "add-domain <domain>",
        "Add a custom domain to an instance in docs.yml",
        (context, args) => cmd.handle(context, args),
        (yargs) =>
            yargs
                .positional("domain", {
                    type: "string",
                    demandOption: true,
                    describe: "The custom domain (bare hostname, e.g. docs.example.com)"
                })
                .option("instance", {
                    type: "string",
                    describe: "Instance URL to attach the domain to (required if docs.yml has multiple instances)"
                })
    );
}
