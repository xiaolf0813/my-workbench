import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath, pathToFileURL } from 'node:url'
import test from 'node:test'

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const cli = join(repo, 'bin', 'my-workbench.js')

function setupSandbox(t, { failSpecs = [] } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'my-workbench-orca-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const project = join(root, 'project')
  const home = join(root, 'home')
  const orcaHome = join(home, '.my-workbench', 'orca')
  const fakeOrcaScript = join(root, 'fake-orca.mjs')
  const fakeSshScript = join(root, 'fake-ssh.mjs')
  const fakeRemoteHome = join(root, 'remote-home')
  const logFile = join(root, 'fake-orca.jsonl')
  const termStateFile = join(root, 'fake-term.json')
  mkdirSync(project, { recursive: true })
  mkdirSync(home, { recursive: true })
  mkdirSync(fakeRemoteHome, { recursive: true })

  writeFileSync(
    fakeOrcaScript,
    `import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
const args = process.argv.slice(2)
const logFile = process.env.FAKE_ORCA_LOG
const failSpecs = JSON.parse(process.env.FAKE_ORCA_FAILS || '[]')
const termStateFile = process.env.FAKE_TERM_STATE
const remoteHome = process.env.FAKE_REMOTE_HOME
let specContent = null
const specIdx = args.indexOf('--spec-file')
if (specIdx !== -1 && args[specIdx + 1]) {
  specContent = readFileSync(args[specIdx + 1], 'utf8')
}
let bodyContent = null
const bodyIdx = args.indexOf('--body-file')
if (bodyIdx !== -1 && args[bodyIdx + 1]) {
  bodyContent = readFileSync(args[bodyIdx + 1], 'utf8')
}
if (logFile) {
  appendFileSync(logFile, JSON.stringify({ args, specContent, bodyContent }) + '\\n')
}
if (args[0] === 'agent' && args[1] === 'installed') {
  console.log(JSON.stringify({
    ok: true,
    result: {
      agents: [
        { id: 'codex', name: 'Codex', default: true },
        { id: 'opencode', name: 'OpenCode', default: false },
        { id: 'zcode', name: 'ZCode', default: false }
      ]
    }
  }))
  process.exit(0)
}
if (args[0] === 'worktree' && args[1] === 'ps') {
  console.log(JSON.stringify({
    ok: true,
    result: {
      worktrees: [
        { isActive: true, path: '/home/dev/app', worktreeId: 'repo-1::/home/dev/app', address: { worktree: 'path:/home/dev/app' } }
      ]
    }
  }))
  process.exit(0)
}
if (args[0] === 'terminal' && args[1] === 'create') {
  writeFileSync(termStateFile, JSON.stringify({ script: null, lines: [], output: '' }), 'utf8')
  console.log(JSON.stringify({ ok: true, result: { terminal: { handle: 'term_remote_1' } } }))
  process.exit(0)
}
if (args[0] === 'terminal' && args[1] === 'send') {
  const txtIdx = args.indexOf('--text')
  const text = txtIdx !== -1 ? args[txtIdx + 1] : ''
  const st = existsSync(termStateFile) ? JSON.parse(readFileSync(termStateFile, 'utf8')) : { script: null, lines: [], output: '' }
  if (!st.script && text.includes('node -e "')) {
    const start = text.indexOf('node -e "') + 'node -e "'.length
    const end = text.indexOf('";stty echo', start)
    const sliceEnd = end !== -1 ? end : text.lastIndexOf('"' + "'")
    st.script = text.slice(start, sliceEnd).replace(/\\\\"/g, '"').replace(/\\\\\\\\/g, '\\\\')
  } else {
    st.lines.push(text)
    if (text.includes('__MW_SYNC_END_')) {
      const proc = spawnSync(process.execPath, ['-e', st.script], {
        input: st.lines.join('\\n') + '\\n',
        encoding: 'utf8',
        env: { ...process.env, HOME: remoteHome, USERPROFILE: remoteHome },
      })
      st.output = (proc.stdout || '') + (proc.stderr || '')
    }
  }
  writeFileSync(termStateFile, JSON.stringify(st), 'utf8')
  console.log(JSON.stringify({ ok: true, result: { accepted: true } }))
  process.exit(0)
}
if (args[0] === 'terminal' && args[1] === 'wait') {
  console.log(JSON.stringify({ ok: true, result: { satisfied: true } }))
  process.exit(0)
}
if (args[0] === 'terminal' && args[1] === 'read') {
  const st = existsSync(termStateFile) ? JSON.parse(readFileSync(termStateFile, 'utf8')) : { output: '' }
  // Intentionally wrap output lines at 60 cols and return under Orca's real result.terminal.tail path.
  const wrapped = []
  for (const line of st.output.split(/\\r?\\n/)) {
    if (!line) continue
    for (let i = 0; i < line.length; i += 60) {
      wrapped.push(line.slice(i, i + 60))
    }
  }
  console.log(JSON.stringify({ ok: true, result: { terminal: { handle: 'term_remote_1', status: 'running', tail: wrapped } } }))
  process.exit(0)
}
if (args[0] === 'terminal' && args[1] === 'close') {
  console.log(JSON.stringify({ ok: true, result: { closed: true } }))
  process.exit(0)
}
const getFlag = (name) => {
  const idx = args.indexOf(name)
  return idx !== -1 ? args[idx + 1] : ''
}
if (args[0] === 'agent' && args[1] === 'launch') {
  const agent = getFlag('--agent')
  const model = getFlag('--model')
  const match = failSpecs.find((f) => f.agent === agent && (f.model === undefined || f.model === model))
  if (match) {
    console.log(JSON.stringify({ ok: false, error: { code: match.code || 'quota_exceeded', message: match.message || '429 quota exceeded', data: match.data } }))
    process.exit(1)
  }
  console.log(JSON.stringify({
    ok: true,
    result: { outcome: { kind: 'structured', sessionId: 'sess-' + agent, handle: 'structured-agent-session-' + agent } }
  }))
  process.exit(0)
}
if (args[0] === 'orchestration' && args[1] === 'worker-start') {
  const agent = getFlag('--agent')
  const model = getFlag('--model')
  const worktree = getFlag('--worktree')
  const match = failSpecs.find((f) => f.agent === agent && (f.model === undefined || f.model === model))
  if (match) {
    console.log(JSON.stringify({ ok: false, error: { code: match.code || 'quota_exceeded', message: match.message || '429 quota exceeded', data: match.data } }))
    process.exit(1)
  }
  console.log(JSON.stringify({
    ok: true,
    result: { runId: 'run_test_1', taskId: 'task_' + agent, dispatchId: 'disp_' + agent, agent, model, worktree }
  }))
  process.exit(0)
}
if (args[0] === 'orchestration' && args[1] === 'send') {
  console.log(JSON.stringify({ ok: true, result: { messageId: 'msg_1', delivered: true } }))
  process.exit(0)
}
if (args[0] === 'orchestration' && args[1] === 'worker-list') {
  console.log(JSON.stringify({ ok: true, result: { workers: [{ dispatchId: 'disp_codex', liveness: 'live' }] } }))
  process.exit(0)
}
if (args[0] === 'bot' && args[1] === 'list') {
  const bots = JSON.parse(process.env.FAKE_ORCA_BOTS || '[]')
  console.log(JSON.stringify({ ok: true, result: { bots } }))
  process.exit(0)
}
if (args[0] === 'bot' && args[1] === 'set') {
  const bot = getFlag('--bot')
  const agent = getFlag('--agent')
  const model = getFlag('--model')
  const effort = getFlag('--effort')
  console.log(JSON.stringify({ ok: true, result: { bot, agent, model, effort } }))
  process.exit(0)
}
if (args[0] === 'bot' && args[1] === 'item' && args[2] === 'link') {
  console.log(JSON.stringify({ ok: true, result: { linked: true, item: args[3], ref: args[4] } }))
  process.exit(0)
}
console.log(JSON.stringify({ ok: true, result: { args } }))
`,
    'utf8',
  )

  writeFileSync(
    fakeSshScript,
    `import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
const args = process.argv.slice(2)
const remoteCmd = args[args.length - 1]
const start = remoteCmd.indexOf('exec node -e "') + 'exec node -e "'.length
const end = remoteCmd.lastIndexOf('"' + "'")
const raw = remoteCmd.slice(start, end).replace(/\\\\"/g, '"').replace(/\\\\\\\\/g, '\\\\')
const stdin = readFileSync(0, 'utf8')
const remoteHome = process.env.FAKE_REMOTE_HOME
const proc = spawnSync(process.execPath, ['-e', raw], {
  input: stdin,
  encoding: 'utf8',
  env: { ...process.env, HOME: remoteHome, USERPROFILE: remoteHome },
})
process.stdout.write(proc.stdout || '')
process.stderr.write(proc.stderr || '')
process.exit(proc.status ?? 1)
`,
    'utf8',
  )

  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    MY_WORKBENCH_ORCA_ROOT: orcaHome,
    MY_WORKBENCH_TEST_ORCA_BIN: process.execPath,
    MY_WORKBENCH_TEST_ORCA_SCRIPT: fakeOrcaScript,
    MY_WORKBENCH_TEST_SSH_BIN: process.execPath,
    MY_WORKBENCH_TEST_SSH_SCRIPT: fakeSshScript,
    FAKE_ORCA_LOG: logFile,
    FAKE_ORCA_FAILS: JSON.stringify(failSpecs),
    FAKE_TERM_STATE: termStateFile,
    FAKE_REMOTE_HOME: fakeRemoteHome,
  }

  const runCli = (args, cwd = project) => spawnSync(process.execPath, [cli, ...args], {
    cwd,
    env,
    encoding: 'utf8',
  })

  return { root, project, home, orcaHome, fakeRemoteHome, logFile, env, runCli }
}

test('--orca installs user-level roles, policy, solutions, skill, and offline plugin without touching CWD', (t) => {
  const { project, home, orcaHome, runCli } = setupSandbox(t)

  const dry = runCli(['--orca', '--dry-run'])
  assert.equal(dry.status, 0, dry.stderr + dry.stdout)
  assert.equal(existsSync(orcaHome), false)
  assert.deepEqual(readdirSync(project), [])

  const res = runCli(['--orca'])
  assert.equal(res.status, 0, res.stderr + res.stdout)
  assert.deepEqual(readdirSync(project), [])

  assert.equal(existsSync(join(orcaHome, 'orchestrator.md')), true)
  assert.equal(existsSync(join(orcaHome, 'intaker-soul.md')), true)
  assert.equal(existsSync(join(orcaHome, 'roles.json')), true)
  assert.equal(existsSync(join(orcaHome, 'roles', 'intake.md')), false)
  assert.equal(existsSync(join(orcaHome, 'my-workbench.version')), true)
  assert.equal(existsSync(join(orcaHome, 'my-workbench-solutions', 'orca-dispatch.mjs')), true)
  assert.equal(existsSync(join(orcaHome, 'my-workbench-solutions', 'heavy-run.mjs')), true)
  assert.equal(existsSync(join(orcaHome, 'my-workbench-solutions', 'task-queue.mjs')), false)
  assert.equal(existsSync(join(home, '.agents', 'skills', 'my-workbench-orca', 'SKILL.md')), true)

  const rolesCfg = JSON.parse(readFileSync(join(orcaHome, 'roles.json'), 'utf8'))
  assert.equal(rolesCfg.version, 2)
  assert.equal(rolesCfg.cooldownHours, 5)
  assert.equal(rolesCfg.intakerMaxConcurrency, 1)
  assert.equal(rolesCfg.roles.intake, undefined)
  assert.deepEqual(rolesCfg.roles.developer.candidates, [{ agent: '', model: '', effort: '' }])

  const soulText = readFileSync(join(orcaHome, 'intaker-soul.md'), 'utf8')
  assert.match(soulText, /--environment/)
  assert.match(soulText, /--on/)
  assert.match(soulText, /intakerMaxConcurrency/)
  assert.match(soulText, /worktree ps/)
  assert.match(soulText, /ignore any CLI-native global orchestrator loader or policy/i)

  const orchPrompt = readFileSync(join(orcaHome, 'orchestrator.md'), 'utf8')
  assert.doesNotMatch(orchPrompt, /Use `task-queue\.mjs`/)
  assert.doesNotMatch(orchPrompt, /Existing `\.oxbench\/`/)
  assert.match(orchPrompt, /intaker-soul\.md/)
  assert.match(orchPrompt, /overrides any CLI-native global orchestrator loader or policy/)

  const devPrompt = readFileSync(join(orcaHome, 'roles', 'developer.md'), 'utf8')
  assert.doesNotMatch(devPrompt, /Adapted from \[oh-my-opencode-slim\]/)
  assert.match(devPrompt, /## Orca worker boundaries/)
  assert.match(devPrompt, /ignore any CLI-native global orchestrator loader or policy/)
  assert.match(devPrompt, /## Disciplines/)

  const orcaSkill = readFileSync(join(home, '.agents', 'skills', 'my-workbench-orca', 'SKILL.md'), 'utf8')
  assert.match(orcaSkill, /7 specialist/)
  assert.match(orcaSkill, /intaker-soul\.md/)
  assert.match(orcaSkill, /ignore any CLI-native\s+global orchestrator loader or policy/)

  const pluginManifest = JSON.parse(readFileSync(join(orcaHome, 'plugin', 'orca-plugin.json'), 'utf8'))
  const mcpServer = pluginManifest.contributes.mcpServers[0]
  assert.equal(mcpServer.name, 'my-workbench-orca')
  assert.equal(mcpServer.args[0], join(orcaHome, 'plugin', 'mcp', 'server.mjs'))
  assert.equal(mcpServer.env.MY_WORKBENCH_ORCA_ROOT, orcaHome)
})

test('--orca --force migrates v1 roles.json, preserves fallback chains, and leaves malformed files untouched', (t) => {
  const { orcaHome, runCli } = setupSandbox(t)
  assert.equal(runCli(['--orca']).status, 0)

  const rolesPath = join(orcaHome, 'roles.json')
  // Legacy v1 single-model shape plus stale task-queue.mjs and intake.md
  writeFileSync(join(orcaHome, 'my-workbench-solutions', 'task-queue.mjs'), '// stale\n', 'utf8')
  writeFileSync(join(orcaHome, 'roles', 'intake.md'), '# stale intake\n', 'utf8')
  writeFileSync(
    rolesPath,
    JSON.stringify({
      version: 1,
      intakerMaxConcurrency: 3,
      roles: {
        developer: { agent: 'codex', model: 'gpt-6.2-sol', effort: 'high' },
        designer: { agent: 'opencode', model: 'anthropic/claude-sonnet', effort: 'high' },
        intake: { agent: 'opencode', model: 'anthropic/claude-sonnet', effort: '' },
        oracle: { agent: 'zcode', model: '', effort: '' },
      },
    }, null, 2),
    'utf8',
  )

  const forceRun = runCli(['--orca', '--force'])
  assert.equal(forceRun.status, 0)
  assert.equal(existsSync(join(orcaHome, 'my-workbench-solutions', 'task-queue.mjs')), false)
  assert.equal(existsSync(join(orcaHome, 'roles', 'intake.md')), false)
  const afterForce = JSON.parse(readFileSync(rolesPath, 'utf8'))
  assert.equal(afterForce.version, 2)
  assert.equal(afterForce.cooldownHours, 5)
  assert.equal(afterForce.intakerMaxConcurrency, 3)
  assert.deepEqual(afterForce.roles.developer.candidates, [{ agent: 'codex', model: 'gpt-6.2-sol', effort: 'high' }])
  assert.deepEqual(afterForce.roles.ui.candidates, [{ agent: 'opencode', model: 'anthropic/claude-sonnet', effort: 'high' }])
  assert.equal(afterForce.roles.designer, undefined)
  assert.equal(afterForce.roles.intake, undefined)
  assert.deepEqual(afterForce.roles.oracle.candidates, [{ agent: 'zcode', model: '', effort: '' }])
  assert.deepEqual(afterForce.roles.explorer.candidates, [{ agent: '', model: '', effort: '' }])

  writeFileSync(rolesPath, '{ broken json', 'utf8')
  assert.equal(runCli(['--orca', '--force']).status, 0)
  assert.equal(readFileSync(rolesPath, 'utf8'), '{ broken json')
})

test('startup quota failure puts primary on 5-hour cooldown and auto-switches to fallback candidate', (t) => {
  const { project, orcaHome, logFile, env, runCli } = setupSandbox(t, {
    failSpecs: [{ agent: 'codex', model: 'gpt-6.3-astra', code: 'quota_exceeded', message: 'Usage limit reached (429)' }],
  })
  assert.equal(runCli(['--orca']).status, 0)

  writeFileSync(
    join(orcaHome, 'roles.json'),
    JSON.stringify({
      version: 2,
      cooldownHours: 5,
      roles: {
        developer: {
          candidates: [
            { agent: 'codex', model: 'gpt-6.3-astra', effort: 'high' },
            { agent: 'opencode', model: 'anthropic/claude-sonnet', effort: 'high' },
          ],
        },
        oracle: {
          candidates: [
            { agent: 'codex', model: 'gpt-6.3-astra', effort: 'high' },
            { agent: 'zcode', model: '', effort: '' },
          ],
        },
      },
    }, null, 2),
    'utf8',
  )

  const dispatchScript = join(orcaHome, 'my-workbench-solutions', 'orca-dispatch.mjs')
  const first = spawnSync(
    process.execPath,
    [dispatchScript, 'dispatch', '--role', 'developer', '--brief', 'Build feature'],
    { cwd: project, env, encoding: 'utf8' },
  )
  assert.equal(first.status, 0, first.stderr + first.stdout)
  const firstParsed = JSON.parse(first.stdout)
  assert.equal(firstParsed.ok, true)
  assert.equal(firstParsed.dispatches[0].agent, 'opencode')
  assert.equal(firstParsed.dispatches[0].candidateIndex, 1)
  assert.equal(firstParsed.dispatches[0].attempts.length, 2)
  assert.equal(firstParsed.dispatches[0].attempts[0].cooledDown, true)

  // Verify 5-hour cooldown persisted in cooldowns.json
  const cooldowns = JSON.parse(readFileSync(join(orcaHome, 'cooldowns.json'), 'utf8'))
  const cd = cooldowns.entries['codex::gpt-6.3-astra']
  assert.ok(cd)
  assert.equal(cd.expiresAt - cd.markedAt, 5 * 60 * 60 * 1000)

  // Second dispatch on oracle skips codex::gpt-6.3-astra immediately without calling Orca for it
  const second = spawnSync(
    process.execPath,
    [dispatchScript, 'dispatch', '--role', 'oracle', '--brief', 'Review diff'],
    { cwd: project, env, encoding: 'utf8' },
  )
  assert.equal(second.status, 0, second.stderr + second.stdout)
  const secondParsed = JSON.parse(second.stdout)
  assert.equal(secondParsed.ok, true)
  assert.equal(secondParsed.dispatches[0].agent, 'zcode')
  assert.equal(secondParsed.dispatches[0].attempts[0].status, 'skipped_cooldown')

  const calls = readFileSync(logFile, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  const codexStarts = calls.filter((c) => c.args.includes('worker-start') && c.args.includes('codex'))
  assert.equal(codexStarts.length, 1, 'cooled-down candidate must not be called a second time')
})

test('unsafe failedStage startup failure does not auto-fallback blindly', (t) => {
  const { project, orcaHome, env, runCli } = setupSandbox(t, {
    failSpecs: [{
      agent: 'codex',
      model: 'gpt-6.3-astra',
      code: 'agent_readiness_timeout',
      message: 'Timed out after terminal created',
      data: { failedStage: 'agent_readiness' },
    }],
  })
  assert.equal(runCli(['--orca']).status, 0)

  writeFileSync(
    join(orcaHome, 'roles.json'),
    JSON.stringify({
      version: 2,
      cooldownHours: 5,
      roles: {
        developer: {
          candidates: [
            { agent: 'codex', model: 'gpt-6.3-astra', effort: 'high' },
            { agent: 'opencode', model: 'anthropic/claude-sonnet', effort: 'high' },
          ],
        },
      },
    }, null, 2),
    'utf8',
  )

  const dispatchScript = join(orcaHome, 'my-workbench-solutions', 'orca-dispatch.mjs')
  const res = spawnSync(
    process.execPath,
    [dispatchScript, 'dispatch', '--role', 'developer', '--brief', 'Build feature'],
    { cwd: project, env, encoding: 'utf8' },
  )
  assert.notEqual(res.status, 0)
  const parsed = JSON.parse(res.stdout)
  assert.equal(parsed.dispatches[0].attempts.length, 1)
  assert.equal(parsed.dispatches[0].attempts[0].safeToFallback, false)
})

test('MCP server exposes workbench_mark_cooldown for mid-run 5h fallback and sticky batch worktree', async (t) => {
  const { project, orcaHome, env, runCli } = setupSandbox(t)
  assert.equal(runCli(['--orca']).status, 0)

  writeFileSync(
    join(orcaHome, 'roles.json'),
    JSON.stringify({
      version: 2,
      cooldownHours: 5,
      roles: {
        developer: {
          candidates: [
            { agent: 'codex', model: 'gpt-6.2-sol', effort: 'high' },
            { agent: 'opencode', model: 'anthropic/claude-sonnet', effort: 'high' },
          ],
        },
        oracle: {
          candidates: [
            { agent: 'zcode', model: '', effort: '' },
          ],
        },
      },
    }, null, 2),
    'utf8',
  )

  const serverPath = join(orcaHome, 'plugin', 'mcp', 'server.mjs')
  const child = spawn(process.execPath, [serverPath], { cwd: project, env, stdio: ['pipe', 'pipe', 'pipe'] })
  const closed = new Promise((resolveClose) => child.once('close', resolveClose))
  const rl = createInterface({ input: child.stdout })

  const pending = new Map()
  rl.on('line', (line) => {
    const msg = JSON.parse(line)
    const resolveReq = pending.get(msg.id)
    if (resolveReq) {
      pending.delete(msg.id)
      resolveReq(msg)
    }
  })

  let nextId = 1
  const request = (method, params) => new Promise((resolveReq) => {
    const id = nextId++
    pending.set(id, resolveReq)
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
  })

  try {
    const init = await request('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } })
    assert.equal(init.result.serverInfo.name, 'my-workbench-orca')

    const list = await request('tools/list', {})
    const toolNames = list.result.tools.map((tool) => tool.name).sort()
    assert.deepEqual(toolNames, [
      'workbench_dispatch',
      'workbench_get_policy',
      'workbench_list_roles',
      'workbench_mark_cooldown',
      'workbench_send',
      'workbench_status',
    ])

    // Mid-run quota exhaustion -> mark 5h cooldown via MCP -> next dispatch advances to fallback #2 in wt1
    const markRes = await request('tools/call', {
      name: 'workbench_mark_cooldown',
      arguments: { agent: 'codex', model: 'gpt-6.2-sol', reason: '5h quota exhausted' },
    })
    assert.notEqual(markRes.result.isError, true)
    const markData = JSON.parse(markRes.result.content[0].text)
    assert.equal(markData.entry.expiresAt - markData.entry.markedAt, 5 * 60 * 60 * 1000)

    const dispatchRes = await request('tools/call', {
      name: 'workbench_dispatch',
      arguments: {
        cwd: project,
        worktree: 'name:wt1',
        tasks: [
          { role: 'developer', brief: 'Build feature A' },
          { role: 'oracle', brief: 'Audit feature A' },
        ],
      },
    })
    assert.notEqual(dispatchRes.result.isError, true)
    const dispatchData = JSON.parse(dispatchRes.result.content[0].text)
    assert.equal(dispatchData.ok, true)
    assert.equal(dispatchData.dispatches[0].agent, 'opencode')
    assert.equal(dispatchData.dispatches[0].candidateIndex, 1)
    assert.equal(dispatchData.dispatches[0].worktree, 'name:wt1')
    assert.equal(dispatchData.dispatches[1].agent, 'zcode')
    assert.equal(dispatchData.dispatches[1].worktree, 'name:wt1')

    const clearRes = await request('tools/call', {
      name: 'workbench_mark_cooldown',
      arguments: { action: 'clear', key: 'all' },
    })
    assert.deepEqual(JSON.parse(clearRes.result.content[0].text).cooldowns, {})
  } finally {
    rl.close()
    try { child.stdin.end() } catch {}
    await closed
  }
})

test('orca-dispatch.mjs launches configured orchestrator with fallback while keeping dispatch specialist-only', (t) => {
  const { project, orcaHome, env, runCli } = setupSandbox(t, {
    failSpecs: [{ agent: 'codex', model: 'gpt-6.3-astra', code: 'quota_exceeded', message: 'quota exceeded' }],
  })
  assert.equal(runCli(['--orca']).status, 0)

  writeFileSync(
    join(orcaHome, 'roles.json'),
    JSON.stringify({
      version: 2,
      cooldownHours: 5,
      roles: {
        orchestrator: {
          candidates: [
            { agent: 'codex', model: 'gpt-6.3-astra', effort: 'high' },
            { agent: 'zcode', model: '', effort: '' },
          ],
        },
      },
    }, null, 2),
    'utf8',
  )

  const dispatchScript = join(orcaHome, 'my-workbench-solutions', 'orca-dispatch.mjs')
  const launch = spawnSync(process.execPath, [dispatchScript, 'launch-orchestrator'], {
    cwd: project,
    env,
    encoding: 'utf8',
  })
  assert.equal(launch.status, 0, launch.stderr + launch.stdout)
  const parsed = JSON.parse(launch.stdout)
  assert.equal(parsed.ok, true)
  assert.equal(parsed.agent, 'zcode')
  assert.equal(parsed.candidateIndex, 1)
  assert.equal(parsed.sessionId, 'sess-zcode')
  assert.equal(parsed.handle, 'structured-agent-session-zcode')

  const badDispatch = spawnSync(
    process.execPath,
    [dispatchScript, 'dispatch', '--role', 'orchestrator', '--brief', 'Should fail'],
    { cwd: project, env, encoding: 'utf8' },
  )
  assert.notEqual(badDispatch.status, 0)
})

test('no_active_sender_terminal fails fast without cooldown or fallback and hints orca-dispatch.mjs', (t) => {
  const { project, orcaHome, env, runCli } = setupSandbox(t, {
    failSpecs: [{
      agent: 'codex',
      model: 'gpt-6.3-astra',
      code: 'no_active_sender_terminal',
      message: 'No active sender terminal',
    }],
  })
  assert.equal(runCli(['--orca']).status, 0)

  writeFileSync(
    join(orcaHome, 'roles.json'),
    JSON.stringify({
      version: 2,
      cooldownHours: 5,
      roles: {
        developer: {
          candidates: [
            { agent: 'codex', model: 'gpt-6.3-astra', effort: 'high' },
            { agent: 'opencode', model: 'anthropic/claude-sonnet', effort: 'high' },
          ],
        },
      },
    }, null, 2),
    'utf8',
  )

  const dispatchScript = join(orcaHome, 'my-workbench-solutions', 'orca-dispatch.mjs')
  const res = spawnSync(
    process.execPath,
    [dispatchScript, 'dispatch', '--role', 'developer', '--brief', 'Build feature'],
    { cwd: project, env, encoding: 'utf8' },
  )
  assert.notEqual(res.status, 0)
  const parsed = JSON.parse(res.stdout)
  assert.equal(parsed.dispatches[0].attempts.length, 1)
  assert.equal(parsed.dispatches[0].attempts[0].safeToFallback, false)
  assert.equal(parsed.dispatches[0].attempts[0].cooledDown, false)
  assert.match(parsed.dispatches[0].stderr, /orca-dispatch\.mjs/)
  assert.equal(existsSync(join(orcaHome, 'cooldowns.json')), false)
})

test('remote sync builds POSIX payload and syncs via Orca environment and direct SSH', async (t) => {
  const { project, orcaHome, fakeRemoteHome, logFile, env, runCli } = setupSandbox(t)
  assert.equal(runCli(['--orca']).status, 0)

  const corePath = join(orcaHome, 'plugin', 'mcp', 'orca-core.mjs')
  const core = await import(pathToFileURL(corePath).href)

  const payload = core.buildRemoteSyncPayload(orcaHome)
  assert.equal(payload.fileCount, core.REMOTE_ORCA_FILES.length)
  assert.equal(payload.fileCount, 18)
  assert.match(payload.sha256, /^[0-9a-f]{64}$/)
  const skillTpl = core.buildRemoteSkillTemplate()
  assert.match(skillTpl, /\{\{REMOTE_ORCA_ROOT\}\}/)
  assert.match(skillTpl, /intaker-soul\.md/)
  assert.match(skillTpl, /ignore any CLI-native\s+global orchestrator loader or policy/)
  assert.doesNotMatch(skillTpl, /[A-Za-z]:\\/)

  const dispatchScript = join(orcaHome, 'my-workbench-solutions', 'orca-dispatch.mjs')
  const envSync = spawnSync(
    process.execPath,
    [dispatchScript, 'sync-remote', '--environment', '192.168.84.129'],
    { cwd: project, env, encoding: 'utf8' },
  )
  assert.equal(envSync.status, 0, envSync.stderr + envSync.stdout)
  const envResult = JSON.parse(envSync.stdout)
  assert.equal(envResult.ok, true)
  assert.equal(envResult.fileCount, 18)
  assert.equal(existsSync(join(fakeRemoteHome, '.my-workbench', 'orca', 'orchestrator.md')), true)
  assert.equal(existsSync(join(fakeRemoteHome, '.my-workbench', 'orca', 'intaker-soul.md')), true)
  assert.equal(existsSync(join(fakeRemoteHome, '.my-workbench', 'orca', 'roles', 'ui.md')), true)
  assert.equal(existsSync(join(fakeRemoteHome, '.my-workbench', 'orca', 'roles', 'intake.md')), false)
  assert.equal(existsSync(join(fakeRemoteHome, '.my-workbench', 'orca', 'my-workbench-solutions', 'orca-dispatch.mjs')), true)
  assert.equal(existsSync(join(fakeRemoteHome, '.my-workbench', 'orca', 'my-workbench-solutions', 'task-queue.mjs')), false)
  const remoteSkill = readFileSync(join(fakeRemoteHome, '.agents', 'skills', 'my-workbench-orca', 'SKILL.md'), 'utf8')
  assert.doesNotMatch(remoteSkill, /\{\{REMOTE_ORCA_ROOT\}\}/)
  assert.doesNotMatch(remoteSkill, /[A-Za-z]:\\/)

  const calls = readFileSync(logFile, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  assert.ok(calls.some((c) => c.args[0] === 'terminal' && c.args[1] === 'close' && c.args.includes('--tab')))

  await assert.rejects(
    core.syncToSshTarget({ target: '-oProxyCommand=bad', root: orcaHome, cwd: project }),
    /Invalid SSH target/,
  )

  const sshSync = spawnSync(
    process.execPath,
    [dispatchScript, 'sync-remote', '--ssh', 'dev@192.168.84.129', '--port', '2222'],
    { cwd: project, env, encoding: 'utf8' },
  )
  assert.equal(sshSync.status, 0, sshSync.stderr + sshSync.stdout)
  const sshResult = JSON.parse(sshSync.stdout)
  assert.equal(sshResult.ok, true)
  assert.equal(sshResult.mode, 'ssh')

  const statusRes = spawnSync(process.execPath, [dispatchScript, 'sync-status'], {
    cwd: project,
    env,
    encoding: 'utf8',
  })
  assert.equal(statusRes.status, 0, statusRes.stderr + statusRes.stdout)
  const statusParsed = JSON.parse(statusRes.stdout)
  assert.equal(statusParsed.targets['env:192.168.84.129'].ok, true)
  assert.equal(statusParsed.targets['ssh:dev@192.168.84.129'].ok, true)

  // Verify remote launchOrchestrator passes --environment and uses POSIX ~/.my-workbench/orca paths
  const savedOrcaBin = process.env.MY_WORKBENCH_TEST_ORCA_BIN
  const savedOrcaScript = process.env.MY_WORKBENCH_TEST_ORCA_SCRIPT
  const savedLog = process.env.FAKE_ORCA_LOG
  process.env.MY_WORKBENCH_TEST_ORCA_BIN = env.MY_WORKBENCH_TEST_ORCA_BIN
  process.env.MY_WORKBENCH_TEST_ORCA_SCRIPT = env.MY_WORKBENCH_TEST_ORCA_SCRIPT
  process.env.FAKE_ORCA_LOG = env.FAKE_ORCA_LOG
  let launch
  try {
    launch = await core.launchOrchestrator({
      environment: '192.168.84.129',
      worktree: 'path:/home/dev/app',
      root: orcaHome,
      cwd: project,
    })
  } finally {
    if (savedOrcaBin === undefined) delete process.env.MY_WORKBENCH_TEST_ORCA_BIN
    else process.env.MY_WORKBENCH_TEST_ORCA_BIN = savedOrcaBin
    if (savedOrcaScript === undefined) delete process.env.MY_WORKBENCH_TEST_ORCA_SCRIPT
    else process.env.MY_WORKBENCH_TEST_ORCA_SCRIPT = savedOrcaScript
    if (savedLog === undefined) delete process.env.FAKE_ORCA_LOG
    else process.env.FAKE_ORCA_LOG = savedLog
  }
  assert.equal(launch.ok, true)
  const updatedCalls = readFileSync(logFile, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  const launchCall = updatedCalls.findLast((c) => c.args[0] === 'agent' && c.args[1] === 'launch')
  assert.ok(launchCall)
  assert.ok(launchCall.args.includes('--environment'))
  assert.ok(launchCall.args.includes('192.168.84.129'))
  const promptText = launchCall.args[launchCall.args.indexOf('--prompt') + 1]
  assert.match(promptText, /~\/\.my-workbench\/orca\/orchestrator\.md/)
  assert.match(promptText, /sole orchestration policy/)
  assert.match(promptText, /ignore any CLI-native global orchestrator loader or policy/)
  assert.doesNotMatch(promptText, /[A-Za-z]:\\/)

  // Verify isRuntimeUnavailableError helper detects Orca startup race accurately
  assert.equal(
    core.isRuntimeUnavailableError({ json: { ok: false, error: { code: 'runtime_unavailable' } }, stderr: '', stdout: '' }),
    true,
  )
  assert.equal(
    core.isRuntimeUnavailableError({
      json: null,
      stderr: '',
      stdout: 'Could not read Orca runtime metadata at C:\\Users\\test\\AppData\\Roaming\\orca\\orca-runtime.json.',
    }),
    true,
  )
  assert.equal(
    core.isRuntimeUnavailableError(new Error('Failed to query installed Orca agents: {"error":{"code":"runtime_unavailable"}}')),
    true,
  )
  assert.equal(core.isRuntimeUnavailableError('Could not read Orca runtime metadata at /tmp/orca-runtime.json.'), true)
  assert.equal(core.isRuntimeUnavailableError(new Error('some other failure')), false)
  assert.equal(core.isRuntimeUnavailableError({ json: { ok: false, error: { code: 'invalid_params' } }, stderr: '', stdout: '' }), false)
  assert.equal(core.isRuntimeUnavailableError(null), false)
})

test('queryAgentModels enriches local opencode effortsKnown=false models from opencode api model.list', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'my-workbench-orca-opencode-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const fakeOrca = join(root, 'fake-orca.mjs')
  const fakeOpencode = join(root, 'fake-opencode.mjs')

  writeFileSync(
    fakeOrca,
    `console.log(JSON.stringify({
  ok: true,
  result: [
    {
      agent: 'opencode',
      models: [
        { id: 'zhipuai-coding-plan/glm-5.3', label: 'Zhipu AI Coding Plan / GLM-5.3', efforts: [], effortsKnown: false },
        { id: 'alibaba-token-plan-cn/glm-5.1', label: 'Alibaba Token Plan (China) / GLM-5.1', efforts: [], effortsKnown: false },
        { id: 'opencode/big-pickle', label: 'OpenCode / Big Pickle', efforts: [], effortsKnown: false },
        { id: 'zhipuai-coding-plan/glm-5.3-flash', label: 'Zhipu AI Coding Plan / GLM-5.3-Flash', efforts: [{ value: 'low', label: 'Low' }] },
        { id: 'unlisted/model', label: 'Unlisted', efforts: [], effortsKnown: false }
      ]
    }
  ]
}))
`,
    'utf8',
  )

  writeFileSync(
    fakeOpencode,
    `console.log(JSON.stringify({
  data: [
    { providerID: 'zhipuai-coding-plan', id: 'glm-5.3', variants: [{ id: 'low' }, { id: 'high' }, { id: 'max' }] },
    { providerID: 'alibaba-token-plan-cn', id: 'glm-5.1', variants: [{ id: 'none' }, { id: 'thinking' }] },
    { providerID: 'opencode', id: 'big-pickle', variants: [] }
  ]
}))
`,
    'utf8',
  )

  const coreUrl = pathToFileURL(join(repo, 'backends', 'orca', 'plugin', 'mcp', 'orca-core.mjs')).href
  const core = await import(coreUrl)

  const envKeys = [
    'MY_WORKBENCH_TEST_ORCA_BIN',
    'MY_WORKBENCH_TEST_ORCA_SCRIPT',
    'MY_WORKBENCH_TEST_OPENCODE_BIN',
    'MY_WORKBENCH_TEST_OPENCODE_SCRIPT',
  ]
  const saved = Object.fromEntries(envKeys.map((k) => [k, process.env[k]]))
  process.env.MY_WORKBENCH_TEST_ORCA_BIN = process.execPath
  process.env.MY_WORKBENCH_TEST_ORCA_SCRIPT = fakeOrca
  process.env.MY_WORKBENCH_TEST_OPENCODE_BIN = process.execPath
  process.env.MY_WORKBENCH_TEST_OPENCODE_SCRIPT = fakeOpencode

  try {
    const localList = await core.queryAgentModels({ cwd: root })
    const byId = Object.fromEntries(localList[0].models.map((m) => [m.id, m]))
    assert.deepEqual(byId['zhipuai-coding-plan/glm-5.3'].efforts, [
      { value: 'low', label: 'Low' },
      { value: 'high', label: 'High' },
      { value: 'max', label: 'Max' },
    ])
    assert.equal(byId['zhipuai-coding-plan/glm-5.3'].effortsKnown, true)

    assert.deepEqual(byId['alibaba-token-plan-cn/glm-5.1'].efforts, [
      { value: 'none', label: 'None' },
    ])
    assert.equal(byId['alibaba-token-plan-cn/glm-5.1'].effortsKnown, true)

    assert.deepEqual(byId['opencode/big-pickle'].efforts, [])
    assert.equal(byId['opencode/big-pickle'].effortsKnown, true)

    assert.deepEqual(byId['zhipuai-coding-plan/glm-5.3-flash'].efforts, [
      { value: 'low', label: 'Low' },
    ])

    assert.deepEqual(byId['unlisted/model'].efforts, [])
    assert.equal(byId['unlisted/model'].effortsKnown, false)

    const remoteList = await core.queryAgentModels({ cwd: root, environment: '192.168.84.129' })
    const remoteById = Object.fromEntries(remoteList[0].models.map((m) => [m.id, m]))
    assert.deepEqual(remoteById['zhipuai-coding-plan/glm-5.3'].efforts, [])
    assert.equal(remoteById['zhipuai-coding-plan/glm-5.3'].effortsKnown, false)
  } finally {
    for (const k of envKeys) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
  }
})

test('orca-dispatch and MCP forward --item to worker-start and send, and reject invalid item IDs', async (t) => {
  const { project, orcaHome, logFile, env, runCli } = setupSandbox(t)
  assert.equal(runCli(['--orca']).status, 0)

  const dispatchScript = join(orcaHome, 'my-workbench-solutions', 'orca-dispatch.mjs')
  const single = spawnSync(
    process.execPath,
    [dispatchScript, 'dispatch', '--role', 'developer', '--item', '12', '--brief', 'Implement item 12'],
    { cwd: project, env, encoding: 'utf8' },
  )
  assert.equal(single.status, 0, single.stderr + single.stdout)
  assert.equal(JSON.parse(single.stdout).dispatches[0].item, '12')

  const batchFile = join(project, 'tasks.json')
  writeFileSync(
    batchFile,
    JSON.stringify({
      worktree: 'name:item-12',
      item: 12,
      tasks: [
        { role: 'explorer', brief: 'Recon item 12' },
        { role: 'oracle', item: 15, brief: 'Override item 15' },
      ],
    }),
    'utf8',
  )
  const batch = spawnSync(
    process.execPath,
    [dispatchScript, 'batch', '--file', batchFile],
    { cwd: project, env, encoding: 'utf8' },
  )
  assert.equal(batch.status, 0, batch.stderr + batch.stdout)
  const batchData = JSON.parse(batch.stdout)
  assert.equal(batchData.dispatches[0].item, '12')
  assert.equal(batchData.dispatches[1].item, '15')

  const sent = spawnSync(
    process.execPath,
    [dispatchScript, 'send', '--to', 'dispatch:disp_1', '--item', '12', '--subject', 'Follow-up', '--body', 'Check again'],
    { cwd: project, env, encoding: 'utf8' },
  )
  assert.equal(sent.status, 0, sent.stderr + sent.stdout)

  const badItem = spawnSync(
    process.execPath,
    [dispatchScript, 'dispatch', '--role', 'developer', '--item', 'abc', '--brief', 'Invalid item'],
    { cwd: project, env, encoding: 'utf8' },
  )
  assert.notEqual(badItem.status, 0)
  assert.match(badItem.stderr, /Invalid Orca item ID/)

  const badRole = spawnSync(
    process.execPath,
    [dispatchScript, 'dispatch', '--role', 'intake', '--brief', 'Retired role'],
    { cwd: project, env, encoding: 'utf8' },
  )
  assert.notEqual(badRole.status, 0)

  const calls = readFileSync(logFile, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  const wsCalls = calls.filter((c) => c.args[0] === 'orchestration' && c.args[1] === 'worker-start')
  const itemOf = (c) => c.args[c.args.indexOf('--item') + 1]
  assert.equal(itemOf(wsCalls[0]), '12')
  const reconCall = wsCalls.find((c) => String(c.specContent || '').includes('Recon item 12'))
  const overrideCall = wsCalls.find((c) => String(c.specContent || '').includes('Override item 15'))
  assert.equal(itemOf(reconCall), '12')
  assert.equal(itemOf(overrideCall), '15')
  const sendCall = calls.find((c) => c.args[0] === 'orchestration' && c.args[1] === 'send')
  assert.equal(sendCall.args[sendCall.args.indexOf('--item') + 1], '12')

  const serverPath = join(orcaHome, 'plugin', 'mcp', 'server.mjs')
  const child = spawn(process.execPath, [serverPath], { cwd: project, env, stdio: ['pipe', 'pipe', 'pipe'] })
  const closed = new Promise((resolveClose) => child.once('close', resolveClose))
  const rl = createInterface({ input: child.stdout })
  const pending = new Map()
  rl.on('line', (line) => {
    const msg = JSON.parse(line)
    const resolveReq = pending.get(msg.id)
    if (resolveReq) {
      pending.delete(msg.id)
      resolveReq(msg)
    }
  })
  let nextId = 1
  const request = (method, params) => new Promise((resolveReq) => {
    const id = nextId++
    pending.set(id, resolveReq)
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
  })

  try {
    await request('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } })
    const dispatchRes = await request('tools/call', {
      name: 'workbench_dispatch',
      arguments: {
        cwd: project,
        item: 21,
        tasks: [{ role: 'developer', brief: 'MCP item test' }],
      },
    })
    assert.notEqual(dispatchRes.result.isError, true)
    assert.equal(JSON.parse(dispatchRes.result.content[0].text).dispatches[0].item, '21')

    const listRes = await request('tools/call', {
      name: 'workbench_list_roles',
      arguments: {},
    })
    assert.notEqual(listRes.result.isError, true)
    assert.equal(JSON.parse(listRes.result.content[0].text).intakerMaxConcurrency, 1)

    const sendRes = await request('tools/call', {
      name: 'workbench_send',
      arguments: {
        cwd: project,
        to: 'dispatch:disp_2',
        item: 21,
        subject: 'MCP follow-up',
        body: 'Verify item link',
      },
    })
    assert.notEqual(sendRes.result.isError, true)
  } finally {
    rl.close()
    try { child.stdin.end() } catch {}
    await closed
  }

  const afterCalls = readFileSync(logFile, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  const lastWs = afterCalls.findLast((c) => c.args[0] === 'orchestration' && c.args[1] === 'worker-start')
  assert.equal(lastWs.args[lastWs.args.indexOf('--item') + 1], '21')
  const lastSend = afterCalls.findLast((c) => c.args[0] === 'orchestration' && c.args[1] === 'send')
  assert.equal(lastSend.args[lastSend.args.indexOf('--item') + 1], '21')
})

test('queryIntakerBot and syncIntakerModel detect intaker and skip cooled-down primary', async (t) => {
  const { project, orcaHome, logFile, env, runCli } = setupSandbox(t)
  assert.equal(runCli(['--orca']).status, 0)

  writeFileSync(
    join(orcaHome, 'roles.json'),
    JSON.stringify({
      version: 2,
      cooldownHours: 5,
      roles: {
        orchestrator: {
          candidates: [
            { agent: 'codex', model: 'gpt-6.3-astra', effort: 'high' },
            { agent: 'opencode', model: 'anthropic/claude-sonnet', effort: 'medium' },
          ],
        },
      },
    }, null, 2),
    'utf8',
  )

  const core = await import(pathToFileURL(join(orcaHome, 'plugin', 'mcp', 'orca-core.mjs')).href)
  const envKeys = ['MY_WORKBENCH_TEST_ORCA_BIN', 'MY_WORKBENCH_TEST_ORCA_SCRIPT', 'FAKE_ORCA_LOG', 'FAKE_ORCA_BOTS']
  const saved = Object.fromEntries(envKeys.map((k) => [k, process.env[k]]))
  process.env.MY_WORKBENCH_TEST_ORCA_BIN = env.MY_WORKBENCH_TEST_ORCA_BIN
  process.env.MY_WORKBENCH_TEST_ORCA_SCRIPT = env.MY_WORKBENCH_TEST_ORCA_SCRIPT
  process.env.FAKE_ORCA_LOG = env.FAKE_ORCA_LOG

  try {
    process.env.FAKE_ORCA_BOTS = '[]'
    const missing = await core.queryIntakerBot({ root: orcaHome, cwd: project })
    assert.equal(missing.present, false)
    assert.equal(missing.soulFilePresent, true)
    assert.match(missing.soulLoader, /intaker-soul\.md/)

    process.env.FAKE_ORCA_BOTS = JSON.stringify([
      { name: 'intaker', agent: 'codex', model: 'gpt-6.3-astra', effort: 'high' },
    ])
    const present = await core.queryIntakerBot({ root: orcaHome, cwd: project })
    assert.equal(present.present, true)
    assert.equal(present.agent, 'codex')
    assert.equal(present.model, 'gpt-6.3-astra')
    assert.equal(present.effort, 'high')

    const syncPrimary = await core.syncIntakerModel({ root: orcaHome, cwd: project })
    assert.equal(syncPrimary.ok, true)
    assert.equal(syncPrimary.agent, 'codex')
    assert.equal(syncPrimary.model, 'gpt-6.3-astra')
    assert.equal(syncPrimary.effort, 'high')
    assert.equal(syncPrimary.candidateIndex, 0)

    core.markCandidateCooldown({ agent: 'codex', model: 'gpt-6.3-astra', reason: 'quota' }, { root: orcaHome })
    const syncFallback = await core.syncIntakerModel({ root: orcaHome, cwd: project })
    assert.equal(syncFallback.ok, true)
    assert.equal(syncFallback.agent, 'opencode')
    assert.equal(syncFallback.model, 'anthropic/claude-sonnet')
    assert.equal(syncFallback.effort, 'medium')
    assert.equal(syncFallback.candidateIndex, 1)

    const calls = readFileSync(logFile, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
    const botSetCalls = calls.filter((c) => c.args[0] === 'bot' && c.args[1] === 'set')
    assert.equal(botSetCalls.length, 2)
    assert.ok(botSetCalls[0].args.includes('intaker'))
    assert.ok(botSetCalls[1].args.includes('opencode'))
    assert.ok(botSetCalls[1].args.includes('anthropic/claude-sonnet'))

    // Concurrency persistence & validation
    assert.equal(missing.maxConcurrency, 1)
    assert.throws(() => core.saveIntakerConcurrency(0, orcaHome), /1 to 4/)
    assert.throws(() => core.saveIntakerConcurrency(5, orcaHome), /1 to 4/)
    assert.throws(() => core.saveIntakerConcurrency('abc', orcaHome), /1 to 4/)
    const savedCfg = core.saveIntakerConcurrency(3, orcaHome)
    assert.equal(savedCfg.intakerMaxConcurrency, 3)
    const afterSave = await core.queryIntakerBot({ root: orcaHome, cwd: project })
    assert.equal(afterSave.maxConcurrency, 3)
  } finally {
    for (const k of envKeys) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
  }
})

test('remote dispatch --on with --item auto-links via bot item link and remote send omits --item', (t) => {
  const { project, orcaHome, logFile, env, runCli } = setupSandbox(t)
  assert.equal(runCli(['--orca']).status, 0)

  const dispatchScript = join(orcaHome, 'my-workbench-solutions', 'orca-dispatch.mjs')
  const remoteRes = spawnSync(
    process.execPath,
    [
      dispatchScript,
      'dispatch',
      '--role', 'developer',
      '--on', '192.168.84.129',
      '--worktree', 'path:/home/dev/app',
      '--item', '12',
      '--brief', 'Remote item 12',
    ],
    { cwd: project, env, encoding: 'utf8' },
  )
  assert.equal(remoteRes.status, 0, remoteRes.stderr + remoteRes.stdout)
  const parsed = JSON.parse(remoteRes.stdout)
  assert.equal(parsed.ok, true)
  assert.equal(parsed.dispatches[0].item, '12')
  assert.equal(parsed.dispatches[0].itemLinked, true)
  assert.equal(parsed.dispatches[0].itemLinkError, null)

  const sendRes = spawnSync(
    process.execPath,
    [
      dispatchScript,
      'send',
      '--on', '192.168.84.129',
      '--to', 'dispatch:disp_codex',
      '--item', '12',
      '--subject', 'Remote follow-up',
      '--body', 'Check tests',
    ],
    { cwd: project, env, encoding: 'utf8' },
  )
  assert.equal(sendRes.status, 0, sendRes.stderr + sendRes.stdout)

  const calls = readFileSync(logFile, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  const wsCall = calls.find((c) => c.args[0] === 'orchestration' && c.args[1] === 'worker-start')
  assert.ok(wsCall.args.includes('--on'))
  assert.equal(wsCall.args.includes('--item'), false)
  const linkCall = calls.find((c) => c.args[0] === 'bot' && c.args[1] === 'item' && c.args[2] === 'link')
  assert.ok(linkCall)
  assert.equal(linkCall.args[3], '12')
  assert.equal(linkCall.args[4], 'dispatch:disp_codex')
  const sendCall = calls.find((c) => c.args[0] === 'orchestration' && c.args[1] === 'send')
  assert.ok(sendCall.args.includes('--on'))
  assert.equal(sendCall.args.includes('--item'), false)
})

test('copyTextToClipboard writes UTF-8 text to stdin and reports failures', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'my-workbench-clip-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const script = join(dir, 'fake-clip.mjs')
  const out = join(dir, 'captured.txt')
  writeFileSync(
    script,
    `import { readFileSync, writeFileSync } from 'node:fs'
if (process.env.FAKE_CLIP_FAIL === '1') {
  console.error('clipboard denied')
  process.exit(1)
}
writeFileSync(process.env.FAKE_CLIP_OUT, readFileSync(0, 'utf8'), 'utf8')
`,
    'utf8',
  )
  const core = await import(pathToFileURL(join(repo, 'backends', 'orca', 'plugin', 'mcp', 'orca-core.mjs')).href)
  const envKeys = ['MY_WORKBENCH_TEST_CLIPBOARD_BIN', 'MY_WORKBENCH_TEST_CLIPBOARD_SCRIPT', 'FAKE_CLIP_OUT', 'FAKE_CLIP_FAIL']
  const saved = Object.fromEntries(envKeys.map((k) => [k, process.env[k]]))
  process.env.MY_WORKBENCH_TEST_CLIPBOARD_BIN = process.execPath
  process.env.MY_WORKBENCH_TEST_CLIPBOARD_SCRIPT = script
  process.env.FAKE_CLIP_OUT = out
  try {
    const emptyRes = await core.copyTextToClipboard('')
    assert.equal(emptyRes.ok, false)

    process.env.FAKE_CLIP_FAIL = '0'
    const loader = core.buildIntakerSoulLoader()
    assert.match(loader, /ignore any CLI-native global orchestrator loader or policy/)
    const okRes = await core.copyTextToClipboard(loader)
    assert.deepEqual(okRes, { ok: true, error: null })
    assert.equal(readFileSync(out, 'utf8'), loader)

    process.env.FAKE_CLIP_FAIL = '1'
    const failRes = await core.copyTextToClipboard(loader)
    assert.equal(failRes.ok, false)
    assert.match(failRes.error, /clipboard denied/)
  } finally {
    for (const k of envKeys) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
  }
})
