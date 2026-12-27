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
  assert.equal(syncRes.fileCount, 19)
  assert.equal(worker.posts.some((p) => p.event === 'workbench.syncChanged'), true)

  const after = await worker.request('workbench.load')
  assert.equal(after.remoteEnvironments[0].lastSync?.ok, true)

  const launched = await worker.request('workbench.launchOrchestrator', {})
  assert.equal(launched.ok, true)
  assert.equal(launched.worktree, 'path:/home/dev/app')

  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})
