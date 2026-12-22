import { isMap, isScalar, isSeq, parseDocument, type YAMLMap } from "yaml";

export type AddDomainResult =
    | { type: "added"; text: string; instanceUrl: string }
    | { type: "already-present"; instanceUrl: string }
    | { type: "no-instances" }
    | { type: "ambiguous"; instanceUrls: string[] }
    | { type: "instance-not-found"; instanceUrl: string }
    | { type: "invalid-domain"; domain: string };

// A bare hostname: labels of letters/digits/hyphens separated by dots, no scheme, path, or whitespace.
const HOSTNAME = /^(?=.{1,253}$)(?!-)[A-Za-z0-9-]{1,63}(?<!-)(\.(?!-)[A-Za-z0-9-]{1,63}(?<!-))+$/;

/**
 * Adds `domain` to the `custom-domain` of an instance in a docs.yml, preserving comments and formatting
 * (via the `yaml` document API). Returns a tagged result the command maps to output; it does not touch
 * the filesystem, which keeps the edit logic unit-testable.
 */
export function addDomainToDocsYml(
    yamlText: string,
    { domain, instanceUrl }: { domain: string; instanceUrl?: string }
): AddDomainResult {
    if (!HOSTNAME.test(domain)) {
        return { type: "invalid-domain", domain };
    }

    const doc = parseDocument(yamlText);
    // A standalone docs.yml has top-level `instances`; docs inlined in fern.yml nests them under `docs`.
    const topLevel = doc.get("instances", true);
    const instances = isSeq(topLevel) ? topLevel : doc.getIn(["docs", "instances"], true);
    if (!isSeq(instances) || instances.items.length === 0) {
        return { type: "no-instances" };
    }
    const instanceMaps = instances.items.filter((item): item is YAMLMap => isMap(item));

    let target: YAMLMap | undefined;
    if (instanceUrl != null) {
        target = instanceMaps.find((map) => map.get("url") === instanceUrl);
        if (target == null) {
            return { type: "instance-not-found", instanceUrl };
        }
    } else if (instanceMaps.length === 1) {
        target = instanceMaps[0];
    } else {
        return { type: "ambiguous", instanceUrls: instanceMaps.map((map) => String(map.get("url"))) };
    }
    if (target == null) {
        return { type: "no-instances" };
    }

    const url = String(target.get("url"));
    const existing: unknown = target.get("custom-domain", true);
    if (existing == null) {
        target.set("custom-domain", domain);
    } else if (isScalar(existing)) {
        if (existing.value === domain) {
            return { type: "already-present", instanceUrl: url };
        }
        target.set("custom-domain", doc.createNode([existing.value, domain]));
    } else if (isSeq(existing)) {
        const values = existing.items.map((item) => (isScalar(item) ? item.value : undefined));
        if (values.includes(domain)) {
            return { type: "already-present", instanceUrl: url };
        }
        existing.add(domain);
    }

    return { type: "added", text: doc.toString(), instanceUrl: url };
}
