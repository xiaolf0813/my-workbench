#!/usr/bin/env node
// Standalone CLI wrapper around the MyWorkbench Orca dispatch runtime.
// Deployed to ~/.my-workbench/orca/my-workbench-solutions/orca-dispatch.mjs.

import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const CORE_CANDIDATES = [
  join(HERE, "..", "plugin", "mcp", "orca-core.mjs"),
  join(HERE, "plugin", "mcp", "orca-core.mjs"),
];
const CORE_PATH = CORE_CANDIDATES.find((candidate) => existsSync(candidate));
if (!CORE_PATH) {
  console.error("error: could not locate orca-core.mjs beside orca-dispatch.mjs");
  process.exit(1);
}

const core = await import(pathToFileURL(CORE_PATH).href);

const HELP = `orca-dispatch — dispatch MyWorkbench roles through Orca orchestration

Usage
  node orca-dispatch.mjs roles
  node orca-dispatch.mjs policy
  node orca-dispatch.mjs launch-orchestrator [--worktree <selector>] [--agent <id>] [--model <id>] [--effort <level>]
  node orca-dispatch.mjs dispatch --role <role> (--brief <text> | --brief-file <path>) [options]
  node orca-dispatch.mjs batch --file <tasks.json|->
  node orca-dispatch.mjs send --to <addr> --subject <text> (--body <text> | --body-file <path>) [options]
  node orca-dispatch.mjs status <worker-list|task-list|worker-show|worker-read|dispatch-show|inbox|run-current> [options]
  node orca-dispatch.mjs cooldown <list|mark|clear> [options]
  node orca-dispatch.mjs sync-remote (--environment <name|id> [--worktree <selector>] | --ssh <target> [--port <n>])
  node orca-dispatch.mjs sync-status [--root <dir>]

Dispatch options
  --role <name>          Specialist role (${core.SPECIALIST_ROLES.join(", ")})
  --brief <text>         Handoff brief text
  --brief-file <path>    Read handoff brief from UTF-8 file (or '-' for stdin)
  --task-title <text>    Concise UI task title
  --worktree <selector>  Override worktree (current, new-child, new-top-level, or selector)
  --name <name>          Worktree name for new-child / new-top-level
  --agent <id>           Override Orca agent CLI
  --model <id>           Override model ID
  --effort <level>       Override reasoning effort (requires model)
  --run <run_id>         Existing Run ID
  --deps <json_array>    JSON array of prerequisite Task IDs
  --item <n>             Link dispatched worker/send to an Orca Bot Item
  --repo <selector>      Repo selector for new worktrees
  --base-branch <ref>    Base branch for new worktrees
  --on <server>          Paired Orca server name
  --keep-open            Keep worker open after completion
  --root <dir>           Override MyWorkbench Orca root (default ~/.my-workbench/orca)
`;

function readStdin() {
  return readFileSync(0, "utf8");
}

function readTextSource(inlineValue, fileValue, label) {
  if (inlineValue !== undefined && fileValue !== undefined) {
    throw new Error(`Pass either --${label} or --${label}-file, not both.`);
  }
  if (fileValue !== undefined) {
    return fileValue === "-" ? readStdin() : readFileSync(resolve(fileValue), "utf8");
  }
  return inlineValue;
}

function takeValue(argv, index, flag) {
  const value = argv[index + 1];
  if (value === undefined) throw new Error(`Missing value for ${flag}`);
  return value;
}

async function main() {
  const argv = process.argv.slice(2);
  const cmd = argv[0];
  if (!cmd || cmd === "-h" || cmd === "--help") {
    console.log(HELP);
    return;
  }

  let rootOverride;
  const rest = argv.slice(1);

  if (cmd === "roles") {
    for (let i = 0; i < rest.length; i++) {
      if (rest[i] === "--root") rootOverride = takeValue(rest, i++, "--root");
      else throw new Error(`Unknown option for roles: ${rest[i]}`);
    }
    const root = core.orcaRoot(rootOverride);
    console.log(JSON.stringify({ root, ...core.readRolesConfig(root) }, null, 2));
    return;
  }

  if (cmd === "policy") {
    for (let i = 0; i < rest.length; i++) {
      if (rest[i] === "--root") rootOverride = takeValue(rest, i++, "--root");
      else throw new Error(`Unknown option for policy: ${rest[i]}`);
    }
    process.stdout.write(core.readPolicy(core.orcaRoot(rootOverride)));
    return;
  }

  if (cmd === "launch-orchestrator") {
    const opts = {};
    for (let i = 0; i < rest.length; i++) {
      const arg = rest[i];
      switch (arg) {
        case "--worktree": opts.worktree = takeValue(rest, i++, arg); break;
        case "--agent": opts.agent = takeValue(rest, i++, arg); break;
        case "--model": opts.model = takeValue(rest, i++, arg); break;
        case "--effort": opts.effort = takeValue(rest, i++, arg); break;
        case "--no-focus": opts.focus = false; break;
        case "--root": rootOverride = takeValue(rest, i++, arg); break;
        default: throw new Error(`Unknown option for launch-orchestrator: ${arg}`);
      }
    }
    const result = await core.launchOrchestrator({ ...opts, root: core.orcaRoot(rootOverride) });
    console.log(JSON.stringify(result, null, 2));
    if (!result.ok) process.exitCode = 1;
    return;
  }

  if (cmd === "dispatch") {
    const task = {};
    let briefInline;
    let briefFile;
    for (let i = 0; i < rest.length; i++) {
      const arg = rest[i];
      switch (arg) {
        case "--role": task.role = takeValue(rest, i++, arg); break;
        case "--brief": briefInline = takeValue(rest, i++, arg); break;
        case "--brief-file": briefFile = takeValue(rest, i++, arg); break;
        case "--task-title": task.taskTitle = takeValue(rest, i++, arg); break;
        case "--worktree": task.worktree = takeValue(rest, i++, arg); break;
        case "--name": task.name = takeValue(rest, i++, arg); break;
        case "--agent": task.agent = takeValue(rest, i++, arg); break;
        case "--model": task.model = takeValue(rest, i++, arg); break;
        case "--effort": task.effort = takeValue(rest, i++, arg); break;
        case "--run": task.runId = takeValue(rest, i++, arg); break;
        case "--deps": task.deps = JSON.parse(takeValue(rest, i++, arg)); break;
        case "--repo": task.repo = takeValue(rest, i++, arg); break;
        case "--base-branch": task.baseBranch = takeValue(rest, i++, arg); break;
        case "--item": task.item = takeValue(rest, i++, arg); break;
        case "--on": task.on = takeValue(rest, i++, arg); break;
        case "--placement": task.placement = takeValue(rest, i++, arg); break;
        case "--keep-open": task.keepOpen = true; break;
        case "--root": rootOverride = takeValue(rest, i++, arg); break;
        default: throw new Error(`Unknown option for dispatch: ${arg}`);
      }
    }
    task.brief = readTextSource(briefInline, briefFile, "brief");
    const result = await core.dispatchTasks([task], { root: core.orcaRoot(rootOverride) });
    console.log(JSON.stringify(result, null, 2));
    if (!result.ok) process.exitCode = 1;
    return;
  }

  if (cmd === "batch") {
    let file;
    let worktree;
    let item;
    for (let i = 0; i < rest.length; i++) {
      const arg = rest[i];
      if (arg === "--file") file = takeValue(rest, i++, arg);
      else if (arg === "--worktree") worktree = takeValue(rest, i++, arg);
      else if (arg === "--item") item = takeValue(rest, i++, arg);
      else if (arg === "--root") rootOverride = takeValue(rest, i++, arg);
      else throw new Error(`Unknown option for batch: ${arg}`);
    }
    if (!file) throw new Error("batch requires --file <tasks.json|->");
    const raw = file === "-" ? readStdin() : readFileSync(resolve(file), "utf8");
    const parsed = JSON.parse(raw);
    const tasks = Array.isArray(parsed) ? parsed : parsed?.tasks;
    const result = await core.dispatchTasks(tasks, {
      root: core.orcaRoot(rootOverride),
      worktree: worktree ?? parsed?.worktree,
      item: item ?? parsed?.item,
    });
    console.log(JSON.stringify(result, null, 2));
    if (!result.ok) process.exitCode = 1;
    return;
  }

  if (cmd === "send") {
    const opts = {};
    let bodyInline;
    let bodyFile;
    for (let i = 0; i < rest.length; i++) {
      const arg = rest[i];
      switch (arg) {
        case "--to": opts.to = takeValue(rest, i++, arg); break;
        case "--subject": opts.subject = takeValue(rest, i++, arg); break;
        case "--body": bodyInline = takeValue(rest, i++, arg); break;
        case "--body-file": bodyFile = takeValue(rest, i++, arg); break;
        case "--type": opts.type = takeValue(rest, i++, arg); break;
        case "--thread-id": opts.threadId = takeValue(rest, i++, arg); break;
        case "--item": opts.item = takeValue(rest, i++, arg); break;
        case "--on": opts.on = takeValue(rest, i++, arg); break;
        case "--interrupt": opts.interrupt = true; break;
        case "--root": rootOverride = takeValue(rest, i++, arg); break;
        default: throw new Error(`Unknown option for send: ${arg}`);
      }
    }
    opts.body = readTextSource(bodyInline, bodyFile, "body");
    const result = await core.sendToWorker(opts, { root: core.orcaRoot(rootOverride) });
    console.log(JSON.stringify(result, null, 2));
    if (!result.ok) process.exitCode = 1;
    return;
  }

  if (cmd === "status") {
    const action = rest[0] || "worker-list";
    const opts = { action };
    for (let i = 1; i < rest.length; i++) {
      const arg = rest[i];
      switch (arg) {
        case "--run": opts.runId = takeValue(rest, i++, arg); break;
        case "--dispatch": opts.dispatchId = takeValue(rest, i++, arg); break;
        case "--task": opts.taskId = takeValue(rest, i++, arg); break;
        case "--limit": opts.limit = Number(takeValue(rest, i++, arg)); break;
        case "--include-remote": opts.includeRemote = true; break;
        case "--ready": opts.ready = true; break;
        default: throw new Error(`Unknown option for status: ${arg}`);
      }
    }
    const result = await core.inspectStatus(opts);
    console.log(JSON.stringify(result, null, 2));
    if (!result.ok) process.exitCode = 1;
    return;
  }

  if (cmd === "cooldown") {
    const sub = rest[0] || "list";
    let agent = "";
    let model = "";
    let reason = "";
    let key = "all";
    for (let i = 1; i < rest.length; i++) {
      const arg = rest[i];
      if (arg === "--agent") agent = takeValue(rest, i++, arg);
      else if (arg === "--model") model = takeValue(rest, i++, arg);
      else if (arg === "--reason") reason = takeValue(rest, i++, arg);
      else if (arg === "--key") key = takeValue(rest, i++, arg);
      else if (arg === "--root") rootOverride = takeValue(rest, i++, arg);
      else throw new Error(`Unknown option for cooldown: ${arg}`);
    }
    const root = core.orcaRoot(rootOverride);
    if (sub === "list") {
      console.log(JSON.stringify({ cooldowns: core.readCooldowns(root) }, null, 2));
    } else if (sub === "mark") {
      console.log(JSON.stringify(core.markCandidateCooldown({ agent, model, reason }, { root }), null, 2));
    } else if (sub === "clear") {
      console.log(JSON.stringify({ ok: true, cooldowns: core.clearCandidateCooldown(key, { root }) }, null, 2));
    } else {
      throw new Error(`Unknown cooldown action: ${sub}`);
    }
    return;
  }

  if (cmd === "sync-remote") {
    let environment;
    let worktree;
    let sshTarget;
    let port;
    for (let i = 0; i < rest.length; i++) {
      const arg = rest[i];
      switch (arg) {
        case "--environment": environment = takeValue(rest, i++, arg); break;
        case "--worktree": worktree = takeValue(rest, i++, arg); break;
        case "--ssh": sshTarget = takeValue(rest, i++, arg); break;
        case "--port": port = takeValue(rest, i++, arg); break;
        case "--root": rootOverride = takeValue(rest, i++, arg); break;
        default: throw new Error(`Unknown option for sync-remote: ${arg}`);
      }
    }
    if (Boolean(environment) === Boolean(sshTarget)) {
      throw new Error("sync-remote requires exactly one of --environment <name|id> or --ssh <target>.");
    }
    const root = core.orcaRoot(rootOverride);
    const result = environment
      ? await core.syncToOrcaEnvironment({ environment, worktree, root })
      : await core.syncToSshTarget({ target: sshTarget, port, root });
    console.log(JSON.stringify(result, null, 2));
    if (!result.ok) process.exitCode = 1;
    return;
  }

  if (cmd === "sync-status") {
    for (let i = 0; i < rest.length; i++) {
      if (rest[i] === "--root") rootOverride = takeValue(rest, i++, "--root");
      else throw new Error(`Unknown option for sync-status: ${rest[i]}`);
    }
    const root = core.orcaRoot(rootOverride);
    console.log(JSON.stringify({ root, ...core.readSyncState(root) }, null, 2));
    return;
  }

  throw new Error(`Unknown command: ${cmd}\n\n${HELP}`);
}

main().catch((err) => {
  console.error(`error: ${err?.message || err}`);
  process.exitCode = 1;
});
