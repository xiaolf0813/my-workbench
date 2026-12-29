export type RoleName =
  | 'orchestrator'
  | 'ui'
  | 'developer'
  | 'driver'
  | 'explorer'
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
  effortsKnown?: boolean
}

export interface CooldownEntry {
  key: string
  agent: string
  model: string
  reason: string
  markedAt: number
  expiresAt: number
}

export interface SyncRecord {
  key: string
  label: string
  mode: 'environment' | 'ssh'
  syncedAt: number
  fileCount: number
  version: string | null
  remoteHome: string | null
  remoteOrcaRoot: string | null
  ok: boolean
  error: string | null
}

export interface RemoteEnvironmentInfo {
  id: string
  name: string
  platform: string | null
  runtimeId: string | null
  sshTargetId: string | null
  connectionDependency: string | null
  lastSync: SyncRecord | null
}

export interface WorkspaceContextInfo {
  mode: 'local' | 'remote'
  workspaceId: string | null
  displayName: string | null
  hostId: string | null
  environmentId: string | null
  environmentName: string | null
  worktreeSelector: string | null
  remoteInstalledAgents: string[] | null
}

export interface IntakerBotInfo {
  present: boolean
  name: string
  agent: string | null
  model: string | null
  effort: string | null
  maxConcurrency: number
  soulLoader: string
  soulFilePresent: boolean
  error: string | null
}

export interface SyncIntakerResult {
  ok: boolean
  bot: string
  agent: string
  model: string | null
  effort: string | null
  candidateIndex: number
  error: string | null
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
  catalogRetrying?: boolean
  policyPresent: boolean
  workspace: WorkspaceContextInfo
  remoteEnvironments: RemoteEnvironmentInfo[]
  intaker: IntakerBotInfo
}

export interface SyncRemoteResult {
  ok: boolean
  mode: 'environment' | 'ssh'
  environment: string | null
  label: string
  worktree: string | null
  fileCount: number
  version: string | null
  remoteHome: string | null
  remoteOrcaRoot: string | null
  syncedAt: number
  error: string | null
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
    'workbench.syncRemote': {
      input: { environmentId: string; worktreeSelector?: string }
      output: SyncRemoteResult
    }
    'workbench.syncIntakerModel': {
      input?: Record<string, never>
      output: SyncIntakerResult
    }
    'workbench.saveIntakerConcurrency': {
      input: { maxConcurrency: number }
      output: { intaker: IntakerBotInfo }
    }
    'workbench.copyIntakerSoul': {
      input?: Record<string, never>
      output: { ok: boolean; error: string | null }
    }
  }
  interface PluginPanelEvents {
    'workbench.rolesChanged': {
      roles: Record<RoleName, RoleRouting>
    }
    'workbench.cooldownsChanged': {
      cooldowns: Record<string, CooldownEntry>
    }
    'workbench.syncChanged': {
      remoteEnvironments: RemoteEnvironmentInfo[]
    }
    'workbench.intakerChanged': {
      intaker: IntakerBotInfo
    }
    'workbench.stateChanged': {
      state: WorkbenchState
    }
  }
}
