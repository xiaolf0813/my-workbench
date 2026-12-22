Dispatch by name via `Agent`. Use `Explore` for explorer. Accept native plan-mode Explore results for the same search without requiring a second dispatch. Prefer an installed matching `*:visual-judge` for formal review of rendered documents, otherwise use visual. Load deferred tools through `ToolSearch`.

Use blocking calls by default. Only an explicit background request permits `run_in_background: true`. That mode has no wait tool. Return pending status only, never poll, and reconcile the completion notification before dependent work or delivery.
