import {
    HttpHeader,
    PathParameter,
    QueryParameter,
    TypeReference,
    WebSocketMessage,
    WebSocketMessageBody
} from "@fern-api/ir-sdk";
import { constructHttpPath } from "@fern-api/ir-utils";
import { Converters } from "@fern-api/v3-importer-commons";
import { camelCase, startCase } from "lodash-es";
import { OpenAPIV3, OpenAPIV3_1 } from "openapi-types";
import { AsyncAPIConverterContext } from "../../AsyncAPIConverterContext.js";
import { AbstractChannelConverter } from "../../converters/AbstractChannelConverter.js";
import { AbstractServerConverter } from "../../converters/AbstractServerConverter.js";
import { ParameterConverter } from "../../converters/ParameterConverter.js";
import { ChannelAddressExtension } from "../../extensions/x-fern-channel-address.js";
import { DisplayNameExtension } from "../../extensions/x-fern-display-name.js";
import { FernExplorerExtension } from "../../extensions/x-fern-explorer.js";
import { SdkMethodNameExtension } from "../../extensions/x-fern-sdk-method-name.js";
import { AsyncAPIV2 } from "../index.js";

export declare namespace ChannelConverter2_X {
    export interface Args extends AbstractChannelConverter.Args<AsyncAPIV2.ChannelV2> {}
}

export class ChannelConverter2_X extends AbstractChannelConverter<AsyncAPIV2.ChannelV2> {
    protected inlinedTypes: Record<string, Converters.SchemaConverters.SchemaConverter.ConvertedSchema> = {};

    constructor({ context, breadcrumbs, websocketGroup, channel, channelPath }: ChannelConverter2_X.Args) {
        super({ context, breadcrumbs, websocketGroup, channel, channelPath });
    }

    public convert(): AbstractChannelConverter.Output | undefined {
        const pathParameters: PathParameter[] = [];
        const queryParameters: QueryParameter[] = [];
        const headers: HttpHeader[] = [];

        const isKafka = this.isKafkaChannel();

        const channelDisplayNameExtension = new DisplayNameExtension({
            breadcrumbs: this.breadcrumbs,
            node: this.channel,
            context: this.context
        });
        const displayName =
            channelDisplayNameExtension.convert() ??
            this.websocketGroup?.join(".") ??
            (isKafka ? this.channelPath : undefined);

        if (this.channel.parameters) {
            this.convertPathParameters({
                context: this.context,
                pathParameters
            });
        }

        if (this.channel.bindings?.ws != null) {
            this.convertHeaders({
                context: this.context,
                headers
            });
            this.convertBindingQueryParameters({
                context: this.context,
                queryParameters
            });
        }

        let subscribeMessage: WebSocketMessage | undefined = undefined;
        if (this.channel.subscribe != null) {
            subscribeMessage = this.convertMessage({
                context: this.context,
                operation: this.channel.subscribe,
                origin: "server"
            });
        }

        let publishMessage: WebSocketMessage | undefined = undefined;
        if (this.channel.publish != null) {
            publishMessage = this.convertMessage({
                context: this.context,
                operation: this.channel.publish,
                origin: "client"
            });
        }

        const messages: WebSocketMessage[] = [];
        if (subscribeMessage != null) {
            messages.push(subscribeMessage);
        }
        if (publishMessage != null) {
            messages.push(publishMessage);
        }

        const channelAddressExtension = new ChannelAddressExtension({
            breadcrumbs: this.breadcrumbs,
            channel: this.channel,
            context: this.context
        });
        const channelAddressExtensionValue = channelAddressExtension.convert();
        const kafkaBindingTopic = isKafka ? this.getKafkaBindingTopic(this.channel.bindings) : undefined;
        const channelAddress = this.transformToValidPath(
            channelAddressExtensionValue ?? kafkaBindingTopic ?? this.channelPath,
            isKafka
        );
        const baseUrl =
            this.resolveServerName(this.channel.servers?.[0]) ??
            this.resolveServerName(Object.keys(this.context.spec.servers ?? {})[0]);
        const path = constructHttpPath(channelAddress);
        const groupName = camelCase(this.channelPath);

        const audiences =
            this.context.getAudiences({
                operation: this.channel,
                breadcrumbs: this.breadcrumbs
            }) ?? [];

        const auth = this.hasServerSecurity() || this.context.authOverrides?.auth != null;

        const globalExplorer = new FernExplorerExtension({
            context: this.context,
            breadcrumbs: this.breadcrumbs,
            node: this.context.spec as object
        }).convert();
        const channelExplorer = new FernExplorerExtension({
            context: this.context,
            breadcrumbs: this.breadcrumbs,
            node: this.channel as object
        }).convert();
        const apiPlayground = channelExplorer ?? globalExplorer ?? (isKafka ? false : undefined);

        return {
            channel: {
                name: this.context.casingsGenerator.generateName(groupName),
                displayName,
                connectMethodName: undefined, // AsyncAPI v2 doesn't support x-fern-sdk-method-name on channels
                baseUrl,
                path,
                auth,
                headers,
                queryParameters,
                pathParameters,
                messages,
                availability: this.context.getAvailability({
                    node: this.channel,
                    breadcrumbs: this.breadcrumbs
                }),
                docs: this.channel.description,
                examples: [],
                v2Examples: {
                    autogeneratedExamples: {},
                    userSpecifiedExamples: this.convertExamples({
                        fullPath: channelAddress,
                        baseUrl,
                        asyncApiVersion: "v2"
                    })
                },
                apiPlayground
            },
            audiences,
            inlinedTypes: this.inlinedTypes
        };
    }

    private isKafkaChannel(): boolean {
        if (this.channel.bindings?.kafka != null) {
            return true;
        }
        const servers = (this.context.spec.servers ?? {}) as Record<string, AsyncAPIV2.ServerV2>;
        if (this.channel.servers && this.channel.servers.length > 0) {
            return this.channel.servers.some((serverName) => this.isKafkaProtocol(servers[serverName]?.protocol));
        }
        const allServers = Object.values(servers);
        return allServers.length > 0 && allServers.every((server) => this.isKafkaProtocol(server.protocol));
    }

    private hasServerSecurity(): boolean {
        const servers = this.context.spec.servers ?? {};

        if (this.channel.servers && this.channel.servers.length > 0) {
            for (const serverName of this.channel.servers) {
                const server = (servers as Record<string, AsyncAPIV2.ServerV2>)[serverName];
                if (server?.security && server.security.length > 0) {
                    return true;
                }
            }
            return false;
        }

        for (const server of Object.values(servers)) {
            const serverV2 = server as AsyncAPIV2.ServerV2;
            if (serverV2.security && serverV2.security.length > 0) {
                return true;
            }
        }
        return false;
    }

    private convertMessage({
        context,
        operation,
        origin
    }: {
        context: AsyncAPIConverterContext;
        operation: AsyncAPIV2.PublishEvent | AsyncAPIV2.SubscribeEvent;
        origin: "server" | "client";
    }): WebSocketMessage | undefined {
        let convertedSchema: Converters.SchemaConverters.SchemaConverter.ConvertedSchema | undefined = undefined;
        const action = origin === "server" ? "subscribe" : "publish";
        const breadcrumbs = [...this.breadcrumbs, action];

        const resolvedMessage = context.resolveMaybeReference<OpenAPIV3.SchemaObject | AsyncAPIV2.MessageV2>({
            schemaOrReference: operation.message,
            breadcrumbs
        });
        if (resolvedMessage != null) {
            operation.message = resolvedMessage;
        }

        const schemaId = startCase(camelCase(`${this.channelPath}_${action}`)).replace(/ /g, "");

        if ("oneOf" in operation.message) {
            const schemaOrReferenceConverter = new Converters.SchemaConverters.SchemaOrReferenceConverter({
                context: this.context,
                breadcrumbs,
                schemaOrReference: operation.message,
                schemaIdOverride: schemaId
            });
            const schemaOrReferenceConverterOutput = schemaOrReferenceConverter.convert();
            if (schemaOrReferenceConverterOutput != null && schemaOrReferenceConverterOutput.schema != null) {
                convertedSchema = schemaOrReferenceConverterOutput.schema;
                this.inlinedTypes = {
                    ...this.inlinedTypes,
                    ...schemaOrReferenceConverterOutput.inlinedTypes
                };
            }
        } else if (context.isMessageWithPayload(operation.message)) {
            const payloadSchema = context.resolveMaybeReference<OpenAPIV3.SchemaObject>({
                schemaOrReference: operation.message.payload,
                breadcrumbs
            });
            if (payloadSchema != null) {
                const schemaOrReferenceConverter = new Converters.SchemaConverters.SchemaOrReferenceConverter({
                    context: this.context,
                    breadcrumbs,
                    schemaOrReference: payloadSchema,
                    schemaIdOverride: schemaId
                });
                const schemaOrReferenceConverterOutput = schemaOrReferenceConverter.convert();
                if (schemaOrReferenceConverterOutput != null && schemaOrReferenceConverterOutput.schema != null) {
                    convertedSchema = schemaOrReferenceConverterOutput.schema;
                    this.inlinedTypes = {
                        ...this.inlinedTypes,
                        ...schemaOrReferenceConverterOutput.inlinedTypes
                    };
                }
            }
        }

        if (convertedSchema != null) {
            const convertedTypeDeclaration = convertedSchema;

            const typeReference = TypeReference.named({
                fernFilepath: context.createFernFilepath(),
                name: convertedTypeDeclaration.typeDeclaration.name.name,
                typeId: convertedTypeDeclaration.typeDeclaration.name.typeId,
                displayName: undefined,
                default: undefined,
                inline: false
            });

            const body = WebSocketMessageBody.reference({
                bodyType: typeReference,
                docs: operation.description
            });

            const messageType = origin === "server" ? "subscribe" : "publish";
            const operationDisplayNameExtension = new DisplayNameExtension({
                breadcrumbs: [...this.breadcrumbs, messageType],
                node: operation,
                context: this.context
            });
            const operationDisplayName = operationDisplayNameExtension.convert() ?? messageType;
            return {
                type: messageType,
                displayName: operationDisplayName,
                origin,
                body,
                availability: context.getAvailability({
                    node: operation,
                    breadcrumbs: this.breadcrumbs
                }),
                docs: operation.description,
                methodName: this.getOperationMethodName(operation)
            };
        }

        return undefined;
    }

    private convertPathParameters({
        context,
        pathParameters
    }: {
        context: AsyncAPIConverterContext;
        pathParameters: PathParameter[];
    }): void {
        for (const [name, parameter] of Object.entries(this.channel.parameters ?? {})) {
            const parameterObject = context.resolveMaybeReference<OpenAPIV3_1.ParameterObject>({
                schemaOrReference: parameter,
                breadcrumbs: this.breadcrumbs
            });
            if (parameterObject == null) {
                continue;
            }
            const parameterConverter = new ParameterConverter({
                context: this.context,
                breadcrumbs: this.breadcrumbs,
                parameter: {
                    ...parameterObject,
                    name,
                    in: "path",
                    description: parameterObject.description,
                    required: parameterObject.required ?? true
                },
                parameterNamePrefix: this.channelPath
            });
            const convertedParameter = parameterConverter.convert();
            if (convertedParameter != null) {
                this.inlinedTypes = { ...this.inlinedTypes, ...convertedParameter.inlinedTypes };
                if (convertedParameter.type === "path") {
                    pathParameters.push(convertedParameter.parameter);
                }
            }
        }
    }

    private convertHeaders({ context, headers }: { context: AsyncAPIConverterContext; headers: HttpHeader[] }): void {
        if (this.channel.bindings?.ws?.headers != null) {
            const required = this.channel.bindings.ws.headers.required ?? [];
            for (const [name, schema] of Object.entries(this.channel.bindings.ws.headers.properties ?? {})) {
                const resolvedHeader = context.resolveMaybeReference<OpenAPIV3.SchemaObject>({
                    schemaOrReference: schema,
                    breadcrumbs: [...this.breadcrumbs, name]
                });
                if (resolvedHeader == null) {
                    continue;
                }

                const parameterConverter = new ParameterConverter({
                    context: this.context,
                    breadcrumbs: [...this.breadcrumbs, name],
                    parameter: {
                        name,
                        in: "header",
                        required: required.includes(name),
                        schema: resolvedHeader,
                        description: "description" in resolvedHeader ? resolvedHeader.description : undefined
                    },
                    parameterNamePrefix: this.channelPath
                });

                const convertedParameter = parameterConverter.convert();
                if (convertedParameter != null && convertedParameter.type === "header") {
                    this.inlinedTypes = { ...this.inlinedTypes, ...convertedParameter.inlinedTypes };
                    headers.push(convertedParameter.parameter);
                }
            }
        }
    }

    /**
     * Resolves the effective server name by looking up the server in the spec
     * and checking for x-fern-server-name extension.
     */
    private resolveServerName(serverKey: string | undefined): string | undefined {
        if (serverKey == null) {
            return undefined;
        }
        const specServers = this.context.spec.servers;
        if (specServers != null && serverKey in specServers) {
            const server = specServers[serverKey];
            return AbstractServerConverter.getServerName(serverKey, server);
        }
        return serverKey;
    }

    private getOperationMethodName(operation: AsyncAPIV2.PublishEvent | AsyncAPIV2.SubscribeEvent): string | undefined {
        const sdkMethodNameExtension = new SdkMethodNameExtension({
            breadcrumbs: this.breadcrumbs,
            operation,
            context: this.context
        });
        return sdkMethodNameExtension.convert();
    }

    private convertBindingQueryParameters({
        context,
        queryParameters
    }: {
        context: AsyncAPIConverterContext;
        queryParameters: QueryParameter[];
    }): void {
        if (this.channel.bindings?.ws?.query != null) {
            const required = this.channel.bindings.ws.query.required ?? [];
            for (const [name, schema] of Object.entries(this.channel.bindings.ws.query.properties ?? {})) {
                const resolvedQuery = context.resolveMaybeReference<OpenAPIV3.SchemaObject>({
                    schemaOrReference: schema,
                    breadcrumbs: [...this.breadcrumbs, name]
                });
                if (resolvedQuery == null) {
                    continue;
                }

                const parameterConverter = new ParameterConverter({
                    context: this.context,
                    breadcrumbs: [...this.breadcrumbs, name],
                    parameter: {
                        name,
                        in: "query",
                        required: required.includes(name),
                        schema: resolvedQuery,
                        description: "description" in resolvedQuery ? resolvedQuery.description : undefined,
                        deprecated: resolvedQuery.deprecated ?? false
                    },
                    parameterNamePrefix: this.channelPath
                });

                const convertedParameter = parameterConverter.convert();
                if (convertedParameter != null && convertedParameter.type === "query") {
                    this.inlinedTypes = { ...this.inlinedTypes, ...convertedParameter.inlinedTypes };
                    queryParameters.push(convertedParameter.parameter);
                }
            }
        }
    }
}
