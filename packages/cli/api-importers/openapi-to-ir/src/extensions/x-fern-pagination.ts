import { AbstractConverterContext, AbstractExtension } from "@fern-api/v3-importer-commons";
import { OpenAPIV3 } from "openapi-types";
import { z } from "zod";

import {
    CursorPaginationExtensionSchema,
    OffsetPaginationExtensionSchema,
    PaginationExtensionSchema,
    PathPaginationExtensionSchema,
    UriPaginationExtensionSchema
} from "../schemas/PaginationSchema.js";

const REQUEST_PREFIX = "$request.";
const RESPONSE_PREFIX = "$response.";

export declare namespace FernPaginationExtension {
    export interface Args extends AbstractExtension.Args {
        operation: object;
        document: OpenAPIV3.Document;
    }

    export type Output =
        | {
              type: "cursor";
              cursor: string;
              nextCursor: string;
              results: string;
          }
        | {
              type: "offset";
              offset: string;
              results: string;
              step: string | undefined;
              hasNextPage: string | undefined;
              total: string | undefined;
              start: string | undefined;
          }
        | {
              type: "uri";
              nextUri: string;
              results: string;
          }
        | {
              type: "path";
              nextPath: string;
              results: string;
          };
}

export class FernPaginationExtension extends AbstractExtension<FernPaginationExtension.Output> {
    private readonly operation: object;
    private readonly document: OpenAPIV3.Document;
    public readonly key = "x-fern-pagination";

    constructor({ breadcrumbs, operation, document, context }: FernPaginationExtension.Args) {
        super({ breadcrumbs, context });
        this.operation = operation;
        this.document = document;
    }

    public convert(): FernPaginationExtension.Output | undefined {
        const extensionValue = this.getExtensionValue(this.operation);
        if (extensionValue == null) {
            return undefined;
        }

        const result = PaginationExtensionSchema.safeParse(extensionValue);
        if (!result.success) {
            this.context.errorCollector.collect({
                message: `Invalid x-fern-pagination extension: ${result.error.message}`,
                path: this.breadcrumbs
            });
            return undefined;
        }

        if (typeof result.data === "boolean") {
            const topLevelPagination = this.getExtensionValue(this.document);
            if (topLevelPagination == null) {
                return undefined;
            }
            if (typeof topLevelPagination === "boolean") {
                this.context.errorCollector.collect({
                    message:
                        "Global pagination extension is a boolean, expected an object. Only endpoints may declare a boolean for x-fern-pagination.",
                    path: this.breadcrumbs
                });
                return undefined;
            }
            const result = PaginationExtensionSchema.safeParse(topLevelPagination);
            if (!result.success) {
                this.context.errorCollector.collect({
                    message: `Invalid x-fern-pagination extension: ${result.error.message}`,
                    path: this.breadcrumbs
                });
                return undefined;
            }
            if (typeof result.data === "boolean") {
                this.context.errorCollector.collect({
                    message: "Global pagination extension is a boolean, expected an object.",
                    path: this.breadcrumbs
                });
                return undefined;
            }
            return this.convertPaginationConfig({ config: result.data });
        }

        if (typeof result.data === "boolean") {
            this.context.errorCollector.collect({
                message: "Pagination extension is a boolean with no global configuration.",
                path: this.breadcrumbs
            });
            return undefined;
        }

        return this.convertPaginationConfig({ config: result.data });
    }

    private convertPaginationConfig({
        config
    }: {
        config:
            | z.infer<typeof CursorPaginationExtensionSchema>
            | z.infer<typeof OffsetPaginationExtensionSchema>
            | z.infer<typeof UriPaginationExtensionSchema>
            | z.infer<typeof PathPaginationExtensionSchema>;
    }): FernPaginationExtension.Output {
        const maybeCursorPagination = config as z.infer<typeof CursorPaginationExtensionSchema>;
        if ("cursor" in maybeCursorPagination) {
            return {
                type: "cursor",
                cursor: AbstractConverterContext.maybeTrimPrefix(maybeCursorPagination.cursor, REQUEST_PREFIX),
                nextCursor: AbstractConverterContext.maybeTrimPrefix(
                    maybeCursorPagination.next_cursor,
                    RESPONSE_PREFIX
                ),
                results: AbstractConverterContext.maybeTrimPrefix(maybeCursorPagination.results, RESPONSE_PREFIX)
            };
        }

        const maybeUriPagination = config as z.infer<typeof UriPaginationExtensionSchema>;
        if ("next_uri" in maybeUriPagination) {
            return {
                type: "uri",
                nextUri: AbstractConverterContext.maybeTrimPrefix(maybeUriPagination.next_uri, RESPONSE_PREFIX),
                results: AbstractConverterContext.maybeTrimPrefix(maybeUriPagination.results, RESPONSE_PREFIX)
            };
        }

        const maybePathPagination = config as z.infer<typeof PathPaginationExtensionSchema>;
        if ("next_path" in maybePathPagination) {
            return {
                type: "path",
                nextPath: AbstractConverterContext.maybeTrimPrefix(maybePathPagination.next_path, RESPONSE_PREFIX),
                results: AbstractConverterContext.maybeTrimPrefix(maybePathPagination.results, RESPONSE_PREFIX)
            };
        }

        const offsetPagination = config as z.infer<typeof OffsetPaginationExtensionSchema>;
        return {
            type: "offset",
            offset: AbstractConverterContext.maybeTrimPrefix(offsetPagination.offset, REQUEST_PREFIX),
            results: AbstractConverterContext.maybeTrimPrefix(offsetPagination.results, RESPONSE_PREFIX),
            step:
                offsetPagination.step != null
                    ? AbstractConverterContext.maybeTrimPrefix(offsetPagination.step, REQUEST_PREFIX)
                    : undefined,
            hasNextPage:
                offsetPagination["has-next-page"] != null
                    ? AbstractConverterContext.maybeTrimPrefix(offsetPagination["has-next-page"], RESPONSE_PREFIX)
                    : undefined,
            total:
                offsetPagination.total != null
                    ? AbstractConverterContext.maybeTrimPrefix(offsetPagination.total, RESPONSE_PREFIX)
                    : undefined,
            start:
                offsetPagination.start != null
                    ? AbstractConverterContext.maybeTrimPrefix(offsetPagination.start, RESPONSE_PREFIX)
                    : undefined
        };
    }
}
