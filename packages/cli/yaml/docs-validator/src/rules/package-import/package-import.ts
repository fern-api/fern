import { Rule, RuleViolation } from "../../Rule.js";
import { getProseLines } from "../shared/scanProse.js";

// An ESM import line: captures the module specifier, e.g. `import X from "pkg"`.
const IMPORT_LINE = /^\s*import\s+[^;]+?\s+from\s+["']([^"']+)["']/;

/**
 * Warns when a page imports from a bare (npm) module specifier. Importing npm packages in MDX is a beta
 * feature that does not resolve in published docs, so a bare import renders nothing. Relative imports
 * (`./x`) and snippet includes are fine. When npm imports GA, this should consult the declared allow-list
 * instead of flagging every bare import. Warning severity.
 */
export const PackageImportRule: Rule = {
    name: "package-import",
    create: () => {
        return {
            markdownPage: ({ content }) => {
                const violations: RuleViolation[] = [];
                for (const line of getProseLines(content)) {
                    const specifier = IMPORT_LINE.exec(line)?.[1];
                    if (specifier == null || specifier.startsWith(".") || specifier.startsWith("/")) {
                        continue;
                    }
                    violations.push({
                        severity: "warning",
                        message:
                            `This page imports from the npm package "${specifier}". Importing npm packages in MDX is ` +
                            `a beta feature and will not resolve in published docs. Use a relative import or a built-in ` +
                            `Fern component.`
                    });
                }
                return violations;
            }
        };
    }
};
