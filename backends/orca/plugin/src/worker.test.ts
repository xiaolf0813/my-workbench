import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'

test('worker manages ordered fallback chains, skips cooled-down primary on launch, and clears cooldowns', async () => {
  const future = Date.now() + 5 * 60 * 60 * 1000
  const host = mockHost({
    capabilities: ['storage:own', 'workspace:read'],
    storage: {
      __testFixture: {
        root: '~/.my-workbench/orca',
        cooldownHours: 5,
        policyPresent: true,
        installedAgents: [
          { id: 'codex', name: 'Codex', isDefault: true },
          { id: 'opencode', name: 'OpenCode', isDefault: false }
        ],
        modelsByAgent: {
          codex: [{ id: 'gpt-6.3-astra', label: 'GPT-6.3-Astra', efforts: [{ value: 'high', label: 'High' }] }],
          opencode: [{ id: 'anthropic/claude-sonnet', label: 'Claude Sonnet', efforts: [{ value: 'high', label: 'High' }] }]
        },
        cooldowns: {
          'codex::gpt-6.3-astra': {
            key: 'codex::gpt-6.3-astra',
            agent: 'codex',
            model: 'gpt-6.3-astra',
            reason: 'quota exceeded',
            markedAt: Date.now(),
            expiresAt: future
          }
        }
      }
    }
  })

  const worker = await mountWorker(main, { host })
  const initial = await worker.request('workbench.load')
  assert.equal(initial.cooldownHours, 5)
  assert.deepEqual(initial.roles.orchestrator.candidates, [{ agent: '', model: '', effort: '' }])

  const saved = await worker.request('workbench.saveRole', {
    role: 'orchestrator',
    config: {
      candidates: [
        { agent: 'codex', model: 'gpt-6.3-astra', effort: 'high' },
        { agent: 'opencode', model: 'anthropic/claude-sonnet', effort: 'high' }
      ]
    }
  })
  assert.equal(saved.roles.orchestrator.candidates.length, 2)

  // Primary codex::gpt-6.3-astra is cooling down -> launches fallback #2 (opencode)
  const launched = await worker.request('workbench.launchOrchestrator', {})
  assert.equal(launched.ok, true)
  assert.equal(launched.agent, 'opencode')
  assert.equal(launched.model, 'anthropic/claude-sonnet')
  assert.equal(launched.candidateIndex, 1)

  const cleared = await worker.request('workbench.clearCooldown', { key: 'codex::gpt-6.3-astra' })
  assert.deepEqual(cleared.cooldowns, {})
  assert.equal(worker.posts.some((p) => p.event === 'workbench.cooldownsChanged'), true)

  const uiPrompt = await worker.request('workbench.readPrompt', { role: 'ui' })
  assert.equal(uiPrompt.role, 'ui')
  assert.equal(uiPrompt.error, null)
  assert.match(uiPrompt.content ?? '', /Sample prompt for ui/)

  const orchPrompt = await worker.request('workbench.readPrompt', { role: 'orchestrator' })
  assert.equal(orchPrompt.role, 'orchestrator')
  assert.equal(orchPrompt.error, null)
  assert.match(orchPrompt.path, /orchestrator\.md$/)

  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('worker rejects effort without model on any fallback candidate', async () => {
  const host = mockHost({
    capabilities: ['storage:own', 'workspace:read'],
    storage: { __testFixture: { root: '~/.my-workbench/orca', policyPresent: true } }
  })
  const worker = await mountWorker(main, { host })
  await assert.rejects(
    worker.request('workbench.saveRole', {
      role: 'explorer',
      config: {
        candidates: [
          { agent: 'codex', model: 'gpt-6.2-sol', effort: 'low' },
          { agent: 'opencode', model: '', effort: 'high' }
        ]
      }
    }),
    /requires --model/
  )
  await worker.deactivate()
})

test('worker blocks edits on remote workspace, syncs local config, and launches on remote', async () => {
  const host = mockHost({
    capabilities: ['storage:own', 'workspace:read'],
    storage: {
      __testFixture: {
        root: '~/.my-workbench/orca',
        policyPresent: true,
        installedAgents: [{ id: 'codex', name: 'Codex', isDefault: true }],
        workspace: {
          mode: 'remote',
          workspaceId: 'ws-remote-1',
          displayName: 'app-remote',
          hostId: 'runtime:rt-1',
          environmentId: 'env-1',
          environmentName: '192.168.84.129',
          worktreeSelector: 'path:/home/dev/app',
          remoteInstalledAgents: ['codex']
        },
        remoteEnvironments: [
          {
            id: 'env-1',
            name: '192.168.84.129',
            platform: 'linux',
            runtimeId: 'rt-1',
            sshTargetId: 'ssh-1',
            connectionDependency: 'ssh-tunnel',
            lastSync: null
          }
        ]
      }
    }
  })

  const worker = await mountWorker(main, { host })
  const initial = await worker.request('workbench.load')
  assert.equal(initial.workspace.mode, 'remote')
  assert.equal(initial.remoteEnvironments[0].lastSync, null)

  await assert.rejects(
    worker.request('workbench.saveRole', {
      role: 'developer',
      config: { candidates: [{ agent: 'codex', model: '', effort: '' }] }
    }),
    /read-only/
  )

  await assert.rejects(
    worker.request('workbench.resetRole', { role: 'developer' }),
    /read-only/
  )

  const syncRes = await worker.request('workbench.syncRemote', {
    environmentId: 'env-1',
    worktreeSelector: 'path:/home/dev/app'
  })
  assert.equal(syncRes.ok, true)
  assert.equal(syncRes.fileCount, 18)
  assert.equal(worker.posts.some((p) => p.event === 'workbench.syncChanged'), true)

  const after = await worker.request('workbench.load')
  assert.equal(after.remoteEnvironments[0].lastSync?.ok, true)

  const launched = await worker.request('workbench.launchOrchestrator', {})
  assert.equal(launched.ok, true)
  assert.equal(launched.worktree, 'path:/home/dev/app')

  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('worker retries transient runtime_unavailable and does not cache failed catalog loads', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mw-orca-worker-'))
  const scriptPath = join(dir, 'fake-orca.mjs')
  const modeFile = join(dir, 'mode.txt')
  const countFile = join(dir, 'count.txt')
  const orcaHome = join(dir, 'orca-home')
  writeFileSync(modeFile, 'runtime_once', 'utf8')
  writeFileSync(countFile, '0', 'utf8')
  writeFileSync(
    scriptPath,
    `import { readFileSync, writeFileSync } from 'node:fs'
const args = process.argv.slice(2)
const mode = readFileSync(process.env.FAKE_ORCA_MODE, 'utf8').trim()
if (args[0] === 'agent' && args[1] === 'installed') {
  const count = Number(readFileSync(process.env.FAKE_ORCA_COUNT, 'utf8').trim() || '0') + 1
  writeFileSync(process.env.FAKE_ORCA_COUNT, String(count), 'utf8')
  if (mode === 'runtime_once' && count === 1) {
    console.log(JSON.stringify({
      id: 'local',
      ok: false,
      error: {
        code: 'runtime_unavailable',
        message: 'Could not read Orca runtime metadata at C:\\\\Users\\\\test\\\\AppData\\\\Roaming\\\\orca\\\\orca-runtime.json.'
      },
      _meta: { runtimeId: null }
    }))
    process.exit(1)
  }
  if (mode === 'generic_fail') {
    console.error('generic catalog boom')
    process.exit(1)
  }
  console.log(JSON.stringify({
    ok: true,
    result: { agents: [{ id: 'codex', name: 'Codex', default: true }] }
  }))
  process.exit(0)
}
if (args[0] === 'agent' && args[1] === 'models') {
  if (mode === 'runtime_once' && Number(readFileSync(process.env.FAKE_ORCA_COUNT, 'utf8').trim() || '0') <= 1) {
    console.log(JSON.stringify({
      id: 'local',
      ok: false,
      error: { code: 'runtime_unavailable', message: 'Could not read Orca runtime metadata.' }
    }))
    process.exit(1)
  }
  console.log(JSON.stringify({
    ok: true,
    result: [
      {
        agent: 'codex',
        models: [{ id: 'gpt-6.3-astra', label: 'GPT-6.3-Astra', efforts: [{ value: 'medium', label: 'Medium' }] }]
      }
    ]
  }))
  process.exit(0)
}
if (args[0] === 'environment' && args[1] === 'list') {
  console.log(JSON.stringify({
    ok: true,
    result: {
      environments: [{ id: 'env-1', name: 'dev-host', hostPlatform: 'linux' }]
    }
  }))
  process.exit(0)
}
console.log(JSON.stringify({ ok: true, result: {} }))
`,
    'utf8'
  )

  const envKeys = [
    'MY_WORKBENCH_TEST_ORCA_BIN',
    'MY_WORKBENCH_TEST_ORCA_SCRIPT',
    'MY_WORKBENCH_ORCA_ROOT',
    'MY_WORKBENCH_ORCA_RETRY_MS',
    'FAKE_ORCA_MODE',
    'FAKE_ORCA_COUNT'
  ] as const
  const saved: Record<string, string | undefined> = {}
  for (const key of envKeys) saved[key] = process.env[key]
  process.env.MY_WORKBENCH_TEST_ORCA_BIN = process.execPath
  process.env.MY_WORKBENCH_TEST_ORCA_SCRIPT = scriptPath
  process.env.MY_WORKBENCH_ORCA_ROOT = orcaHome
  process.env.MY_WORKBENCH_ORCA_RETRY_MS = '30'
  process.env.FAKE_ORCA_MODE = modeFile
  process.env.FAKE_ORCA_COUNT = countFile

  try {
    // Phase 1: transient runtime_unavailable triggers auto-retry and pushes workbench.stateChanged
    const host = mockHost({ capabilities: ['storage:own', 'workspace:read'] })
    const worker = await mountWorker(main, { host })
    const initial = await worker.request('workbench.load')
    assert.equal(initial.catalogRetrying, true)
    assert.equal(initial.installedAgents.length, 0)
    assert.match(initial.catalogError ?? '', /runtime_unavailable/)

    const deadline = Date.now() + 2000
    let posted: { state: { catalogRetrying?: boolean; catalogError: string | null; installedAgents: unknown[]; modelsByAgent: Record<string, unknown[]>; remoteEnvironments: unknown[] } } | null = null
    while (Date.now() < deadline) {
      const hit = worker.posts.find((p) => p.event === 'workbench.stateChanged')
      if (hit) {
        posted = hit.payload as typeof posted
        break
      }
      await new Promise((r) => setTimeout(r, 20))
    }
    assert.ok(posted, 'expected workbench.stateChanged event after retry')
    assert.equal(posted.state.catalogRetrying, false)
    assert.equal(posted.state.catalogError, null)
    assert.equal(posted.state.installedAgents.length, 1)
    assert.equal(posted.state.modelsByAgent.codex.length, 1)
    assert.equal(posted.state.remoteEnvironments.length, 1)

    const cached = await worker.request('workbench.load', { refreshCatalog: false })
    assert.equal(cached.catalogRetrying, false)
    assert.equal(cached.catalogError, null)
    assert.equal(cached.installedAgents.length, 1)
    await worker.deactivate()

    // Phase 2: non-runtime failure is NOT cached and recovers on next load({ refreshCatalog: false })
    writeFileSync(modeFile, 'generic_fail', 'utf8')
    const worker2 = await mountWorker(main, { host: mockHost({ capabilities: ['storage:own', 'workspace:read'] }) })
    const failed = await worker2.request('workbench.load')
    assert.equal(failed.catalogRetrying, false)
    assert.match(failed.catalogError ?? '', /generic catalog boom/)
    assert.equal(failed.installedAgents.length, 0)

    writeFileSync(modeFile, 'ok', 'utf8')
    const countBefore = Number(readFileSync(countFile, 'utf8').trim())
    const recovered = await worker2.request('workbench.load', { refreshCatalog: false })
    assert.equal(recovered.catalogRetrying, false)
    assert.equal(recovered.catalogError, null)
    assert.equal(recovered.installedAgents.length, 1)
    assert.ok(Number(readFileSync(countFile, 'utf8').trim()) > countBefore)
    await worker2.deactivate()
  } finally {
    for (const key of envKeys) {
      if (saved[key] === undefined) delete process.env[key]
      else process.env[key] = saved[key]
    }
    rmSync(dir, { recursive: true, force: true })
  }
})

test('worker syncs intaker model skipping cooled-down primary and rejects on remote workspace', async () => {
  const future = Date.now() + 5 * 60 * 60 * 1000
  const host = mockHost({
    capabilities: ['storage:own', 'workspace:read'],
    storage: {
      __testFixture: {
        root: '~/.my-workbench/orca',
        policyPresent: true,
        installedAgents: [
          { id: 'codex', name: 'Codex', isDefault: true },
          { id: 'opencode', name: 'OpenCode', isDefault: false }
        ],
        roles: {
          orchestrator: {
            candidates: [
              { agent: 'codex', model: 'gpt-6.3-astra', effort: 'high' },
              { agent: 'opencode', model: 'anthropic/claude-sonnet', effort: 'medium' }
            ]
          }
        },
        cooldowns: {
          'codex::gpt-6.3-astra': {
            key: 'codex::gpt-6.3-astra',
            agent: 'codex',
            model: 'gpt-6.3-astra',
            reason: 'quota exceeded',
            markedAt: Date.now(),
            expiresAt: future
          }
        },
        intaker: { present: true, agent: 'codex', model: 'gpt-6.3-astra', effort: 'high' }
      }
    }
  })
  const worker = await mountWorker(main, { host })
  const res = await worker.request('workbench.syncIntakerModel', {})
  assert.equal(res.ok, true)
  assert.equal(res.bot, 'intaker')
  assert.equal(res.agent, 'opencode')
  assert.equal(res.model, 'anthropic/claude-sonnet')
  assert.equal(res.effort, 'medium')
  assert.equal(res.candidateIndex, 1)
  assert.equal(worker.posts.some((p) => p.event === 'workbench.intakerChanged'), true)
  await worker.deactivate()

  const remoteHost = mockHost({
    capabilities: ['storage:own', 'workspace:read'],
    storage: {
      __testFixture: {
        root: '~/.my-workbench/orca',
        policyPresent: true,
        workspace: { mode: 'remote', environmentId: 'env-1', environmentName: '192.168.84.129' }
      }
    }
  })
  const remoteWorker = await mountWorker(main, { host: remoteHost })
  await assert.rejects(remoteWorker.request('workbench.syncIntakerModel', {}), /read-only/)
  await assert.rejects(remoteWorker.request('workbench.saveIntakerConcurrency', { maxConcurrency: 2 }), /read-only/)
  await remoteWorker.deactivate()
})

test('worker saves and validates intaker maxConcurrency', async () => {
  const host = mockHost({
    capabilities: ['storage:own', 'workspace:read'],
    storage: { __testFixture: { root: '~/.my-workbench/orca', policyPresent: true } }
  })
  const worker = await mountWorker(main, { host })
  const initial = await worker.request('workbench.load')
  assert.equal(initial.intaker.maxConcurrency, 1)

  const saved = await worker.request('workbench.saveIntakerConcurrency', { maxConcurrency: 3 })
  assert.equal(saved.intaker.maxConcurrency, 3)
  assert.equal(worker.posts.some((p) => p.event === 'workbench.intakerChanged'), true)

  const reloaded = await worker.request('workbench.load')
  assert.equal(reloaded.intaker.maxConcurrency, 3)

  await assert.rejects(worker.request('workbench.saveIntakerConcurrency', { maxConcurrency: 0 }), /1 to 4/)
  await assert.rejects(worker.request('workbench.saveIntakerConcurrency', { maxConcurrency: 5 }), /1 to 4/)
  const copyRes = await worker.request('workbench.copyIntakerSoul', {})
  assert.deepEqual(copyRes, { ok: true, error: null })
  await worker.deactivate()
})
