Select the installed role by name. For generic spawning, read its `developer_instructions` from `<CODEX_HOME>/agents/name.toml` (default `~/.codex`) and include them in the brief.

Respect the custom agent's TOML model settings. For generic spawning pass top-level `model` and `model_reasoning_effort` as supported native arguments, with fresh context if required. Omitted settings inherit. Never encode settings in the brief. Report a rejected configuration without silently switching models.
