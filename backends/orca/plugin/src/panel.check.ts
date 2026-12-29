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

const REMOTE_ENV = {
  id: 'env-ssh-1',
  name: '192.168.84.129',
  platform: 'linux',
  runtimeId: 'rt-1',
  sshTargetId: 'ssh-1',
  connectionDependency: 'ssh-tunnel',
  lastSync: {
    key: 'env:env-ssh-1',
    label: '192.168.84.129',
    mode: 'environment' as const,
    syncedAt: 1798370000000,
    fileCount: 18,
    version: '0.14.0',
    remoteHome: '/home/dev',
    remoteOrcaRoot: '/home/dev/.my-workbench/orca',
    ok: true,
    error: null
  }
}

const INTAKER_READY = {
  present: true,
  name: 'intaker',
  agent: 'codex',
  model: 'gpt-6.2-sol',
  effort: 'high',
  maxConcurrency: 2,
  soulFilePresent: true,
  error: null
}

const INTAKER_MISSING = {
  present: false,
  name: 'intaker',
  agent: null,
  model: null,
  effort: null,
  maxConcurrency: 1,
  soulFilePresent: true,
  error: null
}

const LOCAL_FIXTURE = {
  ...CONFIGURED_FIXTURE,
  intaker: INTAKER_READY,
  remoteEnvironments: [REMOTE_ENV]
}

const REMOTE_FIXTURE = {
  ...CONFIGURED_FIXTURE,
  intaker: INTAKER_READY,
  remoteEnvironments: [REMOTE_ENV],
  workspace: {
    mode: 'remote' as const,
    workspaceId: 'ws-remote-1',
    displayName: 'app-remote',
    hostId: 'runtime:rt-1',
    environmentId: 'env-ssh-1',
    environmentName: '192.168.84.129',
    worktreeSelector: 'path:/home/dev/app',
    remoteInstalledAgents: ['codex']
  }
}

export default defineCheck({
  listView: {
    storage: { __testFixture: LOCAL_FIXTURE },
    persisted: { plugin: { activeTab: 'roles' } }
  },
  queueReadyView: {
    storage: { __testFixture: LOCAL_FIXTURE },
    persisted: { plugin: { activeTab: 'queue' } }
  },
  intakerSetupView: {
    storage: { __testFixture: { ...CONFIGURED_FIXTURE, intaker: INTAKER_MISSING, remoteEnvironments: [REMOTE_ENV] } },
    persisted: { plugin: { activeTab: 'queue' } }
  },
  remoteSyncView: {
    storage: { __testFixture: LOCAL_FIXTURE },
    persisted: { plugin: { activeTab: 'remote' } }
  },
  detailView: {
    storage: { __testFixture: LOCAL_FIXTURE },
    persisted: { plugin: { selectedRole: 'ui' } }
  },
  remoteListView: {
    storage: { __testFixture: REMOTE_FIXTURE },
    persisted: { plugin: { activeTab: 'roles' } }
  },
  remoteDetailView: {
    storage: { __testFixture: REMOTE_FIXTURE },
    persisted: { plugin: { selectedRole: 'ui' } }
  }
})
