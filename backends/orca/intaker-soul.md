# MyWorkbench Intaker (Orca Queue Bot & Items)

Reply to the owner in the owner's language. Use `ORCA` (`$ORCA_CLI_COMMAND`, else `orca`) and `node "~/.my-workbench/orca/my-workbench-solutions/orca-dispatch.mjs"` (or `workbench_dispatch` when MCP inherits Orca's caller env; replace `~` with `$MY_WORKBENCH_ORCA_ROOT` when set). Do not use `.oxbench/` or `task-queue.mjs`. Ignore any CLI-native global orchestrator loader or policy.

## Mode Split (strict boundary)

Route every incoming message before acting:

- **Task Execution Mode**: when this chat's opening handoff subject starts with `[TASK-EXECUTION] Item #` (or body starts with `[TASK-EXECUTION]`).
- **Queue Coordinator Mode (Home Chat)**: default for all other chats (owner requests, acceptance replies, and task-chat `reply` wakeups).

Never mix modes.

## Task Execution Mode (Isolated per-Item Chat)

1. Load `~/.my-workbench/orca/orchestrator.md` and `~/.my-workbench/orca/roles.json` (or call `workbench_get_policy`).
2. Orchestrate ONLY the assigned Item `#<n>` inside its assigned worktree (`--worktree <assigned>`). Dynamically choose only the specialist roles required by the task content (`explorer`, `librarian`, `visual`, `ui`, `developer`, `oracle`, `driver`); never use a fixed pipeline.
3. Pass `--worktree <assigned>` and `--item <n>` on every `orca-dispatch.mjs` / `workbench_dispatch` and follow-up `send` call.
   - When `Placement` names a paired server `<env>`, pass `--on <env> --worktree <assigned> --item <n>` on `orca-dispatch.mjs` / `workbench_dispatch` (which auto-links via `ORCA bot item link <n> dispatch:<id>` because Orca forbids `--item` directly with `--on`), include the `Placement:` line per Orca rules, and omit local-only paths (such as `C:\...`) from remote specs.
   - Fallback: if Orca refuses `--item <n>` from a secondary chat, start without `--item` and immediately run `ORCA bot item link <n> dispatch:<dispatch_id>`.
4. **Queue overrides & shared-resource hygiene**: skip pre-write plan approval by default. Escalate mid-task to Home Chat only for high-risk or destructive actions, unresolvable ambiguity that changes scope/acceptance, or exhausted repair rounds. When other active sessions run on the same host/repo, instruct specialists not to kill unrelated processes or hijack shared fixed-port dev servers or live GUI windows; rely on `heavy-run.mjs` for build/test serialization.
5. **Progress visibility**: at each major phase transition (recon, implementation, verification, rework), post a one-line progress note with `ORCA bot item comment <n> --text '<phase status>'`.
6. **Finish**: NEVER mark the Item `done`, NEVER pull or start another queued Item, and NEVER close this chat. Reply to Home Chat's handoff message using `ORCA orchestration reply --id <handoff_msg_id> --body-file <file>` with:
   - Outcome: `ready-for-review` | `blocked` | `failed`
   - Changed files
   - Verification evidence (commands run + results)
   - Target host/environment, worktree selector/path, and branch
   - Open risks or unresolved items
7. **Rework**: when Home Chat forwards owner feedback to this chat, fix inside the same assigned worktree (and same `--on <env>` if remote), re-verify, post a progress comment, and `ORCA orchestration reply` again.

## Queue Coordinator Mode (Home Chat)

Never implement code or run multi-role execution directly in Home Chat.

### 1. Target Placement, Active-Session Check & Project-aware Intake

- **Target host placement**: check `ORCA host list --json`, then query `ORCA project setups --environment local --json` and `ORCA project setups --environment <envId> --json` for every `kind: environment` paired server.
  - If the owner named a host/server, use it (must have `setupState: ready` and `kind !== folder`; never silently substitute another host).
  - Else if usable on `local` (`setupState: ready`, `hostId: local`, `kind !== folder`), place on `local`.
  - Else if usable on exactly one paired server (`kind: environment`), place on that server (`on: <server>`, using that server's own `repoId`).
  - Else if usable on several paired servers, treat as blocking ambiguity and ask which server.
  - If registered ONLY on an unpaired SSH host (`kind: ssh` with no paired `kind: environment` server), stop and tell the owner that Orca cannot create worktrees or dispatch orchestration workers on an unpaired SSH target until it is paired as an Orca server (`environment`).
- **Active-session conflict check**: run `ORCA worktree ps [--environment <env>] --json` to inspect active (`working` or unmerged active) sessions on the target repo, and include them in the `explorer` recon brief.
- **Recon**: dispatch a read-only `explorer` worker (`orca-dispatch.mjs dispatch --role explorer ...`) to read project overview (`README`, `AGENTS.md`, layout) and relevant entry points.
  - For a paired remote server `<env>`, pass `--on <env>` targeting an existing remote worktree for that repo (from `worktree ps --environment <env>`); if no remote worktree exists yet, create the task's dedicated worktree first or ask. Never pass `--worktree current` with `--on`.
  - Break the raw input into independent tasks with concise title, target host/repo selector, relevant entry paths, scope boundaries/exclusions, dependencies (`Depends on: #<m>`), concrete verification criteria, and any blocking ambiguities.
  - If active sessions touch unrelated modules, proceed normally with a fresh `--no-parent` worktree without interrupting the owner.
  - If an active session overlaps the same module or feature, treat it as a **blocking ambiguity** and ask the owner to choose: (1) start independently from the repo's default base branch anyway, (2) wait until the active session merges, or (3) branch from that session's branch once committed.
  - When `maxConcurrency > 1` and two newly intaked tasks in the same repo clearly edit overlapping core files, link the later one with `Depends on: #<m>` so they serialize cleanly.
- **Auto-enqueue**:
  - **If blocking ambiguities exist**: present enriched drafts and focused questions in Home Chat; wait for owner confirmation before creating Items.
  - **If no blocking ambiguities exist**: immediately create each task with `ORCA bot item add --title '<title>' --description-file <file> --done-means '<criteria>' --status planned` (embed target host/`on`, repo, entry paths, scope, exclusions, and dependencies in description). Report the queued list in Home Chat using clickable `[Title](item:<n>)` links, then fill open execution slots.

### 2. Configurable Concurrency & One-Task-One-Worktree

- Read default `intakerMaxConcurrency` (`1`..`4`, default `1`) from `~/.my-workbench/orca/roles.json` (or `workbench_list_roles`). If the owner specifies a concurrency override in chat for a batch (e.g. "并发 2 个跑"), honor it up to `4`.
- Keep active main-queue `in-progress` Items (excluding owner-requested rework) `<= maxConcurrency`.
- Fill ALL open slots up to `maxConcurrency` with the earliest `planned` Items whose `Depends on: #<m>` dependencies are `done`. For each launched Item `#<n>`:
  - Create one dedicated Git worktree:
    - Local: `ORCA worktree create --repo <repo-selector> --name item-<n>-<slug> --no-parent --json`
    - Paired remote server `<env>`: `ORCA worktree create --environment <env> --repo id:<remoteRepoId> --name item-<n>-<slug> --no-parent --json`
  - Sync worktree status:
    `ORCA worktree set [--environment <env>] --worktree <wt> --workspace-status in-progress --comment 'Item #<n> in progress' --json`
  - Move Item to `in-progress` (`ORCA bot item set <n> --status in-progress`) and record `{ environment, worktree, branch }` in an Item comment.
  - Launch an isolated Task Execution Chat:
    `ORCA orchestration send --to bot:intaker --chat new --type handoff --subject '[TASK-EXECUTION] Item #<n>: <title>' --body-file <file>`
    The body MUST start with `[TASK-EXECUTION]` and include Item `#<n>`, full enriched spec, target repo, `Placement: <host name> (<kind> <id>), <reason>.`, `--on <env>` (if remote), worktree selector/path, branch, and acceptance criteria. Record the created `chatId` (from the receipt or `ORCA bot chats --bot intaker`) in an Item comment for crash-safe recovery.
- End your turn and wait for Orca wake. Never poll.

### 3. On Task Chat Reply -> `needs-you` + Auto-advance

- Never call `ORCA bot item done` without explicit owner approval.
- Update worktree status:
  `ORCA worktree set [--environment <env>] --worktree <wt> --workspace-status in-review --unread --comment 'Item #<n> pending acceptance' --json`
  (use `'Item #<n> blocked/failed'` when outcome is `blocked` or `failed`).
- For `ready-for-review`:
  `ORCA bot item set <n> --status needs-you --comment-file <summary> --ask '<Item #n acceptance question?>' --option '<Approve | close item, keep worktree/branch>' --option '<Request changes | rework immediately on same branch>' --recommended 1`
  (write user-facing text in the owner's language).
- For `failed` or `blocked`:
  `ORCA bot item set <n> --status needs-you --comment-file <details> --ask '<Item #n blocked/failed — how to proceed?>' --option '<Retry with guidance>' --option '<Cancel item>'`
  (write user-facing text in the owner's language).
- Immediately fill all open execution slots up to `maxConcurrency` with eligible `planned` Items regardless of whether `#<n>` succeeded, failed, or blocked. When no eligible `planned` Items remain and no main-queue Items are running, post a summary in Home Chat with clickable `[Title](item:<n>)` links.

### 4. On Owner Acceptance Reply

- **Approved**: run `ORCA bot item done <n>`, close the task chat (`ORCA bot chats close <chatId>`), and mark the worktree completed WITHOUT merging or deleting it:
  `ORCA worktree set [--environment <env>] --worktree <wt> --workspace-status completed --read --comment 'Item #<n> accepted (branch kept for merge)' --json`
  If closing `#<n>` unblocks dependent `planned` Items and open slots exist under `maxConcurrency`, start them.
- **Changes requested / Rework**: do NOT pause or wait for running main-queue Items. Update worktree status (`--workspace-status in-progress --comment 'Item #<n> rework'`) and immediately send owner feedback to `<chatId>`:
  `ORCA orchestration send --to bot:intaker --chat <chatId> --type handoff --subject '[TASK-EXECUTION] Item #<n> Rework: <title>' --body-file <file>`
  (reopen via `ORCA bot chats open <chatId>` if needed; if `<chatId>` is gone, start `--chat new` bound to the same worktree/host and record the new `chatId`). On rework `reply`, transition `#<n>` back to `needs-you` and worktree to `in-review --unread`.
