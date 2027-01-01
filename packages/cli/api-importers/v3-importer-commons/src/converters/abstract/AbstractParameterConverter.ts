import { HttpHeader, PathParameter, QueryParameter, TypeId, TypeReference, V2SchemaExamples } from "@fern-api/ir-sdk";
import { OpenAPIV3_1 } from "openapi-types";

import { AbstractConverter, AbstractConverterContext } from "../../index.js";
import { ExampleConverter } from "../ExampleConverter.js";
import { isUuidFormattedStringWithoutMetadata } from "../schema/isUuidFormattedStringWithoutMetadata.js";
import { SchemaConverter } from "../schema/SchemaConverter.js";

export declare namespace AbstractParameterConverter {
    export interface Args<TParameter extends OpenAPIV3_1.ParameterObject> extends AbstractConverter.AbstractArgs {
        parameter: TParameter;
    }

    export interface BaseParameterOutput {
        inlinedTypes?: Record<TypeId, SchemaConverter.ConvertedSchema>;
    }

    export interface QueryParameterOutput extends BaseParameterOutput {
        type: "query";
        parameter: QueryParameter;
    }

    export interface HeaderParameterOutput extends BaseParameterOutput {
        type: "header";
        parameter: HttpHeader;
    }

    export interface PathParameterOutput extends BaseParameterOutput {
        type: "path";
        parameter: PathParameter;
    }

    export type Output = QueryParameterOutput | HeaderParameterOutput | PathParameterOutput;
}

export abstract class AbstractParameterConverter<
    TParameter extends OpenAPIV3_1.ParameterObject
> extends AbstractConverter<AbstractConverterContext<object>, AbstractParameterConverter.Output> {
    protected readonly parameter: TParameter;

    constructor({ context, breadcrumbs, parameter }: AbstractParameterConverter.Args<TParameter>) {
        super({ context, breadcrumbs });
        this.parameter = parameter;
    }

    public abstract convert(): AbstractParameterConverter.Output | undefined;

    protected convertToOutput({
        schema,
        typeReference,
        inlinedTypes
    }: {
        schema: OpenAPIV3_1.SchemaObject | OpenAPIV3_1.ReferenceObject;
        typeReference: TypeReference | undefined;
        inlinedTypes: Record<TypeId, SchemaConverter.ConvertedSchema> | undefined;
    }): AbstractParameterConverter.Output | undefined {
        const availability = this.context.getAvailability({
            node: this.parameter,
            breadcrumbs: this.breadcrumbs
        });

        const resolvedParameterSchema: OpenAPIV3_1.SchemaObject | undefined =
            this.context.resolveMaybeReference<OpenAPIV3_1.SchemaObject>({
                schemaOrReference: schema,
                breadcrumbs: this.breadcrumbs
            });

        const parameterSchemaWithExampleOverride = this.getParameterSchemaWithExampleOverride({
            schema: resolvedParameterSchema
        });

        const parameterDefaultValue = resolvedParameterSchema?.default;

        const docs = this.getParameterDescription({ schema });

        switch (this.parameter.in) {
            case "query":
                return {
                    type: "query",
                    parameter: {
                        name: this.context.casingsGenerator.generateNameAndWireValue({
                            name: this.parameter.name,
                            wireValue: this.parameter.name
                        }),
                        docs,
                        valueType: typeReference ?? AbstractConverter.OPTIONAL_STRING,
                        allowMultiple: this.parameter.explode ?? false,
                        clientDefault: undefined,
                        defaultValue: parameterDefaultValue,
                        v2Examples: this.convertParameterExamples({
                            schema: parameterSchemaWithExampleOverride ?? schema,
                            originalSchema: schema
                        }),
                        availability,
                        explode: this.getExplodeForQueryParameter()
                    },
                    inlinedTypes
                };
            case "header":
                return {
                    type: "header",
                    parameter: {
                        name: this.context.casingsGenerator.generateNameAndWireValue({
                            name: this.parameter.name,
                            wireValue: this.parameter.name
                        }),
                        docs,
                        valueType: typeReference ?? AbstractConverter.OPTIONAL_STRING,
                        env: undefined,
                        clientDefault: undefined,
                        defaultValue: parameterDefaultValue,
                        v2Examples: this.convertParameterExamples({
                            schema: parameterSchemaWithExampleOverride ?? schema,
                            originalSchema: schema
                        }),
                        availability
                    },
                    inlinedTypes
                };
            case "path":
                return {
                    type: "path",
                    parameter: {
                        name: this.context.casingsGenerator.generateName(this.parameter.name),
                        docs,
                        valueType: typeReference ?? AbstractConverter.STRING,
                        location: "ENDPOINT",
                        variable: undefined,
                        clientDefault: undefined,
                        v2Examples: this.convertParameterExamples({
                            schema: parameterSchemaWithExampleOverride ?? schema,
                            originalSchema: schema
                        }),
                        explode: this.getExplodeForPathParameter()
                    },
                    inlinedTypes
                };
            default:
                return undefined;
        }
    }

    /**
     * A parameter's description may be declared either on the parameter object or inside the
     * parameter's schema; both are valid OpenAPI. For a `$ref` schema, only a sibling description on
     * the reference itself counts; the referenced type's own description belongs to that type.
     */
    private getParameterDescription({
        schema
    }: {
        schema: OpenAPIV3_1.SchemaObject | OpenAPIV3_1.ReferenceObject;
    }): string | undefined {
        if (this.parameter.description != null) {
            return this.parameter.description;
        }
        if ("description" in schema && typeof schema.description === "string") {
            return schema.description;
        }
        return undefined;
    }

    private getParameterSchemaWithExampleOverride({
        schema
    }: {
        schema: OpenAPIV3_1.SchemaObject | undefined;
    }): OpenAPIV3_1.SchemaObject | undefined {
        if (schema == null) {
            return undefined;
        }

        if (
            schema.type === "string" &&
            schema.example == null &&
            !(this.context.settings.typeUuidAsUuid && isUuidFormattedStringWithoutMetadata(schema))
        ) {
            return {
                ...schema,
                example: this.parameter.name
            };
        }

        return schema;
    }

    protected convertParameterExamples({
        schema,
        originalSchema
    }: {
        schema: OpenAPIV3_1.SchemaObject | OpenAPIV3_1.ReferenceObject;
        originalSchema: OpenAPIV3_1.SchemaObject | OpenAPIV3_1.ReferenceObject;
    }): V2SchemaExamples {
        const v2Examples: V2SchemaExamples = {
            userSpecifiedExamples: {},
            autogeneratedExamples: {}
        };

        const parameterExample = this.parameter.example;
        const parameterExamples = this.parameter.examples;

        for (const [key, example] of Object.entries(parameterExamples ?? {})) {
            const resolvedExample = this.context.resolveExampleWithValue(example);
            if (resolvedExample != null) {
                v2Examples.userSpecifiedExamples[key] = this.generateOrValidateExample({
                    schema,
                    example: resolvedExample,
                    exampleName: key
                });
            }
        }

        if (parameterExample != null) {
            const parameterExampleName = this.context.generateUniqueName({
                prefix: `${this.parameter.name}_example`,
                existingNames: Object.keys(v2Examples.userSpecifiedExamples)
            });
            v2Examples.userSpecifiedExamples[parameterExampleName] = this.generateOrValidateExample({
                schema,
                example: parameterExample,
                exampleName: parameterExampleName
            });
        }
        if (Object.keys(v2Examples.userSpecifiedExamples).length === 0) {
            const schemaExamples = this.context.getExamplesFromSchema({
                schema: this.resolveSchemaChain(originalSchema),
                breadcrumbs: this.breadcrumbs
            });
            for (const schemaExample of schemaExamples) {
                const exampleName = this.context.generateUniqueName({
                    prefix: `${this.parameter.name}_example`,
                    existingNames: Object.keys(v2Examples.userSpecifiedExamples)
                });
                v2Examples.userSpecifiedExamples[exampleName] = this.generateOrValidateExample({
                    schema,
                    example: this.context.resolveExample(schemaExample),
                    exampleName
                });
            }
        }

        if (Object.keys(v2Examples.userSpecifiedExamples).length === 0) {
            const exampleName = `${this.parameter.name}_example`;
            v2Examples.autogeneratedExamples[exampleName] = this.generateOrValidateExample({
                schema,
                example: undefined,
                ignoreErrors: true,
                exampleName
            });
        }
        return v2Examples;
    }

    private resolveSchemaChain(
        schemaOrReference: OpenAPIV3_1.SchemaObject | OpenAPIV3_1.ReferenceObject
    ): OpenAPIV3_1.SchemaObject | undefined {
        const visited = new Set<string>();
        let current = schemaOrReference;
        while (this.context.isReferenceObject(current)) {
            if (visited.has(current.$ref)) {
                return undefined;
            }
            visited.add(current.$ref);
            const resolved = this.context.resolveReference<OpenAPIV3_1.SchemaObject | OpenAPIV3_1.ReferenceObject>({
                reference: current,
                breadcrumbs: this.breadcrumbs,
                skipErrorCollector: true
            });
            if (!resolved.resolved) {
                return undefined;
            }
            current = resolved.value;
        }
        return current;
    }

    private generateOrValidateExample({
        schema,
        example
    }: {
        schema: OpenAPIV3_1.SchemaObject | OpenAPIV3_1.ReferenceObject;
        example: unknown;
        ignoreErrors?: boolean;
        exampleName?: string;
    }): unknown {
        const exampleConverter = new ExampleConverter({
            breadcrumbs: this.breadcrumbs,
            context: this.context,
            schema,
            example
        });
        const { validExample: convertedExample } = exampleConverter.convert();
        // Note: Example validation errors are intentionally not collected as warnings
        // because they are too verbose and not actionable for users
        return convertedExample;
    }

    /**
     * Gets the explode value for a query parameter, applying smart default logic.
     * Only returns a value when it differs from the OpenAPI default for the style.
     *
     * OpenAPI defaults:
     * - form style (default for query): explode = true
     * - deepObject style: explode = true (only valid value per the OpenAPI spec)
     * - All other styles: explode = false
     */
    private getExplodeForQueryParameter(): boolean | undefined {
        const style = this.parameter.style ?? "form";
        const explode = this.parameter.explode;

        // If explode is not specified, return undefined (use default)
        if (explode === undefined) {
            return undefined;
        }

        // For form and deepObject styles, default explode is true.
        // deepObject only supports explode=true per the OpenAPI spec serialization table,
        // so we treat true as the default for deepObject as well.
        // Only preserve explode if it differs from the default.
        if (style === "form" || style === "deepObject") {
            return explode === true ? undefined : explode;
        }

        // For all other styles (spaceDelimited, pipeDelimited), default explode is false
        return explode === false ? undefined : explode;
    }

    /**
     * Gets the explode value for a path parameter, applying smart default logic.
     * Only returns a value when it differs from the OpenAPI default for the style.
     *
     * OpenAPI defaults:
     * - simple style (default for path): explode = false
     * - label style: explode = false
     * - matrix style: explode = false
     */
    private getExplodeForPathParameter(): boolean | undefined {
        const explode = this.parameter.explode;

        // If explode is not specified, return undefined (use default)
        if (explode === undefined) {
            return undefined;
        }

        // For path parameters, all styles (simple, label, matrix) have default explode = false
        // Only preserve explode if it differs from the default
        return explode === false ? undefined : explode;
    }
}
