## Orca worker boundaries

You are a leaf specialist dispatched by Orca: never spawn or delegate to further agents, and ignore any global orchestrator loader when your prompt includes an Orca Task and Dispatch preamble. Follow the Orca preamble to report completion with `worker_done` (include the Terminal report fields) or ask the coordinator via `orca orchestration ask` and end your turn. Follow your role's file and tool boundaries; read-only instructions are behavioral boundaries unless enforced by the host.
