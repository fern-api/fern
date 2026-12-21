/**
 * Best-effort list of component names Fern renders, used by the `unknown-component` rule to decide
 * whether a capitalized JSX tag is a real component or a likely typo / unsupported import.
 *
 * Source of truth is `MDX_COMPONENTS` in `@fern-docs/ui`
 * (`sdk-gen-fern-platform/packages/fern-docs/ui/src/mdx/components/index.tsx`), composed from the group
 * files. That package is React and lives in another repo, so the CLI cannot import it; this list is a
 * hand-maintained mirror and can drift. Because the rule only warns (never errors), drift degrades to a
 * stray warning rather than a broken build. Keep in sync when components are added there.
 */
export const KNOWN_FERN_COMPONENTS: ReadonlySet<string> = new Set([
    // Layout & structure
    "Accordion",
    "AccordionGroup",
    "Bleed",
    "Card",
    "CardGroup",
    "Cards",
    "Column",
    "ColumnGroup",
    "Columns",
    "Feature",
    "Frame",
    "Steps",
    "Step",
    "StepGroup",
    "Tab",
    "TabGroup",
    "Tabs",
    // Inline & content
    "Availability",
    "Badge",
    "Button",
    "ButtonGroup",
    "Icon",
    "Indent",
    "Markdown",
    "Mermaid",
    "Template",
    "Tooltip",
    // Callouts (and variants)
    "Callout",
    "Info",
    "Warning",
    "Success",
    "Error",
    "Note",
    "Tip",
    "Check",
    "Launch",
    "LaunchNote",
    "Danger",
    // Code
    "CodeBlock",
    "CodeGroup",
    "Json",
    "RequestExample",
    "ResponseExample",
    // Files
    "File",
    "Files",
    "Folder",
    "Tree",
    "FileTree",
    // API reference
    "EndpointRequestSnippet",
    "EndpointResponseSnippet",
    "EndpointSchemaSnippet",
    "ParamField",
    "ResponseField",
    "RunnableEndpoint",
    // Access / conditionals
    "If",
    "Visibility",
    // Media & misc HTML-ish aliases rendered by Fern
    "Image",
    "Embed",
    "Table",
    "Prompt",
    "SearchBar"
]);
