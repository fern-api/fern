import { Rule } from "../../Rule.js";

export const DeprecatedAiChatModelRule: Rule = {
    name: "deprecated-ai-chat-model",
    create: () => {
        return {
            file: async ({ config }) => {
                const key = config.aiChat?.model != null ? "ai-chat" : "ai-search";
                const model = config.aiChat?.model ?? config.aiSearch?.model;
                if (model == null) {
                    return [];
                }
                return [
                    {
                        severity: "warning",
                        message: `${key}.model is deprecated and has no effect: Ask Fern ignores "${model}" and uses Fern's default model. Remove it from docs.yml.`
                    }
                ];
            }
        };
    }
};
