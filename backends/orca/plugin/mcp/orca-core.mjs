import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

export const SPECIALIST_ROLES = [
  "ui",
  "developer",
  "driver",
  "explorer",
  "intake",
  "librarian",
  "oracle",
  "visual",
];

export const CONFIGURABLE_ROLES = ["orchestrator", ...SPECIALIST_ROLES];

export const MAX_PARALLEL_DISPATCH = 4;
export const MAX_ROLE_CANDIDATES = 5;
export const DEFAULT_COOLDOWN_HOURS = 5;
export const DEFAULT_COOLDOWN_MS = DEFAULT_COOLDOWN_HOURS * 60 * 60 * 1000;

const COOLDOWN_ERROR_RE =
  /\b(quota|rate[ _-]?limit|too many requests|429|usage[ _-]?limit|limit[ _-]?reached|credit|billing|exhausted|insufficient|overloaded|503|capacity|temporarily unavailable|model[ _-]?(?:unavailable|not[ _-]?available|not[ _-]?found))\b/i;

export function emptyCandidate() {
  return { agent: "", model: "", effort: "" };
}

export function defaultRolesConfig() {
  const roles = {};
  for (const role of CONFIGURABLE_ROLES) {
    roles[role] = {
      candidates: [emptyCandidate()],
    };
  }
  return { version: 2, cooldownHours: DEFAULT_COOLDOWN_HOURS, roles };
}

export function orcaRoot(overrideRoot) {
  if (overrideRoot) return resolve(overrideRoot);
  return resolve(process.env.MY_WORKBENCH_ORCA_ROOT || join(homedir(), ".my-workbench", "orca"));
}

export function candidateKey(agent, model = "") {
  return `${String(agent || "").trim()}::${String(model || "").trim()}`;
}

export function resolveOrcaCommand() {
  if (process.env.MY_WORKBENCH_TEST_ORCA_BIN) {
    return {
      command: process.env.MY_WORKBENCH_TEST_ORCA_BIN,
      prefixArgs: process.env.MY_WORKBENCH_TEST_ORCA_SCRIPT ? [process.env.MY_WORKBENCH_TEST_ORCA_SCRIPT] : [],
    };
  }
  if (process.env.ORCA_CLI_COMMAND) {
    return { command: process.env.ORCA_CLI_COMMAND, prefixArgs: [] };
  }
  if (process.env.ORCA_DEV_REPO_ROOT) {
    return { command: "orca-dev", prefixArgs: [] };
  }
  if (process.platform === "linux" && !process.env.ORCA_TERMINAL_HANDLE) {
    return { command: "orca-ide", prefixArgs: [] };
  }
  return { command: "orca", prefixArgs: [] };
}

export function runOrca(args, { cwd = process.cwd(), env = process.env, timeoutMs = 120000 } = {}) {
  const { command, prefixArgs } = resolveOrcaCommand();
  const fullArgs = [...prefixArgs, ...args];
  return new Promise((resolvePromise) => {
    const child = spawn(command, fullArgs, {
      cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          try {
            child.kill();
          } catch {
            // ignore kill errors
          }
        }, timeoutMs)
      : null;

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });

    child.on("error", (err) => {
      if (timer) clearTimeout(timer);
      resolvePromise({
        ok: false,
        exitCode: 1,
        stdout,
        stderr: stderr ? `${stderr}\n${err.message}` : err.message,
        json: null,
        error: err.message,
      });
    });

    child.on("close", (code) => {
      if (timer) clearTimeout(timer);
      let parsed = null;
      const trimmed = stdout.trim();
      if (trimmed) {
        try {
          parsed = JSON.parse(trimmed);
        } catch {
          parsed = null;
        }
      }
      const exitCode = timedOut ? 124 : (code ?? 1);
      const ok = !timedOut && exitCode === 0 && (parsed === null || parsed.ok !== false);
      resolvePromise({
        ok,
        exitCode,
        stdout,
        stderr: timedOut ? `${stderr}\nTimed out after ${timeoutMs}ms`.trim() : stderr,
        json: parsed,
      });
    });
  });
}

function normalizeCandidate(item) {
  const src = item && typeof item === "object" ? item : {};
  return {
    agent: typeof src.agent === "string" ? src.agent.trim() : "",
    model: typeof src.model === "string" ? src.model.trim() : "",
    effort: typeof src.effort === "string" ? src.effort.trim() : "",
  };
}

function normalizeRoleEntry(entry) {
  if (entry && typeof entry === "object") {
    if (Array.isArray(entry.candidates) && entry.candidates.length > 0) {
      return {
        candidates: entry.candidates.slice(0, MAX_ROLE_CANDIDATES).map(normalizeCandidate),
      };
    }
    if ("agent" in entry || "model" in entry || "effort" in entry) {
      return { candidates: [normalizeCandidate(entry)] };
    }
  }
  return { candidates: [emptyCandidate()] };
}

export function mergeRolesConfig(existing, defaults = defaultRolesConfig()) {
  const existingRoles = existing && typeof existing === "object" && existing.roles && typeof existing.roles === "object"
    ? existing.roles
    : {};
  const cooldownHours =
    existing && typeof existing === "object" && typeof existing.cooldownHours === "number" && existing.cooldownHours > 0
      ? existing.cooldownHours
      : defaults.cooldownHours ?? DEFAULT_COOLDOWN_HOURS;
  const merged = {};
  for (const role of CONFIGURABLE_ROLES) {
    if (role in existingRoles) {
      merged[role] = normalizeRoleEntry(existingRoles[role]);
    } else if (role === "ui" && "designer" in existingRoles) {
      merged[role] = normalizeRoleEntry(existingRoles.designer);
    } else {
      merged[role] = normalizeRoleEntry(defaults.roles[role]);
    }
  }
  return { version: 2, cooldownHours, roles: merged };
}

export function readRolesConfig(root = orcaRoot()) {
  const file = join(root, "roles.json");
  if (!existsSync(file)) return defaultRolesConfig();
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    return mergeRolesConfig(parsed);
  } catch {
    return defaultRolesConfig();
  }
}

export function validateCandidate(role, candidate, index = 0) {
  const normalized = normalizeCandidate(candidate);
  if (normalized.effort && !normalized.model) {
    throw new Error(
      `Role '${role}' candidate #${index + 1} sets effort '${normalized.effort}' without a model; Orca requires --model when --effort is set.`,
    );
  }
  return normalized;
}

export function validateRoleEntry(role, entry) {
  if (!CONFIGURABLE_ROLES.includes(role)) {
    throw new Error(`Unknown role '${role}'. Expected one of: ${CONFIGURABLE_ROLES.join(", ")}`);
  }
  let rawCandidates;
  if (entry && typeof entry === "object" && Array.isArray(entry.candidates)) {
    rawCandidates = entry.candidates;
  } else if (entry && typeof entry === "object") {
    rawCandidates = [entry];
  } else {
    throw new Error(`Invalid configuration for role '${role}'.`);
  }
  if (rawCandidates.length === 0) {
    throw new Error(`Role '${role}' requires at least one candidate.`);
  }
  if (rawCandidates.length > MAX_ROLE_CANDIDATES) {
    throw new Error(`Role '${role}' supports at most ${MAX_ROLE_CANDIDATES} candidates.`);
  }
  return {
    candidates: rawCandidates.map((item, idx) => validateCandidate(role, item, idx)),
  };
}

export function saveRoleConfig(role, entry, root = orcaRoot()) {
  const validated = validateRoleEntry(role, entry);
  const current = readRolesConfig(root);
  current.roles[role] = validated;
  const file = join(root, "roles.json");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(current, null, 2) + "\n", "utf8");
  return current;
}

// ── Cooldown store (default 5 hours per agent::model) ───────────────────────

function cooldownFile(root) {
  return join(root, "cooldowns.json");
}

export function readCooldowns(root = orcaRoot(), now = Date.now()) {
  const file = cooldownFile(root);
  if (!existsSync(file)) return {};
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    const entries = parsed && typeof parsed === "object" && parsed.entries && typeof parsed.entries === "object"
      ? parsed.entries
      : {};
    const active = {};
    for (const [key, entry] of Object.entries(entries)) {
      if (entry && typeof entry === "object" && typeof entry.expiresAt === "number" && entry.expiresAt > now) {
        active[key] = entry;
      }
    }
    return active;
  } catch {
    return {};
  }
}

function writeCooldowns(entries, root = orcaRoot()) {
  const file = cooldownFile(root);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ version: 1, entries }, null, 2) + "\n", "utf8");
}

export function markCandidateCooldown(
  { agent, model = "", reason = "quota or model unavailable", durationMs },
  { root = orcaRoot(), now = Date.now() } = {},
) {
  const cleanAgent = String(agent || "").trim();
  if (!cleanAgent) throw new Error("'agent' is required to mark a cooldown.");
  const cleanModel = String(model || "").trim();
  const cfg = readRolesConfig(root);
  const ttlMs = typeof durationMs === "number" && durationMs > 0
    ? durationMs
    : Math.round((cfg.cooldownHours || DEFAULT_COOLDOWN_HOURS) * 60 * 60 * 1000);
  const key = candidateKey(cleanAgent, cleanModel);
  const entries = readCooldowns(root, now);
  entries[key] = {
    key,
    agent: cleanAgent,
    model: cleanModel,
    reason: String(reason || "quota or model unavailable").trim().slice(0, 300),
    markedAt: now,
    expiresAt: now + ttlMs,
  };
  writeCooldowns(entries, root);
  return { entry: entries[key], entries };
}

export function clearCandidateCooldown(key, { root = orcaRoot(), now = Date.now() } = {}) {
  if (!key || key === "all") {
    writeCooldowns({}, root);
    return {};
  }
  const entries = readCooldowns(root, now);
  delete entries[key];
  writeCooldowns(entries, root);
  return entries;
}

export function isCooldownWorthyError(text) {
  return COOLDOWN_ERROR_RE.test(String(text || ""));
}

function extractFailureDetail(res) {
  const parts = [];
  if (res.json?.error?.code) parts.push(String(res.json.error.code));
  if (res.json?.error?.message) parts.push(String(res.json.error.message));
  if (res.stderr) parts.push(res.stderr.trim());
  if (!res.json && res.stdout) parts.push(res.stdout.trim());
  return parts.filter(Boolean).join(": ") || `exit ${res.exitCode}`;
}

function formatSenderHint(res, root) {
  if (res.json?.error?.code !== "no_active_sender_terminal") return null;
  const dispatchPath = join(root, "my-workbench-solutions", "orca-dispatch.mjs").replace(/\\/g, "/");
  return `no_active_sender_terminal: this MCP server process did not inherit Orca's caller session environment from the host CLI. Run 'node "${dispatchPath}"' directly from your shell (which inherits Orca's live session identity).`;
}

function isSafeToFallbackOnStartup(res) {
  const data = res.json?.error?.data;
  const code = String(res.json?.error?.code || "");
  if (
    code === "stop_unknown" ||
    code === "unverifiable" ||
    code === "no_active_sender_terminal" ||
    code === "session_caller_chat_not_declarable" ||
    code === "stable_pane_required"
  ) {
    return false;
  }
  // Orca's recovery guide forbids blindly retrying once a failedStage left a live/uncertain worker terminal behind.
  if (data && typeof data === "object" && data.failedStage) {
    const preLaunchStages = new Set(["validation", "model_resolution", "agent_check", "capability"]);
    return preLaunchStages.has(String(data.failedStage));
  }
  return true;
}

export function readRolePrompt(role, root = orcaRoot()) {
  if (!SPECIALIST_ROLES.includes(role)) {
    throw new Error(`Unknown specialist role '${role}'. Expected one of: ${SPECIALIST_ROLES.join(", ")}`);
  }
  const file = join(root, "roles", `${role}.md`);
  if (!existsSync(file)) {
    throw new Error(`Role prompt not found at ${file}. Run 'npx my-workbench --orca' first.`);
  }
  return readFileSync(file, "utf8").trim();
}

export function readPolicy(root = orcaRoot()) {
  const file = join(root, "orchestrator.md");
  if (!existsSync(file)) {
    throw new Error(`Orchestrator policy not found at ${file}. Run 'npx my-workbench --orca' first.`);
  }
  return readFileSync(file, "utf8");
}

export function buildSpecContent(rolePrompt, brief, placementLine) {
  const parts = [
    rolePrompt.trim(),
    "---",
    "# Assignment",
    String(brief ?? "").trim(),
  ];
  let content = parts.join("\n\n");
  if (placementLine && String(placementLine).trim()) {
    content += `\n${String(placementLine).trim()}`;
  }
  return content + "\n";
}

function writeSpecFile(root, prefix, content) {
  const dir = join(root, "specs");
  mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const slug = prefix.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "") || "task";
  const id = randomBytes(4).toString("hex");
  const file = join(dir, `${stamp}-${slug}-${id}.md`);
  writeFileSync(file, content, "utf8");
  return file;
}

export async function queryInstalledAgents({ cwd = process.cwd() } = {}) {
  const res = await runOrca(["agent", "installed", "--json"], { cwd, timeoutMs: 30000 });
  if (!res.ok) {
    throw new Error(`Failed to query installed Orca agents: ${res.stderr || res.stdout || `exit ${res.exitCode}`}`);
  }
  const agents = res.json?.result?.agents;
  return Array.isArray(agents) ? agents : [];
}

export async function queryAgentModels({ cwd = process.cwd() } = {}) {
  const res = await runOrca(["agent", "models", "--json"], { cwd, timeoutMs: 60000 });
  if (!res.ok) {
    throw new Error(`Failed to query Orca agent models: ${res.stderr || res.stdout || `exit ${res.exitCode}`}`);
  }
  const list = res.json?.result;
  return Array.isArray(list) ? list : [];
}

async function resolveDefaultAgent({ cwd }) {
  const installed = await queryInstalledAgents({ cwd });
  const preferred = installed.find((item) => item?.default === true) || installed[0];
  if (!preferred?.id) {
    throw new Error("No installed Orca agent CLI was found. Configure a role's agent in ~/.my-workbench/orca/roles.json.");
  }
  return preferred.id;
}

function makeWorktreeName(role, taskTitle) {
  const base = (taskTitle || role)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24) || role;
  return `${base}-${randomBytes(2).toString("hex")}`;
}

async function resolveCandidateList(role, roleCfg, overrides, { cwd }) {
  const hasExplicitOverride = Boolean(
    (typeof overrides.agent === "string" && overrides.agent.trim()) ||
    (typeof overrides.model === "string" && overrides.model.trim()) ||
    (typeof overrides.effort === "string" && overrides.effort.trim()),
  );
  const rawList = hasExplicitOverride
    ? [{
        agent: typeof overrides.agent === "string" && overrides.agent.trim() ? overrides.agent.trim() : roleCfg.candidates[0]?.agent || "",
        model: typeof overrides.model === "string" && overrides.model.trim() ? overrides.model.trim() : "",
        effort: typeof overrides.effort === "string" && overrides.effort.trim() ? overrides.effort.trim() : "",
      }]
    : roleCfg.candidates;

  let cachedDefaultAgent = null;
  const resolved = [];
  for (let i = 0; i < rawList.length; i++) {
    const item = validateCandidate(role, rawList[i], i);
    let agent = item.agent;
    if (!agent) {
      if (cachedDefaultAgent === null) {
        cachedDefaultAgent = await resolveDefaultAgent({ cwd });
      }
      agent = cachedDefaultAgent;
    }
    resolved.push({
      candidateIndex: i,
      agent,
      model: item.model,
      effort: item.effort,
      key: candidateKey(agent, item.model),
    });
  }
  return resolved;
}

export async function launchOrchestrator({
  worktree = "active",
  agent: agentOverride,
  model: modelOverride,
  effort: effortOverride,
  focus = true,
  startCandidateIndex = 0,
  ignoreCooldowns = false,
  root = orcaRoot(),
  cwd = process.cwd(),
  now = Date.now(),
} = {}) {
  const config = readRolesConfig(root);
  const roleCfg = config.roles.orchestrator || { candidates: [emptyCandidate()] };
  const candidates = await resolveCandidateList(
    "orchestrator",
    roleCfg,
    { agent: agentOverride, model: modelOverride, effort: effortOverride },
    { cwd },
  );
  const startAt = Math.max(0, Math.floor(Number(startCandidateIndex) || 0));
  const cooldowns = ignoreCooldowns ? {} : readCooldowns(root, now);

  const policyPath = join(root, "orchestrator.md").replace(/\\/g, "/");
  const rolesPath = join(root, "roles.json").replace(/\\/g, "/");
  const dispatchPath = join(root, "my-workbench-solutions", "orca-dispatch.mjs").replace(/\\/g, "/");
  const prompt =
    `Load the MyWorkbench Orca orchestration policy at ${policyPath} (or call workbench_get_policy from my-workbench-orca MCP) and act as the primary Orchestrator for this workspace. Route all 8 specialist roles via node "${dispatchPath}" (or workbench_dispatch when Orca session env is forwarded to MCP) using ${rolesPath}. Briefly confirm you are ready and wait for my request.`;

  const attempts = [];
  let lastRes = null;

  for (let idx = startAt; idx < candidates.length; idx++) {
    const cand = candidates[idx];
    const cd = cooldowns[cand.key];
    if (cd && cd.expiresAt > now) {
      attempts.push({
        candidateIndex: cand.candidateIndex,
        agent: cand.agent,
        model: cand.model || null,
        effort: cand.effort || null,
        status: "skipped_cooldown",
        reason: cd.reason,
        expiresAt: cd.expiresAt,
      });
      continue;
    }

    const args = ["agent", "launch", "--agent", cand.agent];
    if (worktree && String(worktree).trim()) {
      args.push("--worktree", String(worktree).trim());
    }
    if (cand.model) args.push("--model", cand.model);
    if (cand.effort) args.push("--effort", cand.effort);
    if (focus) args.push("--focus");
    args.push("--prompt", prompt, "--json");

    const res = await runOrca(args, { cwd, timeoutMs: 60000 });
    lastRes = res;
    if (res.ok) {
      const handle =
        res.json?.result?.launch?.outcome?.handle ??
        res.json?.result?.outcome?.handle ??
        res.json?.result?.agentTerminalHandle ??
        null;
      const sessionId =
        res.json?.result?.launch?.outcome?.sessionId ??
        res.json?.result?.outcome?.sessionId ??
        null;
      attempts.push({
        candidateIndex: cand.candidateIndex,
        agent: cand.agent,
        model: cand.model || null,
        effort: cand.effort || null,
        status: "launched",
      });
      return {
        ok: true,
        agent: cand.agent,
        model: cand.model || null,
        effort: cand.effort || null,
        candidateIndex: cand.candidateIndex,
        remainingCandidates: Math.max(0, candidates.length - idx - 1),
        worktree: worktree || "active",
        sessionId,
        handle,
        exitCode: res.exitCode,
        result: res.json,
        attempts,
        stderr: null,
        stdout: null,
      };
    }

    const detail = extractFailureDetail(res);
    let cooledDown = false;
    if (isCooldownWorthyError(detail)) {
      markCandidateCooldown({ agent: cand.agent, model: cand.model, reason: detail }, { root, now });
      cooledDown = true;
    }
    const safeToFallback = isSafeToFallbackOnStartup(res);
    attempts.push({
      candidateIndex: cand.candidateIndex,
      agent: cand.agent,
      model: cand.model || null,
      effort: cand.effort || null,
      status: "failed",
      error: detail,
      cooledDown,
      safeToFallback,
    });
    if (!safeToFallback) break;
  }

  return {
    ok: false,
    agent: attempts[attempts.length - 1]?.agent || candidates[0]?.agent || "",
    model: attempts[attempts.length - 1]?.model || null,
    effort: attempts[attempts.length - 1]?.effort || null,
    worktree: worktree || "active",
    handle: null,
    exitCode: lastRes?.exitCode ?? 1,
    result: lastRes?.json ?? null,
    attempts,
    stderr: lastRes?.stderr || "All configured orchestrator candidates failed or are on cooldown.",
    stdout: lastRes?.json ? null : lastRes?.stdout || null,
  };
}

export async function dispatchTasks(
  tasks,
  { root = orcaRoot(), cwd = process.cwd(), worktree: defaultWorktree, now = Date.now() } = {},
) {
  if (!Array.isArray(tasks) || tasks.length === 0) {
    throw new Error("At least one task is required.");
  }
  if (tasks.length > MAX_PARALLEL_DISPATCH) {
    throw new Error(`At most ${MAX_PARALLEL_DISPATCH} tasks may be dispatched in a single batch (got ${tasks.length}).`);
  }

  const config = readRolesConfig(root);
  const batchWorktree = typeof defaultWorktree === "string" && defaultWorktree.trim() ? defaultWorktree.trim() : "current";

  const prepared = [];
  for (const task of tasks) {
    if (!task || typeof task !== "object") {
      throw new Error("Each task must be an object with 'role' and 'brief'.");
    }
    const role = String(task.role || "").trim();
    if (!SPECIALIST_ROLES.includes(role)) {
      throw new Error(`Unknown specialist role '${role}'. Expected one of: ${SPECIALIST_ROLES.join(", ")}`);
    }
    const brief = typeof task.brief === "string" ? task.brief.trim() : "";
    if (!brief) {
      throw new Error(`Task for role '${role}' requires a non-empty 'brief'.`);
    }

    const roleCfg = config.roles[role];
    const candidates = await resolveCandidateList(role, roleCfg, task, { cwd });
    const worktree = typeof task.worktree === "string" && task.worktree.trim()
      ? task.worktree.trim()
      : batchWorktree;
    const rolePrompt = readRolePrompt(role, root);
    const specContent = buildSpecContent(rolePrompt, brief, task.placement);
    const specFile = writeSpecFile(root, role, specContent);

    prepared.push({
      task,
      role,
      candidates,
      worktree,
      specFile,
      startAt: Math.max(0, Math.floor(Number(task.startCandidateIndex) || 0)),
      ignoreCooldowns: Boolean(task.ignoreCooldowns),
    });
  }

  const results = await Promise.all(
    prepared.map(async (item) => {
      const { task, role, candidates, worktree, specFile, startAt, ignoreCooldowns } = item;
      const attempts = [];
      let lastRes = null;

      for (let idx = startAt; idx < candidates.length; idx++) {
        const cand = candidates[idx];
        const cooldowns = ignoreCooldowns ? {} : readCooldowns(root, now);
        const cd = cooldowns[cand.key];
        if (cd && cd.expiresAt > now) {
          attempts.push({
            candidateIndex: cand.candidateIndex,
            agent: cand.agent,
            model: cand.model || null,
            effort: cand.effort || null,
            status: "skipped_cooldown",
            reason: cd.reason,
            expiresAt: cd.expiresAt,
          });
          continue;
        }

        const args = ["orchestration", "worker-start"];
        if (task.on) {
          args.push("--on", String(task.on).trim());
        } else {
          args.push("--environment", "local");
        }

        if (task.taskId) {
          args.push("--task", String(task.taskId).trim());
        } else {
          args.push("--spec-file", specFile);
        }

        args.push("--worktree", worktree);
        if ((worktree === "new-child" || worktree === "new-top-level") && !task.name) {
          args.push("--name", makeWorktreeName(role, task.taskTitle));
        } else if (task.name) {
          args.push("--name", String(task.name).trim());
        }

        args.push("--agent", cand.agent);
        if (cand.model) args.push("--model", cand.model);
        if (cand.effort) args.push("--effort", cand.effort);
        if (task.taskTitle) args.push("--task-title", String(task.taskTitle).trim());
        if (task.displayName) args.push("--display-name", String(task.displayName).trim());
        if (task.runId) args.push("--run", String(task.runId).trim());
        if (Array.isArray(task.deps) && task.deps.length > 0) {
          args.push("--deps", JSON.stringify(task.deps));
        }
        if (task.repo) args.push("--repo", String(task.repo).trim());
        if (task.baseBranch) args.push("--base-branch", String(task.baseBranch).trim());
        if (task.keepOpen) args.push("--keep-open");
        if (task.retryOf) args.push("--retry-of", String(task.retryOf).trim());
        if (typeof task.timeoutMs === "number" && task.timeoutMs > 0) {
          args.push("--timeout-ms", String(Math.floor(task.timeoutMs)));
        }
        args.push("--json");

        const res = await runOrca(args, { cwd, timeoutMs: 120000 });
        lastRes = res;
        if (res.ok) {
          attempts.push({
            candidateIndex: cand.candidateIndex,
            agent: cand.agent,
            model: cand.model || null,
            effort: cand.effort || null,
            status: "started",
          });
          return {
            ok: true,
            role,
            agent: cand.agent,
            model: cand.model || null,
            effort: cand.effort || null,
            candidateIndex: cand.candidateIndex,
            remainingCandidates: Math.max(0, candidates.length - idx - 1),
            worktree,
            specFile,
            exitCode: res.exitCode,
            receipt: res.json,
            attempts,
            stderr: null,
            stdout: null,
          };
        }

        const senderHint = formatSenderHint(res, root);
        const detail = senderHint || extractFailureDetail(res);
        let cooledDown = false;
        if (!senderHint && isCooldownWorthyError(detail)) {
          markCandidateCooldown({ agent: cand.agent, model: cand.model, reason: detail }, { root, now });
          cooledDown = true;
        }
        const safeToFallback = isSafeToFallbackOnStartup(res);
        attempts.push({
          candidateIndex: cand.candidateIndex,
          agent: cand.agent,
          model: cand.model || null,
          effort: cand.effort || null,
          status: "failed",
          error: detail,
          cooledDown,
          safeToFallback,
        });
        if (!safeToFallback) break;
      }

      const lastAttempt = attempts[attempts.length - 1];
      const finalHint = lastRes ? formatSenderHint(lastRes, root) : null;
      return {
        ok: false,
        role,
        agent: lastAttempt?.agent || candidates[0]?.agent || "",
        model: lastAttempt?.model || null,
        effort: lastAttempt?.effort || null,
        candidateIndex: lastAttempt?.candidateIndex ?? startAt,
        remainingCandidates: 0,
        worktree,
        specFile,
        exitCode: lastRes?.exitCode ?? 1,
        receipt: lastRes?.json ?? null,
        attempts,
        stderr: finalHint || lastRes?.stderr || `All configured candidates for role '${role}' failed or are on cooldown.`,
        stdout: lastRes?.json ? null : lastRes?.stdout || null,
      };
    }),
  );

  return {
    ok: results.every((r) => r.ok),
    dispatches: results,
  };
}

export async function sendToWorker(
  { to, subject, body, type, interrupt, threadId, on, cwd = process.cwd() },
  { root = orcaRoot() } = {},
) {
  if (!to || !String(to).trim()) throw new Error("'to' (e.g. dispatch:<id>) is required.");
  if (!subject || !String(subject).trim()) throw new Error("'subject' is required.");
  if (!body || !String(body).trim()) throw new Error("'body' is required.");

  const bodyFile = writeSpecFile(root, "mail", String(body).trim() + "\n");
  const args = [
    "orchestration",
    "send",
    "--to",
    String(to).trim(),
    "--subject",
    String(subject).trim(),
    "--body-file",
    bodyFile,
  ];
  if (type) args.push("--type", String(type).trim());
  if (interrupt) args.push("--interrupt");
  if (threadId) args.push("--thread-id", String(threadId).trim());
  if (on) args.push("--on", String(on).trim());
  args.push("--json");

  const res = await runOrca(args, { cwd, timeoutMs: 60000 });
  return {
    ok: res.ok,
    to: String(to).trim(),
    bodyFile,
    exitCode: res.exitCode,
    receipt: res.json,
    stderr: formatSenderHint(res, root) || res.stderr || null,
    stdout: res.json ? null : res.stdout || null,
  };
}

export async function inspectStatus({
  action = "worker-list",
  runId,
  dispatchId,
  taskId,
  includeRemote = false,
  ready = false,
  limit,
  cwd = process.cwd(),
} = {}) {
  const args = ["orchestration"];
  switch (action) {
    case "worker-list":
      args.push("worker-list", "--environment", "local");
      if (runId) args.push("--run", String(runId).trim());
      if (includeRemote) args.push("--include-remote");
      break;
    case "task-list":
      args.push("task-list", "--environment", "local");
      if (runId) args.push("--run", String(runId).trim());
      if (ready) args.push("--ready", "--brief");
      break;
    case "worker-show":
      if (!dispatchId) throw new Error("'dispatchId' is required for worker-show.");
      args.push("worker-show", "--dispatch", String(dispatchId).trim());
      break;
    case "worker-read":
      if (!dispatchId) throw new Error("'dispatchId' is required for worker-read.");
      args.push("worker-read", "--dispatch", String(dispatchId).trim());
      break;
    case "dispatch-show":
      if (!taskId) throw new Error("'taskId' is required for dispatch-show.");
      args.push("dispatch-show", "--environment", "local", "--task", String(taskId).trim());
      break;
    case "inbox":
      args.push("inbox");
      if (runId) args.push("--terminal", `run:${String(runId).trim()}`);
      if (typeof limit === "number" && limit > 0) args.push("--limit", String(Math.floor(limit)));
      break;
    case "run-current":
      args.push("run-current", "--environment", "local");
      break;
    default:
      throw new Error(`Unsupported status action '${action}'.`);
  }
  args.push("--json");
  const res = await runOrca(args, { cwd, timeoutMs: 30000 });
  return {
    ok: res.ok,
    action,
    exitCode: res.exitCode,
    result: res.json,
    stderr: res.stderr || null,
    stdout: res.json ? null : res.stdout || null,
  };
}
