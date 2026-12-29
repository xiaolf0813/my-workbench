import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import {
  buildIntakerSoulLoader,
  clearCandidateCooldown,
  copyTextToClipboard,
  DEFAULT_INTAKER_CONCURRENCY,
  defaultRolesConfig,
  INTAKER_BOT_NAME,
  isRuntimeUnavailableError,
  launchOrchestrator,
  mergeRolesConfig,
  normalizeIntakerConcurrency,
  orcaRoot,
  queryAgentModels,
  queryInstalledAgents,
  queryIntakerBot,
  queryRemoteEnvironments,
  readCooldowns,
  readRolesConfig,
  readSyncState,
  REMOTE_ORCA_FILES,
  saveIntakerConcurrency,
  saveRoleConfig,
  syncIntakerModel,
  syncToOrcaEnvironment,
  validateRoleEntry
} from '../mcp/orca-core.mjs'
import type {
  CooldownEntry,
  InstalledAgentOption,
  IntakerBotInfo,
  LaunchOrchestratorResult,
  ModelOption,
  RemoteEnvironmentInfo,
  RoleName,
  RolePromptResult,
  RoleRouting,
  SyncIntakerResult,
  SyncRecord,
  SyncRemoteResult,
  WorkbenchState,
  WorkspaceContextInfo
} from './protocol'

const FIXTURE_KEY = '__testFixture'
const REMOTE_READONLY_ERROR =
  'Remote workspaces use synced local config and are read-only. Switch to a local workspace to edit roles.'

interface TestFixture {
  root?: string
  cooldownHours?: number
  intakerMaxConcurrency?: number
  roles?: Partial<Record<RoleName, unknown>>
  cooldowns?: Record<string, CooldownEntry>
  installedAgents?: InstalledAgentOption[]
  modelsByAgent?: Record<string, ModelOption[]>
  modelErrorsByAgent?: Record<string, string>
  catalogError?: string | null
  catalogRetrying?: boolean
  policyPresent?: boolean
  prompts?: Partial<Record<RoleName, string>>
  workspace?: Partial<WorkspaceContextInfo>
  remoteEnvironments?: RemoteEnvironmentInfo[]
  intaker?: Partial<IntakerBotInfo>
}

function defaultIntakerInfo(maxConcurrency = DEFAULT_INTAKER_CONCURRENCY): IntakerBotInfo {
  return {
    present: false,
    name: INTAKER_BOT_NAME,
    agent: null,
    model: null,
    effort: null,
    maxConcurrency,
    soulLoader: buildIntakerSoulLoader(),
    soulFilePresent: true,
    error: null
  }
}

interface CatalogCache {
  installedAgents: InstalledAgentOption[]
  modelsByAgent: Record<string, ModelOption[]>
  modelErrorsByAgent: Record<string, string>
  catalogError: string | null
}

function normalizeModelCatalog(rawList: unknown[]): {
  modelsByAgent: Record<string, ModelOption[]>
  modelErrorsByAgent: Record<string, string>
} {
  const modelsByAgent: Record<string, ModelOption[]> = {}
  const modelErrorsByAgent: Record<string, string> = {}
  for (const entry of rawList) {
    if (!entry || typeof entry !== 'object') continue
    const rec = entry as { agent?: unknown; models?: unknown; error?: unknown }
    if (typeof rec.agent !== 'string') continue
    if (typeof rec.error === 'string' && rec.error.trim()) {
      modelErrorsByAgent[rec.agent] = rec.error.trim()
    }
    if (!Array.isArray(rec.models)) continue
    modelsByAgent[rec.agent] = rec.models
      .filter((m): m is Record<string, unknown> => Boolean(m && typeof m === 'object' && typeof (m as Record<string, unknown>).id === 'string'))
      .map((m) => ({
        id: String(m.id),
        label: typeof m.label === 'string' && m.label.trim() ? m.label : String(m.id),
        efforts: Array.isArray(m.efforts)
          ? m.efforts
              .filter((e): e is Record<string, unknown> => Boolean(e && typeof e === 'object' && typeof (e as Record<string, unknown>).value === 'string'))
              .map((e) => ({
                value: String(e.value),
                label: typeof e.label === 'string' && e.label.trim() ? e.label : String(e.value)
              }))
          : [],
        ...(typeof m.effortsKnown === 'boolean' ? { effortsKnown: m.effortsKnown } : {})
      }))
  }
  return { modelsByAgent, modelErrorsByAgent }
}

async function readFixture(orca: OrcaWorkerApi): Promise<TestFixture | null> {
  const raw = await orca.storage.get(FIXTURE_KEY)
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  return raw as unknown as TestFixture
}

function localWorkspaceContext(): WorkspaceContextInfo {
  return {
    mode: 'local',
    workspaceId: null,
    displayName: null,
    hostId: 'local',
    environmentId: null,
    environmentName: null,
    worktreeSelector: null,
    remoteInstalledAgents: null
  }
}

function matchRemoteEnv(
  hostId: string | null | undefined,
  remoteEnvs: RemoteEnvironmentInfo[]
): RemoteEnvironmentInfo | null {
  if (!hostId || hostId === 'local') return null
  if (hostId.startsWith('runtime:')) {
    const rid = hostId.slice('runtime:'.length)
    return remoteEnvs.find((e) => e.runtimeId === rid || e.id === rid) ?? null
  }
  if (hostId.startsWith('ssh:')) {
    const tid = hostId.slice('ssh:'.length)
    return remoteEnvs.find((e) => e.sshTargetId === tid || e.id === tid || e.name === tid) ?? null
  }
  return remoteEnvs.find((e) => e.id === hostId || e.name === hostId) ?? null
}

function attachSyncRecords(
  rawEnvs: Array<{
    id: string
    name: string
    platform: string | null
    runtimeId: string | null
    sshTargetId: string | null
    connectionDependency: string | null
  }>,
  root: string
): RemoteEnvironmentInfo[] {
  const state = readSyncState(root)
  return rawEnvs.map((env) => ({
    ...env,
    lastSync: ((state.targets[`env:${env.id}`] ?? state.targets[`env:${env.name}`]) as SyncRecord | undefined) ?? null
  }))
}

async function resolveFocusedWorkspaceTarget(
  orca: OrcaWorkerApi,
  remoteEnvs: RemoteEnvironmentInfo[] = []
): Promise<{ selector: string; cwd?: string; context: WorkspaceContextInfo }> {
  try {
    const context = (await orca.host.call('workspace.readContext')) as {
      workspaceId?: string
      displayName?: string
    } | null
    const workspaceId = context?.workspaceId
    if (!workspaceId) {
      return { selector: 'active', context: localWorkspaceContext() }
    }
    const listed = (await orca.host.call('workspace.list')) as {
      workspaces?: Array<{
        id: string
        kind: 'worktree' | 'folder'
        name?: string
        path: string
        hostId?: string | null
      }>
    }
    const ws = listed?.workspaces?.find((item) => item.id === workspaceId)
    if (!ws) {
      return {
        selector: 'active',
        context: {
          ...localWorkspaceContext(),
          workspaceId,
          displayName: context?.displayName ?? null
        }
      }
    }
    const selector = ws.kind === 'folder' ? `folder:${ws.id}` : `path:${ws.path}`
    const hostId = ws.hostId ?? 'local'
    const isRemote = Boolean(hostId && hostId !== 'local')
    const matchedEnv = isRemote ? matchRemoteEnv(hostId, remoteEnvs) : null
    return {
      selector,
      cwd: isRemote ? undefined : ws.path,
      context: {
        mode: isRemote ? 'remote' : 'local',
        workspaceId: ws.id,
        displayName: ws.name ?? context?.displayName ?? null,
        hostId,
        environmentId: matchedEnv?.id ?? null,
        environmentName: matchedEnv?.name ?? (isRemote ? hostId : null),
        worktreeSelector: selector,
        remoteInstalledAgents: null
      }
    }
  } catch {
    return { selector: 'active', context: localWorkspaceContext() }
  }
}

const MAX_RUNTIME_RETRY_ATTEMPTS = 15

function retryDelayMs(): number {
  const parsed = Number(process.env.MY_WORKBENCH_ORCA_RETRY_MS)
  if (Number.isFinite(parsed) && parsed >= 10 && parsed <= 30000) return parsed
  return 2000
}

let activeCleanup: (() => void) | null = null

export function deactivate(): void {
  activeCleanup?.()
  activeCleanup = null
}

export default function activate(orca: OrcaWorkerApi): void {
  activeCleanup?.()

  let cachedCatalog: CatalogCache | null = null
  let disposed = false
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  let retryAttempts = 0
  let retryInFlight = false

  function clearRetryTimer(): void {
    if (retryTimer) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
  }

  activeCleanup = () => {
    disposed = true
    clearRetryTimer()
  }

  async function loadCatalog(refresh: boolean): Promise<CatalogCache> {
    if (cachedCatalog && !refresh) return cachedCatalog
    try {
      const [rawAgents, rawModels] = await Promise.all([
        queryInstalledAgents(),
        queryAgentModels().catch((err) => {
          if (isRuntimeUnavailableError(err)) throw err
          return []
        })
      ])
      const installedAgents: InstalledAgentOption[] = rawAgents
        .filter((item): item is { id: string; name?: string; default?: boolean } => Boolean(item && typeof item.id === 'string'))
        .map((item) => ({
          id: item.id,
          name: typeof item.name === 'string' && item.name.trim() ? item.name : item.id,
          isDefault: item.default === true
        }))
      const { modelsByAgent, modelErrorsByAgent } = normalizeModelCatalog(rawModels)
      cachedCatalog = {
        installedAgents,
        modelsByAgent,
        modelErrorsByAgent,
        catalogError: null
      }
      return cachedCatalog
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      cachedCatalog = null
      return {
        installedAgents: [],
        modelsByAgent: {},
        modelErrorsByAgent: {},
        catalogError: message
      }
    }
  }

  async function buildLiveState(refreshCatalog: boolean): Promise<WorkbenchState> {
    const root = orcaRoot()
    const config = readRolesConfig(root)
    const cooldowns = readCooldowns(root) as Record<string, CooldownEntry>
    const [catalog, rawEnvs] = await Promise.all([
      loadCatalog(refreshCatalog),
      queryRemoteEnvironments()
    ])
    const remoteEnvironments = attachSyncRecords(rawEnvs, root)
    const target = await resolveFocusedWorkspaceTarget(orca, remoteEnvironments)
    const workspace = target.context
    if (workspace.mode === 'remote' && workspace.environmentId) {
      try {
        const remoteAgents = await queryInstalledAgents({ environment: workspace.environmentId })
        workspace.remoteInstalledAgents = remoteAgents
          .filter((item): item is { id: string } => Boolean(item && typeof item.id === 'string'))
          .map((item) => item.id)
      } catch {
        workspace.remoteInstalledAgents = null
      }
    }
    const intaker = await queryIntakerBot({
      root,
      cwd: target.cwd || process.cwd(),
      environment: workspace.mode === 'remote' ? workspace.environmentId ?? undefined : undefined
    })
    return {
      root,
      cooldownHours: config.cooldownHours,
      roles: config.roles as Record<RoleName, RoleRouting>,
      cooldowns,
      installedAgents: catalog.installedAgents,
      modelsByAgent: catalog.modelsByAgent,
      modelErrorsByAgent: catalog.modelErrorsByAgent,
      catalogError: catalog.catalogError,
      catalogRetrying: false,
      policyPresent: existsSync(join(root, 'orchestrator.md')),
      workspace,
      remoteEnvironments,
      intaker
    }
  }

  function scheduleRuntimeRetry(): boolean {
    if (disposed || retryAttempts >= MAX_RUNTIME_RETRY_ATTEMPTS) return false
    if (retryTimer || retryInFlight) return true
    retryTimer = setTimeout(() => {
      retryTimer = null
      if (disposed) return
      retryInFlight = true
      retryAttempts += 1
      void (async () => {
        let shouldReschedule = false
        try {
          const next = await buildLiveState(true)
          if (disposed) return
          if (next.catalogError && isRuntimeUnavailableError(next.catalogError)) {
            if (retryAttempts < MAX_RUNTIME_RETRY_ATTEMPTS) {
              shouldReschedule = true
            } else {
              orca.panels.post('workbench.stateChanged', { state: { ...next, catalogRetrying: false } })
            }
          } else {
            retryAttempts = 0
            clearRetryTimer()
            orca.panels.post('workbench.stateChanged', { state: { ...next, catalogRetrying: false } })
          }
        } finally {
          retryInFlight = false
          if (shouldReschedule && !disposed) {
            scheduleRuntimeRetry()
          }
        }
      })()
    }, retryDelayMs())
    return true
  }

  orca.panels.handle('workbench.load', async (input): Promise<WorkbenchState> => {
    const fixture = await readFixture(orca)
    if (fixture) {
      const merged = mergeRolesConfig({
        version: 2,
        cooldownHours: fixture.cooldownHours,
        intakerMaxConcurrency: fixture.intakerMaxConcurrency,
        roles: fixture.roles ?? {}
      })
      return {
        root: fixture.root ?? '~/.my-workbench/orca',
        cooldownHours: merged.cooldownHours,
        roles: merged.roles as Record<RoleName, RoleRouting>,
        cooldowns: fixture.cooldowns ?? {},
        installedAgents: fixture.installedAgents ?? [],
        modelsByAgent: fixture.modelsByAgent ?? {},
        modelErrorsByAgent: fixture.modelErrorsByAgent ?? {},
        catalogError: fixture.catalogError ?? null,
        catalogRetrying: fixture.catalogRetrying ?? false,
        policyPresent: fixture.policyPresent ?? true,
        workspace: { ...localWorkspaceContext(), ...(fixture.workspace ?? {}) },
        remoteEnvironments: fixture.remoteEnvironments ?? [],
        intaker: {
          ...defaultIntakerInfo(merged.intakerMaxConcurrency),
          ...(fixture.intaker ?? {}),
          maxConcurrency: fixture.intaker?.maxConcurrency ?? merged.intakerMaxConcurrency
        }
      }
    }

    if (input?.refreshCatalog) {
      clearRetryTimer()
      retryAttempts = 0
    }
    const state = await buildLiveState(Boolean(input?.refreshCatalog))
    if (state.catalogError && isRuntimeUnavailableError(state.catalogError)) {
      const retrying = scheduleRuntimeRetry()
      return { ...state, catalogRetrying: retrying }
    }
    retryAttempts = 0
    clearRetryTimer()
    return { ...state, catalogRetrying: false }
  })

  orca.panels.handle('workbench.saveRole', async ({ role, config }) => {
    const validated = validateRoleEntry(role, config) as RoleRouting
    const fixture = await readFixture(orca)
    if (fixture) {
      if (fixture.workspace?.mode === 'remote') {
        throw new Error(REMOTE_READONLY_ERROR)
      }
      const merged = mergeRolesConfig({ version: 2, roles: fixture.roles ?? {} })
      merged.roles[role] = validated
      const nextRoles = merged.roles as Record<RoleName, RoleRouting>
      await orca.storage.set(FIXTURE_KEY, { ...fixture, roles: nextRoles } as unknown as Record<string, never>)
      orca.panels.post('workbench.rolesChanged', { roles: nextRoles })
      return { roles: nextRoles }
    }

    const remoteEnvs = attachSyncRecords(await queryRemoteEnvironments(), orcaRoot())
    const target = await resolveFocusedWorkspaceTarget(orca, remoteEnvs)
    if (target.context.mode === 'remote') {
      throw new Error(REMOTE_READONLY_ERROR)
    }

    const root = orcaRoot()
    const updated = saveRoleConfig(role, validated, root)
    const nextRoles = updated.roles as Record<RoleName, RoleRouting>
    orca.panels.post('workbench.rolesChanged', { roles: nextRoles })
    return { roles: nextRoles }
  })

  orca.panels.handle('workbench.resetRole', async ({ role }) => {
    const defaults = defaultRolesConfig().roles[role] as RoleRouting
    const fixture = await readFixture(orca)
    if (fixture) {
      if (fixture.workspace?.mode === 'remote') {
        throw new Error(REMOTE_READONLY_ERROR)
      }
      const merged = mergeRolesConfig({ version: 2, roles: fixture.roles ?? {} })
      merged.roles[role] = defaults
      const nextRoles = merged.roles as Record<RoleName, RoleRouting>
      await orca.storage.set(FIXTURE_KEY, { ...fixture, roles: nextRoles } as unknown as Record<string, never>)
      orca.panels.post('workbench.rolesChanged', { roles: nextRoles })
      return { roles: nextRoles }
    }

    const remoteEnvs = attachSyncRecords(await queryRemoteEnvironments(), orcaRoot())
    const target = await resolveFocusedWorkspaceTarget(orca, remoteEnvs)
    if (target.context.mode === 'remote') {
      throw new Error(REMOTE_READONLY_ERROR)
    }

    const root = orcaRoot()
    const updated = saveRoleConfig(role, defaults, root)
    const nextRoles = updated.roles as Record<RoleName, RoleRouting>
    orca.panels.post('workbench.rolesChanged', { roles: nextRoles })
    return { roles: nextRoles }
  })

  orca.panels.handle('workbench.syncRemote', async ({ environmentId, worktreeSelector }): Promise<SyncRemoteResult> => {
    const fixture = await readFixture(orca)
    if (fixture) {
      const now = Date.now()
      const envs = (fixture.remoteEnvironments ?? []).map((env) => {
        if (env.id !== environmentId && env.name !== environmentId) return env
        return {
          ...env,
          lastSync: {
            key: `env:${env.id}`,
            label: env.name,
            mode: 'environment' as const,
            syncedAt: now,
            fileCount: REMOTE_ORCA_FILES.length,
            version: '0.14.0',
            remoteHome: '/home/dev',
            remoteOrcaRoot: '/home/dev/.my-workbench/orca',
            ok: true,
            error: null
          }
        }
      })
      const targetEnv = envs.find((env) => env.id === environmentId || env.name === environmentId)
      if (!targetEnv) {
        return {
          ok: false,
          mode: 'environment',
          environment: environmentId,
          label: environmentId,
          worktree: worktreeSelector ?? null,
          fileCount: 0,
          version: null,
          remoteHome: null,
          remoteOrcaRoot: null,
          syncedAt: now,
          error: `Unknown remote environment '${environmentId}'.`
        }
      }
      await orca.storage.set(FIXTURE_KEY, { ...fixture, remoteEnvironments: envs } as unknown as Record<string, never>)
      orca.panels.post('workbench.syncChanged', { remoteEnvironments: envs })
      return {
        ok: true,
        mode: 'environment',
        environment: targetEnv.id,
        label: targetEnv.name,
        worktree: worktreeSelector ?? null,
        fileCount: REMOTE_ORCA_FILES.length,
        version: '0.14.0',
        remoteHome: '/home/dev',
        remoteOrcaRoot: '/home/dev/.my-workbench/orca',
        syncedAt: now,
        error: null
      }
    }

    const root = orcaRoot()
    const rawEnvs = await queryRemoteEnvironments()
    const matched = rawEnvs.find((e) => e.id === environmentId || e.name === environmentId)
    const outcome = await syncToOrcaEnvironment({
      environment: environmentId,
      worktree: worktreeSelector,
      label: matched?.name ?? environmentId,
      root
    })
    const remoteEnvironments = attachSyncRecords(rawEnvs, root)
    orca.panels.post('workbench.syncChanged', { remoteEnvironments })
    return outcome as SyncRemoteResult
  })

  orca.panels.handle('workbench.clearCooldown', async ({ key }) => {
    const fixture = await readFixture(orca)
    if (fixture) {
      const next: Record<string, CooldownEntry> = key === 'all' ? {} : { ...(fixture.cooldowns ?? {}) }
      if (key !== 'all') delete next[key]
      await orca.storage.set(FIXTURE_KEY, { ...fixture, cooldowns: next } as unknown as Record<string, never>)
      orca.panels.post('workbench.cooldownsChanged', { cooldowns: next })
      return { cooldowns: next }
    }

    const root = orcaRoot()
    const next = clearCandidateCooldown(key, { root }) as Record<string, CooldownEntry>
    orca.panels.post('workbench.cooldownsChanged', { cooldowns: next })
    return { cooldowns: next }
  })

  orca.panels.handle('workbench.readPrompt', async ({ role }): Promise<RolePromptResult> => {
    const relLabel = role === 'orchestrator' ? 'orchestrator.md' : `roles/${role}.md`
    const fixture = await readFixture(orca)
    if (fixture) {
      return {
        role,
        path: `${fixture.root ?? '~/.my-workbench/orca'}/${relLabel}`,
        content: fixture.prompts?.[role] ?? `# ${role}\n\nSample prompt for ${role}.`,
        error: null
      }
    }

    const root = orcaRoot()
    const file = role === 'orchestrator' ? join(root, 'orchestrator.md') : join(root, 'roles', `${role}.md`)
    if (!existsSync(file)) {
      return {
        role,
        path: file,
        content: null,
        error: 'Prompt file not found. Run npx my-workbench --orca.'
      }
    }
    return {
      role,
      path: file,
      content: readFileSync(file, 'utf8'),
      error: null
    }
  })

  orca.panels.handle('workbench.launchOrchestrator', async (): Promise<LaunchOrchestratorResult> => {
    const fixture = await readFixture(orca)
    if (fixture) {
      const merged = mergeRolesConfig({ version: 2, roles: fixture.roles ?? {} })
      const cands = merged.roles.orchestrator.candidates
      const cooldowns = fixture.cooldowns ?? {}
      const fallbackAgent = fixture.installedAgents?.find((a) => a.isDefault)?.id ?? fixture.installedAgents?.[0]?.id ?? 'codex'
      const chosenIdx = cands.findIndex((c) => {
        const a = c.agent || fallbackAgent
        const cd = cooldowns[`${a}::${c.model || ''}`]
        return !cd || cd.expiresAt <= Date.now()
      })
      const chosen = chosenIdx >= 0 ? cands[chosenIdx] : cands[0]
      return {
        ok: chosenIdx >= 0,
        agent: chosen.agent || fallbackAgent,
        model: chosen.model || null,
        effort: chosen.effort || null,
        candidateIndex: chosenIdx >= 0 ? chosenIdx : 0,
        worktree: fixture.workspace?.worktreeSelector ?? 'active',
        handle: chosenIdx >= 0 ? 'orca_session_id:mock-orchestrator' : null,
        error: chosenIdx >= 0 ? null : 'All orchestrator candidates are on cooldown.'
      }
    }

    const root = orcaRoot()
    const remoteEnvs = attachSyncRecords(await queryRemoteEnvironments(), root)
    const target = await resolveFocusedWorkspaceTarget(orca, remoteEnvs)
    const outcome = await launchOrchestrator({
      root,
      worktree: target.selector,
      environment: target.context.environmentId ?? undefined,
      cwd: target.cwd || process.cwd()
    })
    return {
      ok: outcome.ok,
      agent: outcome.agent,
      model: outcome.model,
      effort: outcome.effort,
      candidateIndex: outcome.candidateIndex,
      worktree: outcome.worktree,
      handle: outcome.handle,
      error: outcome.ok ? null : outcome.stderr || outcome.stdout || `exit ${outcome.exitCode}`
    }
  })

  orca.panels.handle('workbench.syncIntakerModel', async (): Promise<SyncIntakerResult> => {
    const fixture = await readFixture(orca)
    if (fixture) {
      if (fixture.workspace?.mode === 'remote') {
        throw new Error(REMOTE_READONLY_ERROR)
      }
      const merged = mergeRolesConfig({ version: 2, roles: fixture.roles ?? {} })
      const cands = merged.roles.orchestrator.candidates
      const cooldowns = fixture.cooldowns ?? {}
      const fallbackAgent = fixture.installedAgents?.find((a) => a.isDefault)?.id ?? fixture.installedAgents?.[0]?.id ?? 'codex'
      const chosenIdx = cands.findIndex((c) => {
        const a = c.agent || fallbackAgent
        const cd = cooldowns[`${a}::${c.model || ''}`]
        return !cd || cd.expiresAt <= Date.now()
      })
      if (chosenIdx < 0) {
        const first = cands[0]
        return {
          ok: false,
          bot: INTAKER_BOT_NAME,
          agent: first.agent || fallbackAgent,
          model: first.model || null,
          effort: first.effort || null,
          candidateIndex: 0,
          error: 'All orchestrator candidates are on cooldown.'
        }
      }
      const chosen = cands[chosenIdx]
      const agent = chosen.agent || fallbackAgent
      const model = chosen.model || null
      const effort = chosen.effort || null
      const nextIntaker: IntakerBotInfo = {
        ...defaultIntakerInfo(merged.intakerMaxConcurrency),
        ...(fixture.intaker ?? {}),
        present: true,
        agent,
        model,
        effort,
        maxConcurrency: fixture.intaker?.maxConcurrency ?? merged.intakerMaxConcurrency,
        error: null
      }
      await orca.storage.set(FIXTURE_KEY, { ...fixture, intaker: nextIntaker } as unknown as Record<string, never>)
      orca.panels.post('workbench.intakerChanged', { intaker: nextIntaker })
      return {
        ok: true,
        bot: INTAKER_BOT_NAME,
        agent,
        model,
        effort,
        candidateIndex: chosenIdx,
        error: null
      }
    }

    const root = orcaRoot()
    const remoteEnvs = attachSyncRecords(await queryRemoteEnvironments(), root)
    const target = await resolveFocusedWorkspaceTarget(orca, remoteEnvs)
    if (target.context.mode === 'remote') {
      throw new Error(REMOTE_READONLY_ERROR)
    }
    const outcome = (await syncIntakerModel({
      root,
      cwd: target.cwd || process.cwd()
    })) as SyncIntakerResult
    if (outcome.ok) {
      const nextIntaker = await queryIntakerBot({ root, cwd: target.cwd || process.cwd() })
      orca.panels.post('workbench.intakerChanged', { intaker: nextIntaker })
    }
    return outcome
  })

  orca.panels.handle('workbench.saveIntakerConcurrency', async ({ maxConcurrency }) => {
    const nextConcurrency = normalizeIntakerConcurrency(maxConcurrency)
    const fixture = await readFixture(orca)
    if (fixture) {
      if (fixture.workspace?.mode === 'remote') {
        throw new Error(REMOTE_READONLY_ERROR)
      }
      const nextIntaker: IntakerBotInfo = {
        ...defaultIntakerInfo(nextConcurrency),
        ...(fixture.intaker ?? {}),
        maxConcurrency: nextConcurrency
      }
      await orca.storage.set(FIXTURE_KEY, {
        ...fixture,
        intakerMaxConcurrency: nextConcurrency,
        intaker: nextIntaker
      } as unknown as Record<string, never>)
      orca.panels.post('workbench.intakerChanged', { intaker: nextIntaker })
      return { intaker: nextIntaker }
    }

    const root = orcaRoot()
    const remoteEnvs = attachSyncRecords(await queryRemoteEnvironments(), root)
    const target = await resolveFocusedWorkspaceTarget(orca, remoteEnvs)
    if (target.context.mode === 'remote') {
      throw new Error(REMOTE_READONLY_ERROR)
    }
    saveIntakerConcurrency(nextConcurrency, root)
    const nextIntaker = await queryIntakerBot({ root, cwd: target.cwd || process.cwd() })
    orca.panels.post('workbench.intakerChanged', { intaker: nextIntaker })
    return { intaker: nextIntaker }
  })

  orca.panels.handle('workbench.copyIntakerSoul', async () => {
    const fixture = await readFixture(orca)
    if (fixture) {
      return { ok: true, error: null }
    }
    return copyTextToClipboard(buildIntakerSoulLoader())
  })
}
