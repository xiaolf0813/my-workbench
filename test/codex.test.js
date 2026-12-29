import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { preserveCodexSettings, rootStatements } from '../bin/codex-agent.js';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// The plugin version moves with plugin.json; tests must follow it, not pin it.
const pluginVersion = JSON.parse(readFileSync(join(repo, 'backends', 'codex', 'subagent-config', 'plugin.json'), 'utf8')).version;
function fixture(t, override = true) {
  const root = mkdtempSync(join(tmpdir(), 'my-workbench-codex-'));
  assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const project = join(root, 'project');
  const config = override ? join(root, 'custom codex home') : join(home, '.codex');
  const codexLog = join(root, 'codex-plugin.log');
  const fakeCodex = join(root, 'fake-codex.cjs');
  mkdirSync(home); mkdirSync(project);
  writeFileSync(fakeCodex, `
const { appendFileSync, mkdirSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const args = process.argv.slice(2);
appendFileSync(process.env.MY_WORKBENCH_TEST_CODEX_LOG, JSON.stringify(args) + '\\n');
if (process.env.MY_WORKBENCH_TEST_PLUGIN_CURRENT === '1' && args[0] === 'plugin' && args[1] === 'list') {
  process.stdout.write(JSON.stringify({ installed: [{ pluginId: 'subagent-config@my-workbench', version: '${pluginVersion}', installed: true, enabled: true }] }));
  process.exit(0);
}
if (process.env.MY_WORKBENCH_FAIL_PLUGIN_INSTALL === '1' && args[0] === 'plugin' && args[1] === 'add') {
  mkdirSync(process.env.CODEX_HOME, { recursive: true });
  writeFileSync(join(process.env.CODEX_HOME, 'config.toml'), 'partial plugin registration\\n');
  const cache = join(process.env.CODEX_HOME, 'plugins', 'cache', 'my-workbench', 'subagent-config', '${pluginVersion}');
  mkdirSync(cache, { recursive: true });
  writeFileSync(join(cache, 'plugin.json'), '{"partial":true}');
  process.exit(42);
}
process.stdout.write(JSON.stringify({ ok: true }));
`);
  const env = { ...process.env, HOME: home, USERPROFILE: home, APPDATA: join(home, 'AppData'), XDG_CONFIG_HOME: join(home, '.config') };
  env.MY_WORKBENCH_TEST_CODEX_BIN = process.execPath;
  env.MY_WORKBENCH_TEST_CODEX_SCRIPT = fakeCodex;
  env.MY_WORKBENCH_TEST_CODEX_LOG = codexLog;
  if (override) env.CODEX_HOME = config; else delete env.CODEX_HOME;
  const runRaw = (...args) => spawnSync(process.execPath, [join(repo, 'bin/my-workbench.js'), ...args], { cwd: project, env, encoding: 'utf8' });
  const run = (...args) => {
    const result = runRaw(...args);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    return result;
  };
  return { root, home, project, config, codexLog, env, run, runRaw };
}

test('ChatGPT alias deploys native agents into CODEX_HOME without changing config.toml', t => {
  const f = fixture(t);
  mkdirSync(f.config);
  const config = '[agents]\nenabled = true\n';
  writeFileSync(join(f.config, 'config.toml'), config);
  f.run('--chatgpt');
  assert.equal(readFileSync(join(f.config, 'config.toml'), 'utf8'), config);
  const files = readdirSync(join(f.config, 'agents'));
  const { agents } = JSON.parse(readFileSync(join(repo, 'backends/codex/roster.json'), 'utf8'));
  const expected = Object.keys(agents).filter(name => agents[name].frontmatter !== null);
  assert.deepEqual(files.sort(), expected.map(name => name + '.toml').sort());
  assert.ok(!files.includes('improver.toml'));
  for (const file of files) {
    assert.ok(file.endsWith('.toml'));
    const fields = new Map(rootStatements(readFileSync(join(f.config, 'agents', file), 'utf8')).map(({ key, raw }) => [key, raw]));
    assert.ok(fields.has('name') && fields.has('description') && fields.has('developer_instructions'));
    const body = JSON.parse(fields.get('developer_instructions').split(' = ').slice(1).join(' = '));
    assert.match(body, /## Disciplines/);
    assert.match(body, /You are a leaf specialist/);
    assert.ok(body.indexOf('## Host execution boundaries') < body.indexOf('## Disciplines'));
    assert.doesNotMatch(body, /\{\{slot:|Adapted from/);
    assert.equal(fields.has('model'), false, 'models inherit from the current session');
  }
  const entry = readFileSync(join(f.config, 'AGENTS.md'), 'utf8');
  assert.ok(Buffer.byteLength(entry) < 2048);
  assert.equal(entry.match(/my-workbench Codex orchestrator \(managed block/g)?.length, 1);
  assert.ok(entry.includes(join(f.config, 'my-workbench-orchestrator.md').split(sep).join('/')));
  assert.match(entry, /In an Orca session .* ignore this block and do not load the Codex policy below/);
  assert.equal(entry.match(/my-workbench-orchestrator\.md/g)?.length, 1);
  assert.ok(existsSync(join(f.config, 'my-workbench-solutions/toolkit-gui-test.md')));
  const marketplace = join(f.config, 'my-workbench-plugin-marketplace');
  assert.ok(existsSync(join(marketplace, '.agents/plugins/marketplace.json')));
  assert.ok(existsSync(join(marketplace, 'plugins/subagent-config/runtime/server.mjs')));
  assert.ok(existsSync(join(marketplace, 'plugins/subagent-config/runtime/component.html')));
  const mcp = JSON.parse(readFileSync(join(marketplace, 'plugins/subagent-config/mcp.json'), 'utf8'));
  assert.equal(mcp.mcpServers['subagent-config'].env.CODEX_HOME, f.config);
  const policy = readFileSync(join(f.config, 'my-workbench-orchestrator.md'), 'utf8');
  assert.match(policy, /custom agent's TOML model settings[\s\S]*model_reasoning_effort/);
  assert.doesNotMatch(policy, /my-workbench-config\.json/);
  const pluginCalls = readFileSync(f.codexLog, 'utf8').trim().split('\n').map(JSON.parse);
  assert.deepEqual(pluginCalls.at(-2), ['plugin', 'marketplace', 'add', marketplace, '--json']);
  assert.deepEqual(pluginCalls.at(-1), ['plugin', 'add', 'subagent-config@my-workbench', '--json']);
  assert.ok(existsSync(join(f.config, 'my-workbench.version')));
  assert.equal(existsSync(join(f.home, '.my-workbench.version')), false);
  assert.deepEqual(readdirSync(f.project), []);
});

test('Codex plugin install preserves every PNG and native binding byte-for-byte', t => {
  const f = fixture(t);
  f.run('--codex');
  const sourceRoot = join(repo, 'backends', 'codex', 'subagent-config');
  const installedRoot = join(f.config, 'my-workbench-plugin-marketplace', 'plugins', 'subagent-config');
  const binaryFiles = [
    'assets/icon.png',
    'assets/logo.png',
    'runtime/keyring/bindings/keyring.win32-x64-msvc.node',
    'runtime/keyring/bindings/keyring.linux-x64-gnu.node',
    'runtime/keyring/bindings/keyring.linux-arm64-gnu.node',
    'runtime/keyring/bindings/keyring.darwin-x64.node',
    'runtime/keyring/bindings/keyring.darwin-arm64.node',
  ];
  for (const rel of binaryFiles) {
    assert.ok(
      readFileSync(join(installedRoot, rel)).equals(readFileSync(join(sourceRoot, rel))),
      `${rel} must be installed without changing any bytes`,
    );
  }
});

test('Codex defaults to the sandbox home; dry-run writes nothing', t => {
  const f = fixture(t, false);
  const dry = f.run('--codex', '--dry-run');
  assert.match(dry.stdout, /codex plugin marketplace add .* \(dry-run\)/);
  assert.match(dry.stdout, /codex plugin add subagent-config@my-workbench --json  \(dry-run\)/);
  assert.equal(existsSync(f.config), false);
  assert.equal(existsSync(join(f.home, '.my-workbench.version')), false);
  const projectConfig = join(f.project, '.codex');
  mkdirSync(projectConfig);
  writeFileSync(join(projectConfig, 'AGENTS.md'), 'project instructions');
  f.run('--codex', '--force');
  assert.deepEqual(readdirSync(f.project), ['.codex']);
  assert.deepEqual(readdirSync(projectConfig), ['AGENTS.md']);
  assert.equal(readFileSync(join(projectConfig, 'AGENTS.md'), 'utf8'), 'project instructions');
  assert.ok(existsSync(join(f.config, 'agents/developer.toml')));
  assert.ok(existsSync(join(f.config, 'my-workbench.version')));
});

test('Codex plugin install failure rolls back files, config, cache, and the CODEX_HOME stamp', t => {
  const f = fixture(t);
  mkdirSync(f.config);
  const config = '[agents]\nenabled = true\n';
  writeFileSync(join(f.config, 'config.toml'), config);
  f.env.MY_WORKBENCH_FAIL_PLUGIN_INSTALL = '1';
  const result = f.runRaw('--codex');
  assert.notEqual(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stderr, /codex plugin add subagent-config@my-workbench --json failed/);
  assert.match(result.stderr, /rollback\s+restored Codex files and plugin registration state/);
  assert.equal(readFileSync(join(f.config, 'config.toml'), 'utf8'), config);
  assert.equal(existsSync(join(f.config, 'agents/developer.toml')), false);
  assert.equal(existsSync(join(f.config, 'AGENTS.md')), false);
  assert.equal(existsSync(join(f.config, 'my-workbench-orchestrator.md')), false);
  assert.equal(existsSync(join(f.config, 'plugins/cache/my-workbench/subagent-config', pluginVersion, 'plugin.json')), false);
  assert.equal(existsSync(join(f.config, 'my-workbench.version')), false);
});

test('Codex reruns skip owned files, refresh guides, and preserve model knobs on force', t => {
  const f = fixture(t);
  f.run('--codex');
  const agent = join(f.config, 'agents/visual.toml');
  const guide = join(f.config, 'my-workbench-solutions/toolkit-gui-test.md');
  const previous = 'model = "custom/model" # user pin\nmodel_reasoning_effort = \'high\'\nmodel_verbosity = "low"\nname = "old"\ndeveloper_instructions = "old"\n';
  writeFileSync(agent, previous);
  writeFileSync(guide, 'stale');
  writeFileSync(join(f.config, 'AGENTS.md'), 'user instructions');
  f.run('--codex');
  assert.equal(readFileSync(agent, 'utf8'), previous);
  const entry = readFileSync(join(f.config, 'AGENTS.md'), 'utf8');
  assert.ok(entry.startsWith('user instructions\n\n'));
  assert.equal(entry.match(/my-workbench Codex orchestrator \(managed block/g)?.length, 1);
  assert.notEqual(readFileSync(guide, 'utf8'), 'stale');
  f.run('--codex', '--force');
  const repaired = readFileSync(agent, 'utf8');
  assert.match(repaired, /^model = "custom\/model" # user pin/m);
  assert.match(repaired, /^model_reasoning_effort = 'high'/m);
  assert.doesNotMatch(repaired, /^features\.shell_tool = false$/m);
  assert.match(repaired, /^name = "visual"$/m);
  f.run('--codex', '--force');
  assert.equal(readFileSync(agent, 'utf8'), repaired, 'force is idempotent');
  assert.equal(readFileSync(join(f.config, 'AGENTS.md'), 'utf8'), entry, 'managed block is idempotent and preserves user text');
});

test('Codex merges visual roles without mixing pins or inheriting old permissions', t => {
  const f = fixture(t);
  const dir = join(f.config, 'agents');
  mkdirSync(dir, { recursive: true });
  const observer = 'name = "observer"\nmodel = "vision"\nfeatures.shell_tool = false\ndeveloper_instructions = "You are Observer - a visual analysis specialist.\\n## Disciplines"';
  const spotter = 'name = "spotter"\nmodel = "live"\nmodel_reasoning_effort = "high"\ndeveloper_instructions = "You are Spotter - a screen capture and visual analysis specialist.\\n## Disciplines"';
  writeFileSync(join(dir, 'observer.toml'), observer);
  writeFileSync(join(dir, 'spotter.toml'), spotter);
  f.run('--codex', '--force', '--dry-run');
  assert.ok(!existsSync(join(dir, 'visual.toml')));
  f.run('--codex');
  const visual = join(dir, 'visual.toml');
  const fresh = readFileSync(visual, 'utf8');
  assert.match(fresh, /^model = "vision"$/m);
  assert.doesNotMatch(fresh, /features\.shell_tool|model_reasoning_effort/);
  assert.equal(readFileSync(join(dir, 'observer.toml'), 'utf8'), observer);
  writeFileSync(visual, fresh.replace('model = "vision"', 'model = "chosen"'));
  f.run('--codex', '--force');
  assert.match(readFileSync(visual, 'utf8'), /^model = "chosen"$/m);
  const backups = join(f.config, 'my-workbench-agent-backups');
  for (const [name, source] of Object.entries({observer, spotter})) {
    assert.ok(!existsSync(join(dir, name + '.toml')));
    const old = readdirSync(backups).find(file => file.startsWith(name + '-'));
    assert.equal(readFileSync(join(backups, old), 'utf8'), source);
  }
});

test('Codex migrates legacy designer settings to ui and archives designer.toml', t => {
  const f = fixture(t);
  const dir = join(f.config, 'agents');
  mkdirSync(dir, { recursive: true });
  const legacy = 'name = "designer"\nmodel = "ui-pro"\nmodel_reasoning_effort = "high"\ndeveloper_instructions = "Write only a mockup and spec inside the assigned design directory (default `design/`).\\n## Disciplines"';
  writeFileSync(join(dir, 'designer.toml'), legacy);
  f.run('--codex', '--force');
  const ui = readFileSync(join(dir, 'ui.toml'), 'utf8');
  assert.match(ui, /^model = "ui-pro"$/m);
  assert.match(ui, /^model_reasoning_effort = "high"$/m);
  assert.ok(!existsSync(join(dir, 'designer.toml')));
  const backups = join(f.config, 'my-workbench-agent-backups');
  const archived = readdirSync(backups).find(file => file.startsWith('designer-'));
  assert.equal(readFileSync(join(backups, archived), 'utf8'), legacy);
});

test('Codex retires an installed legacy fixer after a successful deployment', t => {
  const f = fixture(t);
  f.run('--codex');
  const old = join(f.config, 'agents/fixer.toml');
  writeFileSync(old, 'name = "fixer"\ndeveloper_instructions = "You are Fixer"\n');
  f.run('--codex');
  assert.equal(existsSync(old), true, 'deploy without --force preserves the legacy file');
  f.run('--codex', '--force');
  assert.equal(existsSync(old), false);
  assert.ok(existsSync(join(f.config, 'agents/developer.toml')));
  const backups = readdirSync(join(f.config, 'my-workbench-agent-backups'));
  assert.equal(backups.length, 1);
  assert.match(readFileSync(join(f.config, 'my-workbench-agent-backups', backups[0]), 'utf8'), /You are Fixer/);
});

test('Codex skips repeat plugin registration when the installed runtime matches', t => {
  const f = fixture(t);
  f.run('--codex');
  const source = join(f.config, 'my-workbench-plugin-marketplace/plugins/subagent-config');
  const cache = join(f.config, 'plugins/cache/my-workbench/subagent-config', pluginVersion);
  mkdirSync(dirname(cache), { recursive: true });
  cpSync(source, cache, { recursive: true });
  f.env.MY_WORKBENCH_TEST_PLUGIN_CURRENT = '1';
  const result = f.run('--codex', '--force');
  assert.match(result.stdout, /already installed with matching runtime/);
  const calls = readFileSync(f.codexLog, 'utf8').trim().split('\n').map(JSON.parse);
  assert.deepEqual(calls.at(-1), ['plugin', 'list', '--json']);
  assert.equal(calls.filter((call) => call[0] === 'plugin' && call[1] === 'add').length, 1);
});

test('Codex retires only the bundled improver on successful force installs', t => {
  const f = fixture(t);
  f.run('--codex');
  const old = join(f.config, 'agents/improver.toml');
  const oracle = join(f.config, 'agents/oracle.toml');
  const original = 'name = "improver"\nmodel = "old"\ndeveloper_instructions = "You are @improver (AgentImprover)\\n## Disciplines"\n';
  writeFileSync(old, original);
  writeFileSync(oracle, 'model = "reviewer"\n' + readFileSync(oracle, 'utf8'));
  f.run('--codex', '--force', '--dry-run');
  assert.equal(readFileSync(old, 'utf8'), original);
  f.env.MY_WORKBENCH_FAIL_PLUGIN_INSTALL = '1';
  assert.notEqual(f.runRaw('--codex', '--force').status, 0);
  delete f.env.MY_WORKBENCH_FAIL_PLUGIN_INSTALL;
  assert.equal(readFileSync(old, 'utf8'), original);
  f.run('--codex', '--force');
  assert.equal(existsSync(old), false);
  const backups = join(f.config, 'my-workbench-agent-backups');
  assert.equal(readFileSync(join(backups, readdirSync(backups)[0]), 'utf8'), original);
  assert.match(readFileSync(oracle, 'utf8'), /^model = "reviewer"$/m);
  writeFileSync(old, 'name = "improver"\ndeveloper_instructions = "Custom role"');
  f.run('--codex', '--force');
  assert.match(readFileSync(old, 'utf8'), /Custom role/);
});

test('Codex maintains the loader block in AGENTS.override.md when it is active', t => {
  const f = fixture(t);
  mkdirSync(f.config);
  writeFileSync(join(f.config, 'AGENTS.md'), 'fallback user instructions\n');
  writeFileSync(join(f.config, 'AGENTS.override.md'), 'active override instructions\n');
  f.run('--codex');
  assert.equal(readFileSync(join(f.config, 'AGENTS.md'), 'utf8'), 'fallback user instructions\n');
  const override = readFileSync(join(f.config, 'AGENTS.override.md'), 'utf8');
  assert.ok(override.startsWith('active override instructions\n\n'));
  assert.equal(override.match(/my-workbench Codex orchestrator \(managed block/g)?.length, 1);
  f.run('--codex');
  assert.equal(readFileSync(join(f.config, 'AGENTS.override.md'), 'utf8'), override);
});

test('Codex keeps base instructions active with a blank or legacy loader-only override', t => {
  const f = fixture(t);
  mkdirSync(f.config);
  const base = join(f.config, 'AGENTS.md');
  const override = join(f.config, 'AGENTS.override.md');
  const whitespace = ' \r\n';
  const guidance = 'Keep this global rule.\r\n';
  writeFileSync(base, guidance);
  writeFileSync(override, whitespace);
  f.run('--codex');
  assert.equal(readFileSync(override, 'utf8'), whitespace);
  const installed = readFileSync(base, 'utf8');
  assert.ok(installed.startsWith(guidance));
  const block = installed.slice(installed.indexOf('<!--')).trimEnd();
  writeFileSync(base, guidance);
  writeFileSync(override, whitespace + block + '\n');
  f.run('--codex', '--dry-run');
  assert.equal(readFileSync(override, 'utf8'), whitespace + block + '\n');
  f.run('--codex');
  assert.equal(readFileSync(override, 'utf8'), whitespace + '\n');
  assert.equal(readFileSync(base, 'utf8'), installed);
});

test('Codex rejects a malformed managed block and rolls back earlier writes', t => {
  const f = fixture(t);
  mkdirSync(f.config);
  const malformed = 'user instructions\n\n<!-- >>> my-workbench Codex orchestrator (managed block - regenerated by `my-workbench --codex`) >>>\n';
  writeFileSync(join(f.config, 'AGENTS.md'), malformed);
  const result = f.runRaw('--codex');
  assert.notEqual(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stderr, /opening marker but not its closing marker/);
  assert.equal(readFileSync(join(f.config, 'AGENTS.md'), 'utf8'), malformed);
  assert.equal(existsSync(join(f.config, 'agents/developer.toml')), false);
  assert.equal(existsSync(join(f.config, 'my-workbench.version')), false);
});

test('TOML preservation ignores prompt text and nested keys, and retains multiline settings', () => {
  const previous = `# model = "comment"\ndeveloper_instructions = '''\nmodel = "prompt"\n'''\nmodel = """custom/model""" # pinned\nmodel_reasoning_effort = 'high'\n[features]\nmodel_verbosity = "nested"\n`;
  const fresh = 'name = "observer"\nfeatures.shell_tool = false\ndeveloper_instructions = "new"\n';
  const result = preserveCodexSettings(previous, fresh);
  assert.match(result, /^model = """custom\/model""" # pinned/m);
  assert.match(result, /model_reasoning_effort = 'high'/);
  assert.match(result, /features.shell_tool = false/);
  assert.doesNotMatch(result, /nested|prompt|comment/);
  assert.equal(preserveCodexSettings(null, fresh), fresh);
  const withQuotes = 'developer_instructions = """ends with a quote""""\nmodel = \'custom/after-prompt\'\n';
  assert.ok(preserveCodexSettings(withQuotes, fresh).startsWith("model = 'custom/after-prompt'\n"));
});
