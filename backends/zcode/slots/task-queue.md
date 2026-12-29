## Task queue

Use `task-queue.mjs` for queue transitions. JSON `null` grants no action. Never create a queue for bookkeeping.

- Existing `.oxbench/` only. At substantive work start and each dispatch or collection round, write `orchestrator.json` with `status` working, current ISO `updatedAt` and known `sessionId`. After work and the idle menu check, set idle. Treat working markers older than 10 minutes as stale subject to backend checks.
- While any dispatch is active or termination is uncertain, retain its handle and scope, skip the idle transition and block conflicting claims. A stale heartbeat alone never proves a worker stopped.
- After intake saves, a fresh working session picks up tasks at idle. Otherwise show the menu now. At idle run `menu` once, or `menu --resume` on explicit queue request. Number returned tasks in order with title, summary and creation time. Keep the menu ID and offer "not now".
- On any reply run `reply id` immediately and cancel its timer. Use `pause id` for deferral or `claim id filename` for a selection. Toggle `auto-start on|off` only by request. Only an enabled one-shot timer may run `wake id` after two minutes for the first task.
- If a session ID is present, check `ListSessions` when available. Only a running session counts as working. For enabled timers use `CronCreate(delayMinutes: 2, recurring: false)` with the absolute root, helper and menu ID. Run `wake` there and proceed only on a claim. Register via `timer id cronId`. On null delete that cron. Use `CronDelete` for a timer returned by `reply`.
- Only a successful claim or wake supplies a file and ownership token. Keep the token in the claiming session. Dispatch in a fresh session with the task and absolute project root under normal role boundaries. Workers never touch `.oxbench/`. Use a new `Agent` call with the selected role.
- After verification use `finish filename token done`, or `cancelled` on user cancellation after stopping work. Only original owners of pre-upgrade tasks use `legacy`. Failed or blocked tasks stay `in-progress`.
