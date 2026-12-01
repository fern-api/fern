import type { generatorsYml } from "@fern-api/configuration-loader";
import { assertNever } from "@fern-api/core-utils";
import type { Project } from "@fern-api/project-loader";
import { type FernSdkConfigV1Payload, getFlagIndependentSdkGenApiRouting } from "@fern-api/remote-workspace-runner";
import type { AbstractAPIWorkspace } from "@fern-api/workspace-loader";

import type { GenerationFailureTelemetry } from "../../cli-context/CliContext.js";

import { expandGroupFilter } from "./expandGroupFilter.js";
import { filterGenerators } from "./filterGenerators.js";
import { buildAutomationTargeting, selectGeneratorsForAutomation } from "./selectGeneratorsForAutomation.js";

/** The subset of a planned generation needed to describe it in telemetry. */
export interface GenerationTelemetryInput {
    kind: "legacy" | "sdk-config";
    workspace: Pick<AbstractAPIWorkspace<unknown>, "workspaceName" | "generatorsConfiguration">;
    resolvedGroupNames: string[];
    generatorName?: string;
    generatorIndex?: number;
    /** SDK Config generations carry the targets whose requested outputs describe real delivery. */
    sdkConfigV1?: Pick<FernSdkConfigV1Payload, "targets">;
}

/** One generator that `fern generate` is about to run. */
export interface RequestedGeneratorTelemetry {
    workspace: string | undefined;
    kind: GenerationTelemetryInput["kind"];
    group: string;
    name: string;
    version: string;
    outputMode: string;
    /**
     * Whether this generator routes through sdk-gen-api: always for SDK Config and post-cutover versions,
     * otherwise the `use-sdk-gen-api` flag value for this generator in this org. Undefined for local
     * (Docker) generation, which never routes through sdk-gen-api, so no flag request is made.
     */
    sdkGenApiEnabled: boolean | undefined;
}

export interface GeneratePosthogProperties {
    /** Retained unchanged for existing dashboards; prefer `requestedGenerators` for new analysis. */
    workspaces: ReturnType<typeof buildPosthogWorkspaces>;
    /** Every generator selected to run, after group, alias, `--generator`, and SDK Config resolution. */
    requestedGenerators: RequestedGeneratorTelemetry[];
    /**
     * True when at least one requested generator routes through sdk-gen-api; see each
     * `requestedGenerators` entry for the per-generator value. Undefined for local (Docker) generation.
     */
    sdkGenApiEnabled: boolean | undefined;
}

export function buildGeneratePosthogProperties({
    project,
    generations,
    isAutomation,
    groupNames,
    generatorName,
    sdkGenApiEnabledByGenerator
}: {
    project: Project;
    generations: GenerationTelemetryInput[];
    /** `fern automations generate` drops opted-out generators; report only those that will run. */
    isAutomation: boolean;
    groupNames: string[] | undefined;
    generatorName: string | undefined;
    /** `use-sdk-gen-api` values by generator name; undefined when no flag was evaluated (local generation). */
    sdkGenApiEnabledByGenerator: ReadonlyMap<string, boolean> | undefined;
}): GeneratePosthogProperties {
    const requestedGenerators = listRequestedGenerators({ generations, isAutomation }).map((generator) => ({
        ...generator,
        sdkGenApiEnabled:
            sdkGenApiEnabledByGenerator == null
                ? undefined
                : (getFlagIndependentSdkGenApiRouting({
                      generatorName: generator.name,
                      version: generator.version,
                      usesSdkConfig: generator.kind === "sdk-config"
                  }) ?? sdkGenApiEnabledByGenerator.get(generator.name) === true)
    }));
    return {
        workspaces: buildPosthogWorkspaces({ project, groupNames, generatorName }),
        requestedGenerators,
        sdkGenApiEnabled:
            sdkGenApiEnabledByGenerator == null
                ? undefined
                : requestedGenerators.some(({ sdkGenApiEnabled }) => sdkGenApiEnabled === true)
    };
}

/**
 * Names the generators, route and output mode of a run so that its failure report says what was being
 * generated. Returns undefined when nothing was requested (the failure is then about selection itself).
 */
export function describeGenerationForFailure({
    requestedGenerators,
    useLocalDocker
}: {
    requestedGenerators: RequestedGeneratorTelemetry[];
    useLocalDocker: boolean;
}): GenerationFailureTelemetry | undefined {
    if (requestedGenerators.length === 0) {
        return undefined;
    }
    const routes = new Set(
        requestedGenerators.map((generator) =>
            useLocalDocker
                ? "local"
                : generator.sdkGenApiEnabled == null
                  ? "unknown"
                  : generator.sdkGenApiEnabled
                    ? "sdk-gen-api"
                    : "fiddle"
        )
    );
    const [onlyRoute] = routes;
    return {
        generators: requestedGenerators.map(({ name, version }) => `${name}@${version}`).join(", "),
        generatorRoute: routes.size === 1 && onlyRoute != null ? onlyRoute : "mixed",
        outputMode: [...new Set(requestedGenerators.map(({ outputMode }) => outputMode))].join(", ")
    };
}

/** Every generator a planned `fern generate` run will execute, in workspace, group, and declaration order. */
export function listRequestedGenerators({
    generations,
    isAutomation
}: {
    generations: GenerationTelemetryInput[];
    isAutomation: boolean;
}): Array<Omit<RequestedGeneratorTelemetry, "sdkGenApiEnabled">> {
    return generations.flatMap((generation) => listRequestedGeneratorsForGeneration(generation, isAutomation));
}

function listRequestedGeneratorsForGeneration(
    generation: GenerationTelemetryInput,
    isAutomation: boolean
): Array<Omit<RequestedGeneratorTelemetry, "sdkGenApiEnabled">> {
    const groups =
        generation.workspace.generatorsConfiguration?.groups.filter((group) =>
            generation.resolvedGroupNames.includes(group.groupName)
        ) ?? [];
    return groups.flatMap((group) => {
        const filtered = filterGenerators({
            generators: group.generators,
            generatorName: generation.generatorName,
            generatorIndex: generation.generatorIndex,
            groupName: group.groupName
        });
        if (!filtered.ok) {
            return [];
        }
        const generators = isAutomation
            ? getAutomationGenerators(generation, filtered.generators)
            : filtered.generators;
        return generators.map((generator) => ({
            workspace: generation.workspace.workspaceName,
            kind: generation.kind,
            group: group.groupName,
            name: generator.name,
            version: generator.version,
            outputMode: getOutputMode(generation, generator)
        }));
    });
}

function getAutomationGenerators(
    generation: GenerationTelemetryInput,
    generators: generatorsYml.GeneratorInvocation[]
): generatorsYml.GeneratorInvocation[] {
    const selection = selectGeneratorsForAutomation({
        generators,
        rootAutorelease: generation.workspace.generatorsConfiguration?.rawConfiguration.autorelease,
        targeting: buildAutomationTargeting({
            generatorIndex: generation.generatorIndex,
            generatorName: generation.generatorName
        })
    });
    switch (selection.type) {
        case "run":
            return selection.generators;
        case "reject-opted-out":
        case "empty-after-skip":
            return [];
        default:
            assertNever(selection);
    }
}

/**
 * SDK Config workspaces use placeholder `downloadFiles` invocations, so their real delivery comes
 * from the matching target's requested output (`download`, `github`, or `publish`).
 */
function getOutputMode(generation: GenerationTelemetryInput, generator: generatorsYml.GeneratorInvocation): string {
    if (generation.kind === "legacy" || generator.sdkConfigTargetIndex == null) {
        return generator.outputMode.type;
    }
    return generation.sdkConfigV1?.targets[generator.sdkConfigTargetIndex]?.requestedOutput?.type ?? "download";
}

/** Builds the legacy `workspaces` array for the posthog event, honoring `--group` / `--generator` filters. */
function buildPosthogWorkspaces({
    project,
    groupNames,
    generatorName
}: {
    project: Project;
    groupNames: string[] | undefined;
    generatorName: string | undefined;
}): Array<{
    name: string | undefined;
    group: string | string[] | undefined;
    generators:
        | Array<
              Array<{
                  name: string;
                  version: string;
                  outputMode: string;
                  config: generatorsYml.GeneratorInvocation["config"];
              }>
          >
        | undefined;
}> {
    return project.apiWorkspaces.map((workspace) => {
        const resolvedGroupNames = expandGroupFilter(groupNames, workspace.generatorsConfiguration);
        return {
            name: workspace.workspaceName,
            group: groupNames != null && groupNames.length === 1 ? groupNames[0] : groupNames,
            generators: workspace.generatorsConfiguration?.groups
                .filter((group) => resolvedGroupNames == null || resolvedGroupNames.includes(group.groupName))
                .map((group) =>
                    group.generators
                        .filter((generator) => generatorName == null || generator.name === generatorName)
                        .map((generator) => ({
                            name: generator.name,
                            version: generator.version,
                            outputMode: generator.outputMode.type,
                            config: generator.config
                        }))
                )
        };
    });
}
