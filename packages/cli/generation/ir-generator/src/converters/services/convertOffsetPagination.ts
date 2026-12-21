import { RawSchemas } from "@fern-api/fern-definition-schema";
import { Pagination } from "@fern-api/ir-sdk";

import { FernFileContext } from "../../FernFileContext.js";
import { PropertyResolver } from "../../resolvers/PropertyResolver.js";
import { OffsetPaginationPropertyComponents } from "./convertPaginationUtils.js";

export function convertOffsetPagination({
    propertyResolver,
    file,
    endpointName,
    endpointSchema,
    paginationPropertyComponents
}: {
    propertyResolver: PropertyResolver;
    file: FernFileContext;
    endpointName: string;
    endpointSchema: RawSchemas.HttpEndpointSchema;
    paginationPropertyComponents: OffsetPaginationPropertyComponents;
}): Pagination | undefined {
    return Pagination.offset({
        page: propertyResolver.resolveRequestPropertyOrThrow({
            file,
            endpoint: endpointName,
            propertyComponents: paginationPropertyComponents.offset
        }),
        results: propertyResolver.resolveResponsePropertyOrThrow({
            file,
            endpoint: endpointName,
            propertyComponents: paginationPropertyComponents.results
        }),
        step:
            paginationPropertyComponents.step != null
                ? propertyResolver.resolveRequestPropertyOrThrow({
                      file,
                      endpoint: endpointName,
                      propertyComponents: paginationPropertyComponents.step
                  })
                : undefined,
        hasNextPage:
            paginationPropertyComponents.hasNextPage != null
                ? propertyResolver.resolveResponsePropertyOrThrow({
                      file,
                      endpoint: endpointName,
                      propertyComponents: paginationPropertyComponents.hasNextPage
                  })
                : undefined,
        total:
            paginationPropertyComponents.total != null
                ? propertyResolver.resolveResponsePropertyOrThrow({
                      file,
                      endpoint: endpointName,
                      propertyComponents: paginationPropertyComponents.total
                  })
                : undefined,
        start:
            paginationPropertyComponents.start != null
                ? propertyResolver.resolveResponsePropertyOrThrow({
                      file,
                      endpoint: endpointName,
                      propertyComponents: paginationPropertyComponents.start
                  })
                : undefined
    });
}
