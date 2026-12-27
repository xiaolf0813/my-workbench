import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'my-workbench-preserve-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

/** A fake `opencode` launcher first on PATH, so the install's prerequisite gate
 *  is deterministic on any machine. */
function opencodePath(t) {
  const bin = join(fixture(t), 'bin')
  mkdirSync(bin)
  if (process.platform === 'win32') {
    writeFileSync(join(bin, 'opencode.cmd'), '@echo off\r\necho opencode 1.0.0\r\nexit /b 0\r\n')
  } else {
    writeFileSync(join(bin, 'opencode'), '#!/bin/sh\necho opencode 1.0.0\nexit 0\n')
    chmodSync(join(bin, 'opencode'), 0o755)
  }
  return bin + delimiter + (process.env.PATH ?? '')
}

/** A scratch working directory plus a `run` helper spawning the CLI inside it.
 *  Every destination is user-level: HOME points at a sandbox home so a write
 *  could never touch the real one or leak outside the fixture. */
function projectFixture(t) {
  const dir = fixture(t)
  const project = join(dir, 'project')
  const home = join(dir, 'home')
  mkdirSync(project)
  mkdirSync(home)
  const path = opencodePath(t)
  const run = args =>
    spawnSync(process.execPath, [join(repo, 'bin', 'my-workbench.js'), ...args], {
      cwd: project,
      env: { ...process.env, HOME: home, USERPROFILE: home, PATH: path },
      encoding: 'utf8',
    })
  const homeFile = (...rel) => join(home, ...rel)
  return { project, home, run, homeFile }
}

test('visual uses the first explicit legacy model and keeps custom roles intact', t => {
  const { run, homeFile } = projectFixture(t)
  for (const [target, dir] of [['claude', '.claude'], ['opencode', '.config/opencode'], ['zcode', '.zcode']]) {
    const agents = homeFile(dir, 'agents')
    mkdirSync(agents, { recursive: true })
    const observer = target === 'zcode' ? 'Custom observer' :
      '---\nmodel: ' + (target === 'claude' ? 'inherit' : 'vision') + '\n---\nYou are Observer - a visual analysis specialist.\n## Disciplines'
    const spotter = '---\nmodel: live\nthoughtLevel: max\n---\nYou are Spotter - a screen capture and visual analysis specialist.\n## Disciplines'
    writeFileSync(join(agents, 'observer.md'), observer)
    writeFileSync(join(agents, 'spotter.md'), spotter)
    const result = run(['--' + target, '--force'])
    assert.equal(result.status, 0, result.stderr)
    const visual = readFileSync(join(agents, 'visual.md'), 'utf8')
    assert.match(visual, target === 'opencode' ? /^model: vision$/m : /^model: live$/m)
    if (target === 'zcode') {
      assert.match(visual, /^thoughtLevel: max$/m)
      assert.equal(readFileSync(join(agents, 'observer.md'), 'utf8'), observer)
    } else assert.ok(!existsSync(join(agents, 'observer.md')))
    assert.ok(!existsSync(join(agents, 'spotter.md')))
    const backups = homeFile(dir, 'my-workbench-agent-backups')
    const backup = readdirSync(backups).find(file => file.startsWith('spotter-'))
    assert.equal(readFileSync(join(backups, backup), 'utf8'), spotter)
  }
})

test('legacy designer model settings migrate to ui and archive on force', t => {
  const { run, homeFile } = projectFixture(t)
  for (const [target, dir] of [['claude', '.claude'], ['opencode', '.config/opencode'], ['zcode', '.zcode']]) {
    const agents = homeFile(dir, 'agents')
    mkdirSync(agents, { recursive: true })
    const legacy = '---\nmodel: ui-pro\n' + (target === 'zcode' ? 'thoughtLevel: high\n' : target === 'claude' ? 'effort: high\n' : '') + '---\nWrite only a mockup and spec inside the assigned design directory (default `design/`).\n## Disciplines'
    writeFileSync(join(agents, 'designer.md'), legacy)
    const result = run(['--' + target, '--force'])
    assert.equal(result.status, 0, result.stderr)
    const ui = readFileSync(join(agents, 'ui.md'), 'utf8')
    assert.match(ui, /^model: ui-pro$/m)
    if (target === 'zcode') assert.match(ui, /^thoughtLevel: high$/m)
    if (target === 'claude') assert.match(ui, /^effort: high$/m)
    assert.ok(!existsSync(join(agents, 'designer.md')))
    const backups = homeFile(dir, 'my-workbench-agent-backups')
    const backup = readdirSync(backups).find(file => file.startsWith('designer-'))
    assert.equal(readFileSync(join(backups, backup), 'utf8'), legacy)
  }
})

test('visual migration refuses to archive roles through a redirected directory', t => {
  const { run, homeFile } = projectFixture(t)
  mkdirSync(homeFile('.claude', 'agents'), { recursive: true })
  const old = homeFile('.claude', 'agents', 'observer.md')
  const original = 'You are Observer - a visual analysis specialist.\n## Disciplines'
  writeFileSync(old, original)
  const outside = homeFile('outside')
  mkdirSync(outside)
  symlinkSync(outside, homeFile('.claude', 'my-workbench-agent-backups'), process.platform === 'win32' ? 'junction' : 'dir')
  const result = run(['--claude', '--force'])
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /regular backup directory/)
  assert.equal(readFileSync(old, 'utf8'), original)
  assert.deepEqual(readdirSync(outside), [])
})

test('forced Markdown installs archive the old improver without replacing oracle settings', t => {
  const { run, homeFile } = projectFixture(t)
  for (const [target, dir] of [['claude', '.claude'], ['opencode', '.config/opencode'], ['zcode', '.zcode']]) {
    const args = ['--' + target]
    const first = run(args)
    assert.equal(first.status, 0, first.stderr)
    const old = homeFile(dir, 'agents/improver.md')
    const oracle = homeFile(dir, 'agents/oracle.md')
    const reviewer = readFileSync(oracle, 'utf8')
    const original = '---\nmodel: retired\n---\nYou are @improver (AgentImprover)\n## Disciplines\n'
    writeFileSync(old, original)
    assert.equal(run(args).status, 0)
    assert.equal(readFileSync(old, 'utf8'), original)
    const forced = run([...args, '--force'])
    assert.equal(forced.status, 0, forced.stderr)
    assert.equal(existsSync(old), false)
    const backups = homeFile(dir, 'my-workbench-agent-backups')
    assert.equal(readFileSync(join(backups, readdirSync(backups)[0]), 'utf8'), original)
    assert.equal(readFileSync(oracle, 'utf8'), reviewer)
    writeFileSync(old, 'Custom role')
    assert.equal(run([...args, '--force']).status, 0)
    assert.equal(readFileSync(old, 'utf8'), 'Custom role')
  }
})

test('a --force reinstall preserves the agents frontmatter and reconciles the JSON stubs\' own keys', t => {
  const { run, homeFile } = projectFixture(t)
  const first = run([])
  assert.equal(first.status, 0, first.stderr + first.stdout)
  // A fresh create preserves nothing: the installed files ARE the renders/stubs.
  const oracle = homeFile('.claude', 'agents', 'oracle.md')
  assert.match(readFileSync(oracle, 'utf8'), /^model: inherit$/m)

  // The user retunes one destination per rule:
  // - the claude agent's `model:` line (with the description mangled, to prove
  //   every non-model byte refreshes from the render) plus an `effort:` line
  //   the render lacks — frontmatter preservation, replace + insert;
  // - settings.json, a seed stub whose only owned key is `agent`: user-realistic
  //   content (schema, model, effortLevel, env with a token-like value, hooks)
  //   with the agent value MODIFIED — the stub resets just that value;
  // - opencode.jsonc, a seed stub whose only owned key is `$schema`: user
  //   comments and model keys with the $schema key DELETED — the stub
  //   re-inserts it whole;
  // - the opencode visual agent, whose render carries no `model:`, gaining
  //   one — plus a stray V1 `variant:` line that must NOT come back: V2 joins
  //   the variant into the model reference (`provider/model#variant`), so the
  //   `model:` line is the whole pin.
  writeFileSync(oracle, readFileSync(oracle, 'utf8')
    .replace('model: inherit', 'model: custom/pinned-claude\neffort: high')
    .replace('Strategic technical advisor', 'MANGLED description'))
  writeFileSync(homeFile('.claude', 'settings.json'), `{
  "$schema": "https://json.schemastore.org/claude-code-settings.json",
  "agent": "user-pinned-orchestrator",
  "model": "sonnet",
  "effortLevel": "high",
  "env": {
    "ANTHROPIC_AUTH_TOKEN": "sk-user-example-token",
    "MAX_THINKING_TOKENS": "32000"
  },
  "hooks": {
    "PostToolUse": [
      { "matcher": "Write", "hooks": [ { "type": "command", "command": "echo user-hook" } ] }
    ]
  }
}
`)
  writeFileSync(homeFile('.config', 'opencode', 'opencode.jsonc'),
    '{\n  // tuned by hand\n  "model": [\n    "custom/pinned-oc" // main pin\n  ],\n  "small_model": "custom/small-pin"\n}\n')
  const visual = homeFile('.config', 'opencode', 'agents', 'visual.md')
  writeFileSync(visual, readFileSync(visual, 'utf8')
    .replace('mode: subagent', 'mode: subagent\nmodel: custom/visual-pin$high\nvariant: max'))

  const forced = run(['--force'])
  assert.equal(forced.status, 0, forced.stderr + forced.stdout)
  assert.match(forced.stdout, /overwrite\s+.*oracle\.md/, 'per-file action lines stay as they are')

  // The agent's pinned line survived (replace); the render has no effort line,
  // so the saved one was inserted as the block's new last line — and the
  // mangled description did not survive.
  const afterOracle = readFileSync(oracle, 'utf8')
  assert.match(afterOracle, /^model: custom\/pinned-claude$/m)
  assert.match(afterOracle, /^effort: high\n---/m)
  assert.match(afterOracle, /Strategic technical advisor/)
  assert.doesNotMatch(afterOracle, /MANGLED/)

  // settings.json: ONLY the owned agent key was reset to canonical — every
  // other user byte (schema, model, effortLevel, env token, hooks) survived.
  assert.equal(
    readFileSync(homeFile('.claude', 'settings.json'), 'utf8'),
    `{
  "$schema": "https://json.schemastore.org/claude-code-settings.json",
  "agent": "orchestrator",
  "model": "sonnet",
  "effortLevel": "high",
  "env": {
    "ANTHROPIC_AUTH_TOKEN": "sk-user-example-token",
    "MAX_THINKING_TOKENS": "32000"
  },
  "hooks": {
    "PostToolUse": [
      { "matcher": "Write", "hooks": [ { "type": "command", "command": "echo user-hook" } ] }
    ]
  }
}
`,
  )
  // opencode.jsonc: the deleted $schema came back whole before the closing
  // brace; the comment and the user's own model keys survived verbatim.
  assert.equal(
    readFileSync(homeFile('.config', 'opencode', 'opencode.jsonc'), 'utf8'),
    '{\n  // tuned by hand\n  "model": [\n    "custom/pinned-oc" // main pin\n  ],\n  "small_model": "custom/small-pin",\n  "$schema": "https://opencode.ai/config.json"\n}\n',
  )
  // The visual's saved `model:` line was inserted (as the block's last line);
  // the V1 `variant:` line was not preserved — the render is V2 frontmatter and
  // opencode carries the variant inside the model reference.
  const afterVisual = readFileSync(visual, 'utf8')
  assert.match(afterVisual, /effect: allow\nmodel: custom\/visual-pin\$high\n---/)
  assert.doesNotMatch(afterVisual, /^variant:/m)
  assert.match(afterVisual, /Visual analysis specialist/, 'the rest of the file is the fresh render')
})

test('an added model: line survives --force even when the render carries none (insertion)', t => {
  const { run, homeFile } = projectFixture(t)
  assert.equal(run([]).status, 0)
  const visual = homeFile('.config', 'opencode', 'agents', 'visual.md')
  const installed = readFileSync(visual, 'utf8')
  assert.doesNotMatch(installed, /^model:/m, 'the opencode visual render carries no model line')

  // The user adds a pin the render lacks: the saved line must be inserted as the LAST
  // line of the frontmatter block, immediately before the closing fence.
  writeFileSync(visual, installed.replace('mode: subagent', 'mode: subagent\nmodel: custom/visual-pin$high'))
  assert.equal(run(['--force']).status, 0)
  const after = readFileSync(visual, 'utf8')
  assert.match(after, /effect: allow\nmodel: custom\/visual-pin\$high\n---/)
  assert.match(after, /Visual analysis specialist/, 'the rest of the file is the fresh render')

  // The zcode backend's second key rides the same rule at its user-level
  // destination: the render carries neither a changed model nor a
  // thoughtLevel, so both saved lines take the insert path.
  assert.equal(run(['--zcode']).status, 0)
  const zOracle = homeFile('.zcode', 'agents', 'oracle.md')
  writeFileSync(zOracle, readFileSync(zOracle, 'utf8')
    .replace('model: inherit', 'model: custom/zcode-pin\nthoughtLevel: max'))
  assert.equal(run(['--zcode', '--force']).status, 0)
  const afterZ = readFileSync(zOracle, 'utf8')
  assert.match(afterZ, /^model: custom\/zcode-pin$/m)
  assert.match(afterZ, /^thoughtLevel: max\n---/m)
})

test('a --force zcode redeploy retires a legacy fixer.md and carries its pins into developer.md', t => {
  const { run, homeFile } = projectFixture(t)
  assert.equal(run(['--zcode']).status, 0)
  const agentsDir = homeFile('.zcode', 'agents')
  // A pre-rename install: developer.md absent, fixer.md carrying the user's
  // pins (built from the current render, as the legacy file once looked).
  const legacy = readFileSync(homeFile('.zcode', 'agents', 'developer.md'), 'utf8')
    .replace('name: developer', 'name: "fixer"')
    .replace('model: inherit', 'model: "account:plan/GLM-5.4"\nthoughtLevel: max')
    .replace('You are Developer', 'You are Fixer')
  rmSync(homeFile('.zcode', 'agents', 'developer.md'))
  writeFileSync(join(agentsDir, 'fixer.md'), legacy)

  const forced = run(['--zcode', '--force'])
  assert.equal(forced.status, 0, forced.stderr + forced.stdout)
  assert.match(forced.stdout, /migrate\s+agents\/fixer\.md -> agents\/developer\.md/)

  // The pins moved with the rename; the body is the fresh developer render.
  const developer = readFileSync(homeFile('.zcode', 'agents', 'developer.md'), 'utf8')
  assert.match(developer, /^name: developer$/m)
  assert.match(developer, /^model: "account:plan\/GLM-5\.4"$/m)
  assert.match(developer, /^thoughtLevel: max$/m)
  assert.match(developer, /implementation owner for the orchestrator/)

  // The legacy file retired to the backup directory, not deleted.
  assert.equal(existsSync(join(agentsDir, 'fixer.md')), false)
  const backupDir = homeFile('.zcode', 'my-workbench-agent-backups')
  const backups = readdirSync(backupDir).filter(file => file.startsWith('fixer-'))
  assert.equal(backups.length, 1)
  assert.match(readFileSync(join(backupDir, backups[0]), 'utf8'), /You are Fixer/)
})

test('a legacy zcode fixer.md the user already retuned is left alone without --force', t => {
  const { run, homeFile } = projectFixture(t)
  assert.equal(run(['--zcode']).status, 0)
  const agentsDir = homeFile('.zcode', 'agents')
  const legacy = readFileSync(homeFile('.zcode', 'agents', 'developer.md'), 'utf8')
    .replace('name: developer', 'name: "fixer"')
    .replace('model: inherit', 'model: "account:plan/GLM-5.4"\nthoughtLevel: max')
    .replace('You are Developer', 'You are Fixer')
  rmSync(homeFile('.zcode', 'agents', 'developer.md'))
  writeFileSync(join(agentsDir, 'fixer.md'), legacy)

  const rerun = run(['--zcode'])
  assert.equal(rerun.status, 0, rerun.stderr + rerun.stdout)
  // Without --force nothing migrates: fixer.md untouched (it is not a roster
  // file, so no log line names it), developer.md created fresh — no self-heal.
  assert.equal(readFileSync(join(agentsDir, 'fixer.md'), 'utf8'), legacy)
  assert.match(readFileSync(homeFile('.zcode', 'agents', 'developer.md'), 'utf8'), /^name: developer$/m)
})

test('a --force zcode redeploy retires a legacy explore.md and carries its pins into explorer.md', t => {
  const { run, homeFile } = projectFixture(t)
  assert.equal(run(['--zcode']).status, 0)
  const agentsDir = homeFile('.zcode', 'agents')
  // A pre-rename install: explorer.md absent, explore.md carrying the user's
  // pins (the roster once shipped this role under the old filename; the body
  // was never renamed, so the legacy file is built from the current render).
  const legacy = readFileSync(homeFile('.zcode', 'agents', 'explorer.md'), 'utf8')
    .replace('model: inherit', 'model: "account:plan/GLM-5.4"\nthoughtLevel: max')
  rmSync(homeFile('.zcode', 'agents', 'explorer.md'))
  writeFileSync(join(agentsDir, 'explore.md'), legacy)

  const forced = run(['--zcode', '--force'])
  assert.equal(forced.status, 0, forced.stderr + forced.stdout)
  assert.match(forced.stdout, /migrate\s+agents\/explore\.md -> agents\/explorer\.md/)

  // The pins moved with the rename; the body is the fresh explorer render.
  const explorer = readFileSync(homeFile('.zcode', 'agents', 'explorer.md'), 'utf8')
  assert.match(explorer, /^name: Explore$/m)
  assert.match(explorer, /^model: "account:plan\/GLM-5\.4"$/m)
  assert.match(explorer, /^thoughtLevel: max$/m)
  assert.match(explorer, /You are Explorer/)

  // The legacy file retired to the backup directory, not deleted.
  assert.equal(existsSync(join(agentsDir, 'explore.md')), false)
  const backupDir = homeFile('.zcode', 'my-workbench-agent-backups')
  const backups = readdirSync(backupDir).filter(file => file.startsWith('explore-'))
  assert.equal(backups.length, 1)
  assert.match(readFileSync(join(backupDir, backups[0]), 'utf8'), /You are Explorer/)
})

test('a plain zcode install also retires a legacy explore.md — the name collision skips nothing', t => {
  const { run, homeFile } = projectFixture(t)
  assert.equal(run(['--zcode']).status, 0)
  const agentsDir = homeFile('.zcode', 'agents')
  const legacy = readFileSync(homeFile('.zcode', 'agents', 'explorer.md'), 'utf8')
    .replace('model: inherit', 'model: "account:plan/GLM-5.4"')
  rmSync(homeFile('.zcode', 'agents', 'explorer.md'))
  writeFileSync(join(agentsDir, 'explore.md'), legacy)

  const rerun = run(['--zcode'])
  assert.equal(rerun.status, 0, rerun.stderr + rerun.stdout)
  assert.match(rerun.stdout, /migrate\s+agents\/explore\.md -> agents\/explorer\.md/)
  // Staged, then skipped by the render: the user's body and pins survive a
  // plain install byte-for-byte, and the duplicate agent name is gone.
  const explorer = readFileSync(homeFile('.zcode', 'agents', 'explorer.md'), 'utf8')
  assert.match(explorer, /^model: "account:plan\/GLM-5\.4"$/m)
  assert.doesNotMatch(explorer, /^model: inherit$/m)
  assert.equal(existsSync(join(agentsDir, 'explore.md')), false)
})

test('a rerun without --force leaves edited files untouched (skip)', t => {
  const { run, homeFile } = projectFixture(t)
  assert.equal(run([]).status, 0)
  const oracle = homeFile('.claude', 'agents', 'oracle.md')
  const edited = readFileSync(oracle, 'utf8').replace('model: inherit', 'model: custom/pinned-claude') + '\nHAND-EDIT\n'
  writeFileSync(oracle, edited)
  const rerun = run([])
  assert.equal(rerun.status, 0, rerun.stderr + rerun.stdout)
  assert.match(rerun.stdout, /skip\s+.*oracle\.md/)
  assert.equal(readFileSync(oracle, 'utf8'), edited, 'a skipped file is never rewritten — or preserved into')
})

test('--force twice in a row is idempotent', t => {
  const { run, homeFile } = projectFixture(t)
  assert.equal(run([]).status, 0)
  // Retuned values on disk, then two force overwrites: the second reconcile
  // sees the first's output, so the two trees must be byte-identical.
  const oracle = homeFile('.claude', 'agents', 'oracle.md')
  writeFileSync(oracle, readFileSync(oracle, 'utf8').replace('model: inherit', 'model: custom/pinned-claude\neffort: high'))
  writeFileSync(homeFile('.claude', 'settings.json'), '{\n  "agent": "user-pinned",\n  "model": "sonnet"\n}\n')
  writeFileSync(homeFile('.config', 'opencode', 'opencode.jsonc'), '{\n  // mine\n  "model": "custom/pinned-oc"\n}\n')
  const targets = [
    homeFile('.claude', 'agents', 'oracle.md'),
    homeFile('.claude', 'settings.json'),
    homeFile('.config', 'opencode', 'opencode.jsonc'),
  ]
  assert.equal(run(['--force']).status, 0)
  const once = targets.map(target => readFileSync(target, 'utf8'))
  assert.equal(run(['--force']).status, 0)
  for (const [index, target] of targets.entries()) {
    assert.equal(readFileSync(target, 'utf8'), once[index], `${target} is byte-identical after the second --force`)
  }
})

test('a malformed JSON stub file is left completely untouched by --force, then reconciled once valid', t => {
  const { run, homeFile } = projectFixture(t)
  assert.equal(run([]).status, 0)
  // User content that does not parse: never overwritten with the stub.
  const settings = homeFile('.claude', 'settings.json')
  const jsonc = homeFile('.config', 'opencode', 'opencode.jsonc')
  writeFileSync(settings, '{ "agent": broken')
  writeFileSync(jsonc, 'TAMPERED BY HAND\n')
  assert.equal(run(['--force']).status, 0)
  assert.equal(readFileSync(settings, 'utf8'), '{ "agent": broken')
  assert.equal(readFileSync(jsonc, 'utf8'), 'TAMPERED BY HAND\n')

  // The untouched file is not permanently exempt: once the user's content is
  // valid again, the next --force reconciles the owned key into it.
  writeFileSync(settings, '{\n  // fixed by hand\n  "hooks": { "PostToolUse": [] }\n}\n')
  assert.equal(run(['--force']).status, 0)
  assert.equal(
    readFileSync(settings, 'utf8'),
    '{\n  // fixed by hand\n  "hooks": { "PostToolUse": [] },\n  "agent": "orchestrator"\n}\n',
  )
})
