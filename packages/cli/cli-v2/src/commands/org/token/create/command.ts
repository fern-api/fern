import { createVenusService } from "@fern-api/core";
import { CliError } from "@fern-api/task-context";
import chalk from "chalk";
import inquirer from "inquirer";
import type { Argv } from "yargs";
import type { Context } from "../../../../context/Context.js";
import type { GlobalArgs } from "../../../../context/GlobalArgs.js";
import { Icons } from "../../../../ui/format.js";
import { withSpinner } from "../../../../ui/withSpinner.js";
import { command } from "../../../_internal/command.js";

export declare namespace CreateTokenCommand {
    export interface Args extends GlobalArgs {
        org: string;
        description?: string;
        role?: "admin" | "viewer";
        json: boolean;
    }
}

export class CreateTokenCommand {
    public async handle(context: Context, args: CreateTokenCommand.Args): Promise<void> {
        const token = await context.getTokenOrPrompt();

        if (token.type === "organization") {
            context.stderr.error(
                `${Icons.error} Organization tokens cannot manage API tokens. Unset the FERN_TOKEN environment variable and run 'fern auth login' to manage tokens.`
            );
            throw new CliError({ code: CliError.Code.AuthError });
        }

        const venus = createVenusService({ token: token.value, headers: context.headers });

        let description = args.description;
        if (description == null && context.isTTY) {
            const { desc } = await inquirer.prompt<{ desc: string }>([
                {
                    type: "input",
                    name: "desc",
                    message: `Description ${chalk.dim("(optional, press Enter to skip)")}:`
                }
            ]);
            if (desc.trim().length > 0) {
                description = desc.trim();
            }
        }

        const response = await withSpinner({
            message: `Creating token for organization "${args.org}"`,
            operation: () =>
                venus.apiKeys.create({
                    organizationId: args.org,
                    description,
                    ...(args.role != null ? { role: args.role } : {})
                })
        });

        if (response.ok) {
            if (args.json) {
                context.stdout.info(
                    JSON.stringify(
                        {
                            tokenId: response.body.tokenId,
                            token: response.body.token,
                            ...(args.role != null ? { role: args.role } : {})
                        },
                        null,
                        2
                    )
                );
            } else {
                context.stderr.info(`${Icons.success} Token created successfully`);
                context.stderr.info("");
                context.stderr.info(`  Token ID: ${response.body.tokenId}`);
                if (args.role != null) {
                    context.stderr.info(`  Role: ${args.role}`);
                }
                context.stderr.info("  Save this token now. You won't be able to see it again.");
                context.stderr.info("");
                context.stdout.info(response.body.token);
            }
            return;
        }

        const status = response.rawResponse.status;
        if (status === 401 || status === 403) {
            context.stderr.error(`${Icons.error} You do not have access to organization "${args.org}".`);
            throw new CliError({ code: CliError.Code.AuthError });
        }
        if (status === 404) {
            context.stderr.error(`${Icons.error} Organization "${args.org}" was not found.`);
            throw CliError.notFound();
        }
        context.stderr.error(
            `${Icons.error} Failed to create token.\n` + `\n  Please contact support@buildwithfern.com for assistance.`
        );
        throw CliError.internalError();
    }
}

export function addCreateTokenCommand(cli: Argv<GlobalArgs>): void {
    const cmd = new CreateTokenCommand();
    command(
        cli,
        "create <org>",
        "Create an organization API token",
        (context, args) => cmd.handle(context, args as CreateTokenCommand.Args),
        (yargs) =>
            yargs
                .usage("\nUsage:\n  $0 org token create <org>")
                .positional("org", {
                    type: "string",
                    demandOption: true,
                    description: "Organization name (e.g. acme)"
                })
                .option("description", {
                    type: "string",
                    description: "Description for the token"
                })
                .option("role", {
                    type: "string",
                    choices: ["admin", "viewer"] as const,
                    description: "Role for the token (admin or viewer; defaults to admin)"
                })
                .option("json", {
                    type: "boolean",
                    default: false,
                    description: "Output as JSON"
                })
                .example("$0 org token create acme", "# Create a token for the 'acme' organization")
                .example('$0 org token create acme --description "CI token"', "# Create a token with a description")
                .example("$0 org token create acme --role viewer", "# Create a read-only viewer token")
    );
}
