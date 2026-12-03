# Subagent Config

Open Subagent Config from the ChatGPT desktop sidebar after deploying and restarting Codex.

In **Agents**, choose an agent and a model from the current Codex model list, or inherit the session model. Saving updates the agent's TOML. Open a new chat for the changes to take effect. Older `my-workbench-config.json` files are left in place. If you previously used profiles, choose models again for the agents you want to pin.

**SSH Sync** copies the local MyWorkbench agents and their saved model settings, policy, shared guides and version stamp. It updates the managed AGENTS loader for the destination's Codex home and preserves surrounding instructions. Leave the path blank to detect `CODEX_HOME` in the remote SSH environment, falling back to `~/.codex`. If Codex is launched with a different home, set the destination explicitly. Sync excludes the plugin, marketplace, provider settings and credentials. Existing remote plugins stay installed. The target needs Codex and Node.js 18 or newer. Restart remote Codex after syncing.

Connections can use the local SSH configuration and agent, a private key file, or a password saved in the system credential store. Password connections require a matching `known_hosts` entry. Password and key-file connections require direct SSH and do not support `ProxyJump` or `ProxyCommand`. Key-file authentication also does not support `KnownHostsCommand`.

## Development

```sh
cd backends/codex/subagent-config
npm install
npm --prefix web install
npm run build
npm test
```

`npm run build` updates the checked-in offline runtime at `runtime/server.mjs` and `runtime/component.html`, including the vendored per-platform system-keyring bindings. The MCP app resource URI is versioned; update `UI_RESOURCE_URI` whenever the HTML contract changes.
