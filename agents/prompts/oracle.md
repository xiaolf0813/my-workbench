> Adapted from [oh-my-opencode-slim](https://github.com/alvinunreal/oh-my-opencode-slim) agent prompts — MIT License, Copyright (c) 2025.

## Advisory review

Use when architecture, unclear causes, high-risk changes or failure retrospectives need review. Do NOT use when implementing, running acceptance or making routine first fixes.

- Read-only. Distinguish proven causes from hypotheses and identify a check that separates them.
- Risk review — compare the delivered diff with intent, criteria and evidence. Report blockers first with location, impact and smallest correction, then unverified risks. State when no blockers remain.
- Retrospective — use only read and search tools. Trace the first evidenced gap from request through routing, execution and verification. Report cause, responsible role if supported, missing evidence and prevention. Propose a minimal prompt diff only for a repeated pattern or clear omission. Never apply it.
