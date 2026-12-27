import { defineCheck } from 'orca/testing'

const SAMPLE_PROMPTS = {
  orchestrator: '# Orchestrator\n\nOwn scope, sequencing, acceptance and delivery.\n\n## Decide\n\n- Answer directly when no action is needed.',
  ui: '# UI\n\n## Modes\n\n- **Design (default)** — Write mockup and spec.\n- **Implement** — Require explicit `Mode: Implement`.',
  developer: '# Developer\n\nOwn scoped logic, state/API wiring, backend, tooling and tests.'
}

const CATALOG = {
  root: '~/.my-workbench/orca',
  cooldownHours: 5,
  policyPresent: true,
  installedAgents: [
    { id: 'codex', name: 'Codex', isDefault: true },
    { id: 'opencode', name: 'OpenCode', isDefault: false },
    { id: 'zcode', name: 'ZCode', isDefault: false }
  ],
  modelsByAgent: {
    codex: [
      {
        id: 'gpt-6.2-sol',
        label: 'GPT-6.2-Sol',
        efforts: [
          { value: 'low', label: 'Low' },
          { value: 'high', label: 'High' }
        ]
      }
    ],
    opencode: [
      {
        id: 'anthropic/claude-sonnet',
        label: 'Claude Sonnet',
        efforts: [{ value: 'high', label: 'High' }]
      }
    ]
  },
  prompts: SAMPLE_PROMPTS
}

const CONFIGURED_FIXTURE = {
  ...CATALOG,
  roles: {
    orchestrator: {
      candidates: [
        { agent: 'codex', model: 'gpt-6.2-sol', effort: 'high' },
        { agent: 'opencode', model: 'anthropic/claude-sonnet', effort: 'high' }
      ]
    },
    developer: {
      candidates: [
        { agent: 'codex', model: 'gpt-6.2-sol', effort: 'high' },
        { agent: 'opencode', model: 'anthropic/claude-sonnet', effort: 'high' },
        { agent: 'zcode', model: '', effort: '' }
      ]
    },
    ui: {
      candidates: [
        { agent: 'opencode', model: 'anthropic/claude-sonnet', effort: 'high' }
      ]
    }
  },
  cooldowns: {
    'codex::gpt-6.2-sol': {
      key: 'codex::gpt-6.2-sol',
      agent: 'codex',
      model: 'gpt-6.2-sol',
      reason: 'quota exceeded',
      markedAt: 1798360000000,
      expiresAt: 1798378000000
    }
  }
}

export default defineCheck({
  listView: {
    storage: { __testFixture: CONFIGURED_FIXTURE }
  },
  detailView: {
    storage: { __testFixture: CONFIGURED_FIXTURE },
    persisted: { plugin: { selectedRole: 'ui' } }
  }
})
