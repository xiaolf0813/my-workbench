import { randomUUID } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import path from "node:path";
import { retiredRoles } from "../infrastructure/retired-roles.js";
import { rootStatements } from "../infrastructure/root-statements.js";
import { applyRemoteOrchestration, MANAGED_BLOCK_BEGIN, MANAGED_BLOCK_END } from "./ssh-orchestration-apply.js";

const ORCHESTRATION_FILES = [
  ...["ui", "developer", "driver", "explorer", "intake", "librarian", "oracle", "visual"]
    .map((name) => "agents/" + name + ".toml"),
  ...["android-compose-gui-test.md", "cleanup-artifacts.mjs", "heavy-run.mjs", "task-queue.mjs", "toolkit-gui-test.md"]
    .map((name) => "my-workbench-solutions/" + name),
  "my-workbench-orchestrator.md",
  "my-workbench.version",
];

const POLICY_REFERENCE = /at \x60[^\x60\r\n]+\/my-workbench-orchestrator\.md\x60/;

export function readOrchestration(root: string) {
  for (const directory of ["agents", "my-workbench-solutions"]) {
    if (!lstatSync(path.join(root, directory), { throwIfNoEntry: false })?.isDirectory()) {
      throw new Error("Expected a local MyWorkbench deployment directory: " + directory);
    }
  }
  const read = (relative: string, optional = false) => {
    const file = path.join(root, relative);
    const info = lstatSync(file, { throwIfNoEntry: false });
    if (!info && optional) return null;
    if (!info?.isFile()) throw new Error("Expected a local MyWorkbench deployment file: " + file);
    return readFileSync(file);
  };
  const files = Object.fromEntries(ORCHESTRATION_FILES.map((name) => [name, read(name)!.toString("base64")]));
  const policy = Buffer.from(files["my-workbench-orchestrator.md"], "base64");
  if (policy.includes("my-workbench-config.json")) {
    throw new Error("Update the local MyWorkbench orchestration before syncing. Its dispatch policy still uses model profiles.");
  }
  // A non-force install can update the plugin while keeping older prompts.
  const retired = new RegExp("\\b(" + Object.keys(retiredRoles).join("|") + ")\\b", "i");
  const update = "Update the local orchestration with my-workbench --codex --force before syncing.";
  if (retired.test(policy.toString("utf8"))) throw new Error(update + " The policy references a retired role.");
  for (const [name, encoded] of Object.entries(files)) {
    if (!name.startsWith("agents/")) continue;
    const statements = rootStatements(Buffer.from(encoded, "base64").toString("utf8"));
    const body = statements.find(({ key }) => key === "developer_instructions")?.raw;
    if (!body || retired.test(body) ||
        (name === "agents/oracle.toml" && !/\bretrospective\b/i.test(body)) ||
        (name === "agents/visual.toml" && !body.includes("## Visual evidence")) ||
        (name === "agents/ui.toml" && !body.includes("## UI"))) {
      throw new Error(update + " Check " + name + ".");
    }
  }
  for (const name of ["AGENTS.override.md", "AGENTS.md"]) {
    const source = read(name, true)?.toString("utf8") ?? "";
    const start = source.indexOf(MANAGED_BLOCK_BEGIN);
    const end = source.indexOf(MANAGED_BLOCK_END);
    if (start < 0 && end < 0) continue;
    if (start < 0 || end < start || source.indexOf(MANAGED_BLOCK_BEGIN, start + 1) >= 0 || source.indexOf(MANAGED_BLOCK_END, end + 1) >= 0) {
      throw new Error("Malformed MyWorkbench loader block in " + name + ".");
    }
    const loader = source.slice(start, end + MANAGED_BLOCK_END.length);
    if (!POLICY_REFERENCE.test(loader)) throw new Error("The local MyWorkbench loader has no policy path.");
    return { files, loader };
  }
  throw new Error("No managed MyWorkbench loader was found in local Codex instructions.");
}

export function orchestrationCommand(codexHome: string, deployment: ReturnType<typeof readOrchestration>) {
  if (/[\x60\r\n]/.test(codexHome)) throw new Error("Remote CODEX_HOME contains characters unsupported by the AGENTS loader.");
  const loader = deployment.loader.replace(POLICY_REFERENCE, () => "at `" + codexHome + "/my-workbench-orchestrator.md`");
  const payload = Buffer.from(JSON.stringify({ files: deployment.files, loader }));
  const args = [codexHome, randomUUID(), ORCHESTRATION_FILES, MANAGED_BLOCK_BEGIN, MANAGED_BLOCK_END, retiredRoles];
  const invocation = "(" + applyRemoteOrchestration.toString() + ")(require('node:fs'), require('node:path'), ..." + JSON.stringify(args) + ")";
  const script = "try {" + invocation + "} catch (error) { console.error('REMOTE_ORCHESTRATION_FAILED: ' + error.message); process.exitCode = 1; }";
  return { script, payload };
}
