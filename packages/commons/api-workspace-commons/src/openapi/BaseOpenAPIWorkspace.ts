import { generatorsYml } from "@fern-api/configuration";
import { OpenApiIntermediateRepresentation } from "@fern-api/openapi-ir";
import { AbsoluteFilePath, RelativeFilePath } from "@fern-api/path-utils";
import { TaskContext } from "@fern-api/task-context";
import { AbstractAPIWorkspace, AbstractAPIWorkspaceSync, FernDefinition, FernWorkspace } from "../index.js";
import { FernDefinitionConverter } from "./FernDefinitionConverter.js";
import { OpenAPISettings } from "./OpenAPISettings.js";

export declare namespace BaseOpenAPIWorkspace {
    export interface Args extends AbstractAPIWorkspace.Args {
        inlinePathParameters: boolean | undefined;
        objectQueryParameters: boolean | undefined;
        onlyIncludeReferencedSchemas: boolean | undefined;
        respectReadonlySchemas: boolean | undefined;
        useReadVariantForResponses: boolean | undefined;
        respectNullableSchemas: boolean | undefined;
        wrapReferencesToNullableInOptional: boolean | undefined;
        coerceOptionalSchemasToNullable: boolean | undefined;
        coerceEnumsToLiterals: boolean | undefined;
        exampleGeneration: generatorsYml.OpenApiExampleGenerationSchema | undefined;
        useBytesForBinaryResponse: boolean | undefined;
        explodeMultipartArraysWithBrackets?: boolean | undefined;
        respectForwardCompatibleEnums: boolean | undefined;
        respectOptionalRequestBody: boolean | undefined;
        inlineAllOfSchemas: boolean | undefined;
        resolveAliases: generatorsYml.ResolveAliases | undefined;
        groupEnvironmentsByHost: boolean | undefined;
        multiServerStrategy: generatorsYml.MultiServerStrategy | undefined;
        inferDefaultEnvironment: boolean | undefined;
        removeDiscriminantsFromSchemas: generatorsYml.RemoveDiscriminantsFromSchemas | undefined;
        defaultIntegerFormat: generatorsYml.DefaultIntegerFormat | undefined;
        pathParameterOrder: generatorsYml.PathParameterOrder | undefined;
        coerceConstsTo: "literals" | "enums" | "enums-coerceable-to-literals" | undefined;
        respectOperationIdWordBoundaries: boolean | undefined;
    }

    export type Settings = Partial<OpenAPISettings>;
}

export abstract class BaseOpenAPIWorkspace extends AbstractAPIWorkspace<BaseOpenAPIWorkspace.Settings> {
    public readonly inlinePathParameters: boolean | undefined;
    public readonly objectQueryParameters: boolean | undefined;
    public readonly onlyIncludeReferencedSchemas: boolean | undefined;
    public readonly respectReadonlySchemas: boolean | undefined;
    public readonly useReadVariantForResponses: boolean | undefined;
    public readonly respectNullableSchemas: boolean | undefined;
    public readonly wrapReferencesToNullableInOptional: boolean | undefined;
    public readonly coerceOptionalSchemasToNullable: boolean | undefined;
    public readonly coerceEnumsToLiterals: boolean | undefined;
    public readonly exampleGeneration: generatorsYml.OpenApiExampleGenerationSchema | undefined;
    public readonly useBytesForBinaryResponse: boolean | undefined;
    public readonly explodeMultipartArraysWithBrackets: boolean | undefined;
    public readonly respectForwardCompatibleEnums: boolean | undefined;
    public readonly respectOptionalRequestBody: boolean | undefined;
    public readonly inlineAllOfSchemas: boolean | undefined;
    public readonly resolveAliases: generatorsYml.ResolveAliases | undefined;
    public readonly groupEnvironmentsByHost: boolean | undefined;
    public readonly multiServerStrategy: generatorsYml.MultiServerStrategy | undefined;
    public readonly inferDefaultEnvironment: boolean | undefined;
    public readonly removeDiscriminantsFromSchemas: generatorsYml.RemoveDiscriminantsFromSchemas | undefined;
    public readonly defaultIntegerFormat: generatorsYml.DefaultIntegerFormat | undefined;
    public readonly pathParameterOrder: generatorsYml.PathParameterOrder | undefined;
    public readonly coerceConstsTo: "literals" | "enums" | "enums-coerceable-to-literals" | undefined;
    public readonly respectOperationIdWordBoundaries: boolean | undefined;
    private readonly converter: FernDefinitionConverter;

    constructor(args: BaseOpenAPIWorkspace.Args) {
        super(args);
        this.inlinePathParameters = args.inlinePathParameters;
        this.objectQueryParameters = args.objectQueryParameters;
        this.onlyIncludeReferencedSchemas = args.onlyIncludeReferencedSchemas;
        this.respectReadonlySchemas = args.respectReadonlySchemas;
        this.useReadVariantForResponses = args.useReadVariantForResponses;
        this.respectNullableSchemas = args.respectNullableSchemas;
        this.wrapReferencesToNullableInOptional = args.wrapReferencesToNullableInOptional;
        this.coerceOptionalSchemasToNullable = args.coerceOptionalSchemasToNullable;
        this.coerceEnumsToLiterals = args.coerceEnumsToLiterals;
        this.exampleGeneration = args.exampleGeneration;
        this.useBytesForBinaryResponse = args.useBytesForBinaryResponse;
        this.explodeMultipartArraysWithBrackets = args.explodeMultipartArraysWithBrackets;
        this.respectForwardCompatibleEnums = args.respectForwardCompatibleEnums;
        this.respectOptionalRequestBody = args.respectOptionalRequestBody;
        this.inlineAllOfSchemas = args.inlineAllOfSchemas;
        this.resolveAliases = args.resolveAliases;
        this.groupEnvironmentsByHost = args.groupEnvironmentsByHost;
        this.multiServerStrategy = args.multiServerStrategy;
        this.inferDefaultEnvironment = args.inferDefaultEnvironment;
        this.removeDiscriminantsFromSchemas = args.removeDiscriminantsFromSchemas;
        this.defaultIntegerFormat = args.defaultIntegerFormat;
        this.pathParameterOrder = args.pathParameterOrder;
        this.coerceConstsTo = args.coerceConstsTo;
        this.respectOperationIdWordBoundaries = args.respectOperationIdWordBoundaries;
        this.converter = new FernDefinitionConverter(args);
    }

    public async getDefinition(
        {
            context,
            absoluteFilePath,
            relativePathToDependency
        }: {
            context: TaskContext;
            absoluteFilePath?: AbsoluteFilePath;
            relativePathToDependency?: RelativeFilePath;
        },
        settings?: BaseOpenAPIWorkspace.Settings
    ): Promise<FernDefinition> {
        const openApiIr = await this.getOpenAPIIr({ context, relativePathToDependency }, settings);
        return this.converter.convert({
            context,
            ir: openApiIr,
            settings,
            absoluteFilePath
        });
    }

    public async toFernWorkspace(
        { context }: { context: TaskContext },
        settings?: BaseOpenAPIWorkspace.Settings,
        specsOverride?: generatorsYml.ApiConfigurationV2SpecsSchema
    ): Promise<FernWorkspace> {
        const definition = await this.getDefinition({ context }, settings);
        return new FernWorkspace({
            absoluteFilePath: this.absoluteFilePath,
            workspaceName: this.workspaceName,
            generatorsConfiguration: this.generatorsConfiguration,
            dependenciesConfiguration: {
                dependencies: {}
            },
            definition,
            cliVersion: this.cliVersion
        });
    }

    public abstract getOpenAPIIr(
        {
            context,
            relativePathToDependency
        }: {
            context: TaskContext;
            relativePathToDependency?: RelativeFilePath;
        },
        settings?: BaseOpenAPIWorkspace.Settings
    ): Promise<OpenApiIntermediateRepresentation>;

    public abstract getAbsoluteFilePaths(): AbsoluteFilePath[];
}

export abstract class BaseOpenAPIWorkspaceSync extends AbstractAPIWorkspaceSync<BaseOpenAPIWorkspace.Settings> {
    public inlinePathParameters: boolean | undefined;
    public objectQueryParameters: boolean | undefined;
    public onlyIncludeReferencedSchemas: boolean | undefined;
    public respectReadonlySchemas: boolean | undefined;
    public useBytesForBinaryResponse: boolean | undefined;
    public explodeMultipartArraysWithBrackets: boolean | undefined;
    public respectForwardCompatibleEnums: boolean | undefined;
    public respectOptionalRequestBody: boolean | undefined;
    public resolveAliases: generatorsYml.ResolveAliases | undefined;
    public groupEnvironmentsByHost: boolean | undefined;
    public multiServerStrategy: generatorsYml.MultiServerStrategy | undefined;
    public inferDefaultEnvironment: boolean | undefined;
    public defaultIntegerFormat: generatorsYml.DefaultIntegerFormat | undefined;
    public pathParameterOrder: generatorsYml.PathParameterOrder | undefined;
    public coerceEnumsToLiterals: boolean | undefined;
    public coerceConstsTo: "literals" | "enums" | "enums-coerceable-to-literals" | undefined;
    public respectOperationIdWordBoundaries: boolean | undefined;
    private converter: FernDefinitionConverter;

    constructor(args: BaseOpenAPIWorkspace.Args) {
        super(args);
        this.inlinePathParameters = args.inlinePathParameters;
        this.objectQueryParameters = args.objectQueryParameters;
        this.onlyIncludeReferencedSchemas = args.onlyIncludeReferencedSchemas;
        this.respectReadonlySchemas = args.respectReadonlySchemas;
        this.useBytesForBinaryResponse = args.useBytesForBinaryResponse;
        this.explodeMultipartArraysWithBrackets = args.explodeMultipartArraysWithBrackets;
        this.respectForwardCompatibleEnums = args.respectForwardCompatibleEnums;
        this.respectOptionalRequestBody = args.respectOptionalRequestBody;
        this.resolveAliases = args.resolveAliases;
        this.groupEnvironmentsByHost = args.groupEnvironmentsByHost;
        this.multiServerStrategy = args.multiServerStrategy;
        this.inferDefaultEnvironment = args.inferDefaultEnvironment;
        this.defaultIntegerFormat = args.defaultIntegerFormat;
        this.coerceEnumsToLiterals = args.coerceEnumsToLiterals;
        this.pathParameterOrder = args.pathParameterOrder;
        this.coerceConstsTo = args.coerceConstsTo;
        this.respectOperationIdWordBoundaries = args.respectOperationIdWordBoundaries;
        this.converter = new FernDefinitionConverter(args);
    }

    public getDefinition(
        {
            context,
            absoluteFilePath,
            relativePathToDependency
        }: {
            context: TaskContext;
            absoluteFilePath?: AbsoluteFilePath;
            relativePathToDependency?: RelativeFilePath;
        },
        settings?: BaseOpenAPIWorkspace.Settings
    ): FernDefinition {
        const openApiIr = this.getOpenAPIIr({ context, relativePathToDependency }, settings);
        return this.converter.convert({
            context,
            ir: openApiIr,
            settings,
            absoluteFilePath
        });
    }

    public toFernWorkspace(
        { context }: { context: TaskContext },
        settings?: BaseOpenAPIWorkspace.Settings,
        specsOverride?: generatorsYml.ApiConfigurationV2SpecsSchema,
        generatorOverrides?: generatorsYml.OverridesSchema
    ): FernWorkspace {
        const definition = this.getDefinition({ context }, settings);
        return new FernWorkspace({
            absoluteFilePath: this.absoluteFilePath,
            workspaceName: this.workspaceName,
            generatorsConfiguration: this.generatorsConfiguration,
            dependenciesConfiguration: {
                dependencies: {}
            },
            definition,
            cliVersion: this.cliVersion
        });
    }

    public abstract getOpenAPIIr(
        {
            context,
            relativePathToDependency
        }: {
            context: TaskContext;
            relativePathToDependency?: RelativeFilePath;
        },
        settings?: BaseOpenAPIWorkspace.Settings
    ): OpenApiIntermediateRepresentation;

    public abstract getAbsoluteFilePaths(): AbsoluteFilePath[];
}
