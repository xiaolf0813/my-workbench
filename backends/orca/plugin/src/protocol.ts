export type RoleName =
  | 'orchestrator'
  | 'ui'
  | 'developer'
  | 'driver'
  | 'explorer'
  | 'intake'
  | 'librarian'
  | 'oracle'
  | 'visual'

export interface CandidateConfig {
  agent: string
  model: string
  effort: string
}

export interface RoleRouting {
  candidates: CandidateConfig[]
}

export interface InstalledAgentOption {
  id: string
  name: string
  isDefault: boolean
}

export interface EffortOption {
  value: string
  label: string
}

export interface ModelOption {
  id: string
  label: string
  efforts: EffortOption[]
}

export interface CooldownEntry {
  key: string
  agent: string
  model: string
  reason: string
  markedAt: number
  expiresAt: number
}

export interface WorkbenchState {
  root: string
  cooldownHours: number
  roles: Record<RoleName, RoleRouting>
  cooldowns: Record<string, CooldownEntry>
  installedAgents: InstalledAgentOption[]
  modelsByAgent: Record<string, ModelOption[]>
  modelErrorsByAgent: Record<string, string>
  catalogError: string | null
  policyPresent: boolean
}

export interface LaunchOrchestratorResult {
  ok: boolean
  agent: string
  model: string | null
  effort: string | null
  candidateIndex?: number
  worktree: string
  handle: string | null
  error?: string | null
}

export interface RolePromptResult {
  role: RoleName
  path: string
  content: string | null
  error: string | null
}

declare module 'orca' {
  interface PluginRequests {
    'workbench.load': {
      input?: { refreshCatalog?: boolean }
      output: WorkbenchState
    }
    'workbench.saveRole': {
      input: { role: RoleName; config: RoleRouting }
      output: { roles: Record<RoleName, RoleRouting> }
    }
    'workbench.resetRole': {
      input: { role: RoleName }
      output: { roles: Record<RoleName, RoleRouting> }
    }
    'workbench.clearCooldown': {
      input: { key: string }
      output: { cooldowns: Record<string, CooldownEntry> }
    }
    'workbench.launchOrchestrator': {
      input?: Record<string, never>
      output: LaunchOrchestratorResult
    }
    'workbench.readPrompt': {
      input: { role: RoleName }
      output: RolePromptResult
    }
  }
  interface PluginPanelEvents {
    'workbench.rolesChanged': {
      roles: Record<RoleName, RoleRouting>
    }
    'workbench.cooldownsChanged': {
      cooldowns: Record<string, CooldownEntry>
    }
  }
}
