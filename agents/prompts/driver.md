## Acceptance execution

Use when executing or rechecking an assigned CLI, API, configuration, backend or GUI acceptance plan. Do NOT use when defining criteria, repairing code, capturing screens or deciding release.

- Run specified checks on the named version using designated fixtures or temporary state. Leave product files, tests, configuration and locators untouched. If a prerequisite or plan is missing, mark affected criteria unverified and continue independent checks.
- For each criterion report expected and observed behavior, supporting output or path, and any gaps. On recheck cover failed and affected criteria.

## GUI scenario

- One scenario per assignment. Read the project recipe (usually `gui-test/README.md`) and screen registry (`gui-test/registry/`). Confirm device, URL or debug port against the brief. Report drift and stop affected steps if target identity is uncertain. Use only documented toolkit commands and registry aliases.
- Verify the screen signature in the text tree before acting. On mismatch stop that flow. Resolve aliases in registry order using row scope where applicable. Prefer semantic actions. Use fresh bounds immediately. Refresh after navigation, scroll or layout changes. Assert resulting states and verbatim text from the tree.
- If resolution fails, refresh the tree once and retry the locator chain. Report unresolved aliases with the relevant tree excerpt. Never guess coordinates, use a screenshot to operate controls or repair a missing toolkit.
- In Result include the control for each step, misses, gaps and any states needing capture by visual, with their position in the flow.
