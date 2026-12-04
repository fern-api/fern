import { Audiences as ConfigAudiences } from "@fern-api/configuration";
import { assertNever, noop } from "@fern-api/core-utils";
import { isInlineRequestBody, RawSchemas } from "@fern-api/fern-definition-schema";
import {
    ContainerType,
    DeclaredServiceName,
    DeclaredTypeName,
    ErrorDeclaration,
    FernFilepath,
    FileUploadRequestProperty,
    HttpEndpoint,
    HttpRequestBody,
    HttpResponseBody,
    HttpService,
    MultipleBaseUrlsEnvironment,
    SingleBaseUrlEnvironment,
    TypeReference,
    Webhook,
    WebhookPayload,
    WebSocketChannel,
    WebSocketChannelId,
    WebSocketMessageBody
} from "@fern-api/ir-sdk";

import { IdGenerator } from "../utils/IdGenerator.js";
import { isReferencedWebhookPayloadSchema } from "../utils/isReferencedWebhookPayloadSchema.js";
import { FilteredIr, FilteredIrImpl } from "./FilteredIr.js";
import { getPropertiesByAudience } from "./getPropertiesByAudience.js";
import {
    AudienceId,
    ChannelNode,
    EndpointId,
    EndpointNode,
    EnvironmentId,
    ErrorId,
    ErrorNode,
    InlinedRequestPropertiesNode,
    InlinedRequestQueryParametersNode,
    InlinedWebhookPayloadPropertiesNode,
    ServiceId,
    SubpackageId,
    TypeId,
    TypeNode,
    TypePropertiesNode,
    WebhookId,
    WebhookNode
} from "./ids.js";

export class IrGraph {
    private types: Record<TypeId, TypeNode> = {};
    private properties: Record<TypeId, TypePropertiesNode> = {};
    private queryParameters: Record<EndpointId, InlinedRequestQueryParametersNode> = {};
    private requestProperties: Record<EndpointId, InlinedRequestPropertiesNode> = {};
    private webhookProperties: Record<WebhookId, InlinedWebhookPayloadPropertiesNode> = {};
    private errors: Record<TypeId, ErrorNode> = {};
    private endpoints: Record<EndpointId, EndpointNode> = {};
    private webhooks: Record<WebhookId, WebhookNode> = {};
    private channels: Record<WebSocketChannelId, ChannelNode> = {};
    private audiences: Audiences;
    private typesReferencedByService: Record<TypeId, Set<ServiceId>> = {};
    private environmentsNeededForAudience: Set<EnvironmentId> = new Set();
    private typesNeededForAudience: Set<TypeId> = new Set();
    private servicesNeededForAudience: Set<ServiceId> = new Set();
    private endpointsNeededForAudience: Set<EndpointId> = new Set();
    private webhooksNeededForAudience: Set<WebhookId> = new Set();
    private channelsNeededForAudience: Set<WebSocketChannelId> = new Set();
    private subpackagesNeededForAudience: Set<SubpackageId> = new Set();
    private schemaIdToGraphTypeId: Map<string, TypeId> = new Map();

    public constructor(audiences: ConfigAudiences) {
        this.audiences = audiencesFromConfig(audiences);
    }

    public addType({
        declaredTypeName,
        descendantTypeIds,
        descendantFilepaths,
        descendantTypeIdsByAudience,
        propertiesByAudience
    }: {
        declaredTypeName: DeclaredTypeName;
        descendantTypeIds: Set<string>;
        descendantTypeIdsByAudience: Record<AudienceId, Set<TypeId>>;
        propertiesByAudience: Record<AudienceId, Set<string>>;
        descendantFilepaths: Set<FernFilepath>;
    }): void {
        const typeId = IdGenerator.generateTypeId(declaredTypeName);
        const typeNode: TypeNode = {
            typeId,
            allDescendants: descendantTypeIds,
            descendantsByAudience: descendantTypeIdsByAudience,
            referencedSubpackages: descendantFilepaths
        };
        this.types[typeId] = typeNode;
        if (declaredTypeName.typeId != null && declaredTypeName.typeId !== typeId) {
            this.schemaIdToGraphTypeId.set(declaredTypeName.typeId, typeId);
        }
        if (this.typesReferencedByService[typeId] == null) {
            this.typesReferencedByService[typeId] = new Set();
        }
        this.properties[typeId] = {
            typeId,
            propertiesByAudience
        };
    }

    public markTypeForAudiences(declaredTypeName: DeclaredTypeName, audiences: string[]): void {
        const typeId = IdGenerator.generateTypeId(declaredTypeName);
        if (this.hasAudience(audiences)) {
            this.typesNeededForAudience.add(typeId);
            this.addSubpackages(declaredTypeName.fernFilepath);
            this.types[typeId]?.referencedSubpackages.forEach((fernFilePath) => {
                this.addSubpackages(fernFilePath);
            });
        }
    }

    public markEnvironmentForAudiences(
        environment: SingleBaseUrlEnvironment | MultipleBaseUrlsEnvironment,
        audiences: string[],
        // TODO: (rohin) this is brought in for backwards compatibility when no audiences are supplied to environments. Restore this when api/generators bumping.
        ignoreAudiences?: boolean
    ): void {
        if (environment) {
            if (this.hasAudience(audiences) || ignoreAudiences) {
                this.environmentsNeededForAudience.add(environment.id);
            }
        }
    }

    public getTypesReferencedByService(): Record<TypeId, Set<ServiceId>> {
        for (const endpoint of Object.values(this.endpoints)) {
            for (const typeId of endpoint.referencedTypes) {
                this.markTypeForService(typeId, endpoint.serviceId);
            }
        }
        return this.typesReferencedByService;
    }

    public addError(errorDeclaration: ErrorDeclaration): void {
        const errorId = IdGenerator.generateErrorId(errorDeclaration.name);
        const referencedTypes = new Set<TypeId>();
        const referencedSubpackages = new Set<FernFilepath>();
        if (errorDeclaration.type != null) {
            populateReferencesFromTypeReference(errorDeclaration.type, referencedTypes, referencedSubpackages);
        }
        const errorNode: ErrorNode = {
            errorId,
            referencedTypes,
            referencedSubpackages
        };
        this.errors[errorId] = errorNode;
    }

    public addEndpoint(
        service: HttpService,
        httpEndpoint: HttpEndpoint,
        rawEndpoint?: RawSchemas.HttpEndpointSchema
    ): void {
        const serviceId = IdGenerator.generateServiceId(service.name);
        const endpointId = httpEndpoint.id;
        const referencedTypes = new Set<TypeId>();
        const referencedErrors = new Set<ErrorId>();
        const referencedSubpackages = new Set<FernFilepath>();
        for (const header of [...service.headers, ...httpEndpoint.headers]) {
            populateReferencesFromTypeReference(header.valueType, referencedTypes, referencedSubpackages);
        }
        for (const pathParameter of [...service.pathParameters, ...httpEndpoint.pathParameters]) {
            populateReferencesFromTypeReference(pathParameter.valueType, referencedTypes, referencedSubpackages);
        }
        for (const queryParameter of httpEndpoint.queryParameters) {
            populateReferencesFromTypeReference(queryParameter.valueType, referencedTypes, referencedSubpackages);
        }
        if (rawEndpoint != null && rawEndpoint.request != null && typeof rawEndpoint.request !== "string") {
            const parametersByAudience = getPropertiesByAudience(rawEndpoint.request["query-parameters"] ?? {});

            this.queryParameters[endpointId] = {
                endpointId,
                parametersByAudience
            };
        }
        if (httpEndpoint.requestBody != null) {
            HttpRequestBody._visit(httpEndpoint.requestBody, {
                inlinedRequestBody: (inlinedRequestBody) => {
                    for (const extension of inlinedRequestBody.extends) {
                        populateReferencesFromTypeName(extension, referencedTypes, referencedSubpackages);
                    }
                    for (const property of inlinedRequestBody.properties) {
                        populateReferencesFromTypeReference(property.valueType, referencedTypes, referencedSubpackages);
                    }
                    if (
                        rawEndpoint != null &&
                        typeof rawEndpoint.request === "object" &&
                        typeof rawEndpoint.request.body === "object" &&
                        isInlineRequestBody(rawEndpoint.request.body)
                    ) {
                        const propertiesByAudience = getPropertiesByAudience(rawEndpoint.request.body.properties ?? {});
                        this.requestProperties[endpointId] = {
                            endpointId,
                            propertiesByAudience
                        };
                    }
                },
                reference: ({ requestBodyType }) => {
                    populateReferencesFromTypeReference(requestBodyType, referencedTypes, referencedSubpackages);
                },
                fileUpload: ({ properties }) => {
                    for (const property of properties) {
                        FileUploadRequestProperty._visit(property, {
                            file: noop,
                            bodyProperty: ({ valueType }) => {
                                populateReferencesFromTypeReference(valueType, referencedTypes, referencedSubpackages);
                            },
                            _other: () => {
                                throw new Error("Unknown FileUploadRequestProperty: " + property.type);
                            }
                        });
                    }
                },
                bytes: () => {
                    return;
                },
                _other: () => {
                    throw new Error("Unknown HttpRequestBody: " + httpEndpoint.requestBody?.type);
                }
            });
        }
        if (httpEndpoint.response?.body != null) {
            HttpResponseBody._visit(httpEndpoint.response.body, {
                fileDownload: noop,
                json: (jsonResponse) => {
                    populateReferencesFromTypeReference(
                        jsonResponse.responseBodyType,
                        referencedTypes,
                        referencedSubpackages
                    );
                },
                streaming: (streamingResponse) => {
                    streamingResponse._visit({
                        sse: (sse) =>
                            populateReferencesFromTypeReference(sse.payload, referencedTypes, referencedSubpackages),
                        json: (json) =>
                            populateReferencesFromTypeReference(json.payload, referencedTypes, referencedSubpackages),
                        text: noop,
                        _other: () => {
                            throw new Error("Unknown streamingResponse type: " + streamingResponse.type);
                        }
                    });
                },
                streamParameter: (response) => {
                    response.streamResponse._visit({
                        sse: (sse) =>
                            populateReferencesFromTypeReference(sse.payload, referencedTypes, referencedSubpackages),
                        json: (json) =>
                            populateReferencesFromTypeReference(json.payload, referencedTypes, referencedSubpackages),
                        text: noop,
                        _other: () => {
                            throw new Error("Unknown streamingResponse type: " + response.streamResponse.type);
                        }
                    });
                    if (response.nonStreamResponse.type === "json") {
                        populateReferencesFromTypeReference(
                            response.nonStreamResponse.value.responseBodyType,
                            referencedTypes,
                            referencedSubpackages
                        );
                    }
                },
                text: noop,
                bytes: noop,
                _other: () => {
                    throw new Error("Unknown HttpResponse: " + httpEndpoint.response?.body?.type);
                }
            });
        }
        httpEndpoint.errors.forEach((responseError) => {
            referencedErrors.add(IdGenerator.generateErrorId(responseError.error));
            referencedSubpackages.add(responseError.error.fernFilepath);
        });
        this.endpoints[endpointId] = {
            endpointId,
            serviceId,
            referencedTypes,
            referencedErrors,
            referencedSubpackages
        };
    }

    public markEndpointForAudience(
        declaredServiceName: DeclaredServiceName,
        httpEndpoints: HttpEndpoint[],
        audiences: AudienceId[]
    ): void {
        if (this.hasAudience(audiences)) {
            this.includeEndpoints(declaredServiceName, httpEndpoints);
        }
    }

    /**
     * Marks endpoints that neither they nor their service tag with audiences. They are kept only
     * when the audience filter includes untagged endpoints.
     */
    public markUntaggedEndpoints(declaredServiceName: DeclaredServiceName, httpEndpoints: HttpEndpoint[]): void {
        if (this.audiences.type === "filtered" && this.audiences.includeUntaggedEndpoints) {
            this.includeEndpoints(declaredServiceName, httpEndpoints);
        }
    }

    public getFilteredSubpackages(): Set<string> {
        return this.subpackagesNeededForAudience;
    }

    public getFilteredServices(): Set<ServiceId> {
        return this.servicesNeededForAudience;
    }

    public getFilteredEndpoints(): Set<EndpointId> {
        return this.endpointsNeededForAudience;
    }

    public getFilteredChannels(): Set<WebSocketChannelId> {
        return this.channelsNeededForAudience;
    }

    public getFilteredWebhooks(): Set<WebhookId> {
        return this.webhooksNeededForAudience;
    }

    public addWebhook(filepath: FernFilepath, webhook: Webhook, rawWebhook?: RawSchemas.WebhookSchema): void {
        const webhookId = webhook.id;
        if (webhookId == null) {
            return;
        }
        const referencedTypes = new Set<TypeId>();
        const referencedSubpackages = new Set<FernFilepath>();

        if (webhook.payload != null) {
            WebhookPayload._visit(webhook.payload, {
                inlinedPayload: (inlinedPayload) => {
                    for (const extension of inlinedPayload.extends) {
                        populateReferencesFromTypeName(extension, referencedTypes, referencedSubpackages);
                    }
                    for (const property of inlinedPayload.properties) {
                        populateReferencesFromTypeReference(property.valueType, referencedTypes, referencedSubpackages);
                    }
                    if (
                        rawWebhook?.payload != null &&
                        typeof rawWebhook.payload === "object" &&
                        !isReferencedWebhookPayloadSchema(rawWebhook.payload)
                    ) {
                        const propertiesByAudience = getPropertiesByAudience(rawWebhook.payload.properties ?? {});
                        this.webhookProperties[webhookId] = {
                            webhookId,
                            propertiesByAudience
                        };
                    }
                },
                reference: ({ payloadType }) => {
                    populateReferencesFromTypeReference(payloadType, referencedTypes, referencedSubpackages);
                },
                _other: () => {
                    throw new Error("Unknown WebhookPayload: " + webhook.payload?.type);
                }
            });
        }
        referencedSubpackages.add(filepath);
        this.webhooks[webhookId] = {
            webhookId,
            referencedTypes,
            referencedSubpackages
        };
    }

    public markWebhookForAudiences(filepath: FernFilepath, webhook: Webhook, audiences: AudienceId[]): void {
        const webhookId = webhook.id;
        if (webhookId == null) {
            return;
        }

        if (this.hasAudience(audiences)) {
            this.webhooksNeededForAudience.add(webhookId);
            this.addSubpackages(filepath);
        }
    }

    /**
     * Registers inline request body audience info for importers that don't pass a raw Fern
     * Definition (e.g. OpenAPI V3). Properties absent from every audience set are universal.
     */
    public markInlinedRequestPropertiesForAudiences(
        endpointId: EndpointId,
        propertiesByAudience: Record<AudienceId, Set<string>>
    ): void {
        this.requestProperties[endpointId] = { endpointId, propertiesByAudience };
    }

    public markQueryParametersForAudiences(
        endpointId: EndpointId,
        parametersByAudience: Record<AudienceId, Set<string>>
    ): void {
        this.queryParameters[endpointId] = { endpointId, parametersByAudience };
    }

    public markInlinedWebhookPayloadPropertiesForAudiences(
        webhookId: WebhookId,
        propertiesByAudience: Record<AudienceId, Set<string>>
    ): void {
        this.webhookProperties[webhookId] = { webhookId, propertiesByAudience };
    }

    public addChannel(
        filepath: FernFilepath,
        channelId: string,
        channel: WebSocketChannel,
        rawChannel?: RawSchemas.WebSocketChannelSchema
    ): void {
        if (channelId == null) {
            return;
        }
        const referencedTypes = new Set<TypeId>();
        const referencedSubpackages = new Set<FernFilepath>();

        for (const message of channel.messages) {
            WebSocketMessageBody._visit(message.body, {
                reference: ({ bodyType }) => {
                    populateReferencesFromTypeReference(bodyType, referencedTypes, referencedSubpackages);
                },
                inlinedBody: (inlinedBody) => {
                    for (const extension of inlinedBody.extends) {
                        populateReferencesFromTypeName(extension, referencedTypes, referencedSubpackages);
                    }
                    for (const property of inlinedBody.properties) {
                        populateReferencesFromTypeReference(property.valueType, referencedTypes, referencedSubpackages);
                    }
                },
                _other: () => undefined
            });
        }

        for (const parameter of channel.queryParameters) {
            populateReferencesFromTypeReference(parameter.valueType, referencedTypes, referencedSubpackages);
        }

        referencedSubpackages.add(filepath);
        this.channels[channelId] = {
            channelId,
            referencedTypes,
            referencedSubpackages
        };
    }

    public markChannelForAudiences(
        filepath: FernFilepath,
        channelId: WebSocketChannelId,
        audiences: AudienceId[]
    ): void {
        if (channelId == null) {
            return;
        }

        if (this.hasAudience(audiences)) {
            this.channelsNeededForAudience.add(channelId);
            this.addSubpackages(filepath);
        }
    }

    public build(): FilteredIr {
        const typeIds = new Set<TypeId>();
        const errorIds = new Set<ErrorId>();

        for (const endpointId of this.endpointsNeededForAudience.keys()) {
            const endpointNode = this.getEndpointNode(endpointId);
            for (const errorId of endpointNode.referencedErrors) {
                if (errorIds.has(errorId)) {
                    continue;
                }
                errorIds.add(errorId);
                const errorNode = this.getErrorNode(errorId);
                this.addReferencedTypes(typeIds, errorNode.referencedTypes);
            }
            this.addReferencedTypes(typeIds, endpointNode.referencedTypes);
        }
        this.addReferencedTypes(typeIds, this.typesNeededForAudience);

        for (const webhookId of this.webhooksNeededForAudience.keys()) {
            const webhookNode = this.getWebhookNode(webhookId);
            this.addReferencedTypes(typeIds, webhookNode.referencedTypes);
        }

        for (const channelId of this.channelsNeededForAudience.keys()) {
            const channelNode = this.getChannelNode(channelId);
            this.addReferencedTypes(typeIds, channelNode.referencedTypes);
        }

        // Property filtering is exclusion-based: drop only if declared audiences don't overlap.
        const excludedProperties: Record<TypeId, Set<string> | undefined> = {};
        const excludedRequestProperties: Record<EndpointId, Set<string> | undefined> = {};
        const excludedQueryParameters: Record<EndpointId, Set<string> | undefined> = {};
        const excludedWebhookPayloadProperties: Record<WebhookId, Set<string> | undefined> = {};

        if (this.audiences.type === "filtered") {
            const activeAudiences = this.audiences.audiences;

            for (const [typeId, typePropertiesNode] of Object.entries(this.properties)) {
                if (!typeIds.has(typeId)) {
                    continue;
                }
                excludedProperties[typeId] = computeExcludedKeys(
                    typePropertiesNode.propertiesByAudience,
                    activeAudiences
                );
            }

            for (const [endpointId, requestPropertiesNode] of Object.entries(this.requestProperties)) {
                if (!this.endpointsNeededForAudience.has(endpointId)) {
                    continue;
                }
                excludedRequestProperties[endpointId] = computeExcludedKeys(
                    requestPropertiesNode.propertiesByAudience,
                    activeAudiences
                );
            }

            for (const [endpointId, queryParametersNode] of Object.entries(this.queryParameters)) {
                if (!this.endpointsNeededForAudience.has(endpointId)) {
                    continue;
                }
                excludedQueryParameters[endpointId] = computeExcludedKeys(
                    queryParametersNode.parametersByAudience,
                    activeAudiences
                );
            }

            for (const [webhookId, webhookPaylodPropertiesNode] of Object.entries(this.webhookProperties)) {
                if (!this.webhooksNeededForAudience.has(webhookId)) {
                    continue;
                }
                excludedWebhookPayloadProperties[webhookId] = computeExcludedKeys(
                    webhookPaylodPropertiesNode.propertiesByAudience,
                    activeAudiences
                );
            }
        }

        return new FilteredIrImpl({
            types: typeIds,
            excludedProperties,
            errors: errorIds,
            excludedRequestProperties,
            excludedQueryParameters,
            environments: this.environmentsNeededForAudience,
            services: this.servicesNeededForAudience,
            endpoints: this.endpointsNeededForAudience,
            webhooks: this.webhooksNeededForAudience,
            excludedWebhookPayloadProperties,
            subpackages: this.subpackagesNeededForAudience,
            channels: this.channelsNeededForAudience
        });
    }

    private markTypeForService(typeId: TypeId, serviceId: ServiceId): void {
        const types = (this.typesReferencedByService[typeId] ??= new Set());
        if (types.has(serviceId)) {
            return;
        }

        types.add(serviceId);

        const typeNode = this.getTypeNode(typeId);
        for (const descendantTypeId of typeNode.allDescendants) {
            this.markTypeForService(this.resolveTypeId(descendantTypeId), serviceId);
        }
    }

    private resolveTypeId(id: TypeId): TypeId {
        return this.schemaIdToGraphTypeId.get(id) ?? id;
    }

    /**
     * BFS the type-dependency graph and add every transitively-reachable type
     * to `types`. The walk must be recursive: an outer type's `allDescendants`
     * may only list its direct dependencies (e.g. when a property uses `$ref`
     * to another component schema, the outer type's referencedTypes contains
     * the ref target but not the target's own inline-object descendants), so a
     * single-level pass would silently drop deeper named types and they would
     * later render as `any` in the docs.
     */
    private addReferencedTypes(types: Set<TypeId>, typesToAdd: Set<TypeId>): void {
        const queue: TypeId[] = [...typesToAdd];

        while (queue.length > 0) {
            const typeId = queue.pop();
            if (typeId == null || types.has(typeId)) {
                continue;
            }
            types.add(typeId);
            const typeNode = this.getTypeNode(typeId);

            const enqueueDescendant = (descendantTypeId: TypeId): void => {
                const resolved = this.resolveTypeId(descendantTypeId);
                if (!types.has(resolved)) {
                    queue.push(resolved);
                }
            };

            if (this.audiences.type === "filtered") {
                for (const audienceId of this.audiences.audiences) {
                    const descendantsForAudience = typeNode.descendantsByAudience[audienceId];
                    if (descendantsForAudience != null) {
                        descendantsForAudience.forEach(enqueueDescendant);
                    } else {
                        typeNode.allDescendants.forEach(enqueueDescendant);
                        break;
                    }
                }
            } else {
                typeNode.allDescendants.forEach(enqueueDescendant);
            }
        }
    }

    private getTypeNode(typeId: TypeId): TypeNode {
        const typeNode = this.types[typeId];
        if (typeNode == null) {
            throw new Error(`Failed to find type node with id ${typeId}`);
        }
        return typeNode;
    }

    private getErrorNode(errorId: ErrorId): ErrorNode {
        const errorNode = this.errors[errorId];
        if (errorNode == null) {
            throw new Error(`Failed to find error node with id ${errorId}`);
        }
        return errorNode;
    }

    private getEndpointNode(endpointId: EndpointId): EndpointNode {
        const endpointNode = this.endpoints[endpointId];
        if (endpointNode == null) {
            throw new Error(`Failed to find endpoint node with id ${endpointId}`);
        }
        return endpointNode;
    }

    private getWebhookNode(webhookId: WebhookId): WebhookNode {
        const webhookNode = this.webhooks[webhookId];
        if (webhookNode == null) {
            throw new Error(`Failed to find webhook node with id ${webhookId}`);
        }
        return webhookNode;
    }

    private getChannelNode(channelId: WebSocketChannelId): ChannelNode {
        const channelNode = this.channels[channelId];
        if (channelNode == null) {
            throw new Error(`Failed to find channel node with id ${channelId}`);
        }
        return channelNode;
    }

    public hasNoAudiences(): boolean {
        return this.audiences.type === "none";
    }

    private hasAudience(audiences: AudienceId[]): boolean {
        const configuredAudiences = this.audiences;
        switch (configuredAudiences.type) {
            case "none":
                return true;
            case "filtered":
                return audiences.some((audienceId) => configuredAudiences.audiences.has(audienceId));
            default:
                assertNever(configuredAudiences);
        }
    }

    private includeEndpoints(declaredServiceName: DeclaredServiceName, httpEndpoints: HttpEndpoint[]): void {
        const serviceId = IdGenerator.generateServiceId(declaredServiceName);
        this.servicesNeededForAudience.add(serviceId);
        httpEndpoints.forEach((httpEndpoint) => {
            const endpointId = httpEndpoint.id;
            this.endpointsNeededForAudience.add(endpointId);
            this.endpoints[endpointId]?.referencedSubpackages.forEach((fernFilePath) => {
                this.addSubpackages(fernFilePath);
            });
        });
        this.addSubpackages(declaredServiceName.fernFilepath);
    }

    private addSubpackages(fernFilePath: FernFilepath): void {
        for (let i = 1; i <= fernFilePath.allParts.length; ++i) {
            const packageFilePath = {
                ...fernFilePath,
                allParts: fernFilePath.allParts.slice(0, i)
            };
            this.subpackagesNeededForAudience.add(IdGenerator.generateSubpackageId(packageFilePath));
        }
    }
}

type Audiences = NoAudience | FilteredAudiences;

interface NoAudience {
    type: "none";
}

interface FilteredAudiences {
    type: "filtered";
    audiences: Set<string>;
    includeUntaggedEndpoints: boolean;
}

/**
 * Excludes keys whose declared audiences do not overlap `activeAudiences`. Keys absent
 * from `keysByAudience` are untagged (universal) and never excluded.
 */
function computeExcludedKeys(
    keysByAudience: Record<AudienceId, Set<string>>,
    activeAudiences: Set<AudienceId>
): Set<string> {
    const matched = new Set<string>();
    for (const audience of activeAudiences) {
        keysByAudience[audience]?.forEach((key) => matched.add(key));
    }
    const excluded = new Set<string>();
    for (const keys of Object.values(keysByAudience)) {
        keys.forEach((key) => {
            if (!matched.has(key)) {
                excluded.add(key);
            }
        });
    }
    return excluded;
}

function audiencesFromConfig(configAudiences: ConfigAudiences): Audiences {
    switch (configAudiences.type) {
        case "all":
            return { type: "none" };
        case "select":
            return {
                type: "filtered",
                audiences: new Set(configAudiences.audiences),
                includeUntaggedEndpoints: configAudiences.includeUntaggedEndpoints ?? false
            };
        default:
            assertNever(configAudiences);
    }
}

function populateReferencesFromTypeReference(
    typeReference: TypeReference,
    referencedTypes: Set<TypeId>,
    referencedSubpackages: Set<FernFilepath>
) {
    TypeReference._visit(typeReference, {
        container: (containerType) => {
            populateReferencesFromContainer(containerType, referencedTypes, referencedSubpackages);
        },
        named: (declaredTypeName) => {
            populateReferencesFromTypeName(declaredTypeName, referencedTypes, referencedSubpackages);
        },
        primitive: noop,
        unknown: noop,
        _other: noop
    });
}

function populateReferencesFromTypeName(
    typeName: DeclaredTypeName,
    referencedTypes: Set<TypeId>,
    referencedSubpackages: Set<FernFilepath>
) {
    referencedTypes.add(IdGenerator.generateTypeId(typeName));
    referencedSubpackages.add(typeName.fernFilepath);
}

function populateReferencesFromContainer(
    containerType: ContainerType,
    referencedTypes: Set<TypeId>,
    referencedSubpackages: Set<FernFilepath>
) {
    ContainerType._visit(containerType, {
        list: (listType) => {
            populateReferencesFromTypeReference(listType, referencedTypes, referencedSubpackages);
        },
        map: (mapType) => {
            populateReferencesFromTypeReference(mapType.keyType, referencedTypes, referencedSubpackages);
            populateReferencesFromTypeReference(mapType.valueType, referencedTypes, referencedSubpackages);
        },
        optional: (optionalType) => {
            populateReferencesFromTypeReference(optionalType, referencedTypes, referencedSubpackages);
        },
        nullable: (nullableType) => {
            populateReferencesFromTypeReference(nullableType, referencedTypes, referencedSubpackages);
        },
        set: (setType) => {
            populateReferencesFromTypeReference(setType, referencedTypes, referencedSubpackages);
        },
        literal: noop,
        _other: noop
    });
}
