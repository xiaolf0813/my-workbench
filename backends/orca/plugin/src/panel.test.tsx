import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import type { RoleName, RoleRouting, WorkbenchState } from './protocol'

const LARGE_ORCHESTRATOR_PROMPT = [
  '# Orchestrator',
  'Primary coordination policy.',
  ...Array.from({ length: 12 }, (_, idx) => `## Section ${idx + 1}\n\n${'Policy guideline line with verification details. '.repeat(35)}`)
].join('\n\n')

function makeState(): WorkbenchState {
  const empty = (): RoleRouting => ({ candidates: [{ agent: '', model: '', effort: '' }] })
  const roles: Record<RoleName, RoleRouting> = {
    orchestrator: {
      candidates: [{ agent: 'codex', model: 'gpt-6.2-sol', effort: 'high' }]
    },
    ui: empty(),
    developer: {
      candidates: [{ agent: 'codex', model: 'gpt-6.2-sol', effort: 'high' }]
    },
    driver: empty(),
    explorer: empty(),
    intake: empty(),
    librarian: empty(),
    oracle: empty(),
    visual: empty()
  }
  return {
    root: '~/.my-workbench/orca',
    cooldownHours: 5,
    roles,
    cooldowns: {
      'codex::gpt-6.2-sol': {
        key: 'codex::gpt-6.2-sol',
        agent: 'codex',
        model: 'gpt-6.2-sol',
        reason: 'quota exceeded',
        markedAt: 1798360000000,
        expiresAt: 1798378000000
      }
    },
    installedAgents: [
      { id: 'codex', name: 'Codex', isDefault: true },
      { id: 'opencode', name: 'OpenCode', isDefault: false },
      { id: 'zcode', name: 'ZCode', isDefault: false }
    ],
    modelsByAgent: {
      codex: [{ id: 'gpt-6.2-sol', label: 'GPT-6.2-Sol', efforts: [{ value: 'high', label: 'High' }] }],
      opencode: [{ id: 'anthropic/claude-sonnet', label: 'Claude Sonnet', efforts: [{ value: 'high', label: 'High' }] }]
    },
    modelErrorsByAgent: {},
    catalogError: null,
    policyPresent: true,
    workspace: {
      mode: 'local',
      workspaceId: 'ws-local-1',
      displayName: 'main',
      hostId: 'local',
      environmentId: null,
      environmentName: null,
      worktreeSelector: 'path:C:/repo',
      remoteInstalledAgents: null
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

test('panel shows role list first, navigates to detail view with config and markdown prompt, and chunks large prompts', async () => {
  const state = makeState()
  const saved: Array<{ role: RoleName; config: RoleRouting }> = []
  const localSyncCalls: Array<Record<string, unknown>> = []
  let launchCount = 0
  assert.ok(LARGE_ORCHESTRATOR_PROMPT.length > 17000, 'expected >17 KiB orchestrator prompt')

  const host = mockHost({
    capabilities: ['storage:own', 'workspace:read'],
    requests: {
      'workbench.load': () => state,
      'workbench.saveRole': ({ role, config }) => {
        saved.push({ role, config })
        state.roles[role] = config
        return { roles: { ...state.roles } }
      },
      'workbench.resetRole': ({ role }) => {
        state.roles[role] = { candidates: [{ agent: '', model: '', effort: '' }] }
        return { roles: { ...state.roles } }
      },
      'workbench.clearCooldown': ({ key }) => {
        if (key === 'all') state.cooldowns = {}
        else delete state.cooldowns[key]
        return { cooldowns: { ...state.cooldowns } }
      },
      'workbench.readPrompt': ({ role }) => ({
        role,
        path: role === 'orchestrator' ? '~/.my-workbench/orca/orchestrator.md' : `~/.my-workbench/orca/roles/${role}.md`,
        content: role === 'orchestrator' ? LARGE_ORCHESTRATOR_PROMPT : `# ${role}\n\n## Role Guide\n\nPrompt body for ${role}.`,
        error: null
      }),
      'workbench.launchOrchestrator': () => {
        launchCount++
        return {
          ok: true,
          agent: 'codex',
          model: 'gpt-6.2-sol',
          effort: 'high',
          candidateIndex: 0,
          worktree: 'active',
          handle: 'orca_session_id:orch-1'
        }
      },
      'workbench.syncRemote': (input) => {
        localSyncCalls.push(input as Record<string, unknown>)
        return {
          ok: true,
          mode: 'environment',
          environment: input.environmentId,
          label: '192.168.84.129',
          worktree: null,
          fileCount: 19,
          version: '0.14.0',
          remoteHome: '/home/dev',
          remoteOrcaRoot: '/home/dev/.my-workbench/orca',
          syncedAt: Date.now(),
          error: null
        }
      }
    }
  })

  const view = await mount(panel, { host })
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])

  // Initial view: role list only (9 ListItems, no Select config inputs yet)
  assert.equal(view.findAll({ type: 'ListItem' }).length, 9)
  assert.equal(view.findAll({ type: 'Select' }).length, 0)

  await view.press({ text: 'Launch' })
  assert.equal(launchCount, 1)

  await view.press({ text: 'Clear' })
  assert.deepEqual(state.cooldowns, {})

  assert.equal(view.findAll({ text: 'Remote sync' }).length, 1)
  await view.press({ text: 'Sync' })
  assert.equal(localSyncCalls.length, 1)
  assert.equal(localSyncCalls[0].environmentId, 'env-1')
  assert.equal(Object.prototype.hasOwnProperty.call(localSyncCalls[0], 'worktreeSelector'), false)

  // Navigate into oracle detail view
  const oracleItem = view.findAll({ type: 'ListItem' }).find((n) => n.props?.title === 'oracle')
  assert.ok(oracleItem, 'expected oracle ListItem')
  await view.press(oracleItem)

  assert.equal(view.findAll({ type: 'Markdown' }).length, 1)
  await view.select(view.findAll({ label: 'CLI' })[0], 'codex')
  await view.select(view.findAll({ label: 'Model' })[0], 'gpt-6.2-sol')
  await view.select(view.findAll({ label: 'Effort' })[0], 'high')

  await view.press({ text: 'Add fallback' })
  await view.select(view.findAll({ label: 'CLI' })[1], 'opencode')
  await view.select(view.findAll({ label: 'Model' })[1], 'anthropic/claude-sonnet')
  await view.select(view.findAll({ label: 'Effort' })[1], 'high')

  assert.deepEqual(state.roles.oracle, {
    candidates: [
      { agent: 'codex', model: 'gpt-6.2-sol', effort: 'high' },
      { agent: 'opencode', model: 'anthropic/claude-sonnet', effort: 'high' }
    ]
  })
  assert.ok(saved.length >= 6)

  await view.press({ text: 'Reset' })
  assert.deepEqual(state.roles.oracle.candidates, [{ agent: '', model: '', effort: '' }])

  // Back to list view
  await view.press({ text: '← Roles' })
  assert.equal(view.findAll({ type: 'ListItem' }).length, 9)

  // Open orchestrator detail view and verify >17 KiB prompt splits across multiple Markdown nodes cleanly
  const orchItem = view.findAll({ type: 'ListItem' }).find((n) => n.props?.title === 'orchestrator')
  assert.ok(orchItem, 'expected orchestrator ListItem')
  await view.press(orchItem)
  assert.ok(view.findAll({ type: 'Markdown' }).length >= 2, 'expected large prompt to be split into multiple Markdown nodes')

  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('panel shows read-only remote mode with sync button and hides edit controls in detail view', async () => {
  const state = makeState()
  state.roles.ui = {
    candidates: [{ agent: 'opencode', model: 'anthropic/claude-sonnet', effort: 'high' }]
  }
  state.workspace = {
    mode: 'remote',
    workspaceId: 'ws-remote-1',
    displayName: 'app-remote',
    hostId: 'runtime:rt-1',
    environmentId: 'env-1',
    environmentName: '192.168.84.129',
    worktreeSelector: 'path:/home/dev/app',
    remoteInstalledAgents: ['codex']
  }

  const syncedCalls: Array<{ environmentId: string; worktreeSelector?: string }> = []
  let resolveSync!: () => void
  const syncGate = new Promise<void>((resolve) => { resolveSync = resolve })
  const host = mockHost({
    capabilities: ['storage:own', 'workspace:read'],
    requests: {
      'workbench.load': () => state,
      'workbench.readPrompt': ({ role }) => ({
        role,
        path: `~/.my-workbench/orca/roles/${role}.md`,
        content: `# ${role}\n\nPrompt body.`,
        error: null
      }),
      'workbench.syncRemote': async ({ environmentId, worktreeSelector }) => {
        syncedCalls.push({ environmentId, worktreeSelector })
        await syncGate
        return {
          ok: true,
          mode: 'environment',
          environment: environmentId,
          label: '192.168.84.129',
          worktree: worktreeSelector ?? null,
          fileCount: 19,
          version: '0.14.0',
          remoteHome: '/home/dev',
          remoteOrcaRoot: '/home/dev/.my-workbench/orca',
          syncedAt: Date.now(),
          error: null
        }
      }
    }
  })

  const view = await mount(panel, { host })
  assert.equal(view.findAll({ text: 'Sync from local' }).length, 1)
  assert.equal(view.findAll({ text: 'Missing on remote: opencode' }).length, 1)
  assert.equal(view.findAll({ type: 'Spinner' }).length, 0)

  const pressPromise = view.press({ text: 'Sync from local' })
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(view.findAll({ type: 'Spinner' }).length, 1)
  assert.equal(view.findAll({ text: 'Syncing...' }).length, 1)
  resolveSync()
  await pressPromise
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(view.findAll({ type: 'Spinner' }).length, 0)
  assert.deepEqual(syncedCalls, [{ environmentId: 'env-1', worktreeSelector: 'path:/home/dev/app' }])

  const uiItem = view.findAll({ type: 'ListItem' }).find((n) => n.props?.title === 'ui')
  assert.ok(uiItem, 'expected ui ListItem')
  await view.press(uiItem)

  assert.equal(view.findAll({ type: 'Select' }).length, 0)
  assert.equal(view.findAll({ text: 'Add fallback' }).length, 0)
  assert.equal(view.findAll({ text: 'Reset' }).length, 0)
  assert.equal(view.findAll({ type: 'Markdown' }).length, 1)

  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})
