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
      candidates: [
        { agent: 'codex', model: 'gpt-6.2-sol', effort: 'high' },
        { agent: 'opencode', model: 'anthropic/claude-sonnet', effort: 'high' }
      ]
    },
    driver: empty(),
    explorer: empty(),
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
    intaker: {
      present: true,
      name: 'intaker',
      agent: 'codex',
      model: 'gpt-6.2-sol',
      effort: 'high',
      maxConcurrency: 1,
      soulLoader: 'MyWorkbench serial task queue and acceptance bot for Orca.\nAlways load and follow `~/.my-workbench/orca/intaker-soul.md` (or `$MY_WORKBENCH_ORCA_ROOT/intaker-soul.md`) before acting.',
      soulFilePresent: true,
      error: null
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
  let copyCount = 0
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
          fileCount: 18,
          version: '0.14.0',
          remoteHome: '/home/dev',
          remoteOrcaRoot: '/home/dev/.my-workbench/orca',
          syncedAt: Date.now(),
          error: null
        }
      },
      'workbench.syncIntakerModel': () => ({
        ok: true,
        bot: 'intaker',
        agent: 'codex',
        model: 'gpt-6.2-sol',
        effort: 'high',
        candidateIndex: 0,
        error: null
      }),
      'workbench.saveIntakerConcurrency': ({ maxConcurrency }) => {
        state.intaker = { ...state.intaker, maxConcurrency }
        return { intaker: state.intaker }
      },
      'workbench.copyIntakerSoul': () => {
        copyCount++
        return { ok: true, error: null }
      }
    }
  })

  const view = await mount(panel, { host })
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])

  // Initial view: Roles tab shows 8 ListItems, 0 Selects, and compact model names
  assert.equal(view.findAll({ type: 'ListItem' }).length, 8)
  assert.equal(view.findAll({ type: 'Select' }).length, 0)
  assert.equal(view.findAll({ text: /Zhipu AI Coding Plan \// }).length, 0)

  await view.press({ text: 'Launch' })
  assert.equal(launchCount, 1)

  assert.equal(view.findAll({ text: 'high · cooldown' }).length, 2)
  assert.equal(view.findAll({ text: 'Claude Sonnet' }).length, 1)

  await view.press({ text: 'Clear' })
  assert.deepEqual(state.cooldowns, {})
  assert.equal(view.findAll({ type: 'Badge' }).length, 1)
  assert.equal(view.findAll({ text: /^\+\d+$/ }).length, 0)
  assert.equal(view.findAll({ type: 'IconButton' }).filter((n) => n.props?.icon === 'next').length, 0)
  assert.equal(view.findAll({ text: '›' }).length, 8)
  assert.equal(view.findAll({ text: 'GPT-6.2-Sol' }).length, 2)
  assert.equal(view.findAll({ text: 'Claude Sonnet' }).length, 1)
  assert.equal(view.findAll({ text: 'Default CLI' }).length, 6)

  // Switch to Queue Bot tab
  await view.select({ type: 'Tabs' }, 'queue')
  assert.equal(view.findAll({ text: 'intaker' }).length, 1)
  assert.equal(view.findAll({ text: 'Ready' }).length, 1)
  await view.press({ text: 'Sync model' })
  await view.press({ text: 'Copy SOUL.md' })
  assert.equal(copyCount, 1)
  const concurrencySelect = view.findAll({ label: 'Max concurrent tasks' })[0]
  assert.ok(concurrencySelect, 'expected Max concurrent tasks Select')
  await view.select(concurrencySelect, '3')
  assert.equal(state.intaker.maxConcurrency, 3)

  // Switch to Remote tab
  await view.select({ type: 'Tabs' }, 'remote')
  await view.press({ text: 'Sync' })
  assert.equal(localSyncCalls.length, 1)
  assert.equal(localSyncCalls[0].environmentId, 'env-1')
  assert.equal(Object.prototype.hasOwnProperty.call(localSyncCalls[0], 'worktreeSelector'), false)

  // Back to Roles tab and navigate into oracle detail view
  await view.select({ type: 'Tabs' }, 'roles')
  const oracleItem = view.findAll({ type: 'ListItem' }).find((n) => n.key === 'oracle')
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
  assert.equal(view.findAll({ type: 'ListItem' }).length, 8)

  // Open orchestrator detail view and verify >17 KiB prompt splits across multiple Markdown nodes cleanly
  const orchItem = view.findAll({ type: 'ListItem' }).find((n) => n.key === 'orchestrator')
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
          fileCount: 18,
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
  assert.equal(view.findAll({ label: 'Max concurrent tasks' }).length, 0)
  assert.equal(view.findAll({ type: 'Spinner' }).length, 0)
  await view.select({ type: 'Tabs' }, 'queue')
  assert.equal(view.findAll({ label: 'Max concurrent tasks' }).length, 0)
  assert.equal(view.findAll({ text: 'Max concurrent tasks: 1 (read-only on remote)' }).length, 1)
  await view.select({ type: 'Tabs' }, 'roles')

  const pressPromise = view.press({ text: 'Sync from local' })
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(view.findAll({ type: 'Spinner' }).length, 1)
  assert.equal(view.findAll({ text: 'Syncing...' }).length, 1)
  resolveSync()
  await pressPromise
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(view.findAll({ type: 'Spinner' }).length, 0)
  assert.deepEqual(syncedCalls, [{ environmentId: 'env-1', worktreeSelector: 'path:/home/dev/app' }])

  const uiItem = view.findAll({ type: 'ListItem' }).find((n) => n.key === 'ui')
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

test('panel shows waiting state during runtime_unavailable retry and recovers via retry or stateChanged event', async () => {
  const state = makeState()
  state.installedAgents = []
  state.modelsByAgent = {}
  state.catalogError = 'runtime_unavailable: Could not read Orca runtime metadata'
  state.catalogRetrying = true

  const loadCalls: Array<boolean> = []
  const host = mockHost({
    capabilities: ['storage:own', 'workspace:read'],
    requests: {
      'workbench.load': (input) => {
        loadCalls.push(Boolean(input?.refreshCatalog))
        if (input?.refreshCatalog) {
          return {
            ...state,
            catalogError: 'boom: non-runtime failure',
            catalogRetrying: false
          }
        }
        return state
      }
    }
  })

  const view = await mount(panel, { host })
  assert.equal(
    view.findAll({ type: 'Callout' }).filter((n) => n.props?.title === 'Waiting for Orca runtime').length,
    1
  )
  assert.equal(view.findAll({ type: 'Spinner' }).length, 1)
  assert.equal(
    view.findAll({ type: 'Callout' }).filter((n) => n.props?.title === 'CLI catalog unavailable').length,
    0
  )

  await view.press({ text: 'Retry now' })
  assert.deepEqual(loadCalls, [false, true])
  assert.equal(
    view.findAll({ type: 'Callout' }).filter((n) => n.props?.title === 'Waiting for Orca runtime').length,
    0
  )
  assert.equal(
    view.findAll({ type: 'Callout' }).filter((n) => n.props?.title === 'CLI catalog unavailable').length,
    1
  )
  assert.equal(view.findAll({ text: 'Retry' }).length, 1)

  const recovered: WorkbenchState = {
    ...makeState(),
    catalogError: null,
    catalogRetrying: false
  }
  await view.post('workbench.stateChanged', { state: recovered })
  assert.equal(
    view.findAll({ type: 'Callout' }).filter((n) => n.props?.title === 'CLI catalog unavailable').length,
    0
  )
  assert.equal(
    view.findAll({ type: 'Callout' }).filter((n) => n.props?.title === 'Waiting for Orca runtime').length,
    0
  )

  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('panel enables Effort select for enriched and unknown OpenCode models and disables it when confirmed empty', async () => {
  const state = makeState()
  state.roles.developer = {
    candidates: [{ agent: 'opencode', model: 'zhipuai-coding-plan/glm-5.3', effort: '' }]
  }
  state.modelsByAgent.opencode = [
    {
      id: 'zhipuai-coding-plan/glm-5.3',
      label: 'Zhipu AI Coding Plan / GLM-5.3',
      efforts: [
        { value: 'low', label: 'Low' },
        { value: 'high', label: 'High' },
        { value: 'max', label: 'Max' }
      ],
      effortsKnown: true
    },
    {
      id: 'opencode/big-pickle',
      label: 'OpenCode / Big Pickle',
      efforts: [],
      effortsKnown: true
    },
    {
      id: 'opencode/unprobed-model',
      label: 'OpenCode / Unprobed',
      efforts: [],
      effortsKnown: false
    }
  ]

  const host = mockHost({
    capabilities: ['storage:own', 'workspace:read'],
    requests: {
      'workbench.load': () => state,
      'workbench.saveRole': ({ role, config }) => {
        state.roles[role] = config
        return { roles: { ...state.roles } }
      },
      'workbench.readPrompt': ({ role }) => ({
        role,
        path: `~/.my-workbench/orca/roles/${role}.md`,
        content: `# ${role}`,
        error: null
      })
    }
  })

  const view = await mount(panel, { host })
  const devItem = view.findAll({ type: 'ListItem' }).find((n) => n.key === 'developer')
  assert.ok(devItem, 'expected developer ListItem')
  await view.press(devItem)

  // 1) Enriched glm-5.3: enabled and saves max
  let effortSelect = view.findAll({ label: 'Effort' })[0]
  assert.equal(effortSelect.disabled, false)
  await view.select(effortSelect, 'max')
  assert.deepEqual(state.roles.developer.candidates[0], {
    agent: 'opencode',
    model: 'zhipuai-coding-plan/glm-5.3',
    effort: 'max'
  })

  // 2) Confirmed empty big-pickle: disabled
  await view.select(view.findAll({ label: 'Model' })[0], 'opencode/big-pickle')
  effortSelect = view.findAll({ label: 'Effort' })[0]
  assert.equal(effortSelect.disabled, true)

  // 3) Unknown effortsKnown=false unprobed model: enabled via fallback list and saves high
  await view.select(view.findAll({ label: 'Model' })[0], 'opencode/unprobed-model')
  effortSelect = view.findAll({ label: 'Effort' })[0]
  assert.equal(effortSelect.disabled, false)
  await view.select(effortSelect, 'high')
  assert.deepEqual(state.roles.developer.candidates[0], {
    agent: 'opencode',
    model: 'opencode/unprobed-model',
    effort: 'high'
  })

  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('panel shows intaker setup loader when bot is not created', async () => {
  const state = makeState()
  state.intaker = {
    present: false,
    name: 'intaker',
    agent: null,
    model: null,
    effort: null,
    maxConcurrency: 1,
    soulLoader: 'MyWorkbench serial task queue and acceptance bot for Orca.\nAlways load and follow `~/.my-workbench/orca/intaker-soul.md` (or `$MY_WORKBENCH_ORCA_ROOT/intaker-soul.md`) before acting.',
    soulFilePresent: true,
    error: null
  }
  let setupCopyCount = 0
  const host = mockHost({
    capabilities: ['storage:own', 'workspace:read'],
    requests: {
      'workbench.load': () => state,
      'workbench.copyIntakerSoul': () => {
        setupCopyCount++
        return { ok: true, error: null }
      }
    }
  })
  const view = await mount(panel, { host })
  await view.select({ type: 'Tabs' }, 'queue')
  assert.equal(view.findAll({ text: 'Not created' }).length, 1)
  assert.equal(view.findAll({ text: 'Sync model' }).length, 0)
  assert.ok(view.findAll({ type: 'CodeView' }).some((n) => String(n.props?.code ?? '').includes('intaker-soul.md')))
  await view.press({ text: 'Copy SOUL.md' })
  assert.equal(setupCopyCount, 1)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})
