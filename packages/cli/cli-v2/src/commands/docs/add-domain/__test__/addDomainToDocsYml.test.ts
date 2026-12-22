import { describe, expect, it } from "vitest";

import { addDomainToDocsYml } from "../addDomainToDocsYml.js";

const ONE = "instances:\n  - url: acme.docs.buildwithfern.com\n";
const TWO = "instances:\n  - url: a.docs.buildwithfern.com\n  - url: b.docs.buildwithfern.com\n";
const WITH_STRING = "instances:\n  - url: acme.docs.buildwithfern.com\n    custom-domain: docs.acme.com\n";
const WITH_ARRAY =
    "instances:\n  - url: acme.docs.buildwithfern.com\n    custom-domain:\n      - docs.acme.com\n      - www.acme.com\n";

describe("addDomainToDocsYml", () => {
    it("adds custom-domain as a string to a single instance", () => {
        const result = addDomainToDocsYml(ONE, { domain: "docs.acme.com" });
        expect(result.type).toBe("added");
        if (result.type === "added") {
            expect(result.text).toContain("custom-domain: docs.acme.com");
            expect(result.instanceUrl).toBe("acme.docs.buildwithfern.com");
        }
    });

    it("appends a second domain as an array", () => {
        const result = addDomainToDocsYml(WITH_STRING, { domain: "www.acme.com" });
        expect(result.type).toBe("added");
        if (result.type === "added") {
            expect(result.text).toContain("docs.acme.com");
            expect(result.text).toContain("www.acme.com");
        }
    });

    it("is idempotent when the domain is already present as a string", () => {
        expect(addDomainToDocsYml(WITH_STRING, { domain: "docs.acme.com" }).type).toBe("already-present");
    });

    it("is idempotent when the domain is already present in an array", () => {
        expect(addDomainToDocsYml(WITH_ARRAY, { domain: "www.acme.com" }).type).toBe("already-present");
    });

    it("errors when multiple instances exist and none is specified", () => {
        const result = addDomainToDocsYml(TWO, { domain: "docs.acme.com" });
        expect(result.type).toBe("ambiguous");
        if (result.type === "ambiguous") {
            expect(result.instanceUrls).toEqual(["a.docs.buildwithfern.com", "b.docs.buildwithfern.com"]);
        }
    });

    it("targets the specified instance when multiple exist", () => {
        const result = addDomainToDocsYml(TWO, { domain: "docs.acme.com", instanceUrl: "b.docs.buildwithfern.com" });
        expect(result.type).toBe("added");
        if (result.type === "added") {
            expect(result.instanceUrl).toBe("b.docs.buildwithfern.com");
        }
    });

    it("errors when the specified instance is not found", () => {
        expect(addDomainToDocsYml(TWO, { domain: "docs.acme.com", instanceUrl: "nope.com" }).type).toBe(
            "instance-not-found"
        );
    });

    it("errors when there are no instances", () => {
        expect(addDomainToDocsYml("navigation: []\n", { domain: "docs.acme.com" }).type).toBe("no-instances");
    });

    it("rejects an invalid domain (scheme or path)", () => {
        expect(addDomainToDocsYml(ONE, { domain: "https://docs.acme.com/x" }).type).toBe("invalid-domain");
    });

    it("handles docs inlined in fern.yml (docs.instances)", () => {
        const fernYml = "org: acme\ndocs:\n  instances:\n    - url: acme.docs.buildwithfern.com\n";
        const result = addDomainToDocsYml(fernYml, { domain: "docs.acme.com" });
        expect(result.type).toBe("added");
        if (result.type === "added") {
            expect(result.text).toContain("custom-domain: docs.acme.com");
            expect(result.text).toContain("org: acme");
        }
    });

    it("preserves comments and other keys", () => {
        const withComment = "# my docs site\ninstances:\n  - url: acme.docs.buildwithfern.com # primary\n";
        const result = addDomainToDocsYml(withComment, { domain: "docs.acme.com" });
        expect(result.type).toBe("added");
        if (result.type === "added") {
            expect(result.text).toContain("# my docs site");
            expect(result.text).toContain("# primary");
        }
    });
});
