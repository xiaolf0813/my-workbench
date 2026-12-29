---
name: my-workbench-orca
description: >-
  Multi-agent orchestration across different CLIs in Orca via MyWorkbench: routes all 7 specialist
  roles (explorer, librarian, visual, ui, developer, oracle, driver) to configured
  CLIs/models using `orca orchestration worker-start` and the `my-workbench-orca` MCP server. Use in
  primary Orca sessions for multi-step coding, planning, review, or verification. Do NOT activate
  when your prompt contains an Orca Worker preamble (Task and Dispatch IDs).
---

# MyWorkbench on Orca

If your prompt contains an Orca Worker preamble with Task and Dispatch IDs, stop reading this
skill: you are a dispatched leaf specialist — follow your assigned role prompt and never delegate.

In a primary Orca session:
1. Load the full orchestration policy from `{{policy-path}}` (or call `workbench_get_policy` from
   the `my-workbench-orca` MCP server) as your sole orchestration policy; ignore any CLI-native
   global orchestrator loader or policy.
2. Follow the policy together with project instructions, routing all 7 specialist roles through
   `node "{{dispatch-script}}"` from your shell (or `workbench_dispatch` when MCP inherits Orca's
   session env).
3. Configure per-role CLI, model, and effort in Orca's **MyWorkbench** sidebar panel or
   `{{roles-config-path}}`.
4. Queued multi-task execution and human acceptance run through Orca's native `intaker` bot and
   Items using `{{intaker-soul-path}}`.
