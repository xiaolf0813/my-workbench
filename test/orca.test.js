import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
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
  const logFile = join(root, 'fake-orca.jsonl')
  mkdirSync(project, { recursive: true })
  mkdirSync(home, { recursive: true })

  writeFileSync(
    fakeOrcaScript,
    `import { appendFileSync, readFileSync } from 'node:fs'
const args = process.argv.slice(2)
const logFile = process.env.FAKE_ORCA_LOG
const failSpecs = JSON.parse(process.env.FAKE_ORCA_FAILS || '[]')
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
console.log(JSON.stringify({ ok: true, result: { args } }))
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
    FAKE_ORCA_LOG: logFile,
    FAKE_ORCA_FAILS: JSON.stringify(failSpecs),
  }

  const runCli = (args, cwd = project) => spawnSync(process.execPath, [cli, ...args], {
    cwd,
    env,
    encoding: 'utf8',
  })

  return { root, project, home, orcaHome, logFile, env, runCli }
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
  assert.equal(existsSync(join(orcaHome, 'roles.json')), true)
  assert.equal(existsSync(join(orcaHome, 'my-workbench.version')), true)
  assert.equal(existsSync(join(orcaHome, 'my-workbench-solutions', 'orca-dispatch.mjs')), true)
  assert.equal(existsSync(join(orcaHome, 'my-workbench-solutions', 'heavy-run.mjs')), true)
  assert.equal(existsSync(join(home, '.agents', 'skills', 'my-workbench-orca', 'SKILL.md')), true)

  const rolesCfg = JSON.parse(readFileSync(join(orcaHome, 'roles.json'), 'utf8'))
  assert.equal(rolesCfg.version, 2)
  assert.equal(rolesCfg.cooldownHours, 5)
  assert.deepEqual(rolesCfg.roles.developer.candidates, [{ agent: '', model: '', effort: '' }])

  const devPrompt = readFileSync(join(orcaHome, 'roles', 'developer.md'), 'utf8')
  assert.doesNotMatch(devPrompt, /Adapted from \[oh-my-opencode-slim\]/)
  assert.match(devPrompt, /## Orca worker boundaries/)
  assert.match(devPrompt, /## Disciplines/)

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
  // Legacy v1 single-model shape
  writeFileSync(
    rolesPath,
    JSON.stringify({
      version: 1,
      roles: {
        developer: { agent: 'codex', model: 'gpt-6.2-sol', effort: 'high' },
        designer: { agent: 'opencode', model: 'anthropic/claude-sonnet', effort: 'high' },
        oracle: { agent: 'zcode', model: '', effort: '' },
      },
    }, null, 2),
    'utf8',
  )

  const forceRun = runCli(['--orca', '--force'])
  assert.equal(forceRun.status, 0)
  const afterForce = JSON.parse(readFileSync(rolesPath, 'utf8'))
  assert.equal(afterForce.version, 2)
  assert.equal(afterForce.cooldownHours, 5)
  assert.deepEqual(afterForce.roles.developer.candidates, [{ agent: 'codex', model: 'gpt-6.2-sol', effort: 'high' }])
  assert.deepEqual(afterForce.roles.ui.candidates, [{ agent: 'opencode', model: 'anthropic/claude-sonnet', effort: 'high' }])
  assert.equal(afterForce.roles.designer, undefined)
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
