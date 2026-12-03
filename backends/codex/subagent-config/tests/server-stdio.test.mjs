import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const pluginRoot = fileURLToPath(new URL("..", import.meta.url));
const fixtureHome = fileURLToPath(new URL("./fixtures/codex-home", import.meta.url));

test("stdio server exposes per-agent model editing, SSH tools and the MCP Apps resource", async () => {
  const manifest = JSON.parse(await fs.readFile(path.join(pluginRoot, "mcp.json"), "utf8"));
  const serverConfig = manifest.mcpServers["subagent-config"];
  const serverEntryPoint = serverConfig.args[0].replace("${PLUGIN_ROOT}", pluginRoot);
  assert.equal(serverConfig.type, "stdio");
  assert.equal(serverConfig.cwd, "${PLUGIN_ROOT}");
  await fs.access(serverEntryPoint);

  // Exercise the exact four-file deployment shape: no package.json and no
  // node_modules may be required by the bundled server at runtime.
  const isolatedRoot = await fs.mkdtemp(path.join(os.tmpdir(), "subagent-config-runtime-"));
  const isolatedRuntime = path.join(isolatedRoot, "runtime");
  const isolatedHome = path.join(isolatedRoot, "codex-home");
  await fs.cp(fixtureHome, isolatedHome, { recursive: true });
  await fs.mkdir(isolatedRuntime);
  await fs.copyFile(serverEntryPoint, path.join(isolatedRuntime, "server.mjs"));
  await fs.copyFile(
    path.join(pluginRoot, "runtime", "component.html"),
    path.join(isolatedRuntime, "component.html"),
  );

  const client = new Client({ name: "subagent-config-test", version: "0.2.4" });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.join(isolatedRuntime, "server.mjs")],
    cwd: isolatedRoot,
    env: { ...process.env, CODEX_HOME: isolatedHome, CODEX_CLI_PATH: path.join(isolatedRoot, "missing-codex") },
  });

  try {
    await client.connect(transport);
    const tools = await client.listTools();
    assert.deepEqual(
      tools.tools.map((tool) => tool.name).sort(),
      ["begin_ssh_password_entry", "check_ssh_codex_target", "delete_ssh_server", "get_agent_configurations", "get_ssh_servers", "get_ssh_sync_batch", "list_models", "open_subagent_config", "save_ssh_server", "sync_subagent_config_to_all_ssh", "sync_subagent_config_to_ssh", "update_agent_model"],
    );
    const sidebarTool = tools.tools.find((tool) => tool.name === "open_subagent_config");
    assert.equal(sidebarTool.title, "Open Subagent Config");
    assert.deepEqual(sidebarTool._meta?.["openai/ui"]?.entrypoints, [{ type: "global" }]);

    const resources = await client.listResources();
    const appResource = resources.resources.find((resource) => resource.uri === "ui://subagent-config/v22.html");
    assert.ok(appResource);
    const component = await client.readResource({ uri: appResource.uri });
    assert.equal(component.contents[0]?.mimeType, "text/html;profile=mcp-app");
    assert.deepEqual(component.contents[0]?._meta?.["openai/ui"], {
      preferredDisplayMode: "fullscreen",
      availableDisplayModes: ["fullscreen"],
    });
    const componentHtml = component.contents[0]?.text ?? "";
    assert.match(componentHtml, /Subagent Config/);
    assert.match(componentHtml, /ui\/notifications\/tool-input/);
    assert.match(componentHtml, /Inherit from current session/);
    assert.doesNotMatch(componentHtml, /save_model_configuration/);

    const models = await client.callTool({ name: "list_models", arguments: {} });
    assert.equal(models.isError, true);
    assert.match(models.content[0].text, /current Codex model list/);

    const snapshot = await client.callTool({ name: "get_agent_configurations", arguments: {} });
    assert.equal(snapshot.isError, undefined);
    assert.ok(Array.isArray(snapshot.structuredContent.agents));

    const planner = snapshot.structuredContent.agents.find((agent) => agent.id === "personal:planner");
    const saved = await client.callTool({
      name: "update_agent_model",
      arguments: {
        agentId: planner.id,
        fileRevision: planner.fileRevision,
        model: null,
        modelReasoningEffort: null,
      },
    });
    assert.equal(saved.structuredContent.saved, true);
    assert.doesNotMatch(await fs.readFile(path.join(isolatedHome, "agents", "planner.toml"), "utf8"), /^model\s*=/m);
  } finally {
    await client.close();
    await fs.rm(isolatedRoot, { recursive: true, force: true });
  }
});
