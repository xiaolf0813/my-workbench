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
    policyPresent: true
  }
}

test('panel shows role list first, navigates to detail view with config and markdown prompt, and chunks large prompts', async () => {
  const state = makeState()
  const saved: Array<{ role: RoleName; config: RoleRouting }> = []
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
