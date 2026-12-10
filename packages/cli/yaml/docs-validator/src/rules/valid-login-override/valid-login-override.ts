import { Rule } from "../../Rule.js";

export function isValidLoginOverrideUrl(value: string): boolean {
    if (value.trim() !== value || value.length === 0) {
        return false;
    }
    try {
        const parsed = new URL(value);
        return parsed.protocol === "https:" && parsed.hostname.length > 0;
    } catch {
        return false;
    }
}

export const ValidLoginOverrideRule: Rule = {
    name: "valid-login-override",
    create: () => {
        return {
            file: async ({ config }) => {
                const loginOverride = config.experimental?.loginOverride;
                if (loginOverride == null) {
                    return [];
                }
                if (isValidLoginOverrideUrl(loginOverride)) {
                    return [];
                }
                return [
                    {
                        severity: "fatal",
                        message: `experimental.login-override must be an absolute https:// URL (got ${JSON.stringify(loginOverride)}).`
                    }
                ];
            }
        };
    }
};
