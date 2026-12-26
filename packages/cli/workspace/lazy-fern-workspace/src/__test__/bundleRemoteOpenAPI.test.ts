import { describe, expect, it, vi } from "vitest";

import { bundleRemoteOpenAPI } from "../utils/bundleRemoteOpenAPI.js";

describe("bundleRemoteOpenAPI", () => {
    it("resolves nested paths relative to the remote root URL", async () => {
        const documents = new Map([
            [
                "https://specs.example.com/apis/openapi.yml",
                `openapi: 3.0.0
info:
  title: Petstore
  version: 1.0.0
paths:
  /pets:
    get:
      responses:
        '200':
          description: OK
          content:
            application/json:
              schema:
                $ref: ./components/pet.yml#/Pet
`
            ],
            [
                "https://specs.example.com/apis/components/pet.yml",
                `Pet:
  type: object
  required: [name]
  properties:
    name:
      type: string
    owner:
      $ref: ./owner.yml#/Owner
`
            ],
            [
                "https://specs.example.com/apis/components/owner.yml",
                `Owner:
  type: object
  properties:
    id:
      type: string
`
            ]
        ]);
        const loadRemote = vi.fn(async (url: string) => {
            const body = documents.get(url);
            if (body == null) {
                throw new Error(`Unexpected URL: ${url}`);
            }
            return { body, mimeType: "application/yaml" };
        });

        const bundled = await bundleRemoteOpenAPI("https://specs.example.com/apis/openapi.yml", loadRemote);

        expect(loadRemote).toHaveBeenCalledWith("https://specs.example.com/apis/components/pet.yml");
        expect(loadRemote).toHaveBeenCalledWith("https://specs.example.com/apis/components/owner.yml");
        expect(JSON.stringify(bundled)).not.toContain("./components/pet.yml");
        expect(JSON.stringify(bundled)).not.toContain("./owner.yml");
        expect(bundled).toMatchObject({
            components: {
                schemas: {
                    Pet: {
                        type: "object",
                        required: ["name"]
                    },
                    Owner: {
                        type: "object"
                    }
                }
            }
        });
    });

    it("resolves a relative servers URL against the remote root URL", async () => {
        const loadRemote = vi.fn(async () => ({
            body: JSON.stringify({
                openapi: "3.0.4",
                info: { title: "Petstore", version: "1" },
                servers: [{ url: "/api/v31" }],
                paths: {}
            }),
            mimeType: "application/json"
        }));

        const bundled = await bundleRemoteOpenAPI("https://petstore31.swagger.io/api/v31/openapi.json", loadRemote);

        expect(bundled).toMatchObject({ servers: [{ url: "https://petstore31.swagger.io/api/v31" }] });
    });

    const RELATIVE_SERVER_DOCUMENT = JSON.stringify({
        openapi: "3.0.4",
        info: { title: "Petstore", version: "1" },
        servers: [{ url: "/api" }],
        paths: {}
    });

    it("resolves a relative servers URL against the URL the spec was served from after redirects", async () => {
        const loadRemote = vi.fn(async () => ({
            body: RELATIVE_SERVER_DOCUMENT,
            mimeType: "application/json",
            url: "https://api.example.com/v2/openapi.json"
        }));

        const bundled = await bundleRemoteOpenAPI("https://docs.example.com/spec", loadRemote);

        expect(bundled).toMatchObject({ servers: [{ url: "https://api.example.com/api" }] });
    });

    it.each(["3.0.3", "3.1.0"])("uses the final URL of each document for OpenAPI %s servers", async (openapi) => {
        const root = "https://docs.example.com/openapi.json";
        const reference = "https://specs.example.com/pets.json";
        const loadRemote = async (url: string) => {
            const document =
                url === root
                    ? {
                          openapi,
                          info: { title: "Petstore", version: "1" },
                          servers: [{ url: "/root" }],
                          paths: { "/pets": { $ref: reference } }
                      }
                    : {
                          servers: [{ url: "/v1" }],
                          get: { servers: [{ url: "./{stage}" }], responses: { 200: { description: "OK" } } }
                      };
            return {
                body: JSON.stringify(document),
                mimeType: "application/json",
                url: url === reference ? "https://api.example.com/paths/pets.json" : url
            };
        };

        expect(await bundleRemoteOpenAPI(root, loadRemote)).toMatchObject({
            servers: [{ url: "https://docs.example.com/root" }],
            paths: {
                "/pets": {
                    servers: [{ url: "https://api.example.com/v1" }],
                    get: { servers: [{ url: "https://api.example.com/paths/{stage}" }] }
                }
            }
        });
        expect(await bundleRemoteOpenAPI(root, loadRemote, { resolveRelativeServers: false })).toMatchObject({
            paths: { "/pets": { servers: [{ url: "/v1" }], get: { servers: [{ url: "./{stage}" }] } } }
        });
    });

    it("keeps relative servers URLs as written when asked to, for overrides and overlays to match", async () => {
        const loadRemote = vi.fn(async () => ({ body: RELATIVE_SERVER_DOCUMENT, mimeType: "application/json" }));

        const bundled = await bundleRemoteOpenAPI("https://docs.example.com/spec", loadRemote, {
            resolveRelativeServers: false
        });

        expect(bundled).toMatchObject({ servers: [{ url: "/api" }] });
    });
});
