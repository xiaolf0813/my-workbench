# AGENTS.md

`agents/` contains shared prompt bodies and guides; root `backends/` contains each backend's roster, native assets, and runtime. The zero-dependency Node CLI (`bin/`) assembles installed targets from both. Validation is `node bin/my-workbench.js assemble --check` plus `npm test`; changes to Subagent Config also run its package-local build and tests. The npm package itself builds nothing. The retired Tauri desktop app is preserved on the `desktop` branch and is not maintained on `main`. Keep this file structural and lean: record where things live and what may not change, not how a mechanism works.

## Targets

| Target | Flag | Where it installs |
| --- | --- | --- |
| opencode (native) | default set | `~/.config/opencode/` — core config plus native `agents/*.md` |
| claude | default set | `~/.claude/` — `settings.json` plus `agents/*.md` |
| zcode | `--zcode` | `~/.zcode/AGENTS.md` (the orchestrator prompt as ZCode's global instruction file) + `~/.zcode/agents/*.md` |
| ChatGPT / Codex (local) | `--chatgpt`, `--codex` | A managed loader block in the active `<CODEX_HOME>/AGENTS.override.md` or `AGENTS.md`, plus `my-workbench-orchestrator.md`, `agents/*.toml`, `my-workbench-solutions/`, and the offline `my-workbench-plugin-marketplace/` carrying Subagent Config; defaults to `~/.codex/` |
| Orca (cross-CLI) | `--orca` | `~/.my-workbench/orca/` (or `MY_WORKBENCH_ORCA_ROOT`) — `orchestrator.md`, `intaker-soul.md`, 7 specialist `roles/*.md` (omits `intake`), user-owned `roles.json` (per-role CLI/model/effort routing), `my-workbench-solutions/` (omits `task-queue.mjs`; includes `orca-dispatch.mjs` with `--item` and remote sync), offline Orca plugin (`plugin/`, sidebar panel with `intaker` Queue Bot controls, read-only remote sync + `my-workbench-orca` MCP server), plus `~/.agents/skills/my-workbench-orca/SKILL.md`. Uses native Orca Bot (`intaker`) + Items instead of `.oxbench/task-queue.mjs`. |

Every install is user-level and writes nothing to the current working directory; every target downloads nothing, existing files are skipped unless `--force`, and a `--force` overwrite first snapshots and restores the user's model settings (the per-backend `model`/`effort`/`thoughtLevel` frontmatter lines of every `agents/*.md`); the shipped source pins no model (`model: inherit`, or absent) — add per-agent model lines to match your providers and budget. Codex's active global AGENTS file is the deliberate exception: one marked loader block is added or refreshed while every byte outside it remains user-owned. The two JSON files it deploys are seed stubs, not owned files: a `--force` overwrite reconciles only the stub's own keys (derived from the stub bytes — `agent` in `~/.claude/settings.json`, `$schema` in `opencode.jsonc`) into an existing file and never touches any other byte of it (an unparseable file is left completely untouched). Every install stamps `~/.my-workbench.version` once per home-realm deploy (opencode/claude/zcode) and `<CODEX_HOME>/my-workbench.version` for Codex, while a source-checkout `assemble` render stamps `<cwd>/my-workbench.version` — written unconditionally, never subject to skip/`--force`. `--upgrade` compares those stamps with the npm registry latest and, when one is behind, auto-upgrades by redeploying via `npx my-workbench@latest --force` — the one deliberate download, and it overwrites deployed files by design.

**opencode** requires an `opencode` binary on PATH.

**zcode** has no configurable main agent and no per-project subagents, so `~/.zcode/` is the whole install. On zcode, explorer deploys with frontmatter `name: Explore` to shadow ZCode's built-in Explore with the roster agent (ZCode registers user agents by frontmatter name and a same-name user agent replaces the built-in), keeping plan mode's Explore dispatches on the pinned model.


## Layout

| Path | Role |
| --- | --- |
| `bin/my-workbench.js` | The zero-dependency ESM CLI. |
| `bin/codex-agent.js` | Native Codex TOML rendering and model-setting preservation. |
| `backends/codex/subagent-config/` | Bundled Subagent Config source/runtime; the CLI deploys its offline marketplace and registers it through the official Codex plugin command. |
| `backends/orca/` | Cross-CLI Orca backend (`roster.json`, `leaf.md`, `SKILL.md`, `slots/`, `orca-dispatch.mjs`) and bundled offline Orca plugin (`plugin/`: sidebar role configurator + stdio MCP dispatch server). |
| `backends/<backend>/roster.json` | Backend-owned agent descriptions and native metadata; shared prompt bodies contain no model choices. |
| `agents/prompts/` | Agent prompt bodies — the single source, each opening with the omos attribution notice. |
| `agents/prompts_cn/` | Chinese reference translations of the prompt bodies — never packaged. |
| `agents/solutions/` | GUI-test guides, the shared `task-queue.mjs` helper, `cleanup-artifacts.mjs` (acceptance-media retention: LRU, 200 MB cap), and `heavy-run.mjs` (user-level one-at-a-time mutex for memory-heavy commands, FIFO queue in `~/.my-workbench/heavy-run/`), deployed as `my-workbench-solutions/` beside each target's agents on every run. |
| `agents/solutions_cn/` | Chinese reference translations of the solution guides — never packaged or deployed. |
| `backends/<name>/` | Backend-specific assets and `slots/` for `{{slot:...}}` text. |
| `test/*.test.js` | `npm test` — Codex deployment, preservation, and `--upgrade`. |
| `docs/` | Reference only, never shipped: the agent-skill notes (`docs/agents/`). |
| `.github/workflows/` | Tag-triggered (`v*`) trusted-publisher npm release (`npm-publish.yml`). |
| `.claude/`, `.opencode/` | This repo's own live agent setup — generated, gitignored; materialize with `npx my-workbench assemble`. |
| `package.json` | npm package **`my-workbench`**; the `files` whitelist is the tarball contract. |

`.opencode/node_modules/` and `.opencode/package-lock.json` are installed runtime artifacts — never committed or packaged. A fresh clone materializes `.claude/` and `.opencode/` with `npx my-workbench assemble`.

## Single source & generated files

| Source (edit here) | Generated (do not hand-edit) |
| --- | --- |
| `backends/claude/settings.json` | `.claude/settings.json` |
| `backends/opencode/opencode.jsonc` | `.opencode/opencode.jsonc` |
| `backends/<backend>/roster.json` + `agents/disciplines.md` + `agents/prompts/*.md` + `backends/*/slots/*.md` | `.claude/agents/*.md` and `.opencode/agents/*.md` (each target uses its own roster and slots) |
| `backends/zcode/` | user-level only, nothing generated inside this repo: `~/.zcode/` |
| `backends/<backend>/roster.json` + `agents/prompts/*.md` + `backends/codex/` | user-level only: `<CODEX_HOME>/agents/*.toml`, managed active-AGENTS block, orchestration policy, solutions, and offline Subagent Config marketplace/runtime; the official plugin CLI owns its `config.toml` registration changes |
| `backends/orca/` + `agents/prompts/*.md` + `agents/disciplines.md` | user-level only: `~/.my-workbench/orca/` (`orchestrator.md`, `roles/*.md`, `roles.json`, `my-workbench-solutions/`, offline `plugin/`) and `~/.agents/skills/my-workbench-orca/SKILL.md` |

Run `npx my-workbench assemble` in the repo root after editing any source (`--check` verifies without writing).

## Commits

- Say what changed: one sentence or a short bullet list.
- Never narrate detailed changes, background, or rationale.
- Subject on one line, each body paragraph or bullet on its own line, never a hard-wrapped body.

## Editing conventions

- **Prompt concision** → keep added or reworded prompt text (prompts, disciplines, slots, roster descriptions) as short as semantics allow: complete, accurate meaning in the fewest words, nothing another rule already covers. Prompt bytes are recurring cost — the orchestrator prompt loads in every session and disciplines append to every delivered agent — so a new sentence must earn its tokens; prefer tightening existing wording over adding qualifiers.
- **Agent prompts / roster** → edit the agent's record in `backends/<backend>/roster.json` and its `agents/prompts/<agent>.md`; in the same change update `agents/prompts_cn/<agent>_cn.md`, then assemble. `assemble --check` rejects orphan prompts and missing reference translations in a source checkout. Keep the omos attribution notice that opens each adapted body verbatim and first: `stripAttribution()` drops it from every generated prompt by exact match, so an edited or moved notice ships into the delivered text. Keep uncredited in-house prompts free of the attribution notice.
- **Backend-specific text** → `{{slot:<name>}}` in `agents/prompts/*.md`, filled from `backends/<name>/slots/<name>.md`. A slot referenced by any prompt must exist for every backend with a `slots/` dir (claude, opencode, zcode, codex, orca); unused slots are reported after every consumer has run. `design-skills` is ui's invoke-installed-skills rule, worded per backend.
- **ChatGPT / Codex** → standalone custom-agent TOML lives under `CODEX_HOME/agents/`; `backends/codex/roster.json` carries native TOML metadata. Subagent Config saves the selected Codex model and reasoning settings directly to each agent's TOML. Force preserves top-level `model` / `model_reasoning_effort` / `model_reasoning_summary` / `model_verbosity` statements. The active global file (`AGENTS.override.md` when it has user instructions, otherwise `AGENTS.md`) carries one marked loader block; the full policy lives in `my-workbench-orchestrator.md`. Each Codex CLI deployment registers the bundled Subagent Config plugin through the official `codex plugin` CLI, with rollback on failure. SSH sync copies only the orchestration deployment.
- **Universal behavior rules** → `agents/disciplines.md` is the single authored copy, with `agents/disciplines_cn.md` beside it. Assembly appends the English file to every delivered agent prompt — markdown backends and Codex TOML agents — so no delegation brief repeats it. One rule per concern.
- **No downloads**: my-workbench never pins a `"plugin"` entry and never downloads or executes anything.

## Agent skills

### Issue tracker

Issues are tracked in GitHub Issues (xiaolf0813/my-workbench) via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Default five-role vocabulary: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: root `CONTEXT.md` (created lazily) + `docs/adr/`. See `docs/agents/domain.md`.

### GUI testing

GUI-tested target projects ship a `gui-test/` toolkit (registry + generator + thin CLI) that the driver agent operates; the protocol lives in the driver prompt, the per-platform adaptation table in `docs/agents/gui-testing.md`. Per-framework solution guides (tagging, instrumentation, registry generation) live in `agents/solutions/` and deploy as `my-workbench-solutions/` beside every target's agents.
