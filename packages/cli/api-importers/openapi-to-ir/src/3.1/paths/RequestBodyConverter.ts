import { MediaType } from "@fern-api/core-utils";
import {
    FileProperty,
    FileUploadBodyPropertyEncoding,
    FileUploadRequestProperty,
    HttpRequestBody,
    ObjectProperty,
    QueryParameter,
    TypeReference,
    V2SchemaExamples
} from "@fern-api/ir-sdk";
import { getOriginalName, getWireValue } from "@fern-api/ir-utils";
import { Converters } from "@fern-api/v3-importer-commons";
import { OpenAPIV3_1 } from "openapi-types";

import { FernStreamingExtension } from "../../extensions/x-fern-streaming.js";

export declare namespace RequestBodyConverter {
    export interface Args extends Converters.AbstractConverters.AbstractMediaTypeObjectConverter.Args {
        contentType: string;
        mediaType: OpenAPIV3_1.MediaTypeObject;
        description: string | undefined;
        required: boolean | undefined;
        streamingExtension: FernStreamingExtension.Output | undefined;
        queryParameters?: QueryParameter[];
    }

    export interface Output extends Converters.AbstractConverters.AbstractMediaTypeObjectConverter.Output {
        requestBody: HttpRequestBody;
        streamRequestBody: HttpRequestBody | undefined;
        /**
         * Audience name → wire names of inline request body properties under that
         * audience. Only populated for `inlinedRequestBody` outputs; `undefined`
         * (or absent) means no inline property-level audience info to mark on the
         * IR filter graph.
         */
        inlinedPropertiesByAudience?: Record<string, Set<string>>;
    }
}

export class RequestBodyConverter extends Converters.AbstractConverters.AbstractMediaTypeObjectConverter {
    private readonly contentType: string;
    private readonly mediaType: OpenAPIV3_1.MediaTypeObject;
    private readonly description: string | undefined;
    private readonly required: boolean | undefined;
    protected readonly schemaId: string;
    private readonly streamingExtension: FernStreamingExtension.Output | undefined;
    private readonly queryParameters: QueryParameter[];

    constructor({
        context,
        breadcrumbs,
        contentType,
        mediaType,
        description,
        required,
        group,
        method,
        streamingExtension,
        queryParameters
    }: RequestBodyConverter.Args) {
        super({ context, breadcrumbs, group, method });
        this.contentType = contentType;
        this.mediaType = mediaType;
        this.description = description;
        this.required = required;
        this.schemaId = [...this.group, this.method, "Request"].join("_");
        this.streamingExtension = streamingExtension;
        this.queryParameters = queryParameters ?? [];
    }

    /**
     * Absent means required, so only an explicit `requestBody.required: false` is carried through.
     * Generators ignore it unless they opt in, which keeps the field additive for existing users.
     */
    private get bodyRequired(): boolean | undefined {
        return this.required === false ? false : undefined;
    }

    public convert(): RequestBodyConverter.Output | undefined {
        if (this.streamingExtension?.type == "streamCondition") {
            return this.convertStreamConditionRequestBody();
        }
        return this.convertNonStreamConditionRequestBody();
    }

    private convertStreamConditionRequestBody(): RequestBodyConverter.Output | undefined {
        const isOrderedJsonOrFormContentType = this.isOrderedJsonOrFormContentType();
        if (isOrderedJsonOrFormContentType) {
            return this.handleStreamConditionJsonOrFormContent({ contentType: this.contentType });
        }

        return undefined;
    }

    private convertNonStreamConditionRequestBody(): RequestBodyConverter.Output | undefined {
        const isOrderedJsonOrFormContentType = this.isOrderedJsonOrFormContentType();
        if (isOrderedJsonOrFormContentType) {
            return this.handleJsonOrFormContent({ contentType: this.contentType });
        }

        const isMultipartContentType = MediaType.parse(this.contentType)?.isMultipart();
        if (isMultipartContentType) {
            return this.handleMultipartContent({ contentType: this.contentType });
        }

        const isBinaryContentType = this.isBinaryContentType();
        if (isBinaryContentType) {
            return this.handleBinaryContent({ contentType: this.contentType });
        }

        return undefined;
    }

    private isOrderedJsonOrFormContentType(): boolean {
        const mediaType = MediaType.parse(this.contentType);
        if (!mediaType) {
            return false;
        }

        return (
            mediaType.isJSON() ||
            mediaType.isURLEncoded() ||
            mediaType.isPlainText() ||
            mediaType.isCSV() ||
            mediaType.isHTML() ||
            mediaType.isXML() ||
            mediaType.isDNS() ||
            mediaType.isApplicationText()
        );
    }

    private isBinaryContentType(): boolean {
        const mediaType = MediaType.parse(this.contentType);
        if (!mediaType) {
            return false;
        }

        return mediaType.isBinary();
    }

    private handleJsonOrFormContent({ contentType }: { contentType: string }): RequestBodyConverter.Output | undefined {
        const mediaTypeObject = this.mediaType;
        if (mediaTypeObject == null) {
            return undefined;
        }
        const convertedSchema = this.parseMediaTypeObject({
            mediaTypeObject,
            schemaId: this.schemaId,
            contentType
        });
        if (convertedSchema == null) {
            // No schema defined. Allow the request body through only when there are
            // native OpenAPI examples so that docs and code snippets can render them.
            // Without examples (e.g. google.protobuf.Empty → empty JSON body) we
            // correctly treat the endpoint as having no request body.
            return this.handleSchemalessJsonContent({ contentType, mediaTypeObject });
        }

        const requestBodyTypeShape = convertedSchema.schema?.typeDeclaration.shape;
        if (requestBodyTypeShape?.type === "object") {
            const hasOverlap = this.hasBodyQueryParameterOverlap(requestBodyTypeShape.properties);

            if (hasOverlap) {
                return {
                    requestBody: HttpRequestBody.reference({
                        contentType,
                        docs: this.description,
                        requestBodyType: convertedSchema.type,
                        required: this.bodyRequired,
                        v2Examples: this.convertMediaTypeObjectExamples({
                            mediaTypeObject,
                            exampleGenerationStrategy: "request"
                        })
                    }),
                    streamRequestBody: undefined,
                    inlinedTypes: convertedSchema.inlinedTypes ?? {}
                };
            }

            return {
                requestBody: HttpRequestBody.inlinedRequestBody({
                    contentType,
                    docs: this.description ?? convertedSchema.schema?.typeDeclaration.docs,
                    name: this.context.casingsGenerator.generateName(this.schemaId),
                    extendedProperties: requestBodyTypeShape.extendedProperties,
                    extends: requestBodyTypeShape.extends,
                    properties: requestBodyTypeShape.properties,
                    extraProperties: requestBodyTypeShape.extraProperties,
                    v2Examples: this.convertMediaTypeObjectExamples({
                        mediaTypeObject,
                        exampleGenerationStrategy: "request"
                    })
                }),
                streamRequestBody: undefined,
                inlinedTypes: this.context.removeSchemaFromInlinedTypes({
                    id: this.schemaId,
                    inlinedTypes: convertedSchema.inlinedTypes
                }),
                inlinedPropertiesByAudience: convertedSchema.schema?.propertiesByAudience
            };
        } else {
            return {
                requestBody: HttpRequestBody.reference({
                    contentType,
                    docs: this.description,
                    requestBodyType: convertedSchema.type,
                    required: this.bodyRequired,
                    v2Examples: this.convertMediaTypeObjectExamples({
                        mediaTypeObject,
                        exampleGenerationStrategy: "request"
                    })
                }),
                streamRequestBody: undefined,
                inlinedTypes: convertedSchema.inlinedTypes ?? {}
            };
        }
    }

    /**
     * Handles JSON request bodies that have no schema but DO have native OpenAPI
     * examples. Creates an unknown-typed reference request body so that examples
     * are preserved for docs rendering and code snippet generation.
     */
    private handleSchemalessJsonContent({
        contentType,
        mediaTypeObject
    }: {
        contentType: string;
        mediaTypeObject: OpenAPIV3_1.MediaTypeObject;
    }): RequestBodyConverter.Output | undefined {
        const hasExamples =
            mediaTypeObject.example != null ||
            (mediaTypeObject.examples != null && Object.keys(mediaTypeObject.examples).length > 0);
        if (!hasExamples) {
            return undefined;
        }
        const v2Examples: V2SchemaExamples = {
            userSpecifiedExamples: {},
            autogeneratedExamples: {}
        };
        const examples = this.context.getNamedExamplesFromMediaTypeObject({
            mediaTypeObject,
            breadcrumbs: this.breadcrumbs,
            defaultExampleName: `${[...this.group, this.method].join("_")}_example`
        });
        const usedExampleNames = new Set<string>();
        for (const [key, example] of examples) {
            const resolvedExample = this.context.resolveExampleWithValue(example);
            const resolvedExampleObject = this.context.resolveExampleRecursively({
                example,
                breadcrumbs: this.breadcrumbs
            });
            let exampleName = key;
            if (this.context.isExampleWithSummary(resolvedExampleObject)) {
                const summary = resolvedExampleObject.summary;
                if (!usedExampleNames.has(summary)) {
                    exampleName = summary;
                }
            }
            usedExampleNames.add(exampleName);
            if (resolvedExample != null) {
                v2Examples.userSpecifiedExamples[exampleName] = resolvedExample;
            }
        }
        return {
            requestBody: HttpRequestBody.reference({
                contentType,
                docs: this.description,
                requestBodyType: TypeReference.unknown(),
                required: this.bodyRequired,
                v2Examples
            }),
            streamRequestBody: undefined,
            inlinedTypes: {}
        };
    }

    private handleMultipartContent({ contentType }: { contentType: string }): RequestBodyConverter.Output | undefined {
        const mediaTypeObject = this.mediaType;
        if (mediaTypeObject == null || mediaTypeObject.schema == null) {
            return undefined;
        }
        const convertedSchema = this.parseMediaTypeObject({
            mediaTypeObject,
            schemaId: this.schemaId,
            resolveSchema: true,
            contentType
        });
        if (convertedSchema == null) {
            return undefined;
        }

        const requestBodyTypeShape = convertedSchema.schema?.typeDeclaration.shape;
        if (requestBodyTypeShape?.type === "object") {
            const resolvedMediaTypeSchema = this.context.resolveMaybeReference<OpenAPIV3_1.SchemaObject>({
                schemaOrReference: mediaTypeObject.schema,
                breadcrumbs: [...this.breadcrumbs, "content", contentType, "schema"]
            });
            return {
                requestBody: HttpRequestBody.fileUpload({
                    contentType,
                    docs: this.description,
                    name: this.context.casingsGenerator.generateName(this.schemaId),
                    properties: requestBodyTypeShape.properties.map((property) => {
                        const wireValue = getWireValue(property.name);
                        const encoding = mediaTypeObject.encoding?.[wireValue];
                        const rawPropertySchema =
                            resolvedMediaTypeSchema?.properties != null &&
                            Object.hasOwn(resolvedMediaTypeSchema.properties, wireValue)
                                ? resolvedMediaTypeSchema.properties[wireValue]
                                : undefined;
                        return this.convertRequestBodyProperty({
                            property,
                            contentType,
                            encoding,
                            inlinedTypes: convertedSchema.inlinedTypes,
                            rawPropertySchema
                        });
                    }),
                    v2Examples: this.convertMediaTypeObjectExamples({
                        mediaTypeObject,
                        exampleGenerationStrategy: "request"
                    })
                }),
                streamRequestBody: undefined,
                inlinedTypes: this.context.removeSchemaFromInlinedTypes({
                    id: this.schemaId,
                    inlinedTypes: convertedSchema.inlinedTypes
                }),
                examples: convertedSchema.examples
            };
        }

        return undefined;
    }

    private handleBinaryContent({ contentType }: { contentType: string }): RequestBodyConverter.Output | undefined {
        const mediaTypeObject = this.mediaType;
        if (mediaTypeObject == null) {
            return undefined;
        }
        const convertedSchema = this.parseMediaTypeObject({
            mediaTypeObject,
            schemaId: this.schemaId,
            contentType
        });
        return {
            requestBody: HttpRequestBody.bytes({
                contentType,
                isOptional: this.required === false,
                docs: this.description,
                v2Examples: this.convertMediaTypeObjectExamples({
                    mediaTypeObject,
                    exampleGenerationStrategy: "request"
                })
            }),
            streamRequestBody: undefined,
            inlinedTypes: convertedSchema?.inlinedTypes ?? {}
        };
    }

    private convertRequestBodyProperty({
        property,
        contentType,
        encoding,
        inlinedTypes,
        rawPropertySchema
    }: {
        property: ObjectProperty;
        contentType: string;
        encoding: OpenAPIV3_1.EncodingObject | undefined;
        inlinedTypes: Record<string, Converters.SchemaConverters.SchemaConverter.ConvertedSchema>;
        rawPropertySchema: OpenAPIV3_1.SchemaObject | OpenAPIV3_1.ReferenceObject | undefined;
    }): FileUploadRequestProperty {
        const { isFile, isOptional, isArray } = this.recursivelyCheckTypeReferenceIsFile({
            typeReference: property.valueType
        });

        if (isFile) {
            if (isArray) {
                return FileUploadRequestProperty.file(
                    FileProperty.fileArray({
                        key: property.name,
                        isOptional,
                        contentType,
                        docs: property.docs
                    })
                );
            } else {
                return FileUploadRequestProperty.file(
                    FileProperty.file({
                        key: property.name,
                        isOptional,
                        contentType,
                        docs: property.docs
                    })
                );
            }
        }
        const style = getMultipartPartEncoding({ encoding });
        const wireValue = getWireValue(property.name);
        const isArrayProperty =
            this.isArrayTypeReference(property.valueType, inlinedTypes, rawPropertySchema == null) ||
            (rawPropertySchema != null && this.isArrayOpenApiSchema(rawPropertySchema));
        const shouldAppendBrackets =
            this.context.settings.explodeMultipartArraysWithBrackets &&
            style === "exploded" &&
            !wireValue.endsWith("[]") &&
            isArrayProperty;
        const name = shouldAppendBrackets
            ? this.context.casingsGenerator.generateNameAndWireValue({
                  name: getOriginalName(property.name),
                  wireValue: `${wireValue}[]`
              })
            : property.name;
        return FileUploadRequestProperty.bodyProperty({
            ...property,
            contentType: encoding?.contentType ?? contentType,
            style,
            name
        });
    }

    private handleStreamConditionJsonOrFormContent({
        contentType
    }: {
        contentType: string;
    }): RequestBodyConverter.Output | undefined {
        if (this.streamingExtension?.type !== "streamCondition") {
            return undefined;
        }
        const mediaTypeObject = this.mediaType;
        if (mediaTypeObject == null || mediaTypeObject.schema == null) {
            return undefined;
        }

        const resolvedMediaTypeSchema = this.context.resolveMaybeReference<OpenAPIV3_1.SchemaObject>({
            schemaOrReference: mediaTypeObject.schema,
            breadcrumbs: [...this.breadcrumbs, "content", contentType, "schema"]
        });
        if (resolvedMediaTypeSchema == null) {
            return undefined;
        }

        let streamConditionProperty: OpenAPIV3_1.SchemaObject | undefined = resolvedMediaTypeSchema.properties?.[
            this.streamingExtension.streamConditionProperty
        ] as OpenAPIV3_1.SchemaObject | undefined;
        if (streamConditionProperty != null && this.context.isReferenceObject(streamConditionProperty)) {
            streamConditionProperty = undefined;
        }
        if (streamConditionProperty == null) {
            // For oneOf/anyOf bodies (or other schemas where the stream-condition
            // property isn't defined at the top level), synthesize a default
            // boolean property so we can still pin the literal.
            if (resolvedMediaTypeSchema.oneOf == null && resolvedMediaTypeSchema.anyOf == null) {
                return undefined;
            }
            streamConditionProperty = { type: "boolean" } as OpenAPIV3_1.SchemaObject;
        }

        const streamingOutput = this.buildStreamConditionRequestBody({
            streamConditionProperty,
            resolvedMediaTypeSchema,
            isStreaming: true,
            contentType,
            mediaTypeObject
        });

        const nonStreamingOutput = this.buildStreamConditionRequestBody({
            streamConditionProperty,
            resolvedMediaTypeSchema,
            isStreaming: false,
            contentType,
            mediaTypeObject
        });

        if (streamingOutput == null || nonStreamingOutput == null) {
            return undefined;
        }

        return {
            requestBody: nonStreamingOutput.requestBody,
            streamRequestBody: streamingOutput.requestBody,
            inlinedTypes: this.context.removeSchemaFromInlinedTypes({
                id: this.schemaId,
                inlinedTypes: {
                    ...streamingOutput.inlinedTypes,
                    ...nonStreamingOutput.inlinedTypes
                }
            })
        };
    }

    private buildStreamConditionRequestBody({
        streamConditionProperty,
        resolvedMediaTypeSchema,
        isStreaming,
        contentType,
        mediaTypeObject
    }: {
        streamConditionProperty: OpenAPIV3_1.SchemaObject;
        resolvedMediaTypeSchema: OpenAPIV3_1.SchemaObject;
        isStreaming: boolean;
        contentType: string;
        mediaTypeObject: OpenAPIV3_1.MediaTypeObject;
    }):
        | {
              requestBody: HttpRequestBody;
              inlinedTypes: Record<string, Converters.SchemaConverters.SchemaConverter.ConvertedSchema>;
          }
        | undefined {
        if (this.streamingExtension == null || this.streamingExtension.type !== "streamCondition") {
            return undefined;
        }
        const modifiedSchema = {
            ...resolvedMediaTypeSchema,
            properties: {
                ...resolvedMediaTypeSchema.properties,
                [this.streamingExtension.streamConditionProperty]: {
                    ...streamConditionProperty,
                    type: "boolean",
                    const: isStreaming
                } as OpenAPIV3_1.SchemaObject
            },
            required: [...(resolvedMediaTypeSchema.required ?? []), this.streamingExtension.streamConditionProperty]
        };

        const modifiedMediaTypeObject = {
            ...mediaTypeObject,
            schema: modifiedSchema
        };

        const convertedSchema = this.parseMediaTypeObject({
            mediaTypeObject: modifiedMediaTypeObject,
            schemaId: this.schemaId,
            contentType
        });

        if (convertedSchema == null) {
            return undefined;
        }
        const requestBodyTypeShape = convertedSchema.schema?.typeDeclaration.shape;
        if (requestBodyTypeShape?.type === "object") {
            return {
                requestBody: HttpRequestBody.inlinedRequestBody({
                    contentType,
                    docs: this.description ?? convertedSchema.schema?.typeDeclaration.docs,
                    name: this.context.casingsGenerator.generateName(
                        isStreaming
                            ? (this.streamingExtension?.streamRequestName ?? `${this.schemaId}_streaming`)
                            : this.schemaId
                    ),
                    extendedProperties: requestBodyTypeShape.extendedProperties,
                    extends: requestBodyTypeShape.extends,
                    properties: requestBodyTypeShape.properties,
                    extraProperties: requestBodyTypeShape.extraProperties,
                    v2Examples: this.convertMediaTypeObjectExamples({
                        mediaTypeObject: modifiedMediaTypeObject,
                        exampleGenerationStrategy: "request"
                    })
                }),
                inlinedTypes: convertedSchema.inlinedTypes
            };
        }

        // For non-object shapes (e.g. oneOf/anyOf unions) emit a referenced
        // request body. The converted schema already carries the literal-pinned
        // stream property as a base property on the union.
        return {
            requestBody: HttpRequestBody.reference({
                contentType,
                docs: this.description,
                requestBodyType: convertedSchema.type,
                required: this.bodyRequired,
                v2Examples: this.convertMediaTypeObjectExamples({
                    mediaTypeObject: modifiedMediaTypeObject,
                    exampleGenerationStrategy: "request"
                })
            }),
            inlinedTypes: convertedSchema.inlinedTypes ?? {}
        };
    }

    private recursivelyCheckTypeReferenceIsFile({
        typeReference,
        isOptional,
        isArray
    }: {
        typeReference: TypeReference;
        isOptional?: boolean;
        isArray?: boolean;
    }): {
        isFile: boolean;
        isOptional: boolean;
        isArray: boolean;
    } {
        if (this.context.isList(typeReference)) {
            return this.recursivelyCheckTypeReferenceIsFile({
                typeReference: typeReference.container.list,
                isOptional,
                isArray: true
            });
        }
        if (this.context.isOptional(typeReference)) {
            return this.recursivelyCheckTypeReferenceIsFile({
                typeReference: typeReference.container.optional,
                isOptional: true,
                isArray
            });
        }
        if (this.context.isNullable(typeReference)) {
            return this.recursivelyCheckTypeReferenceIsFile({
                typeReference: typeReference.container.nullable,
                isOptional,
                isArray
            });
        }
        return {
            isFile: this.context.isFile(typeReference),
            isOptional: isOptional ?? false,
            isArray: isArray ?? false
        };
    }

    private isArrayTypeReference(
        typeReference: TypeReference,
        inlinedTypes: Record<string, Converters.SchemaConverters.SchemaConverter.ConvertedSchema>,
        allowComponentFallback: boolean = true,
        visited: Set<string> = new Set()
    ): boolean {
        if (typeReference.type === "container") {
            switch (typeReference.container.type) {
                case "list":
                case "set":
                    return true;
                case "optional":
                    return this.isArrayTypeReference(
                        typeReference.container.optional,
                        inlinedTypes,
                        allowComponentFallback,
                        visited
                    );
                case "nullable":
                    return this.isArrayTypeReference(
                        typeReference.container.nullable,
                        inlinedTypes,
                        allowComponentFallback,
                        visited
                    );
                default:
                    return false;
            }
        }
        if (typeReference.type === "named") {
            if (visited.has(typeReference.typeId)) {
                return false;
            }
            visited.add(typeReference.typeId);
            const inlined = Object.hasOwn(inlinedTypes, typeReference.typeId)
                ? inlinedTypes[typeReference.typeId]
                : undefined;
            if (inlined != null) {
                if (inlined.typeDeclaration.shape.type === "alias") {
                    return this.isArrayTypeReference(
                        inlined.typeDeclaration.shape.aliasOf,
                        inlinedTypes,
                        allowComponentFallback,
                        visited
                    );
                }
                return false;
            }
            if (!allowComponentFallback) {
                return false;
            }
            for (const candidateName of [getOriginalName(typeReference.name), typeReference.typeId]) {
                const ref = `#/components/schemas/${candidateName.replace(/~/g, "~0").replace(/\//g, "~1")}`;
                const resolved = this.context.resolveReference<OpenAPIV3_1.SchemaObject>({
                    reference: { $ref: ref },
                    breadcrumbs: this.breadcrumbs
                });
                if (resolved.resolved) {
                    return this.isArrayOpenApiSchema(resolved.value, new Set([ref]));
                }
            }
        }
        return false;
    }

    private isArrayOpenApiSchema(
        schemaOrRef: OpenAPIV3_1.SchemaObject | OpenAPIV3_1.ReferenceObject,
        visitedRefs: Set<string> = new Set()
    ): boolean {
        if (this.context.isReferenceObject(schemaOrRef)) {
            if (visitedRefs.has(schemaOrRef.$ref)) {
                return false;
            }
            visitedRefs.add(schemaOrRef.$ref);
            const resolved = this.context.resolveReference<OpenAPIV3_1.SchemaObject>({
                reference: schemaOrRef,
                breadcrumbs: this.breadcrumbs
            });
            if (!resolved.resolved) {
                return false;
            }
            return this.isArrayOpenApiSchema(resolved.value, visitedRefs);
        }
        if (schemaOrRef.type === "array" || (Array.isArray(schemaOrRef.type) && schemaOrRef.type.includes("array"))) {
            return true;
        }
        const unionMembers = schemaOrRef.oneOf ?? schemaOrRef.anyOf;
        if (unionMembers != null) {
            const nonNullMembers = unionMembers.filter(
                (member) => this.context.isReferenceObject(member) || member.type !== "null"
            );
            if (nonNullMembers.length === 1 && nonNullMembers[0] != null) {
                return this.isArrayOpenApiSchema(nonNullMembers[0], visitedRefs);
            }
        }
        return false;
    }

    private hasBodyQueryParameterOverlap(bodyProperties: ObjectProperty[]): boolean {
        if (this.queryParameters.length === 0) {
            return false;
        }

        const queryParameterNames = new Set(
            this.queryParameters.map((param) => getWireValue(param.name).toLowerCase())
        );

        return bodyProperties.some((property) => queryParameterNames.has(getWireValue(property.name).toLowerCase()));
    }
}

const CONTENT_TYPE_TO_ENCODING_MAP: Record<string, FileUploadBodyPropertyEncoding> = {
    "application/json": "json"
};

function getMultipartPartEncoding({
    encoding
}: {
    encoding: OpenAPIV3_1.EncodingObject | undefined;
}): FileUploadBodyPropertyEncoding | undefined {
    if (!encoding) {
        return undefined;
    }

    if (encoding.explode) {
        return "exploded";
    }

    if (encoding.style === "form") {
        return "form";
    }

    if (encoding.contentType) {
        return CONTENT_TYPE_TO_ENCODING_MAP[encoding.contentType];
    }

    return undefined;
}
