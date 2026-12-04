import type { DeclaredServiceName, HttpEndpoint, HttpService } from "@fern-api/ir-sdk";

import { IrGraph } from "../filtered-ir/IrGraph.js";

const serviceName = {
    fernFilepath: { allParts: [], packagePath: [], file: undefined }
} as unknown as DeclaredServiceName;

const service = { name: serviceName, headers: [], pathParameters: [] } as unknown as HttpService;

function endpoint(id: string): HttpEndpoint {
    return {
        id,
        headers: [],
        pathParameters: [],
        queryParameters: [],
        requestBody: undefined,
        response: undefined,
        errors: []
    } as unknown as HttpEndpoint;
}

function graphWithEndpoints(audiences: ConstructorParameters<typeof IrGraph>[0], ids: string[]): IrGraph {
    const graph = new IrGraph(audiences);
    for (const id of ids) {
        graph.addEndpoint(service, endpoint(id));
    }
    return graph;
}

describe("IrGraph untagged endpoints", () => {
    it("drops an untagged endpoint under an audience filter by default", () => {
        const graph = graphWithEndpoints({ type: "select", audiences: ["public"] }, ["untagged"]);
        graph.markUntaggedEndpoints(serviceName, [endpoint("untagged")]);
        expect(graph.build().hasEndpoint(endpoint("untagged"))).toBe(false);
    });

    it("does not admit endpoints marked with an empty audience list", () => {
        const graph = graphWithEndpoints({ type: "select", audiences: ["public"], includeUntaggedEndpoints: true }, [
            "internal"
        ]);
        graph.markEndpointForAudience(serviceName, [endpoint("internal")], []);
        expect(graph.build().hasEndpoint(endpoint("internal"))).toBe(false);
    });

    it("keeps an untagged endpoint when includeUntaggedEndpoints is set", () => {
        const graph = graphWithEndpoints({ type: "select", audiences: ["public"], includeUntaggedEndpoints: true }, [
            "untagged",
            "internal",
            "public"
        ]);
        graph.markUntaggedEndpoints(serviceName, [endpoint("untagged")]);
        graph.markEndpointForAudience(serviceName, [endpoint("internal")], ["internal"]);
        graph.markEndpointForAudience(serviceName, [endpoint("public")], ["public"]);
        const filtered = graph.build();
        expect(filtered.hasEndpoint(endpoint("untagged"))).toBe(true);
        expect(filtered.hasEndpoint(endpoint("internal"))).toBe(false);
        expect(filtered.hasEndpoint(endpoint("public"))).toBe(true);
    });

    it("keeps an untagged endpoint when the group selects no audiences", () => {
        const graph = graphWithEndpoints({ type: "select", audiences: [], includeUntaggedEndpoints: true }, [
            "untagged"
        ]);
        graph.markUntaggedEndpoints(serviceName, [endpoint("untagged")]);
        expect(graph.build().hasEndpoint(endpoint("untagged"))).toBe(true);
    });
});
