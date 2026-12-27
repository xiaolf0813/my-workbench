import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import {
  clearCandidateCooldown,
  defaultRolesConfig,
  launchOrchestrator,
  mergeRolesConfig,
  orcaRoot,
  queryAgentModels,
  queryInstalledAgents,
  readCooldowns,
  readRolesConfig,
  saveRoleConfig,
  validateRoleEntry
} from '../mcp/orca-core.mjs'
import type {
  CooldownEntry,
  InstalledAgentOption,
  LaunchOrchestratorResult,
  ModelOption,
  RoleName,
  RolePromptResult,
  RoleRouting,
  WorkbenchState
} from './protocol'

const FIXTURE_KEY = '__testFixture'

interface TestFixture {
  root?: string
  cooldownHours?: number
  roles?: Partial<Record<RoleName, unknown>>
  cooldowns?: Record<string, CooldownEntry>
  installedAgents?: InstalledAgentOption[]
  modelsByAgent?: Record<string, ModelOption[]>
  modelErrorsByAgent?: Record<string, string>
  catalogError?: string | null
  policyPresent?: boolean
  prompts?: Partial<Record<RoleName, string>>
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
          : []
      }))
  }
  return { modelsByAgent, modelErrorsByAgent }
}

async function readFixture(orca: OrcaWorkerApi): Promise<TestFixture | null> {
  const raw = await orca.storage.get(FIXTURE_KEY)
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  return raw as unknown as TestFixture
}

async function resolveFocusedWorkspaceTarget(orca: OrcaWorkerApi): Promise<{ selector: string; cwd?: string }> {
  try {
    const context = (await orca.host.call('workspace.readContext')) as { workspaceId?: string } | null
    const workspaceId = context?.workspaceId
    if (!workspaceId) return { selector: 'active' }
    const listed = (await orca.host.call('workspace.list')) as {
      workspaces?: Array<{ id: string; kind: 'worktree' | 'folder'; path: string }>
    }
    const ws = listed?.workspaces?.find((item) => item.id === workspaceId)
    if (!ws) return { selector: 'active' }
    const selector = ws.kind === 'folder' ? `folder:${ws.id}` : `path:${ws.path}`
    return { selector, cwd: ws.path }
  } catch {
    return { selector: 'active' }
  }
}

export default function activate(orca: OrcaWorkerApi): void {
  let cachedCatalog: CatalogCache | null = null

  async function loadCatalog(refresh: boolean): Promise<CatalogCache> {
    if (cachedCatalog && !refresh) return cachedCatalog
    try {
      const [rawAgents, rawModels] = await Promise.all([
        queryInstalledAgents(),
        queryAgentModels().catch(() => [])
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
      cachedCatalog = {
        installedAgents: [],
        modelsByAgent: {},
        modelErrorsByAgent: {},
        catalogError: message
      }
      return cachedCatalog
    }
  }

  orca.panels.handle('workbench.load', async (input): Promise<WorkbenchState> => {
    const fixture = await readFixture(orca)
    if (fixture) {
      const merged = mergeRolesConfig({
        version: 2,
        cooldownHours: fixture.cooldownHours,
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
        policyPresent: fixture.policyPresent ?? true
      }
    }

    const root = orcaRoot()
    const config = readRolesConfig(root)
    const cooldowns = readCooldowns(root) as Record<string, CooldownEntry>
    const catalog = await loadCatalog(Boolean(input?.refreshCatalog))
    return {
      root,
      cooldownHours: config.cooldownHours,
      roles: config.roles as Record<RoleName, RoleRouting>,
      cooldowns,
      installedAgents: catalog.installedAgents,
      modelsByAgent: catalog.modelsByAgent,
      modelErrorsByAgent: catalog.modelErrorsByAgent,
      catalogError: catalog.catalogError,
      policyPresent: existsSync(join(root, 'orchestrator.md'))
    }
  })

  orca.panels.handle('workbench.saveRole', async ({ role, config }) => {
    const validated = validateRoleEntry(role, config) as RoleRouting
    const fixture = await readFixture(orca)
    if (fixture) {
      const merged = mergeRolesConfig({ version: 2, roles: fixture.roles ?? {} })
      merged.roles[role] = validated
      const nextRoles = merged.roles as Record<RoleName, RoleRouting>
      await orca.storage.set(FIXTURE_KEY, { ...fixture, roles: nextRoles } as unknown as Record<string, never>)
      orca.panels.post('workbench.rolesChanged', { roles: nextRoles })
      return { roles: nextRoles }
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
      const merged = mergeRolesConfig({ version: 2, roles: fixture.roles ?? {} })
      merged.roles[role] = defaults
      const nextRoles = merged.roles as Record<RoleName, RoleRouting>
      await orca.storage.set(FIXTURE_KEY, { ...fixture, roles: nextRoles } as unknown as Record<string, never>)
      orca.panels.post('workbench.rolesChanged', { roles: nextRoles })
      return { roles: nextRoles }
    }

    const root = orcaRoot()
    const updated = saveRoleConfig(role, defaults, root)
    const nextRoles = updated.roles as Record<RoleName, RoleRouting>
    orca.panels.post('workbench.rolesChanged', { roles: nextRoles })
    return { roles: nextRoles }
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
        worktree: 'active',
        handle: chosenIdx >= 0 ? 'orca_session_id:mock-orchestrator' : null,
        error: chosenIdx >= 0 ? null : 'All orchestrator candidates are on cooldown.'
      }
    }

    const root = orcaRoot()
    const target = await resolveFocusedWorkspaceTarget(orca)
    const outcome = await launchOrchestrator({
      root,
      worktree: target.selector,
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
}
