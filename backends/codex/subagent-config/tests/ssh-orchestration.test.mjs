import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { MANAGED_BLOCK_BEGIN, MANAGED_BLOCK_END } from "../dist/services/ssh-orchestration-apply.js";
import { orchestrationCommand, readOrchestration } from "../dist/services/ssh-orchestration-payload.js";
import { resolveRemoteCodexHome } from "../dist/services/ssh-sync-service.js";

const repository = fileURLToPath(new URL("../../../../", import.meta.url));
const loader = (root) => [MANAGED_BLOCK_BEGIN, "Read the policy at `" + root + "/my-workbench-orchestrator.md`.", MANAGED_BLOCK_END].join("\n");

test("SSH resolves the remote Codex home with explicit paths taking precedence", () => {
  const remote = { home: "/home/codex", codexHome: "/srv/codex instructions" };
  assert.equal(resolveRemoteCodexHome("", remote), "/srv/codex instructions");
  assert.equal(resolveRemoteCodexHome("~/custom", remote), "/home/codex/custom");
  assert.equal(resolveRemoteCodexHome("", { ...remote, codexHome: "" }), "/home/codex/.codex");
  assert.throws(() => resolveRemoteCodexHome("", { ...remote, codexHome: "/" }), /filesystem root/);
});

test("SSH applies the actual CLI deployment and merges the remote loader", async () => {
  const sandbox = await fs.mkdtemp(path.join(os.tmpdir(), "workbench-ssh-test-"));
  const local = path.join(sandbox, "local");
  const remote = path.join(sandbox, "remote user's home");
  async function write(root, name, value) {
    const file = path.join(root, name);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, value);
  }
  const read = (root, name) => fs.readFile(path.join(root, name), "utf8");
  try {
    const roster = JSON.parse(await read(repository, "backends/codex/roster.json"));
    const agents = Object.entries(roster.agents)
      .filter(([, record]) => record.frontmatter !== null)
      .map(([name]) => "agents/" + name + ".toml");
    const solutions = await fs.readdir(path.join(repository, "agents", "solutions"));
    await write(sandbox, "fake-codex.cjs", "process.stdout.write('{}');");
    await write(local, "AGENTS.md", "Local private instructions\n");
    const installed = spawnSync(process.execPath, [path.join(repository, "bin", "my-workbench.js"), "--codex"], {
      cwd: sandbox,
      encoding: "utf8",
      env: {
        ...process.env,
        HOME: sandbox,
        USERPROFILE: sandbox,
        CODEX_HOME: local,
        MY_WORKBENCH_TEST_CODEX_BIN: process.execPath,
        MY_WORKBENCH_TEST_CODEX_SCRIPT: path.join(sandbox, "fake-codex.cjs"),
      },
    });
    assert.equal(installed.status, 0, installed.stderr);
    const developer = 'model = "catalog/observer"\n' + await read(local, "agents/developer.toml");
    await write(local, "agents/developer.toml", developer);
    await write(local, "agents/private.toml", "Private agent");
    await write(local, "config.toml", "Local provider settings");
    await write(local, "my-workbench-plugin-marketplace/plugins/subagent-config/plugin.json", "Local plugin");
    await write(local, "my-workbench-config.json", "Legacy profiles");

    await write(remote, "AGENTS.md", "Original instructions\r\n" + loader("/obsolete") + "\r\nUser footer");
    await write(remote, "AGENTS.override.md", "自定义指令\r\n");
    await write(remote, "agents/private.toml", "Remote private agent");
    const legacy = 'name = "improver"\nmodel = "old-model"\ndeveloper_instructions = "You are @improver (AgentImprover)\\n## Disciplines"';
    await write(remote, "agents/improver.toml", legacy);
    const observer = 'name = "observer"\ndeveloper_instructions = "You are Observer - a visual analysis specialist.\\n## Disciplines"';
    const spotter = 'name = "spotter"\ndeveloper_instructions = "You are Spotter - a screen capture and visual analysis specialist.\\n## Disciplines"';
    await write(remote, "agents/observer.toml", observer);
    await write(remote, "agents/spotter.toml", spotter);
    await write(remote, "config.toml", "Remote provider settings");
    await write(remote, "my-workbench-plugin-marketplace/plugins/subagent-config/plugin.json", "Remote plugin");
    await write(remote, "my-workbench-config.json", "Remote legacy profiles");

    for (const [name, stale] of [
      ["my-workbench-orchestrator.md", "### improver — failure retrospective"],
      ["my-workbench-orchestrator.md", "| observer | Existing images | Live screens |"],
      ["agents/driver.toml", "Give capture requests to spotter"],
      ["agents/developer.toml", 'developer_instructions = "Only spotter may capture screens."'],
      ["agents/visual.toml", "Private role"],
      ["agents/oracle.toml", 'name = "oracle"\ndeveloper_instructions = "Review code"'],
    ]) {
      const current = await read(local, name);
      await write(local, name, stale);
      assert.throws(() => readOrchestration(local), /--codex --force/);
      assert.equal(await read(remote, "agents/improver.toml"), legacy);
      await write(local, name, current);
    }
    const deployment = readOrchestration(local);
    assert.deepEqual(Object.keys(deployment.files).sort(), [
      ...agents, ...solutions.map((name) => "my-workbench-solutions/" + name),
      "my-workbench-orchestrator.md", "my-workbench.version",
    ].sort());

    const remotePath = remote.split(path.sep).join("/");
    const { script, payload } = orchestrationCommand(remotePath, deployment);
    const apply = () => spawnSync(process.execPath, ["--input-type=commonjs", "-e", script], { input: payload, encoding: "utf8" });
    // A conflict on the last archive must roll back prior archives and the new role.
    const held = path.join(remote, "agents/spotter.toml.subagent-config-lock");
    await fs.mkdir(held);
    assert.match(apply().stderr, /REMOTE_SYNC_LOCKED/);
    assert.equal(await read(remote, "agents/improver.toml"), legacy);
    assert.equal(await read(remote, "agents/observer.toml"), observer);
    await assert.rejects(fs.access(path.join(remote, "agents/visual.toml")), { code: "ENOENT" });
    await fs.rmdir(held);
    for (let repeat = 0; repeat < 2; repeat += 1) {
      const result = apply();
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout.trim(), "MY_WORKBENCH_SYNC_COMPLETE");
    }

    for (const name of Object.keys(deployment.files)) {
      assert.deepEqual(await fs.readFile(path.join(remote, name)), await fs.readFile(path.join(local, name)));
    }
    const policy = await read(remote, "my-workbench-orchestrator.md");
    assert.match(policy, /custom agent's TOML model settings/);
    assert.match(policy, /oracle retrospective/);
    assert.doesNotMatch(policy, /\b(improver|observer|spotter)\b/);
    assert.ok(agents.includes("agents/visual.toml"));
    const backups = await fs.readdir(path.join(remote, "my-workbench-agent-backups"));
    assert.equal(backups.length, 3);
    for (const [name, old] of Object.entries({ improver: legacy, observer, spotter })) {
      const file = "agents/" + name + ".toml";
      assert.ok(!agents.includes(file));
      await assert.rejects(fs.access(path.join(remote, file)), { code: "ENOENT" });
      const backup = backups.find(entry => entry.startsWith(name + "-"));
      assert.equal(await read(remote, "my-workbench-agent-backups/" + backup), old);
      await write(remote, file, "Private agent");
    }
    assert.equal(apply().status, 0);
    assert.equal(await read(remote, "agents/improver.toml"), "Private agent");
    assert.equal(await read(remote, "agents/observer.toml"), "Private agent");
    assert.equal(await read(remote, "agents/spotter.toml"), "Private agent");
    assert.match(policy, /my-workbench-solutions/);
    assert.doesNotMatch(policy, /my-workbench-config\.json/);
    assert.equal(await read(remote, "agents/developer.toml"), developer);
    assert.equal(await read(remote, "AGENTS.md"), "Original instructions\r\n\r\nUser footer");
    const remoteLoader = await read(remote, "AGENTS.override.md");
    assert.ok(remoteLoader.startsWith("自定义指令\r\n\n" + MANAGED_BLOCK_BEGIN));
    assert.ok(remoteLoader.includes("at `" + remotePath + "/my-workbench-orchestrator.md`"));
    assert.ok(remoteLoader.endsWith(MANAGED_BLOCK_END + "\n"));
    assert.doesNotMatch(remoteLoader, /Local private instructions/);
    assert.equal(await read(remote, "agents/private.toml"), "Remote private agent");
    assert.equal(await read(remote, "config.toml"), "Remote provider settings");
    assert.equal(await read(remote, "my-workbench-plugin-marketplace/plugins/subagent-config/plugin.json"), "Remote plugin");
    assert.equal(await read(remote, "my-workbench-config.json"), "Remote legacy profiles");

    await write(remote, "agents/developer.toml", "New local edit");
    await write(remote, "AGENTS.override.md", MANAGED_BLOCK_BEGIN);
    assert.match(apply().stderr, /Malformed MyWorkbench managed block/);
    assert.equal(await read(remote, "agents/developer.toml"), "New local edit");
  } finally {
    await fs.rm(sandbox, { recursive: true, force: true });
  }
});
