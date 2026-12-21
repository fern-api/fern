import { AbsoluteFilePath, join, RelativeFilePath } from "@fern-api/fs-utils";
import { OSSWorkspace } from "@fern-api/lazy-fern-workspace";
import { createMockTaskContext } from "@fern-api/task-context";
import { loadAPIWorkspace } from "@fern-api/workspace-loader";
import assert from "assert";

import { convertIrToFdrApi } from "../convertIrToFdrApi.js";

const EMPTY_SNIPPETS_CONFIG = {
    typescriptSdk: undefined,
    pythonSdk: undefined,
    javaSdk: undefined,
    rubySdk: undefined,
    goSdk: undefined,
    csharpSdk: undefined,
    phpSdk: undefined,
    swiftSdk: undefined,
    rustSdk: undefined
};

async function runKafkaFixture(fixtureName: string) {
    const context = createMockTaskContext();
    const workspace = await loadAPIWorkspace({
        absolutePathToWorkspace: join(AbsoluteFilePath.of(__dirname), RelativeFilePath.of(`fixtures/${fixtureName}`)),
        context,
        cliVersion: "0.0.0",
        workspaceName: fixtureName
    });

    assert(workspace.didSucceed, `Expected workspace ${fixtureName} to load successfully`);

    if (!(workspace.workspace instanceof OSSWorkspace)) {
        throw new Error(`Expected OSSWorkspace, got ${workspace.workspace.constructor.name}`);
    }

    const ir = await workspace.workspace.getIntermediateRepresentation({
        context,
        audiences: { type: "all" },
        enableUniqueErrorsPerEndpoint: true,
        generateV1Examples: false,
        logWarnings: false
    });

    const fdr = await convertIrToFdrApi({
        ir,
        snippetsConfig: EMPTY_SNIPPETS_CONFIG,
        playgroundConfig: { oauth: true },
        context
    });

    return { ir, fdr };
}

function getAllWebsockets(fdr: Awaited<ReturnType<typeof convertIrToFdrApi>>) {
    return [
        ...(fdr.rootPackage.websockets ?? []),
        ...Object.values(fdr.subpackages).flatMap((subpackage) => subpackage.websockets ?? [])
    ];
}

describe("Kafka AsyncAPI ingestion (FERNDOC-982 / FERNDOC-983)", () => {
    it("ingests Kafka AsyncAPI 2.6 spec into IR and FDR", async () => {
        const { ir, fdr } = await runKafkaFixture("kafka-asyncapi-v2");

        expect(Object.keys(ir.websocketChannels ?? {})).toHaveLength(2);
        const channels = getAllWebsockets(fdr);
        expect(channels).toHaveLength(2);

        const ordersChannel = channels.find((c) => c.name === "orders.created.v1");
        expect(ordersChannel).toBeDefined();
        expect((ordersChannel as Record<string, unknown>)?.protocol).toBe("kafka");
        expect(ordersChannel?.includeInApiExplorer).toBeUndefined();
        expect(ordersChannel?.path.parts).toEqual([{ type: "literal", value: "orders.created.v1" }]);
        expect(ordersChannel?.environments.map((e) => e.baseUrl)).toEqual([
            "kafka-secure://kafka-prod.retail.example.com:9093",
            "kafka://kafka-stg.retail.example.com:9092"
        ]);

        await expect(fdr).toMatchFileSnapshot("__snapshots__/kafka-asyncapi-v2-fdr.snap");
    });

    it("ingests Kafka AsyncAPI 3.0 spec into IR and FDR", async () => {
        const { ir, fdr } = await runKafkaFixture("kafka-asyncapi-v3");

        expect(Object.keys(ir.websocketChannels ?? {})).toHaveLength(2);
        const channels = getAllWebsockets(fdr);
        expect(channels).toHaveLength(2);

        const ordersChannel = channels.find((c) => c.name === "orders.created.v1");
        expect(ordersChannel).toBeDefined();
        expect((ordersChannel as Record<string, unknown>)?.protocol).toBe("kafka");
        expect(ordersChannel?.includeInApiExplorer).toBeUndefined();
        expect(ordersChannel?.path.parts).toEqual([{ type: "literal", value: "orders.created.v1" }]);
        expect(ordersChannel?.environments.map((e) => e.baseUrl)).toEqual([
            "kafka-secure://kafka-prod.retail.example.com:9093",
            "kafka://kafka-stg.retail.example.com:9092"
        ]);

        const inventoryChannel = channels.find((c) => c.name === "inventory.stock-updated.v1");
        expect(inventoryChannel?.messages).toHaveLength(2);
        expect(inventoryChannel?.messages.map((m) => m.type)).toEqual([
            "consumeInventoryEvents_stockAdjusted",
            "consumeInventoryEvents_stockReserved"
        ]);
        expect(inventoryChannel?.messages.map((m) => m.displayName)).toEqual(["Stock Adjusted", "Stock Reserved"]);

        await expect(fdr).toMatchFileSnapshot("__snapshots__/kafka-asyncapi-v3-fdr.snap");
    });

    it("resolves namespaced AsyncAPI 3.0 message payload types into FDR types", async () => {
        const { fdr } = await runKafkaFixture("kafka-asyncapi-v3-namespaced");

        const channels = getAllWebsockets(fdr);
        expect(channels).toHaveLength(2);

        for (const channel of channels) {
            expect(channel.messages.length).toBeGreaterThan(0);
            for (const message of channel.messages) {
                assert(message.body.type === "reference", `Expected reference body for ${message.type}`);
                assert(
                    message.body.value.type === "id",
                    `Expected named id bodyType for ${message.type}, got ${message.body.value.type}`
                );
                expect(message.body.value.value).toMatch(/^events:/);
                expect(fdr.types[message.body.value.value]).toBeDefined();
            }
            expect(channel.examples.length).toBeGreaterThan(0);
            expect(channel.examples[0]?.messages.length).toBeGreaterThan(0);
        }
    });
});
