import { Rule } from "../../Rule.js";
import { getProseLines } from "../shared/scanProse.js";

// `{{ identifier }}` (or dotted, e.g. `{{ product.name }}`) interpolation.
const INTERPOLATION = /\{\{\s*[A-Za-z_][\w.]*\s*\}\}/;

/**
 * Warns when a page uses `{{ ... }}` interpolation. Fern does not substitute docs variables, so the
 * placeholder renders literally. This helps authors migrating from Mintlify/Handlebars see why. If Fern
 * adds a docs-variables feature later, this should narrow to "variable not declared". Warning severity.
 */
export const UndefinedVariableRule: Rule = {
    name: "undefined-variable",
    create: () => {
        return {
            markdownPage: ({ content }) => {
                for (const line of getProseLines(content)) {
                    if (INTERPOLATION.test(line)) {
                        return [
                            {
                                severity: "warning",
                                message:
                                    "This page uses `{{ ... }}` interpolation, which Fern does not substitute, so it " +
                                    "renders literally. Remove it, or inline the value directly."
                            }
                        ];
                    }
                }
                return [];
            }
        };
    }
};
