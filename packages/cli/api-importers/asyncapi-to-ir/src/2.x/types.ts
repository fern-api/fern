import { OpenAPIV3 } from "openapi-types";

import { ChannelId, MessageId } from "../sharedTypes.js";

export interface DocumentV2 {
    asyncapi: string;
    info?: { version?: string };
    servers?: Record<string, ServerV2>;
    channels?: Record<ChannelId, ChannelV2>;
    components?: {
        schemas?: Record<string, OpenAPIV3.SchemaObject>;
        messages?: Record<MessageId, MessageV2>;
        securitySchemes?: Record<string, OpenAPIV3.SecuritySchemeObject>;
    };
    tags?: Tag[];
}

export interface ServerV2 {
    name: string;
    url: string;
    protocol: string;
    security?: Array<Record<string, string[]>>;
}

export interface ChannelV2 {
    address?: string;
    bindings?: Bindings;
    publish?: PublishEvent;
    subscribe?: SubscribeEvent;
    servers?: string[];
    parameters?: Record<string, OpenAPIV3.ReferenceObject | OpenAPIV3.ParameterObject>;
    description?: string;
}

export interface Tag {
    name: string;
    description?: string;
    externalDocs?: OpenAPIV3.ExternalDocumentationObject;
}

export interface Bindings {
    ws?: WebSocketBindings;
    kafka?: Record<string, unknown>;
}

export interface WebSocketBindings {
    /* An OpenAPIV3 object where each property is a header */
    headers?: OpenAPIV3.SchemaObject;
    /* An OpenAPIV3 object where each property is a query parameter */
    query?: OpenAPIV3.SchemaObject;
}

export interface MessageV2 {
    messageId: string;
    name?: string;
    title?: string;
    summary?: string;
    headers?: OpenAPIV3.ReferenceObject | OpenAPIV3.SchemaObject;
    bindings?: {
        kafka?: Record<string, unknown>;
    };
    payload: OpenAPIV3.ReferenceObject | OpenAPIV3.SchemaObject;
}

export interface PublishEvent {
    description?: string;
    operationId?: string;
    message: OpenAPIV3.SchemaObject | MessageV2;
}

export interface SubscribeEvent {
    description?: string;
    operationId?: string;
    message: OpenAPIV3.SchemaObject | MessageV2;
}
