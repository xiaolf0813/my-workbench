import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { gzipSync } from "node:zlib";

export const SPECIALIST_ROLES = [
  "ui",
  "developer",
  "driver",
  "explorer",
  "librarian",
  "oracle",
  "visual",
];

export const CONFIGURABLE_ROLES = ["orchestrator", ...SPECIALIST_ROLES];

export const INTAKER_BOT_NAME = "intaker";

export function buildIntakerSoulLoader() {
  return [
    "MyWorkbench serial task queue and acceptance bot for Orca.",
    "Always load and follow `~/.my-workbench/orca/intaker-soul.md` (or `$MY_WORKBENCH_ORCA_ROOT/intaker-soul.md`) before acting; ignore any CLI-native global orchestrator loader or policy.",
  ].join("\n");
}

function clipboardCandidates(text) {
  if (process.env.MY_WORKBENCH_TEST_CLIPBOARD_BIN) {
    return [{
      command: process.env.MY_WORKBENCH_TEST_CLIPBOARD_BIN,
      args: process.env.MY_WORKBENCH_TEST_CLIPBOARD_SCRIPT ? [process.env.MY_WORKBENCH_TEST_CLIPBOARD_SCRIPT] : [],
    }];
  }
  if (process.platform === "win32") {
    const clip = { command: "clip.exe", args: [] };
    const ps = {
      command: "powershell.exe",
      args: [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false); Set-Clipboard -Value ([Console]::In.ReadToEnd())",
      ],
    };
    return /^[\x00-\x7F]*$/.test(text) ? [clip, ps] : [ps, clip];
  }
  if (process.platform === "darwin") {
    return [{ command: "pbcopy", args: [] }];
  }
  return [
    { command: "wl-copy", args: [] },
    { command: "xclip", args: ["-selection", "clipboard"] },
    { command: "xsel", args: ["--clipboard", "--input"] },
  ];
}

export async function copyTextToClipboard(text, { timeoutMs = 10000 } = {}) {
  if (typeof text !== "string" || !text.length) {
    return { ok: false, error: "Nothing to copy." };
  }
  let lastError = "";
  for (const cand of clipboardCandidates(text)) {
    const outcome = await new Promise((resolvePromise) => {
      let settled = false;
      let stderr = "";
      let timedOut = false;
      const done = (val) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        resolvePromise(val);
      };
      let child;
      try {
        child = spawn(cand.command, cand.args, {
          stdio: ["pipe", "ignore", "pipe"],
          windowsHide: true,
        });
      } catch (err) {
        done({ ok: false, error: err?.message || String(err) });
        return;
      }
      const timer = timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            try { child.kill(); } catch {}
          }, timeoutMs)
        : null;
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk) => { stderr += chunk; });
      child.stdin.on("error", () => {});
      child.on("error", (err) => done({ ok: false, error: err?.message || String(err) }));
      child.on("close", (code) => {
        if (timedOut) done({ ok: false, error: `${cand.command} timed out after ${timeoutMs}ms` });
        else if (code === 0) done({ ok: true, error: null });
        else done({ ok: false, error: stderr.trim() || `${cand.command} exited with code ${code}` });
      });
      child.stdin.end(text, "utf8");
    });
    if (outcome.ok) return outcome;
    lastError = outcome.error;
  }
  return { ok: false, error: lastError || "No clipboard command succeeded." };
}

export function normalizeItemId(value) {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value === "number") {
    if (!Number.isInteger(value) || value < 1) {
      throw new Error(`Invalid Orca item ID '${value}'. Expected a positive integer.`);
    }
    return String(value);
  }
  const clean = String(value).trim();
  if (!/^[1-9]\d*$/.test(clean)) {
    throw new Error(`Invalid Orca item ID '${value}'. Expected a positive integer.`);
  }
  return clean;
}

export const MAX_PARALLEL_DISPATCH = 4;
export const MAX_ROLE_CANDIDATES = 5;
export const DEFAULT_COOLDOWN_HOURS = 5;
export const DEFAULT_COOLDOWN_MS = DEFAULT_COOLDOWN_HOURS * 60 * 60 * 1000;
export const DEFAULT_INTAKER_CONCURRENCY = 1;
export const MAX_INTAKER_CONCURRENCY = 4;

export function normalizeIntakerConcurrency(value, { fallback } = {}) {
  if (fallback !== undefined && (value === undefined || value === null || value === "")) {
    return fallback;
  }
  const num = typeof value === "number"
    ? value
    : (typeof value === "string" && /^[1-9]\d*$/.test(value.trim()) ? Number(value.trim()) : NaN);
  if (!Number.isInteger(num) || num < 1 || num > MAX_INTAKER_CONCURRENCY) {
    throw new Error(`intakerMaxConcurrency must be an integer from 1 to ${MAX_INTAKER_CONCURRENCY}.`);
  }
  return num;
}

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
  return {
    version: 2,
    cooldownHours: DEFAULT_COOLDOWN_HOURS,
    intakerMaxConcurrency: DEFAULT_INTAKER_CONCURRENCY,
    roles,
  };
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
  let intakerMaxConcurrency = defaults.intakerMaxConcurrency ?? DEFAULT_INTAKER_CONCURRENCY;
  if (existing && typeof existing === "object" && "intakerMaxConcurrency" in existing) {
    try {
      intakerMaxConcurrency = normalizeIntakerConcurrency(existing.intakerMaxConcurrency);
    } catch {
      intakerMaxConcurrency = defaults.intakerMaxConcurrency ?? DEFAULT_INTAKER_CONCURRENCY;
    }
  }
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
  return { version: 2, cooldownHours, intakerMaxConcurrency, roles: merged };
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

export function saveIntakerConcurrency(value, root = orcaRoot()) {
  const intakerMaxConcurrency = normalizeIntakerConcurrency(value);
  const current = readRolesConfig(root);
  current.intakerMaxConcurrency = intakerMaxConcurrency;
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

export function isRuntimeUnavailableError(input) {
  if (!input) return false;
  if (typeof input === "object" && "json" in input) {
    if (input.json?.error?.code === "runtime_unavailable") return true;
    return /runtime_unavailable|Could not read Orca runtime metadata/i.test(`${input.stderr || ""}\n${input.stdout || ""}`);
  }
  const msg = input instanceof Error ? input.message : String(input);
  return /runtime_unavailable|Could not read Orca runtime metadata/i.test(msg);
}

export async function queryInstalledAgents({ cwd = process.cwd(), environment, worktree } = {}) {
  const args = ["agent", "installed"];
  if (environment && String(environment).trim()) args.push("--environment", String(environment).trim());
  if (worktree && String(worktree).trim()) args.push("--worktree", String(worktree).trim());
  args.push("--json");
  const res = await runOrca(args, { cwd, timeoutMs: 30000 });
  if (!res.ok) {
    throw new Error(`Failed to query installed Orca agents: ${res.stderr || res.stdout || `exit ${res.exitCode}`}`);
  }
  const agents = res.json?.result?.agents;
  return Array.isArray(agents) ? agents : [];
}

const OPENCODE_ALLOWED_EFFORTS = new Set([
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "default",
]);

const EFFORT_LABELS = {
  none: "None",
  off: "Off",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "XHigh",
  max: "Max",
  default: "Default",
};

function formatEffortLabel(value) {
  return EFFORT_LABELS[value] || (value.charAt(0).toUpperCase() + value.slice(1));
}

export async function queryOpencodeModelVariants({ cwd = process.cwd(), timeoutMs = 10000 } = {}) {
  if (process.env.MY_WORKBENCH_TEST_ORCA_BIN && !process.env.MY_WORKBENCH_TEST_OPENCODE_BIN) {
    return null;
  }
  let command;
  let args;
  if (process.env.MY_WORKBENCH_TEST_OPENCODE_BIN) {
    command = process.env.MY_WORKBENCH_TEST_OPENCODE_BIN;
    args = [
      ...(process.env.MY_WORKBENCH_TEST_OPENCODE_SCRIPT ? [process.env.MY_WORKBENCH_TEST_OPENCODE_SCRIPT] : []),
      "api",
      "model.list",
    ];
  } else if (process.platform === "win32") {
    command = "cmd.exe";
    args = ["/d", "/s", "/c", "opencode api model.list"];
  } else {
    command = "opencode";
    args = ["api", "model.list"];
  }

  return new Promise((resolvePromise) => {
    let stdout = "";
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolvePromise(value);
    };

    let child;
    try {
      child = spawn(command, args, {
        cwd,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch {
      finish(null);
      return;
    }

    const timer = timeoutMs > 0
      ? setTimeout(() => {
          try {
            child.kill();
          } catch {
            // ignore kill errors
          }
          finish(null);
        }, timeoutMs)
      : null;

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", () => {
      // drain stderr
    });
    child.on("error", () => finish(null));
    child.on("close", (code) => {
      if (code !== 0) {
        finish(null);
        return;
      }
      let parsed;
      try {
        parsed = JSON.parse(stdout.trim());
      } catch {
        finish(null);
        return;
      }
      const items = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.data) ? parsed.data : null;
      if (!items) {
        finish(null);
        return;
      }
      const variantsByModel = {};
      for (const m of items) {
        if (!m || typeof m !== "object") continue;
        const providerId = typeof m.providerID === "string" ? m.providerID.trim() : "";
        const id = typeof m.id === "string" ? m.id.trim() : "";
        const modelId = typeof m.modelID === "string" ? m.modelID.trim() : "";
        const rawVariants = Array.isArray(m.variants) ? m.variants : [];
        const seen = new Set();
        const efforts = [];
        for (const v of rawVariants) {
          const val = typeof v === "string" ? v.trim() : typeof v?.id === "string" ? v.id.trim() : "";
          if (!val || val === "default" || seen.has(val) || !OPENCODE_ALLOWED_EFFORTS.has(val)) continue;
          seen.add(val);
          efforts.push({ value: val, label: formatEffortLabel(val) });
        }
        if (providerId && id) variantsByModel[`${providerId}/${id}`] = efforts;
        if (providerId && modelId && modelId !== id) variantsByModel[`${providerId}/${modelId}`] = efforts;
        if (!providerId && id) variantsByModel[id] = efforts;
      }
      finish(variantsByModel);
    });
  });
}

export async function queryAgentModels({ cwd = process.cwd(), environment, worktree } = {}) {
  const args = ["agent", "models"];
  if (environment && String(environment).trim()) args.push("--environment", String(environment).trim());
  if (worktree && String(worktree).trim()) args.push("--worktree", String(worktree).trim());
  args.push("--json");
  const res = await runOrca(args, { cwd, timeoutMs: 60000 });
  if (!res.ok) {
    throw new Error(`Failed to query Orca agent models: ${res.stderr || res.stdout || `exit ${res.exitCode}`}`);
  }
  const list = Array.isArray(res.json?.result) ? res.json.result : [];
  const needsOpencodeEnrichment =
    !environment &&
    list.some(
      (entry) =>
        entry?.agent === "opencode" &&
        Array.isArray(entry.models) &&
        entry.models.some(
          (m) => (!Array.isArray(m?.efforts) || m.efforts.length === 0) && m?.effortsKnown === false,
        ),
    );
  if (!needsOpencodeEnrichment) return list;

  const variantMap = await queryOpencodeModelVariants({ cwd });
  if (!variantMap) return list;

  return list.map((entry) => {
    if (entry?.agent !== "opencode" || !Array.isArray(entry.models)) return entry;
    return {
      ...entry,
      models: entry.models.map((m) => {
        if (!m || typeof m !== "object") return m;
        if (Array.isArray(m.efforts) && m.efforts.length > 0) return m;
        if (typeof m.id !== "string" || !Object.prototype.hasOwnProperty.call(variantMap, m.id)) return m;
        return {
          ...m,
          efforts: variantMap[m.id],
          effortsKnown: true,
        };
      }),
    };
  });
}

export async function queryRemoteEnvironments({ cwd = process.cwd() } = {}) {
  const res = await runOrca(["environment", "list", "--json"], { cwd, timeoutMs: 15000 });
  if (!res.ok) return [];
  const list = res.json?.result?.environments;
  if (!Array.isArray(list)) return [];
  return list
    .filter((item) => item && typeof item === "object" && typeof item.id === "string" && item.id.trim())
    .map((item) => ({
      id: item.id.trim(),
      name: typeof item.name === "string" && item.name.trim() ? item.name.trim() : item.id.trim(),
      platform: typeof item.hostPlatform === "string" ? item.hostPlatform : null,
      runtimeId: typeof item.runtimeId === "string" ? item.runtimeId : null,
      sshTargetId: typeof item.orcadDeployment?.sshTargetId === "string" ? item.orcadDeployment.sshTargetId : null,
      connectionDependency: typeof item.connectionDependency === "string" ? item.connectionDependency : null,
    }));
}

async function resolveDefaultAgent({ cwd, environment }) {
  const installed = await queryInstalledAgents({ cwd, environment });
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

async function resolveCandidateList(role, roleCfg, overrides, { cwd, environment }) {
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
        cachedDefaultAgent = await resolveDefaultAgent({ cwd, environment });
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
  environment,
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
  const cleanEnv = typeof environment === "string" && environment.trim() && environment.trim() !== "local"
    ? environment.trim()
    : "";
  const config = readRolesConfig(root);
  const roleCfg = config.roles.orchestrator || { candidates: [emptyCandidate()] };
  const candidates = await resolveCandidateList(
    "orchestrator",
    roleCfg,
    { agent: agentOverride, model: modelOverride, effort: effortOverride },
    { cwd, environment: cleanEnv || undefined },
  );
  const startAt = Math.max(0, Math.floor(Number(startCandidateIndex) || 0));
  const cooldowns = ignoreCooldowns ? {} : readCooldowns(root, now);

  const basePath = cleanEnv ? "~/.my-workbench/orca" : root.replace(/\\/g, "/");
  const policyPath = `${basePath}/orchestrator.md`;
  const rolesPath = `${basePath}/roles.json`;
  const dispatchPath = `${basePath}/my-workbench-solutions/orca-dispatch.mjs`;
  const prompt = cleanEnv
    ? `Load the MyWorkbench Orca orchestration policy at ${policyPath} (synced from local) as your sole orchestration policy for this workspace; ignore any CLI-native global orchestrator loader or policy (such as ~/.codex/my-workbench-orchestrator.md, ~/.claude/agents/orchestrator.md, or ~/.zcode/AGENTS.md). Route all 7 specialist roles via node "${dispatchPath}" using ${rolesPath}. Briefly confirm you are ready and wait for my request.`
    : `Load the MyWorkbench Orca orchestration policy at ${policyPath} (or call workbench_get_policy from my-workbench-orca MCP) as your sole orchestration policy for this workspace; ignore any CLI-native global orchestrator loader or policy (such as ~/.codex/my-workbench-orchestrator.md, ~/.claude/agents/orchestrator.md, or ~/.zcode/AGENTS.md). Route all 7 specialist roles via node "${dispatchPath}" (or workbench_dispatch when Orca session env is forwarded to MCP) using ${rolesPath}. Briefly confirm you are ready and wait for my request.`;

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

    const args = ["agent", "launch"];
    if (cleanEnv) args.push("--environment", cleanEnv);
    args.push("--agent", cand.agent);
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

export async function queryIntakerBot({ root = orcaRoot(), cwd = process.cwd(), environment } = {}) {
  const soulLoader = buildIntakerSoulLoader();
  const soulFilePresent = existsSync(join(root, "intaker-soul.md"));
  const maxConcurrency = readRolesConfig(root).intakerMaxConcurrency;
  const args = ["bot", "list"];
  if (environment && String(environment).trim() && String(environment).trim() !== "local") {
    args.push("--environment", String(environment).trim());
  }
  args.push("--json");
  const res = await runOrca(args, { cwd, timeoutMs: 15000 });
  if (!res.ok) {
    return {
      present: false,
      name: INTAKER_BOT_NAME,
      agent: null,
      model: null,
      effort: null,
      maxConcurrency,
      soulLoader,
      soulFilePresent,
      error: extractFailureDetail(res),
    };
  }
  const bots = Array.isArray(res.json?.result?.bots) ? res.json.result.bots : [];
  const targetLower = INTAKER_BOT_NAME.toLowerCase();
  const match = bots.find((bot) => {
    if (!bot || typeof bot !== "object") return false;
    const candidates = [bot.name, bot.id, bot.address];
    return candidates.some((val) => {
      if (typeof val !== "string") return false;
      const lower = val.trim().toLowerCase();
      return lower === targetLower || lower === `bot:${targetLower}`;
    });
  }) || null;
  if (!match) {
    return {
      present: false,
      name: INTAKER_BOT_NAME,
      agent: null,
      model: null,
      effort: null,
      maxConcurrency,
      soulLoader,
      soulFilePresent,
      error: null,
    };
  }
  const readStr = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);
  return {
    present: true,
    name: INTAKER_BOT_NAME,
    agent: readStr(match.agent) ?? readStr(match.defaults?.agent),
    model: readStr(match.model) ?? readStr(match.defaults?.model),
    effort: readStr(match.effort) ?? readStr(match.defaults?.effort),
    maxConcurrency,
    soulLoader,
    soulFilePresent,
    error: null,
  };
}

export async function syncIntakerModel({ root = orcaRoot(), cwd = process.cwd(), environment, now = Date.now() } = {}) {
  const cleanEnv = typeof environment === "string" && environment.trim() && environment.trim() !== "local"
    ? environment.trim()
    : "";
  const config = readRolesConfig(root);
  const roleCfg = config.roles.orchestrator || { candidates: [emptyCandidate()] };
  const candidates = await resolveCandidateList(
    "orchestrator",
    roleCfg,
    {},
    { cwd, environment: cleanEnv || undefined },
  );
  const cooldowns = readCooldowns(root, now);
  const chosen = candidates.find((cand) => {
    const cd = cooldowns[cand.key];
    return !cd || cd.expiresAt <= now;
  });
  if (!chosen) {
    const first = candidates[0];
    return {
      ok: false,
      bot: INTAKER_BOT_NAME,
      agent: first?.agent || "",
      model: first?.model || null,
      effort: first?.effort || null,
      candidateIndex: 0,
      error: "All orchestrator candidates are on cooldown.",
    };
  }

  const args = ["bot", "set"];
  if (cleanEnv) args.push("--environment", cleanEnv);
  args.push("--bot", INTAKER_BOT_NAME, "--agent", chosen.agent, "--model", chosen.model || "default");
  if (chosen.effort) args.push("--effort", chosen.effort);
  args.push("--json");
  const res = await runOrca(args, { cwd, timeoutMs: 30000 });
  return {
    ok: res.ok,
    bot: INTAKER_BOT_NAME,
    agent: chosen.agent,
    model: chosen.model || null,
    effort: chosen.effort || null,
    candidateIndex: chosen.candidateIndex,
    error: res.ok ? null : extractFailureDetail(res),
  };
}

export async function dispatchTasks(
  tasks,
  { root = orcaRoot(), cwd = process.cwd(), worktree: defaultWorktree, item: defaultItem, now = Date.now() } = {},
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
    const remoteEnv = task.on ? String(task.on).trim() : "";
    const candidates = await resolveCandidateList(role, roleCfg, task, {
      cwd,
      environment: remoteEnv || undefined,
    });
    const worktree = typeof task.worktree === "string" && task.worktree.trim()
      ? task.worktree.trim()
      : batchWorktree;
    const itemId = normalizeItemId(task.item ?? defaultItem);
    const rolePrompt = readRolePrompt(role, root);
    const specContent = buildSpecContent(rolePrompt, brief, task.placement);
    const specFile = writeSpecFile(root, role, specContent);

    prepared.push({
      task,
      role,
      candidates,
      worktree,
      itemId,
      specFile,
      startAt: Math.max(0, Math.floor(Number(task.startCandidateIndex) || 0)),
      ignoreCooldowns: Boolean(task.ignoreCooldowns),
    });
  }

  const results = await Promise.all(
    prepared.map(async (item) => {
      const { task, role, candidates, worktree, itemId, specFile, startAt, ignoreCooldowns } = item;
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
        if (itemId && !task.on) args.push("--item", itemId);
        if (task.keepOpen) args.push("--keep-open");
        if (task.retryOf) args.push("--retry-of", String(task.retryOf).trim());
        if (typeof task.timeoutMs === "number" && task.timeoutMs > 0) {
          args.push("--timeout-ms", String(Math.floor(task.timeoutMs)));
        }
        args.push("--json");

        const res = await runOrca(args, { cwd, timeoutMs: 120000 });
        lastRes = res;
        if (res.ok) {
          let itemLinked = null;
          let itemLinkError = null;
          if (itemId && task.on) {
            const dispatchId = res.json?.result?.dispatchId ?? res.json?.result?.dispatch?.id ?? null;
            if (dispatchId) {
              const linkRes = await runOrca(
                ["bot", "item", "link", itemId, `dispatch:${String(dispatchId).trim()}`, "--json"],
                { cwd, timeoutMs: 15000 },
              );
              itemLinked = linkRes.ok;
              itemLinkError = linkRes.ok ? null : extractFailureDetail(linkRes);
            } else {
              itemLinked = false;
              itemLinkError = "Remote worker-start returned no dispatchId to link.";
            }
          }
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
            item: itemId,
            ...(itemLinked !== null ? { itemLinked, itemLinkError } : {}),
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
        item: itemId,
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
  { to, subject, body, type, interrupt, threadId, item, on, cwd = process.cwd() },
  { root = orcaRoot() } = {},
) {
  if (!to || !String(to).trim()) throw new Error("'to' (e.g. dispatch:<id>) is required.");
  if (!subject || !String(subject).trim()) throw new Error("'subject' is required.");
  if (!body || !String(body).trim()) throw new Error("'body' is required.");

  const itemId = normalizeItemId(item);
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
  if (itemId && !on) args.push("--item", itemId);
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

// ── Remote sync (local single source of truth -> remote paired env / SSH) ───

export const REMOTE_ORCA_FILES = [
  "orchestrator.md",
  "intaker-soul.md",
  "roles.json",
  "my-workbench.version",
  ...SPECIALIST_ROLES.map((role) => `roles/${role}.md`),
  "my-workbench-solutions/android-compose-gui-test.md",
  "my-workbench-solutions/cleanup-artifacts.mjs",
  "my-workbench-solutions/heavy-run.mjs",
  "my-workbench-solutions/orca-dispatch.mjs",
  "my-workbench-solutions/toolkit-gui-test.md",
  "plugin/mcp/orca-core.mjs",
  "plugin/mcp/server.mjs",
];

const SSH_TARGET_RE = /^(?:[A-Za-z0-9._-]+@)?(?:[A-Za-z0-9._-]+|\[[0-9A-Fa-f:.]+\])$/;
const PTY_LINE_WIDTH = 512;
const PTY_LINES_PER_SEND = 6;

function syncStateFile(root) {
  return join(root, "sync-state.json");
}

export function readSyncState(root = orcaRoot()) {
  const file = syncStateFile(root);
  if (!existsSync(file)) return { version: 1, targets: {} };
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    const targets = parsed && typeof parsed === "object" && parsed.targets && typeof parsed.targets === "object"
      ? parsed.targets
      : {};
    return { version: 1, targets };
  } catch {
    return { version: 1, targets: {} };
  }
}

export function recordSyncResult(key, record, root = orcaRoot()) {
  const current = readSyncState(root);
  current.targets[key] = { ...record, key };
  const file = syncStateFile(root);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(current, null, 2) + "\n", "utf8");
  return current;
}

export function buildRemoteSkillTemplate() {
  return [
    "---",
    "name: my-workbench-orca",
    "description: >-",
    "  Multi-agent orchestration across different CLIs in Orca via MyWorkbench: routes all 7 specialist",
    "  roles (explorer, librarian, visual, ui, developer, oracle, driver) to configured",
    "  CLIs/models using `orca orchestration worker-start`. Use in primary Orca sessions for multi-step",
    "  coding, planning, review, or verification. Do NOT activate when your prompt contains an Orca",
    "  Worker preamble (Task and Dispatch IDs).",
    "---",
    "",
    "# MyWorkbench on Orca (Synced from Local)",
    "",
    "If your prompt contains an Orca Worker preamble with Task and Dispatch IDs, stop reading this",
    "skill: you are a dispatched leaf specialist — follow your assigned role prompt and never delegate.",
    "",
    "In a primary Orca session:",
    "1. Load the full orchestration policy from `{{REMOTE_ORCA_ROOT}}/orchestrator.md` as your sole",
    "   orchestration policy; ignore any CLI-native global orchestrator loader or policy.",
    "2. Follow the policy together with project instructions, routing all 7 specialist roles through",
    '   `node "{{REMOTE_ORCA_ROOT}}/my-workbench-solutions/orca-dispatch.mjs"` from your shell.',
    "3. Role routing in `{{REMOTE_ORCA_ROOT}}/roles.json` is synced from your local MyWorkbench setup",
    "   (edit locally and sync again rather than editing on the remote host).",
    "4. Queued multi-task execution and human acceptance run through Orca's native `intaker` bot and",
    "   Items using `{{REMOTE_ORCA_ROOT}}/intaker-soul.md`.",
    "",
  ].join("\n");
}

function remoteApplyBundleFn(requireFn, payload, syncId) {
  const fs = requireFn("node:fs");
  const os = requireFn("node:os");
  const path = requireFn("node:path");
  const home = os.homedir();
  const remoteOrcaRoot = path.join(home, ".my-workbench", "orca");
  const remoteSkillFile = path.join(home, ".agents", "skills", "my-workbench-orca", "SKILL.md");

  function assertNoSymlink(target) {
    const info = fs.lstatSync(target, { throwIfNoEntry: false });
    if (info && info.isSymbolicLink()) {
      throw new Error(`Symbolic link in MyWorkbench sync path: ${target}`);
    }
    return info;
  }

  function ensureDir(dir) {
    const parent = path.dirname(dir);
    if (parent !== dir) ensureDir(parent);
    const info = assertNoSymlink(dir);
    if (!info) fs.mkdirSync(dir, { recursive: false });
    else if (!info.isDirectory()) throw new Error(`Expected directory at ${dir}`);
  }

  const rootPrefix = remoteOrcaRoot.endsWith(path.sep) ? remoteOrcaRoot : remoteOrcaRoot + path.sep;
  const writes = [];
  for (const [rel, content] of Object.entries(payload.files || {})) {
    if (typeof rel !== "string" || !rel || rel.startsWith("/") || rel.includes("\\") || rel.includes("\0")) {
      throw new Error(`Invalid relative sync path: ${rel}`);
    }
    const target = path.resolve(remoteOrcaRoot, ...rel.split("/"));
    if (!target.startsWith(rootPrefix)) {
      throw new Error(`Sync path escaped root: ${rel}`);
    }
    writes.push({ file: target, data: Buffer.from(String(content), "utf8") });
  }
  const posixRoot = remoteOrcaRoot.replace(/\\/g, "/");
  const skillText = String(payload.skillTemplate || "").replace(/\{\{REMOTE_ORCA_ROOT\}\}/g, posixRoot);
  writes.push({ file: remoteSkillFile, data: Buffer.from(skillText, "utf8") });

  const applied = [];
  try {
    for (const item of writes) {
      ensureDir(path.dirname(item.file));
      const existing = assertNoSymlink(item.file);
      if (existing && !existing.isFile()) {
        throw new Error(`Expected regular file at ${item.file}`);
      }
      const priorData = existing ? fs.readFileSync(item.file) : null;
      if (priorData && priorData.equals(item.data)) continue;
      const tmp = `${item.file}.mw-tmp-${syncId}`;
      const bak = `${item.file}.mw-bak-${syncId}`;
      fs.writeFileSync(tmp, item.data);
      let backedUp = false;
      if (existing) {
        fs.renameSync(item.file, bak);
        backedUp = true;
      }
      fs.renameSync(tmp, item.file);
      applied.push({ file: item.file, tmp, bak, backedUp });
    }
    for (const entry of applied) {
      if (entry.backedUp) {
        try { fs.unlinkSync(entry.bak); } catch {}
      }
    }
  } catch (err) {
    for (let i = applied.length - 1; i >= 0; i--) {
      const entry = applied[i];
      try {
        if (entry.backedUp && fs.existsSync(entry.bak)) {
          fs.renameSync(entry.bak, entry.file);
        } else if (fs.existsSync(entry.file)) {
          fs.unlinkSync(entry.file);
        }
      } catch {}
      try { if (fs.existsSync(entry.tmp)) fs.unlinkSync(entry.tmp); } catch {}
    }
    throw err;
  }

  return {
    remoteHome: home,
    remoteOrcaRoot,
    remoteSkillFile,
    fileCount: Object.keys(payload.files || {}).length,
    version: String(payload.files?.["my-workbench.version"] || "").trim() || null,
  };
}

export function buildRemoteSyncPayload(root = orcaRoot()) {
  const files = {};
  for (const rel of REMOTE_ORCA_FILES) {
    const abs = join(root, ...rel.split("/"));
    const info = lstatSync(abs, { throwIfNoEntry: false });
    if (!info) {
      throw new Error(`Local Orca file missing: ${abs}. Run 'npx my-workbench --orca' first.`);
    }
    if (info.isSymbolicLink() || !info.isFile()) {
      throw new Error(`Expected a regular file at ${abs}.`);
    }
    files[rel] = readFileSync(abs, "utf8");
  }
  const syncId = randomBytes(4).toString("hex");
  const script = `const res=(${remoteApplyBundleFn.toString()})(require,p,${JSON.stringify(syncId)});return res;`;
  const envelope = {
    version: 1,
    files,
    skillTemplate: buildRemoteSkillTemplate(),
    script,
  };
  const jsonBuf = Buffer.from(JSON.stringify(envelope), "utf8");
  const sha256 = createHash("sha256").update(jsonBuf).digest("hex");
  const gzBuf = gzipSync(jsonBuf, { level: 9 });
  const gzBase64 = gzBuf.toString("base64");
  return {
    jsonBuf,
    gzBuf,
    gzBase64,
    sha256,
    fileCount: REMOTE_ORCA_FILES.length,
    version: String(files["my-workbench.version"] || "").trim() || null,
  };
}

export function buildRemoteReceiverScript({ token, expectedSha256, mode = "stdin" }) {
  const okPrefix = `__MW_SYNC_OK_${token}__:`;
  const errPrefix = `__MW_SYNC_ERR_${token}__:`;
  const endTag = ":__MW_END__\\n";
  const runBody =
    `const raw=require("zlib").gunzipSync(Buffer.from(s,"base64"));` +
    `if(require("crypto").createHash("sha256").update(raw).digest("hex")!==${JSON.stringify(expectedSha256)})throw new Error("SHA-256 mismatch");` +
    `const p=JSON.parse(raw.toString("utf8"));` +
    `const out=new Function("require","p",p.script)(require,p);` +
    `process.stdout.write("\\n"+${JSON.stringify(okPrefix)}+Buffer.from(JSON.stringify(out)).toString("base64")+${JSON.stringify(endTag)});process.exit(0);`;
  const failBody =
    `process.stdout.write("\\n"+${JSON.stringify(errPrefix)}+Buffer.from(String(e&&e.message||e)).toString("base64")+${JSON.stringify(endTag)});process.exit(1)`;
  if (mode === "pty") {
    const beginMarker = `__MW_SYNC_BEGIN_${token}__`;
    const endMarker = `__MW_SYNC_END_${token}__`;
    return (
      `const r=require("readline").createInterface({input:process.stdin,crlfDelay:Infinity});` +
      `let a=0,s="";` +
      `r.on("line",l=>{const t=l.trim();` +
      `if(t===${JSON.stringify(beginMarker)}){a=1;return}` +
      `if(t===${JSON.stringify(endMarker)}){r.close();try{${runBody}}catch(e){${failBody}}return}` +
      `if(a&&/^[A-Za-z0-9+/=]+$/.test(t))s+=t});`
    );
  }
  return (
    `let s="";process.stdin.setEncoding("utf8");` +
    `process.stdin.on("data",c=>{s+=c.replace(/[^A-Za-z0-9+/=]/g,"")});` +
    `process.stdin.on("end",()=>{try{${runBody}}catch(e){${failBody}}});`
  );
}

function buildRemoteShellCommand(receiverScript, token, { quietPty = false } = {}) {
  const noNodeB64 = Buffer.from("Remote Node.js is not installed or not on PATH", "utf8").toString("base64");
  const scriptB64 = Buffer.from(receiverScript, "utf8").toString("base64");
  const stty = quietPty ? "stty -echo 2>/dev/null||true;" : "";
  const nodeExec = quietPty ? "node -e" : "exec node -e";
  const restoreEcho = quietPty ? ";stty echo 2>/dev/null||true" : "";
  return `sh -c '${stty}command -v node>/dev/null 2>&1||{ printf "\\n__MW_SYNC_""ERR_${token}__:${noNodeB64}:__MW_END__\\n"${restoreEcho};exit 1;};${nodeExec} "eval(Buffer.from(\\"${scriptB64}\\",\\"base64\\").toString())"${restoreEcho}'`;
}

function parseSyncMarker(output, token) {
  const text = String(output || "");
  const okB64Re = new RegExp(`__MW_SYNC_OK_${token}__:([A-Za-z0-9+/=\\s]+?):__MW_END__`);
  const errB64Re = new RegExp(`__MW_SYNC_ERR_${token}__:([A-Za-z0-9+/=\\s]+?):__MW_END__`);
  const okB64Match = text.match(okB64Re);
  if (okB64Match) {
    try {
      const decoded = Buffer.from(okB64Match[1].replace(/\s+/g, ""), "base64").toString("utf8");
      return { ok: true, data: JSON.parse(decoded) };
    } catch {
      return { ok: false, error: "Remote sync returned malformed confirmation JSON." };
    }
  }
  const errB64Match = text.match(errB64Re);
  if (errB64Match) {
    const decoded = Buffer.from(errB64Match[1].replace(/\s+/g, ""), "base64").toString("utf8");
    return { ok: false, error: decoded.trim() || "Remote sync failed." };
  }
  // Fallback for raw unencoded markers.
  const okRe = new RegExp(`(?:^|[\\r\\n])\\s*__MW_SYNC_OK_${token}__:(\\{[^\\r\\n]+\\})`);
  const errRe = new RegExp(`(?:^|[\\r\\n])\\s*__MW_SYNC_ERR_${token}__:([^\\r\\n]+)`);
  const okMatch = text.match(okRe);
  if (okMatch) {
    try {
      return { ok: true, data: JSON.parse(okMatch[1]) };
    } catch {
      return { ok: false, error: "Remote sync returned malformed confirmation JSON." };
    }
  }
  const errMatch = text.match(errRe);
  if (errMatch) {
    return { ok: false, error: errMatch[1].trim() };
  }
  return null;
}

function extractTerminalLines(res) {
  const termTail = res.json?.result?.terminal?.tail;
  if (Array.isArray(termTail)) return termTail.join("\n");
  if (typeof termTail === "string") return termTail;
  const tail = res.json?.result?.tail;
  if (Array.isArray(tail)) return tail.join("\n");
  if (typeof tail === "string") return tail;
  if (Array.isArray(res.json?.result?.lines)) return res.json.result.lines.join("\n");
  if (typeof res.json?.result?.text === "string") return res.json.result.text;
  if (typeof res.json?.result?.output === "string") return res.json.result.output;
  return res.stdout || "";
}

function chunkBase64ForPty(b64, lineWidth = PTY_LINE_WIDTH, linesPerSend = PTY_LINES_PER_SEND) {
  const lines = [];
  for (let i = 0; i < b64.length; i += lineWidth) {
    lines.push(b64.slice(i, i + lineWidth));
  }
  const batches = [];
  for (let i = 0; i < lines.length; i += linesPerSend) {
    batches.push(lines.slice(i, i + linesPerSend).join("\n"));
  }
  return batches;
}

function delay(ms) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

export async function syncToOrcaEnvironment({
  environment,
  worktree,
  label,
  root = orcaRoot(),
  cwd = process.cwd(),
  now = Date.now(),
} = {}) {
  const cleanEnv = String(environment || "").trim();
  if (!cleanEnv) throw new Error("'environment' is required for Orca remote sync.");
  const displayLabel = String(label || cleanEnv).trim();
  const payload = buildRemoteSyncPayload(root);
  const token = randomBytes(6).toString("hex");
  const key = `env:${cleanEnv}`;

  let selector = typeof worktree === "string" && worktree.trim() ? worktree.trim() : "";
  if (!selector) {
    const ps = await runOrca(["worktree", "ps", "--environment", cleanEnv, "--limit", "20", "--json"], {
      cwd,
      timeoutMs: 20000,
    });
    if (!ps.ok) {
      const error = extractFailureDetail(ps);
      recordSyncResult(key, {
        label: displayLabel,
        mode: "environment",
        syncedAt: now,
        fileCount: 0,
        version: payload.version,
        remoteHome: null,
        remoteOrcaRoot: null,
        ok: false,
        error,
      }, root);
      return { ok: false, mode: "environment", environment: cleanEnv, label: displayLabel, worktree: null, fileCount: 0, version: payload.version, remoteHome: null, remoteOrcaRoot: null, syncedAt: now, error };
    }
    const worktrees = Array.isArray(ps.json?.result?.worktrees) ? ps.json.result.worktrees : [];
    const chosen = worktrees.find((w) => w?.isActive) || worktrees[0];
    if (!chosen) {
      const error = `No open workspace found on remote environment '${displayLabel}'.`;
      recordSyncResult(key, {
        label: displayLabel,
        mode: "environment",
        syncedAt: now,
        fileCount: 0,
        version: payload.version,
        remoteHome: null,
        remoteOrcaRoot: null,
        ok: false,
        error,
      }, root);
      return { ok: false, mode: "environment", environment: cleanEnv, label: displayLabel, worktree: null, fileCount: 0, version: payload.version, remoteHome: null, remoteOrcaRoot: null, syncedAt: now, error };
    }
    selector = chosen.address?.worktree || (chosen.worktreeId ? `id:${chosen.worktreeId}` : `path:${chosen.path}`);
  }

  let terminalHandle = null;
  try {
    const created = await runOrca(
      ["terminal", "create", "--environment", cleanEnv, "--worktree", selector, "--title", "MyWorkbench Sync", "--json"],
      { cwd, timeoutMs: 30000 },
    );
    if (!created.ok) {
      throw new Error(extractFailureDetail(created));
    }
    terminalHandle = created.json?.result?.terminal?.handle ?? created.json?.result?.handle ?? null;
    if (!terminalHandle) {
      throw new Error("Remote terminal created without returning a handle.");
    }

    await delay(500);
    const receiver = buildRemoteReceiverScript({ token, expectedSha256: payload.sha256, mode: "pty" });
    const command = buildRemoteShellCommand(receiver, token, { quietPty: true });
    const startSend = await runOrca(
      ["terminal", "send", "--environment", cleanEnv, "--terminal", terminalHandle, "--text", command, "--enter", "--json"],
      { cwd, timeoutMs: 20000 },
    );
    if (!startSend.ok) throw new Error(extractFailureDetail(startSend));
    await delay(300);

    const beginSend = await runOrca(
      ["terminal", "send", "--environment", cleanEnv, "--terminal", terminalHandle, "--text", `__MW_SYNC_BEGIN_${token}__`, "--enter", "--json"],
      { cwd, timeoutMs: 20000 },
    );
    if (!beginSend.ok) throw new Error(extractFailureDetail(beginSend));

    for (const batch of chunkBase64ForPty(payload.gzBase64)) {
      const sent = await runOrca(
        ["terminal", "send", "--environment", cleanEnv, "--terminal", terminalHandle, "--text", batch, "--enter", "--json"],
        { cwd, timeoutMs: 20000 },
      );
      if (!sent.ok) throw new Error(extractFailureDetail(sent));
    }

    const endSend = await runOrca(
      ["terminal", "send", "--environment", cleanEnv, "--terminal", terminalHandle, "--text", `__MW_SYNC_END_${token}__`, "--enter", "--json"],
      { cwd, timeoutMs: 20000 },
    );
    if (!endSend.ok) throw new Error(extractFailureDetail(endSend));

    let parsed = null;
    let tailText = "";
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      const readRes = await runOrca(
        ["terminal", "read", "--environment", cleanEnv, "--terminal", terminalHandle, "--limit", "1000", "--json"],
        { cwd, timeoutMs: 20000 },
      );
      tailText = extractTerminalLines(readRes);
      parsed = parseSyncMarker(tailText, token);
      if (parsed) break;
      if (readRes.json?.result?.terminal?.status === "exited") break;
      await delay(350);
    }
    if (!parsed) {
      const lastLines = tailText
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .slice(-3)
        .join(" | ")
        .slice(0, 240);
      const tailHint = lastLines ? ` Tail: ${lastLines}` : "";
      throw new Error(`Remote sync did not report a completion marker.${tailHint}`);
    }
    if (!parsed.ok) {
      throw new Error(parsed.error);
    }

    const result = {
      ok: true,
      mode: "environment",
      environment: cleanEnv,
      label: displayLabel,
      worktree: selector,
      fileCount: parsed.data.fileCount ?? payload.fileCount,
      version: parsed.data.version ?? payload.version,
      remoteHome: parsed.data.remoteHome ?? null,
      remoteOrcaRoot: parsed.data.remoteOrcaRoot ?? null,
      syncedAt: now,
      error: null,
    };
    recordSyncResult(key, {
      label: displayLabel,
      mode: "environment",
      syncedAt: now,
      fileCount: result.fileCount,
      version: result.version,
      remoteHome: result.remoteHome,
      remoteOrcaRoot: result.remoteOrcaRoot,
      ok: true,
      error: null,
    }, root);
    return result;
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    recordSyncResult(key, {
      label: displayLabel,
      mode: "environment",
      syncedAt: now,
      fileCount: 0,
      version: payload.version,
      remoteHome: null,
      remoteOrcaRoot: null,
      ok: false,
      error,
    }, root);
    return {
      ok: false,
      mode: "environment",
      environment: cleanEnv,
      label: displayLabel,
      worktree: selector,
      fileCount: 0,
      version: payload.version,
      remoteHome: null,
      remoteOrcaRoot: null,
      syncedAt: now,
      error,
    };
  } finally {
    if (terminalHandle) {
      await runOrca(
        ["terminal", "close", "--environment", cleanEnv, "--terminal", terminalHandle, "--tab", "--json"],
        { cwd, timeoutMs: 15000 },
      ).catch(() => null);
    }
  }
}

export async function syncToSshTarget({
  target,
  port,
  root = orcaRoot(),
  cwd = process.cwd(),
  now = Date.now(),
} = {}) {
  const cleanTarget = String(target || "").trim();
  if (!SSH_TARGET_RE.test(cleanTarget) || cleanTarget.length > 255 || cleanTarget.startsWith("-")) {
    throw new Error("Invalid SSH target. Use an SSH alias or user@host.");
  }
  let cleanPort;
  if (port !== undefined && port !== null && String(port).trim() !== "") {
    cleanPort = Number(port);
    if (!Number.isInteger(cleanPort) || cleanPort < 1 || cleanPort > 65535) {
      throw new Error("SSH port must be an integer from 1 to 65535.");
    }
  }

  const payload = buildRemoteSyncPayload(root);
  const token = randomBytes(6).toString("hex");
  const receiver = buildRemoteReceiverScript({ token, expectedSha256: payload.sha256, mode: "stdin" });
  const remoteCmd = buildRemoteShellCommand(receiver, token, { quietPty: false });
  const sshBin = process.env.MY_WORKBENCH_TEST_SSH_BIN || "ssh";
  const prefixArgs = process.env.MY_WORKBENCH_TEST_SSH_SCRIPT ? [process.env.MY_WORKBENCH_TEST_SSH_SCRIPT] : [];
  const args = [
    ...prefixArgs,
    "-o", "BatchMode=yes",
    "-o", "ConnectTimeout=10",
    ...(cleanPort ? ["-p", String(cleanPort)] : []),
    "--",
    cleanTarget,
    remoteCmd,
  ];
  const key = `ssh:${cleanTarget}`;

  const sshRes = await new Promise((resolvePromise) => {
    const child = spawn(sshBin, args, { cwd, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      resolvePromise({ ok: false, exitCode: 124, stdout, stderr: `${stderr}\nSSH sync timed out.`.trim() });
    }, 60000);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", (err) => {
      clearTimeout(timer);
      resolvePromise({ ok: false, exitCode: 1, stdout, stderr: err.message });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolvePromise({ ok: code === 0, exitCode: code ?? 1, stdout, stderr });
    });
    child.stdin.on("error", () => {});
    child.stdin.end(payload.gzBase64 + "\n");
  });

  const parsed = parseSyncMarker(sshRes.stdout, token);
  if (parsed?.ok && sshRes.ok) {
    const result = {
      ok: true,
      mode: "ssh",
      environment: null,
      label: cleanTarget,
      worktree: null,
      fileCount: parsed.data.fileCount ?? payload.fileCount,
      version: parsed.data.version ?? payload.version,
      remoteHome: parsed.data.remoteHome ?? null,
      remoteOrcaRoot: parsed.data.remoteOrcaRoot ?? null,
      syncedAt: now,
      error: null,
    };
    recordSyncResult(key, {
      label: cleanTarget,
      mode: "ssh",
      syncedAt: now,
      fileCount: result.fileCount,
      version: result.version,
      remoteHome: result.remoteHome,
      remoteOrcaRoot: result.remoteOrcaRoot,
      ok: true,
      error: null,
    }, root);
    return result;
  }

  const error = parsed && !parsed.ok
    ? parsed.error
    : (sshRes.stderr.trim() || sshRes.stdout.trim() || `ssh exited with status ${sshRes.exitCode}`);
  recordSyncResult(key, {
    label: cleanTarget,
    mode: "ssh",
    syncedAt: now,
    fileCount: 0,
    version: payload.version,
    remoteHome: null,
    remoteOrcaRoot: null,
    ok: false,
    error,
  }, root);
  return {
    ok: false,
    mode: "ssh",
    environment: null,
    label: cleanTarget,
    worktree: null,
    fileCount: 0,
    version: payload.version,
    remoteHome: null,
    remoteOrcaRoot: null,
    syncedAt: now,
    error,
  };
}
