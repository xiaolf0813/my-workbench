#!/usr/bin/env node
// Zero-dependency stdio MCP server for MyWorkbench on Orca.
// Exposes policy loading, role routing inspection, parallel specialist dispatch,
// follow-up messaging, and orchestration status checks to every agent Orca launches.

import { createInterface } from "node:readline";
import {
  MAX_PARALLEL_DISPATCH,
  SPECIALIST_ROLES,
  clearCandidateCooldown,
  dispatchTasks,
  inspectStatus,
  markCandidateCooldown,
  orcaRoot,
  readCooldowns,
  readPolicy,
  readRolesConfig,
  sendToWorker,
} from "./orca-core.mjs";

const SERVER_INFO = {
  name: "my-workbench-orca",
  version: "0.1.0",
};

const TOOLS = [
  {
    name: "workbench_get_policy",
    description:
      "Load the full MyWorkbench Orca orchestrator policy together with the current per-role CLI/model routing table. Call this at the start of a primary Orca session before planning or delegating.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "workbench_list_roles",
    description:
      "List all configured MyWorkbench roles (orchestrator and 7 specialists) with their Orca agent CLI, model, and reasoning effort.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "workbench_dispatch",
    description:
      `Dispatch 1 to ${MAX_PARALLEL_DISPATCH} MyWorkbench specialist tasks via 'orca orchestration worker-start'. Automatically prepends the assembled role prompt (plus worker boundaries and disciplines) and applies ~/.my-workbench/orca/roles.json routing.`,
    inputSchema: {
      type: "object",
      properties: {
        tasks: {
          type: "array",
          minItems: 1,
          maxItems: MAX_PARALLEL_DISPATCH,
          items: {
            type: "object",
            required: ["role", "brief"],
            properties: {
              role: { type: "string", enum: SPECIALIST_ROLES },
              brief: {
                type: "string",
                description: "Self-contained Handoff brief (ID, Goal, Inputs, Scope, Checks, Stop).",
              },
              taskTitle: { type: "string", description: "Concise UI title for the orchestration task." },
              worktree: {
                type: "string",
                description: "Override worktree placement (current, new-child, new-top-level, or selector).",
              },
              name: { type: "string", description: "Short worktree name when creating a new worktree." },
              agent: { type: "string", description: "Optional per-dispatch Orca agent CLI override." },
              model: { type: "string", description: "Optional per-dispatch model ID override." },
              effort: { type: "string", description: "Optional per-dispatch effort override (requires model)." },
              startCandidateIndex: {
                type: "integer",
                minimum: 0,
                description: "Optional 0-based fallback candidate index to start from.",
              },
              ignoreCooldowns: {
                type: "boolean",
                description: "Set true to try candidates even if currently on 5-hour cooldown.",
              },
              runId: { type: "string", description: "Existing Orca Run ID to attach this task to." },
              deps: {
                type: "array",
                items: { type: "string" },
                description: "Task IDs that must succeed before this task runs.",
              },
              repo: { type: "string", description: "Repo selector when creating a worktree from a folder/multi-repo context." },
              baseBranch: { type: "string", description: "Base branch or ref for new-child/new-top-level worktree." },
              item: { type: "integer", minimum: 1, description: "Optional Orca Bot Item number to link this worker to." },
              on: { type: "string", description: "Saved paired Orca server name for remote execution." },
              keepOpen: { type: "boolean", description: "Keep the worker open after it reports." },
              placement: { type: "string", description: "Optional Placement line appended to the spec." },
            },
            additionalProperties: false,
          },
        },
        worktree: {
          type: "string",
          description: "Target Orca worktree selector shared by all tasks in this batch (defaults to 'current', the coordinator's worktree; e.g. 'name:wt1', 'path:...', 'branch:...'). Per-task worktree overrides this.",
        },
        item: {
          type: "integer",
          minimum: 1,
          description: "Optional Orca Bot Item number shared by all tasks in this batch. Per-task item overrides this.",
        },
        cwd: {
          type: "string",
          description: "Project working directory to run Orca commands from (defaults to process cwd).",
        },
      },
      required: ["tasks"],
      additionalProperties: false,
    },
  },
  {
    name: "workbench_send",
    description:
      "Send a follow-up, amendment, or steering message to an active or settled Orca worker via 'orca orchestration send --body-file'.",
    inputSchema: {
      type: "object",
      properties: {
        to: { type: "string", description: "Recipient address, e.g. dispatch:<dispatch_id>." },
        subject: { type: "string", description: "Short message or follow-up task title." },
        body: { type: "string", description: "Full message body (written to a file for safe quoting)." },
        type: { type: "string", enum: ["status", "dispatch", "handoff", "question", "merge_ready"] },
        interrupt: { type: "boolean", description: "Interrupt a busy worker's current turn if supported." },
        threadId: { type: "string", description: "Message ID to thread this message under." },
        item: { type: "integer", minimum: 1, description: "Optional Orca Bot Item number to link this follow-up to." },
        on: { type: "string", description: "Saved paired Orca server name if targeting a remote agent." },
        cwd: { type: "string", description: "Working directory for Orca CLI execution." },
      },
      required: ["to", "subject", "body"],
      additionalProperties: false,
    },
  },
  {
    name: "workbench_status",
    description:
      "Inspect Orca orchestration state (worker-list, task-list, worker-show, worker-read, dispatch-show, inbox, run-current).",
    inputSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["worker-list", "task-list", "worker-show", "worker-read", "dispatch-show", "inbox", "run-current"],
        },
        runId: { type: "string" },
        dispatchId: { type: "string" },
        taskId: { type: "string" },
        includeRemote: { type: "boolean" },
        ready: { type: "boolean" },
        limit: { type: "number" },
        cwd: { type: "string" },
      },
      required: ["action"],
      additionalProperties: false,
    },
  },
  {
    name: "workbench_mark_cooldown",
    description:
      "Put an exhausted or unavailable CLI/model candidate on a 5-hour cooldown (or clear cooldowns) so subsequent dispatches automatically advance to the role's next configured fallback candidate.",
    inputSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["mark", "list", "clear"],
          description: "Defaults to 'mark'. Use 'list' to inspect active cooldowns or 'clear' to remove one/all.",
        },
        agent: { type: "string", description: "Orca agent CLI id (required when action is 'mark')." },
        model: { type: "string", description: "Model id (omit or empty string for CLI default model)." },
        reason: { type: "string", description: "Short reason such as 'quota exceeded' or 'rate limit 429'." },
        key: { type: "string", description: "Cooldown key '<agent>::<model>' or 'all' when action is 'clear'." },
      },
      additionalProperties: false,
    },
  },
];

function sendMessage(msg) {
  process.stdout.write(JSON.stringify(msg) + "\n");
}

function sendResult(id, result) {
  sendMessage({ jsonrpc: "2.0", id, result });
}

function sendError(id, code, message) {
  sendMessage({ jsonrpc: "2.0", id, error: { code, message } });
}

async function handleToolCall(name, args = {}) {
  const root = orcaRoot();
  switch (name) {
    case "workbench_get_policy": {
      const policy = readPolicy(root);
      const roles = readRolesConfig(root);
      return {
        content: [
          {
            type: "text",
            text: `${policy.trim()}\n\n## Current Orca Role Routing (${root}/roles.json)\n\n\`\`\`json\n${JSON.stringify(roles, null, 2)}\n\`\`\``,
          },
        ],
      };
    }
    case "workbench_list_roles": {
      const config = readRolesConfig(root);
      const cooldowns = readCooldowns(root);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              root,
              cooldownHours: config.cooldownHours,
              intakerMaxConcurrency: config.intakerMaxConcurrency,
              roles: config.roles,
              cooldowns,
            }, null, 2),
          },
        ],
      };
    }
    case "workbench_dispatch": {
      const outcome = await dispatchTasks(args.tasks, {
        root,
        cwd: args.cwd || process.cwd(),
        worktree: args.worktree,
        item: args.item,
      });
      return {
        isError: !outcome.ok,
        content: [{ type: "text", text: JSON.stringify(outcome, null, 2) }],
      };
    }
    case "workbench_send": {
      const outcome = await sendToWorker(args, { root });
      return {
        isError: !outcome.ok,
        content: [{ type: "text", text: JSON.stringify(outcome, null, 2) }],
      };
    }
    case "workbench_status": {
      const outcome = await inspectStatus(args);
      return {
        isError: !outcome.ok,
        content: [{ type: "text", text: JSON.stringify(outcome, null, 2) }],
      };
    }
    case "workbench_mark_cooldown": {
      const action = args.action || "mark";
      if (action === "list") {
        return {
          content: [{ type: "text", text: JSON.stringify({ cooldowns: readCooldowns(root) }, null, 2) }],
        };
      }
      if (action === "clear") {
        const entries = clearCandidateCooldown(args.key || "all", { root });
        return {
          content: [{ type: "text", text: JSON.stringify({ ok: true, cooldowns: entries }, null, 2) }],
        };
      }
      const { entry, entries } = markCandidateCooldown(
        { agent: args.agent, model: args.model || "", reason: args.reason },
        { root },
      );
      return {
        content: [{ type: "text", text: JSON.stringify({ ok: true, entry, cooldowns: entries }, null, 2) }],
      };
    }
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

async function handleRequest(msg) {
  const { id, method, params } = msg;
  const isNotification = id === undefined || id === null;

  if (method === "notifications/initialized" || method === "notifications/cancelled") {
    return;
  }

  try {
    switch (method) {
      case "initialize": {
        const protocolVersion = typeof params?.protocolVersion === "string"
          ? params.protocolVersion
          : "2024-11-05";
        sendResult(id, {
          protocolVersion,
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
        });
        return;
      }
      case "ping": {
        sendResult(id, {});
        return;
      }
      case "tools/list": {
        sendResult(id, { tools: TOOLS });
        return;
      }
      case "tools/call": {
        const toolName = params?.name;
        if (typeof toolName !== "string") {
          if (!isNotification) sendError(id, -32602, "tools/call requires params.name");
          return;
        }
        try {
          const result = await handleToolCall(toolName, params?.arguments || {});
          if (!isNotification) sendResult(id, result);
        } catch (err) {
          if (!isNotification) {
            sendResult(id, {
              isError: true,
              content: [{ type: "text", text: err?.message || String(err) }],
            });
          }
        }
        return;
      }
      default: {
        if (!isNotification) sendError(id, -32601, `Method not found: ${method}`);
      }
    }
  } catch (err) {
    if (!isNotification) sendError(id, -32603, err?.message || String(err));
  }
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg;
  try {
    msg = JSON.parse(trimmed);
  } catch {
    sendError(null, -32700, "Parse error");
    return;
  }
  void handleRequest(msg);
});
rl.on("close", () => {
  process.exitCode = 0;
});
