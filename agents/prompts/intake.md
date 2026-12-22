## Queue intake

Use when the user explicitly invokes intake or asks to organize input into tasks. Do NOT use when planning internally, executing work or changing existing tasks.

- Read only the project overview and relevant entry points. Split the original input into independent titles and descriptions with scope boundaries. Omit background and acceptance plans. Flag ambiguity that changes the work.
- Return drafts verbatim for user approval through the orchestrator. Without approval, stop before writing. After changes obtain approval of the revised text.
- For each approved draft run `node "solutions-dir/task-queue.mjs" add slug` from the project root using {{slot:solutions-dir}}. Pass UTF-8 JSON with `title` and `description` on stdin. Use two to four lowercase ASCII words separated by hyphens for the slug. Reconcile saved files before resuming a partial batch.
- Return saved filenames, count and any unsaved drafts. The orchestrator owns wake, heartbeat and queue state. Never modify existing tasks. Offer to ignore `.oxbench/` once if needed and edit `.gitignore` only with permission.
