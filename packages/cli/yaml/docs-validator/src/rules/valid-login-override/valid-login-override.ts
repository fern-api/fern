import { Rule } from "../../Rule.js";

export function isValidLoginOverrideUrl(value: string): boolean {
    if (value.length === 0 || /\s/.test(value)) {
        return false;
    }
    try {
        const parsed = new URL(value);
        return (
            parsed.protocol === "https:" &&
            parsed.hostname.length > 0 &&
            parsed.username === "" &&
            parsed.password === ""
        );
    } catch {
        return false;
    }
}

export const ValidLoginOverrideRule: Rule = {
    name: "valid-login-override",
    create: () => {
        return {
            file: ({ config }) => {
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
                        message:
                            "experimental.login-override must be an absolute https:// URL without embedded credentials or whitespace."
                    }
                ];
            }
        };
    }
};
