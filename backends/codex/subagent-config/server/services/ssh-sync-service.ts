import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  accessSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { readOrchestration, orchestrationCommand } from "./ssh-orchestration-payload.js";
import { PathResolver } from "../infrastructure/path-resolver.js";
import { assertSshTrustPathsUnambiguous, normalizeSshTrustConfigLine, runPasswordSsh } from "./password-ssh-transport.js";
import type { SshServer } from "./ssh-server-store.js";

const MAX_OUTPUT_BYTES = 32 * 1024;
const SSH_TARGET_PATTERN = /^(?:[A-Za-z0-9._-]+@)?(?:[A-Za-z0-9._-]+|\[[0-9A-Fa-f:.]+\])$/;

export type SshSyncTarget = SshServer;

type RemoteInfo = {
  home: string;
  codexHome?: string;
  nodeVersion: string;
  codexVersion: string;
};

type ProcessResult = { stdout: string; stderr: string };

function validateTarget(input: SshSyncTarget): void {
  if (!SSH_TARGET_PATTERN.test(input.target) || input.target.length > 255 || input.target.startsWith("-")) {
    throw new Error("Enter an SSH host alias or user@host using letters, numbers, dots, underscores, or hyphens.");
  }
  if (input.port !== undefined && (!Number.isInteger(input.port) || input.port < 1 || input.port > 65535)) {
    throw new Error("SSH port must be an integer from 1 to 65535.");
  }
  if (input.codexHome !== undefined && (input.codexHome.length > 1024 || /[\r\n\0]/.test(input.codexHome))) {
    throw new Error("Remote CODEX_HOME is too long or contains invalid characters.");
  }
  if (input.authentication === "key-file" && (!input.keyFilePath || /[\r\n\0]/.test(input.keyFilePath))) {
    throw new Error("Choose a valid private key file path.");
  }
}

function sshEnvironment(): NodeJS.ProcessEnv {
  const names = [
    "PATH",
    "HOME",
    "USERPROFILE",
    "HOMEDRIVE",
    "HOMEPATH",
    "ProgramData",
    "SystemRoot",
    "WINDIR",
    "SSH_AUTH_SOCK",
    "SSH_AGENT_PID",
    "LANG",
    "LC_ALL",
  ];
  const env: NodeJS.ProcessEnv = {};
  for (const name of names) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  return env;
}

function runProcess(
  command: string,
  args: string[],
  options: { input?: Buffer; timeoutMs?: number; mutatingSsh?: boolean } = {},
): Promise<ProcessResult> {
  const timeoutMs = options.timeoutMs ?? 30_000;
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      env: sshEnvironment(),
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let stdoutSize = 0;
    let stderrSize = 0;
    let settled = false;

    const collect = (target: Buffer[], chunk: Buffer, current: number): number => {
      const remaining = MAX_OUTPUT_BYTES - current;
      if (remaining > 0) target.push(chunk.subarray(0, remaining));
      return current + Math.min(chunk.length, Math.max(remaining, 0));
    };
    child.stdout.on("data", (chunk: Buffer) => { stdoutSize = collect(stdout, chunk, stdoutSize); });
    child.stderr.on("data", (chunk: Buffer) => { stderrSize = collect(stderr, chunk, stderrSize); });

    const timer = setTimeout(() => {
      child.kill();
      finish(new Error(options.mutatingSsh ? "SSH ended before sync was confirmed. Inspect the remote MyWorkbench files before retrying." : `${command} timed out.`));
    }, timeoutMs);

    function finish(error?: Error, result?: ProcessResult): void {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(result!);
    }

    child.once("error", () => {
      finish(new Error(`${command} could not start.`));
    });
    child.stdin.once("error", (error: NodeJS.ErrnoException) => {
      finish(new Error(error.code === "EPIPE" ? "The SSH process closed before receiving the complete request." : "The SSH input stream failed."));
    });
    child.once("close", (code, signal) => {
      const result = {
        stdout: Buffer.concat(stdout).toString("utf8"),
        stderr: Buffer.concat(stderr).toString("utf8"),
      };
      if (code === 0) finish(undefined, result);
      else {
        const detail = result.stderr.toLowerCase();
        const knownRemoteOutcome = detail.includes("remote_orchestration_failed:");
        const connectionLost = /connection (?:reset|closed|aborted)|broken pipe|lost connection|software caused connection abort|connection timed out|no route to host/.test(detail);
        if (options.mutatingSsh && !knownRemoteOutcome && (signal !== null || connectionLost || (code === 255 && !/permission denied|authentication failed|host key verification failed|could not resolve|name or service not known/.test(detail)))) {
          finish(new Error("SSH ended before sync was confirmed. Inspect the remote MyWorkbench files before retrying."));
        } else finish(new Error(processFailure(command, code, result.stderr)));
      }
    });

    if (options.input) child.stdin.end(options.input);
    else child.stdin.end();
  });
}

function processFailure(command: string, code: number | null, stderr: string): string {
  const detail = stderr.toLowerCase();
  if (command === "ssh") {
    if (detail.includes("remote_node_missing")) return "Remote Node.js is not installed or is unavailable on PATH.";
    if (detail.includes("remote_codex_missing")) return "The remote Codex CLI is not installed or is unavailable on PATH.";
    const remoteError = stderr.match(/REMOTE_ORCHESTRATION_FAILED: ([^\r\n]+)/i);
    if (remoteError) return remoteError[1];
    if (detail.includes("ssh_remote_status_unconfirmed")) return "SSH ended before sync was confirmed. Inspect the remote MyWorkbench files before retrying.";
    if (/permission denied|authentication failed|host key verification failed/.test(detail)) {
      return "SSH authentication or host verification failed. Check the SSH alias, key agent, and known-hosts entry.";
    }
    if (/could not resolve|name or service not known|temporary failure in name resolution/.test(detail)) {
      return "The SSH host could not be resolved. Check the host alias and SSH configuration.";
    }
    if (/connection timed out|connection refused|no route to host/.test(detail)) {
      return "SSH could not connect to the target. Check its address, port, and network availability.";
    }
    return detail
      ? "SSH failed with an unrecognized diagnostic. Check the SSH configuration and remote command environment."
      : "SSH exited without diagnostic output. Check the local and system OpenSSH configuration.";
  }
  return `${command} exited with status ${code ?? "unknown"}.`;
}

function sshArgs(target: SshSyncTarget, remoteCommand: string): { args: string[]; temporaryConfigDirectory?: string } {
  let temporaryConfigDirectory: string | undefined;
  if (target.authentication === "key-file") {
    const resolved = spawnSync("ssh", ["-G", ...(target.port ? ["-p", String(target.port)] : []), target.target], {
      encoding: "utf8", windowsHide: true, timeout: 10_000, env: sshEnvironment(),
    });
    if (resolved.error || resolved.status !== 0) throw new Error("The local SSH configuration could not resolve this host.");
    assertSshTrustPathsUnambiguous(resolved.stdout);
    const configValues = new Map<string, string>();
    for (const line of resolved.stdout.split(/\r?\n/)) {
      const split = line.indexOf(" ");
      if (split > 0) configValues.set(line.slice(0, split).toLowerCase(), line.slice(split + 1).trim());
    }
    if (["proxyjump", "proxycommand", "knownhostscommand"].some((name) => configValues.get(name) && configValues.get(name) !== "none")) {
      throw new Error("Private key file authentication requires direct SSH without ProxyJump, ProxyCommand, or KnownHostsCommand.");
    }
    if (["no", "false"].includes((configValues.get("pubkeyauthentication") ?? "").toLowerCase())) throw new Error("The SSH configuration disables public-key authentication for this host.");
    const host = configValues.get("hostname");
    const username = configValues.get("user");
    const resolvedPort = Number(configValues.get("port"));
    if (!host || !/^[A-Za-z0-9._:-]+$/.test(host.replace(/^\[|\]$/g, "")) || !username || !/^[A-Za-z0-9._-]+$/.test(username)
      || !Number.isInteger(resolvedPort) || resolvedPort < 1 || resolvedPort > 65535) {
      throw new Error("The local SSH configuration did not provide a valid host, username, and port.");
    }
    const keyPath = target.keyFilePath?.startsWith("~") ? path.join(os.homedir(), target.keyFilePath.slice(2).replace(/^[/\\]/, "")) : target.keyFilePath;
    if (!keyPath) throw new Error("Choose a private key file.");
    try {
      if (!statSync(keyPath).isFile()) throw new Error();
      accessSync(keyPath);
    } catch { throw new Error("The selected private key file does not exist or cannot be read."); }
    const safeOptions = new Set([
      "hostname", "user", "port", "hostkeyalias", "userknownhostsfile", "globalknownhostsfile", "revokedhostkeys",
      "hostkeyalgorithms", "hostbasedacceptedalgorithms", "casignaturealgorithms", "requiredrsasize", "stricthostkeychecking",
      "checkhostip", "verifyhostkeydns", "updatehostkeys", "addressfamily", "bindaddress", "bindinterface",
      "canonicalizehostname", "canonicaldomains", "canonicalizefallbacklocal", "canonicalizepermittedcnames", "canonicalizemaxdots",
      "ciphers", "macs", "kexalgorithms", "connecttimeout", "serveraliveinterval", "serveralivecountmax", "tcpkeepalive", "ipqos", "compression", "rekeylimit", "loglevel",
      "preferredauthentications", "pubkeyauthentication", "pubkeyacceptedalgorithms", "passwordauthentication", "kbdinteractiveauthentication", "challengeresponseauthentication",
    ]);
    const effectiveConfig = resolved.stdout.split(/\r?\n/).flatMap((line) => {
      const split = line.indexOf(" ");
      if (split <= 0) return [];
      const name = line.slice(0, split).toLowerCase();
      const value = line.slice(split + 1).trim();
      if (["userknownhostsfile", "globalknownhostsfile", "revokedhostkeys"].includes(name)) return [normalizeSshTrustConfigLine(name, value)];
      return safeOptions.has(name) && !["host", "identityfile", "certificatefile"].includes(name) ? [line] : [];
    });
    temporaryConfigDirectory = mkdtempSync(path.join(os.tmpdir(), "subagent-ssh-config-"));
    try { writeFileSync(path.join(temporaryConfigDirectory, "config"), `Host *\n${effectiveConfig.join("\n")}\nIdentityFile none\nCertificateFile none\n`, { mode: 0o600, flag: "wx" }); }
    catch (error) { rmSync(temporaryConfigDirectory, { recursive: true, force: true }); throw error; }
  }
  const args = [
    ...(temporaryConfigDirectory ? ["-F", path.join(temporaryConfigDirectory, "config")] : []),
    "-T",
    "-o", "BatchMode=yes",
    "-o", "ConnectTimeout=10",
    "-o", "ForwardAgent=no",
    "-o", "ControlMaster=no",
    "-o", "ControlPath=none",
    "-o", "ControlPersist=no",
    ...(target.authentication === "key-file" && target.keyFilePath
      ? ["-o", "IdentitiesOnly=yes", "-o", "IdentityAgent=none", "-o", "IdentityFile=none", "-o", "CertificateFile=none", "-o", "PreferredAuthentications=publickey", "-o", "PasswordAuthentication=no", "-o", "KbdInteractiveAuthentication=no", "-i", target.keyFilePath.startsWith("~") ? path.join(os.homedir(), target.keyFilePath.slice(2).replace(/^[/\\]/, "")) : target.keyFilePath]
      : []),
    ...(target.port ? ["-p", String(target.port)] : []),
    target.target,
    remoteCommand,
  ];
  return { args, temporaryConfigDirectory };
}

async function runSsh(target: SshSyncTarget, remoteCommand: string, input?: Buffer, timeoutMs = 30_000, mutatingSsh = false): Promise<ProcessResult> {
  if (target.authentication === "password") {
    try { return await runPasswordSsh(target, remoteCommand, input, timeoutMs); }
    catch (error) {
      const detail = error instanceof Error ? error.message : "";
      if (/REMOTE_(?:NODE|CODEX)_MISSING|SSH_REMOTE_STATUS_UNCONFIRMED|REMOTE_ORCHESTRATION_FAILED/i.test(detail)) {
        throw new Error(processFailure("ssh", 1, detail));
      }
      throw error;
    }
  }
  const invocation = sshArgs(target, remoteCommand);
  try { return await runProcess("ssh", invocation.args, { input, timeoutMs, mutatingSsh }); }
  finally { if (invocation.temporaryConfigDirectory) rmSync(invocation.temporaryConfigDirectory, { recursive: true, force: true }); }
}

async function readRemoteInfo(target: SshSyncTarget): Promise<RemoteInfo> {
  validateTarget(target);
  const script = [
    "set -eu",
    "command -v node >/dev/null 2>&1 || { echo REMOTE_NODE_MISSING >&2; exit 1; }",
    "command -v codex >/dev/null 2>&1 || { echo REMOTE_CODEX_MISSING >&2; exit 1; }",
    "printf 'HOME=%s\\n' \"$HOME\"",
    "printf 'CODEX_HOME=%s\\n' \"${CODEX_HOME:-}\"",
    "printf 'NODE_VERSION=%s\\n' \"$(node --version)\"",
    "printf 'CODEX_VERSION=%s\\n' \"$(codex --version 2>/dev/null | head -n 1)\"",
  ].join("\n");
  const result = await runSsh(target, "sh -s", Buffer.from(script), 25_000);
  const fields = new Map<string, string>();
  for (const line of result.stdout.split(/\r?\n/)) {
    const separator = line.indexOf("=");
    if (separator > 0) fields.set(line.slice(0, separator), line.slice(separator + 1).trim());
  }
  const home = fields.get("HOME");
  const nodeVersion = fields.get("NODE_VERSION");
  const codexVersion = fields.get("CODEX_VERSION");
  if (!home?.startsWith("/") || !nodeVersion || !codexVersion) {
    throw new Error("SSH connected, but remote HOME, Node.js, or Codex CLI could not be confirmed.");
  }
  const nodeMajor = Number(nodeVersion.replace(/^v/, "").split(".")[0]);
  if (!Number.isInteger(nodeMajor) || nodeMajor < 18) {
    throw new Error("Remote Node.js 18 or newer is required to apply the orchestration files.");
  }
  return { home, codexHome: fields.get("CODEX_HOME"), nodeVersion, codexVersion };
}

export function resolveRemoteCodexHome(input: string | undefined, remote: Pick<RemoteInfo, "home" | "codexHome">): string {
  const remoteHome = remote.home;
  const value = input?.trim() || remote.codexHome || "~/.codex";
  if (/[\r\n\0`]/.test(value)) throw new Error("Remote CODEX_HOME contains invalid characters.");
  if (value.split("/").includes("..")) throw new Error("Remote CODEX_HOME cannot contain parent-directory segments.");
  let resolved: string;
  if (value === "~") resolved = remoteHome;
  else if (value.startsWith("~/")) {
    const suffix = value.slice(2);
    if (!suffix || suffix.startsWith("/")) throw new Error("Remote CODEX_HOME after ~/ must be a path within the remote home directory.");
    resolved = path.posix.resolve(remoteHome, suffix);
    if (resolved !== remoteHome && !resolved.startsWith(`${remoteHome.replace(/\/$/, "")}/`)) {
      throw new Error("Remote CODEX_HOME must stay within the remote home directory when using ~/.");
    }
  }
  else if (value.startsWith("/")) resolved = path.posix.normalize(value);
  else throw new Error("Remote CODEX_HOME must be absolute or start with ~/.");
  if (resolved === "/") throw new Error("Remote CODEX_HOME cannot be the filesystem root.");
  return resolved;
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export async function checkSshCodexTarget(input: SshSyncTarget) {
  const remote = await readRemoteInfo(input);
  return {
    target: input.target,
    port: input.port ?? null,
    remoteHome: remote.home,
    codexHome: resolveRemoteCodexHome(input.codexHome, remote),
    nodeVersion: remote.nodeVersion,
    codexVersion: remote.codexVersion,
  };
}

async function syncOrchestrationToTarget(input: SshSyncTarget, deployment: ReturnType<typeof readOrchestration>) {
  const { codexHome } = await checkSshCodexTarget(input);
  const { script, payload } = orchestrationCommand(codexHome, deployment);
  let result: ProcessResult;
  try {
    result = await runSsh(input, "node --input-type=commonjs -e " + shellQuote(script), payload, 120_000, true);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (/timed out|closed before receiving|input stream failed|SSH_REMOTE_STATUS_UNCONFIRMED/i.test(message)) {
      throw new Error("SSH ended before sync was confirmed. Inspect the remote MyWorkbench files before retrying.");
    }
    throw error;
  }
  if (!result.stdout.split(/\r?\n/).includes("MY_WORKBENCH_SYNC_COMPLETE")) {
    throw new Error("The remote Codex did not confirm the completed MyWorkbench sync.");
  }
  return { synced: true, target: input.target, port: input.port ?? null, codexHome };
}

export async function syncSubagentConfigToSsh(input: SshSyncTarget) {
  return await syncOrchestrationToTarget(input, readOrchestration(new PathResolver().codexHome));
}

type SshBatchEntry = { id: string; name: string; state: "queued" | "syncing" | "synced" | "failed"; codexHome?: string; error?: string };
type SshSyncBatch = { batchId: string; serverIds: string[]; status: "running" | "completed" | "unknown"; startedAt: number; completedAt?: number; results: SshBatchEntry[]; syncedCount: number };
const sshSyncBatches = new Map<string, SshSyncBatch>();

function snapshotBatch(batch: SshSyncBatch): SshSyncBatch {
  return structuredClone(batch);
}

export function getSshSyncBatch(batchId: string): SshSyncBatch {
  const batch = sshSyncBatches.get(batchId);
  return batch ? snapshotBatch(batch) : { batchId, serverIds: [], status: "unknown", startedAt: 0, results: [], syncedCount: 0 };
}

export function startSshSyncBatch(servers: SshSyncTarget[]) {
  if (!servers.length) throw new Error("Add at least one SSH server before syncing all.");
  if (servers.length > 50) throw new Error("Sync all supports up to 50 configured SSH servers.");
  const active = [...sshSyncBatches.values()].find((batch) => batch.status === "running");
  if (active) {
    if (active.serverIds.length === servers.length && active.serverIds.every((id, index) => id === servers[index].id)) return snapshotBatch(active);
    throw new Error("A different sync-all batch is already running. Refresh its progress before starting another.");
  }
  const deployment = readOrchestration(new PathResolver().codexHome);
  const batch: SshSyncBatch = {
    batchId: randomUUID(),
    serverIds: servers.map((server) => server.id),
    status: "running",
    startedAt: Date.now(),
    results: servers.map((server) => ({ id: server.id, name: server.name, state: "queued" })),
    syncedCount: 0,
  };
  sshSyncBatches.set(batch.batchId, batch);
  for (const [id, entry] of sshSyncBatches) if (entry.status === "completed" && Date.now() - (entry.completedAt ?? entry.startedAt) > 3_600_000) sshSyncBatches.delete(id);
  let next = 0;
  async function worker(): Promise<void> {
    while (next < servers.length) {
      const index = next++;
      const server = servers[index];
      batch.results[index].state = "syncing";
      try {
        const result = await syncOrchestrationToTarget(server, deployment);
        batch.results[index] = { id: server.id, name: server.name, state: "synced", codexHome: result.codexHome };
        batch.syncedCount += 1;
      } catch (error) {
        batch.results[index] = {
          id: server.id,
          name: server.name,
          state: "failed",
          error: error instanceof Error ? error.message : "Unable to sync this SSH server.",
        };
      }
    }
  }
  void Promise.all(Array.from({ length: Math.min(2, servers.length) }, worker)).then(() => {
    batch.status = "completed";
    batch.completedAt = Date.now();
  });
  return snapshotBatch(batch);
}
