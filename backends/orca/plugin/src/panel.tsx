import {
  atom,
  Badge,
  Box,
  Button,
  Callout,
  Code,
  EmptyState,
  Grid,
  Heading,
  IconButton,
  List,
  ListItem,
  Markdown,
  on,
  plugin,
  read,
  RelativeTime,
  Row,
  Select,
  Separator,
  set,
  Spinner,
  Stack,
  Text,
  type PanelContext
} from 'orca'
import type {
  CandidateConfig,
  CooldownEntry,
  EffortOption,
  InstalledAgentOption,
  ModelOption,
  RemoteEnvironmentInfo,
  RoleName,
  RolePromptResult,
  RoleRouting,
  WorkbenchState
} from './protocol'

const DEFAULT_VALUE = '__default__'
const MAX_CANDIDATES = 5
const MAX_MARKDOWN_CHUNK_CHARS = 10000

const ROLE_ORDER: readonly RoleName[] = [
  'orchestrator',
  'developer',
  'explorer',
  'oracle',
  'driver',
  'ui',
  'librarian',
  'visual',
  'intake'
]

const ROLE_HINTS: Record<RoleName, string> = {
  orchestrator: 'Primary coordinator · any direct Orca chat also acts as Orchestrator',
  developer: 'Scoped logic, state/API wiring, backend, tests & pattern UI updates',
  explorer: 'Codebase search & dependency tracing',
  oracle: 'Architecture decisions, risk review & retrospectives',
  driver: 'Independent acceptance checks',
  ui: 'Design mockups, specs & high-fidelity UI presentation code',
  librarian: 'External docs & versioned API lookups',
  visual: 'Media analysis & live screen capture',
  intake: 'Organize raw input into queued tasks'
}

const selectedRole = atom<RoleName | null>('selectedRole', null, { persist: 'plugin' })
const stateAtom = atom<WorkbenchState | null>(null)
const loadingAtom = atom(true)
const savingRoleAtom = atom<RoleName | null>(null)
const launchingAtom = atom(false)
const syncingEnvAtom = atom<string | null>(null)
const toastAtom = atom<{ tone: 'success' | 'danger' | 'neutral'; text: string } | null>(null)
const promptCacheAtom = atom<Record<string, RolePromptResult>>({})
const promptLoadingAtom = atom(false)

function candidatesOf(role: RoleName, state: WorkbenchState | null): CandidateConfig[] {
  const list = state?.roles[role]?.candidates
  return list && list.length > 0 ? list : [{ agent: '', model: '', effort: '' }]
}

function splitLongPiece(piece: string, maxChars: number): string[] {
  if (piece.length <= maxChars) return [piece]
  const paragraphs = piece.split(/\n{2,}/)
  const chunks: string[] = []
  let current = ''
  for (const para of paragraphs) {
    if (para.length > maxChars) {
      if (current) {
        chunks.push(current)
        current = ''
      }
      for (let i = 0; i < para.length; i += maxChars) {
        chunks.push(para.slice(i, i + maxChars))
      }
      continue
    }
    const candidate = current ? `${current}\n\n${para}` : para
    if (candidate.length > maxChars && current) {
      chunks.push(current)
      current = para
    } else {
      current = candidate
    }
  }
  if (current) chunks.push(current)
  return chunks
}

function splitMarkdownSections(content: string, maxChars = MAX_MARKDOWN_CHUNK_CHARS): string[] {
  const normalized = content.replace(/\r\n/g, '\n').trim()
  if (!normalized) return []
  if (normalized.length <= maxChars) return [normalized]

  const sections = normalized.split(/\n(?=## )/)
  const chunks: string[] = []
  let current = ''
  for (const section of sections) {
    for (const part of splitLongPiece(section, maxChars)) {
      const candidate = current ? `${current}\n\n${part}` : part
      if (candidate.length > maxChars && current) {
        chunks.push(current)
        current = part
      } else {
        current = candidate
      }
    }
  }
  if (current) chunks.push(current)
  return chunks
}

async function loadState(refreshCatalog = false): Promise<void> {
  set(loadingAtom, true)
  try {
    const next = await plugin.request('workbench.load', { refreshCatalog })
    set(stateAtom, next)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    set(toastAtom, { tone: 'danger', text: `Load failed: ${message}` })
  } finally {
    set(loadingAtom, false)
  }
}

async function loadRolePrompt(role: RoleName, force = false): Promise<void> {
  const cached = read(promptCacheAtom)
  if (!force && cached[role]) return
  set(promptLoadingAtom, true)
  try {
    const result = await plugin.request('workbench.readPrompt', { role })
    set(promptCacheAtom, { ...read(promptCacheAtom), [role]: result })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    set(promptCacheAtom, {
      ...read(promptCacheAtom),
      [role]: {
        role,
        path: role === 'orchestrator' ? 'orchestrator.md' : `roles/${role}.md`,
        content: null,
        error: `Failed to load prompt: ${message}`
      }
    })
  } finally {
    set(promptLoadingAtom, false)
  }
}

function openRole(role: RoleName): void {
  set(selectedRole, role)
  set(toastAtom, null)
  void loadRolePrompt(role)
}

function backToList(): void {
  set(selectedRole, null)
  set(toastAtom, null)
}

async function persistRoleCandidates(role: RoleName, candidates: CandidateConfig[]): Promise<void> {
  const prev = read(stateAtom)
  if (prev) {
    set(stateAtom, {
      ...prev,
      roles: { ...prev.roles, [role]: { candidates } }
    })
  }
  set(savingRoleAtom, role)
  try {
    const res = await plugin.request('workbench.saveRole', { role, config: { candidates } })
    const latest = read(stateAtom)
    if (latest) set(stateAtom, { ...latest, roles: res.roles })
    set(toastAtom, { tone: 'success', text: `Saved ${role}` })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    set(toastAtom, { tone: 'danger', text: message })
    void loadState(false)
  } finally {
    set(savingRoleAtom, null)
  }
}

function updateCandidate(role: RoleName, index: number, patch: Partial<CandidateConfig>): void {
  const next = candidatesOf(role, read(stateAtom)).map((item, idx) =>
    idx === index ? { ...item, ...patch } : item
  )
  void persistRoleCandidates(role, next)
}

function addFallback(role: RoleName): void {
  const current = candidatesOf(role, read(stateAtom))
  if (current.length >= MAX_CANDIDATES) return
  void persistRoleCandidates(role, [...current, { agent: '', model: '', effort: '' }])
}

function removeCandidate(role: RoleName, index: number): void {
  const current = candidatesOf(role, read(stateAtom))
  if (current.length <= 1) return
  void persistRoleCandidates(
    role,
    current.filter((_, idx) => idx !== index)
  )
}

function moveCandidate(role: RoleName, index: number, delta: -1 | 1): void {
  const current = candidatesOf(role, read(stateAtom))
  const target = index + delta
  if (target < 0 || target >= current.length) return
  const next = current.slice()
  const [moved] = next.splice(index, 1)
  next.splice(target, 0, moved)
  void persistRoleCandidates(role, next)
}

async function resetRole(role: RoleName): Promise<void> {
  set(savingRoleAtom, role)
  try {
    const res = await plugin.request('workbench.resetRole', { role })
    const latest = read(stateAtom)
    if (latest) set(stateAtom, { ...latest, roles: res.roles })
    set(toastAtom, { tone: 'neutral', text: `Reset ${role}` })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    set(toastAtom, { tone: 'danger', text: message })
  } finally {
    set(savingRoleAtom, null)
  }
}

async function clearCooldown(key: string): Promise<void> {
  try {
    const res = await plugin.request('workbench.clearCooldown', { key })
    const latest = read(stateAtom)
    if (latest) set(stateAtom, { ...latest, cooldowns: res.cooldowns })
    set(toastAtom, { tone: 'neutral', text: key === 'all' ? 'Cleared all cooldowns' : `Cleared ${key}` })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    set(toastAtom, { tone: 'danger', text: message })
  }
}

async function launchOrchestratorSession(): Promise<void> {
  set(launchingAtom, true)
  set(toastAtom, null)
  try {
    const res = await plugin.request('workbench.launchOrchestrator', {})
    if (!res.ok) {
      set(toastAtom, { tone: 'danger', text: `Launch failed: ${res.error ?? 'unknown error'}` })
      return
    }
    const detail = [res.agent, res.model, res.effort].filter(Boolean).join(' · ')
    const fb = typeof res.candidateIndex === 'number' && res.candidateIndex > 0 ? ` (#${res.candidateIndex + 1})` : ''
    set(toastAtom, { tone: 'success', text: `Launched ${detail}${fb}` })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    set(toastAtom, { tone: 'danger', text: `Launch failed: ${message}` })
  } finally {
    set(launchingAtom, false)
  }
}

function effectiveAgentId(agent: string, installed: InstalledAgentOption[]): string {
  if (agent) return agent
  return installed.find((a) => a.isDefault)?.id ?? installed[0]?.id ?? ''
}

function cooldownForCandidate(
  cand: CandidateConfig,
  installed: InstalledAgentOption[],
  cooldowns: Record<string, CooldownEntry>
): CooldownEntry | null {
  const resolved = effectiveAgentId(cand.agent, installed)
  if (!resolved) return null
  return cooldowns[`${resolved}::${cand.model || ''}`] ?? null
}

function shortModelLabel(agentId: string, modelId: string, modelsByAgent: Record<string, ModelOption[]>): string {
  if (!modelId) return ''
  const found = (modelsByAgent[agentId] ?? []).find((m) => m.id === modelId)
  return found?.label ?? modelId
}

function formatCandidateSummary(
  cand: CandidateConfig,
  installed: InstalledAgentOption[],
  modelsByAgent: Record<string, ModelOption[]>
): string {
  const cli = cand.agent || 'Default CLI'
  const resolved = effectiveAgentId(cand.agent, installed)
  const model = shortModelLabel(resolved, cand.model, modelsByAgent)
  const parts = [cli]
  if (model) parts.push(model)
  if (cand.effort) parts.push(cand.effort)
  return parts.join(' · ')
}

function roleBadgeMeta(
  cfg: RoleRouting | undefined,
  installed: InstalledAgentOption[],
  modelsByAgent: Record<string, ModelOption[]>,
  cooldowns: Record<string, CooldownEntry>
): { label: string; tone: 'neutral' | 'accent' | 'warning'; fallbackCount: number } {
  const cands = cfg?.candidates?.length ? cfg.candidates : [{ agent: '', model: '', effort: '' }]
  const primary = cands[0]
  const fallbackCount = Math.max(0, cands.length - 1)
  const isPinned = cands.some((c) => Boolean(c.agent || c.model))
  const primaryCd = cooldownForCandidate(primary, installed, cooldowns)
  if (primaryCd) {
    const active = cands.find((c) => !cooldownForCandidate(c, installed, cooldowns))
    return {
      label: active
        ? `Cooldown → ${formatCandidateSummary(active, installed, modelsByAgent)}`
        : 'All on cooldown',
      tone: 'warning',
      fallbackCount
    }
  }
  return {
    label: formatCandidateSummary(primary, installed, modelsByAgent),
    tone: isPinned ? 'accent' : 'neutral',
    fallbackCount
  }
}

function buildAgentOptions(installed: InstalledAgentOption[], current: string) {
  const options = [{ value: DEFAULT_VALUE, label: 'Default CLI' }]
  const seen = new Set<string>()
  for (const item of installed) {
    seen.add(item.id)
    options.push({
      value: item.id,
      label: item.isDefault ? `${item.name} (default)` : item.name
    })
  }
  if (current && !seen.has(current)) {
    options.push({ value: current, label: `${current} (saved)` })
  }
  return options
}

function buildModelOptions(models: ModelOption[], current: string) {
  const options = [{ value: DEFAULT_VALUE, label: 'CLI default model' }]
  const seen = new Set<string>()
  for (const m of models) {
    seen.add(m.id)
    options.push({ value: m.id, label: m.label })
  }
  if (current && !seen.has(current)) {
    options.push({ value: current, label: `${current} (saved)` })
  }
  return options
}

const UNKNOWN_OPENCODE_FALLBACK_EFFORTS: EffortOption[] = [
  { value: 'none', label: 'None' },
  { value: 'minimal', label: 'Minimal' },
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
  { value: 'xhigh', label: 'XHigh' },
  { value: 'max', label: 'Max' }
]

const UNKNOWN_GENERIC_FALLBACK_EFFORTS: EffortOption[] = [
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
  { value: 'max', label: 'Max' }
]

function buildEffortOptions(models: ModelOption[], modelId: string, current: string, agentId?: string) {
  const options = [{ value: DEFAULT_VALUE, label: 'Default' }]
  if (!modelId) return options
  const model = models.find((m) => m.id === modelId)
  const sourceEfforts = model?.efforts?.length
    ? model.efforts
    : model && model.effortsKnown === false
      ? (agentId === 'opencode' ? UNKNOWN_OPENCODE_FALLBACK_EFFORTS : UNKNOWN_GENERIC_FALLBACK_EFFORTS)
      : []
  const seen = new Set<string>()
  for (const e of sourceEfforts) {
    if (seen.has(e.value)) continue
    seen.add(e.value)
    options.push({ value: e.value, label: e.label })
  }
  if (current && !seen.has(current)) {
    options.push({ value: current, label: `${current} (saved)` })
  }
  return options
}

async function syncRemoteEnvironment(envId: string, worktreeSelector?: string): Promise<void> {
  set(syncingEnvAtom, envId)
  set(toastAtom, null)
  try {
    const reqInput = worktreeSelector
      ? { environmentId: envId, worktreeSelector }
      : { environmentId: envId }
    const res = await plugin.request(
      'workbench.syncRemote',
      reqInput,
      { timeoutMs: 90000 }
    )
    if (!res.ok) {
      set(toastAtom, { tone: 'danger', text: `Sync failed: ${res.error ?? 'unknown error'}` })
      return
    }
    set(toastAtom, { tone: 'success', text: `Synced ${res.fileCount} files to ${res.label}` })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    set(toastAtom, { tone: 'danger', text: `Sync failed: ${message}` })
  } finally {
    set(syncingEnvAtom, null)
  }
}

function findMissingRemoteAgents(state: WorkbenchState): string[] {
  const remoteAgents = state.workspace.remoteInstalledAgents
  if (!remoteAgents) return []
  const available = new Set(remoteAgents)
  const missing = new Set<string>()
  for (const role of ROLE_ORDER) {
    for (const cand of state.roles[role]?.candidates ?? []) {
      if (cand.agent && !available.has(cand.agent)) missing.add(cand.agent)
    }
  }
  return Array.from(missing)
}

function findEnvForWorkspace(state: WorkbenchState): RemoteEnvironmentInfo | null {
  const { environmentId, environmentName } = state.workspace
  if (!environmentId && !environmentName) return null
  return (
    state.remoteEnvironments.find(
      (e) => (environmentId && e.id === environmentId) || (environmentName && e.name === environmentName)
    ) ?? null
  )
}

export function setup(ctx: PanelContext): void {
  let lastWorkspaceId: string | null | undefined = undefined
  ctx.subscriptions.push(
    plugin.on('workbench.rolesChanged', ({ roles }) => {
      const prev = read(stateAtom)
      if (prev) set(stateAtom, { ...prev, roles })
    }),
    plugin.on('workbench.cooldownsChanged', ({ cooldowns }) => {
      const prev = read(stateAtom)
      if (prev) set(stateAtom, { ...prev, cooldowns })
    }),
    plugin.on('workbench.syncChanged', ({ remoteEnvironments }) => {
      const prev = read(stateAtom)
      if (prev) set(stateAtom, { ...prev, remoteEnvironments })
    }),
    plugin.on('workbench.stateChanged', ({ state }) => {
      set(stateAtom, state)
    }),
    on('workspace.changed', ({ context }) => {
      const nextId = context?.workspaceId ?? null
      if (lastWorkspaceId === undefined) {
        lastWorkspaceId = nextId
        return
      }
      if (nextId !== lastWorkspaceId) {
        lastWorkspaceId = nextId
        void loadState(false)
      }
    })
  )

  void loadState(false)
  const currentRole = read(selectedRole)
  if (currentRole) {
    void loadRolePrompt(currentRole)
  }
}

function CatalogStatusCallout(state: WorkbenchState, loading: boolean) {
  if (state.catalogRetrying) {
    return (
      <Callout tone="neutral" title="Waiting for Orca runtime" icon="info">
        <Row justify="between" align="center" gap="xs">
          <Box direction="row" gap="xs" align="center" grow minWidth={0}>
            <Box shrink={false} align="center" justify="center">
              <Spinner label="Waiting for Orca runtime" labelHidden />
            </Box>
            <Text size="xs">Orca is still starting up. Retrying automatically...</Text>
          </Box>
          <Box shrink={false}>
            <Button size="xs" variant="outline" disabled={loading} onPress={() => void loadState(true)}>
              Retry now
            </Button>
          </Box>
        </Row>
      </Callout>
    )
  }
  if (state.catalogError) {
    return (
      <Callout tone="warning" title="CLI catalog unavailable" icon="warning">
        <Stack gap="xs">
          <Text size="xs">{state.catalogError}</Text>
          <Row justify="end">
            <Button size="xs" variant="outline" disabled={loading} onPress={() => void loadState(true)}>
              Retry
            </Button>
          </Row>
        </Stack>
      </Callout>
    )
  }
  return null
}

function RemoteModeBanner(state: WorkbenchState, syncingEnv: string | null) {
  const env = findEnvForWorkspace(state)
  const envId = state.workspace.environmentId ?? env?.id ?? null
  const envName = state.workspace.environmentName ?? env?.name ?? 'Remote host'
  const lastSync = env?.lastSync ?? null
  const missingAgents = findMissingRemoteAgents(state)
  const busy = Boolean(syncingEnv && envId && syncingEnv === envId)

  return (
    <Callout tone="accent" title={`Remote · ${envName}`} icon="cloud">
      <Stack gap="xs">
        <Row justify="between" align="center" gap="xs" wrap>
          <Box direction="column" grow minWidth={0}>
            <Text size="xs">
              Read-only on remote · synced from local.{' '}
              {lastSync?.ok ? (
                <>
                  Last sync: <RelativeTime at={lastSync.syncedAt} />
                </>
              ) : lastSync && !lastSync.ok ? (
                'Last sync failed.'
              ) : (
                'Not synced yet.'
              )}
            </Text>
          </Box>
          <Box direction="row" gap="xs" align="center" shrink={false}>
            {busy ? (
              <Box shrink={false} align="center" justify="center">
                <Spinner label={`Syncing ${envName}`} labelHidden />
              </Box>
            ) : null}
            <Button
              size="xs"
              variant="solid"
              tone="accent"
              icon={busy ? undefined : 'upload'}
              disabled={!envId || !state.policyPresent || busy}
              onPress={() => {
                if (envId) void syncRemoteEnvironment(envId, state.workspace.worktreeSelector ?? undefined)
              }}
            >
              {busy ? 'Syncing...' : 'Sync from local'}
            </Button>
          </Box>
        </Row>
        {lastSync && !lastSync.ok && lastSync.error ? (
          <Text tone="warning" size="xs">{lastSync.error}</Text>
        ) : null}
        {missingAgents.length > 0 ? (
          <Text tone="warning" size="xs">
            Missing on remote: {missingAgents.join(', ')}
          </Text>
        ) : null}
      </Stack>
    </Callout>
  )
}

function ReadOnlyCandidatesSection(role: RoleName, state: WorkbenchState) {
  const candidates = candidatesOf(role, state)
  return (
    <Stack gap="xs">
      {candidates.map((cand, index) => (
        <Box
          key={`${role}-ro-${index}`}
          direction="column"
          gap="xs"
          padding="sm"
          border
          radius="md"
          background="card"
        >
          <Row justify="between" align="center" gap="xs">
            <Row gap="xs" align="center">
              <Badge tone={index === 0 ? 'accent' : 'neutral'}>{`#${index + 1}`}</Badge>
              <Text size="xs" weight="medium">
                {index === 0 ? 'Primary' : `Fallback ${index}`}
              </Text>
            </Row>
            <Text size="xs">
              {formatCandidateSummary(cand, state.installedAgents, state.modelsByAgent)}
            </Text>
          </Row>
        </Box>
      ))}
    </Stack>
  )
}

function RemoteSyncSection(state: WorkbenchState, syncingEnv: string | null) {
  if (state.remoteEnvironments.length === 0) return null
  return (
    <Stack gap="xs">
      <Separator />
      <Row justify="between" align="center" gap="xs">
        <Heading level={3}>Remote sync</Heading>
        <Text muted size="xs">Read-only on remote</Text>
      </Row>
      {state.remoteEnvironments.map((env) => {
        const busy = syncingEnv === env.id
        const lastSync = env.lastSync
        return (
          <Box
            key={env.id}
            direction="column"
            gap="xs"
            padding="sm"
            border
            radius="md"
            background="card"
          >
            <Row justify="between" align="center" gap="xs">
              <Box direction="column" gap="xs" grow minWidth={0}>
                <Row gap="xs" align="center">
                  <Text size="xs" weight="medium">{env.name}</Text>
                  {env.platform ? <Badge tone="neutral">{env.platform}</Badge> : null}
                </Row>
                <Text muted size="xs">
                  {lastSync?.ok ? (
                    <>
                      Synced <RelativeTime at={lastSync.syncedAt} />
                    </>
                  ) : lastSync && !lastSync.ok ? (
                    `Failed: ${lastSync.error ?? 'sync error'}`
                  ) : (
                    'Not synced'
                  )}
                </Text>
              </Box>
              <Box direction="row" gap="xs" align="center" shrink={false}>
                {busy ? (
                  <Box shrink={false} align="center" justify="center">
                    <Spinner label={`Syncing ${env.name}`} labelHidden />
                  </Box>
                ) : null}
                <Button
                  size="xs"
                  variant="outline"
                  icon={busy ? undefined : 'upload'}
                  disabled={!state.policyPresent || Boolean(syncingEnv)}
                  onPress={() => void syncRemoteEnvironment(env.id)}
                >
                  {busy ? 'Syncing...' : 'Sync'}
                </Button>
              </Box>
            </Row>
          </Box>
        )
      })}
    </Stack>
  )
}

function RoleConfigSection(role: RoleName, state: WorkbenchState, savingRole: RoleName | null) {
  const candidates = candidatesOf(role, state)
  const busy = savingRole === role

  return (
    <Stack gap="xs">
      {candidates.map((cand, index) => {
        const resolvedAgent = effectiveAgentId(cand.agent, state.installedAgents)
        const hasModelEntry = Boolean(resolvedAgent && resolvedAgent in state.modelsByAgent)
        const models = resolvedAgent ? state.modelsByAgent[resolvedAgent] ?? [] : []
        const modelError = resolvedAgent ? state.modelErrorsByAgent[resolvedAgent] : undefined
        const modelUnsupported = Boolean(resolvedAgent && !hasModelEntry && state.installedAgents.length > 0)
        const agentOptions = buildAgentOptions(state.installedAgents, cand.agent)
        const modelOptions = buildModelOptions(models, cand.model)
        const effortOptions = buildEffortOptions(models, cand.model, cand.effort, resolvedAgent)
        const hasEfforts = effortOptions.length > 1
        const cd = cooldownForCandidate(cand, state.installedAgents, state.cooldowns)

        return (
          <Box
            key={`${role}-${index}`}
            direction="column"
            gap="xs"
            padding="sm"
            border={cd ? 'warning' : true}
            radius="md"
            background="muted"
          >
            <Row justify="between" align="center" gap="xs">
              <Row gap="xs" align="center">
                <Badge tone={index === 0 ? 'accent' : 'neutral'}>
                  {index === 0 ? 'Primary' : `Fallback #${index + 1}`}
                </Badge>
                {cd ? <Badge tone="warning">Cooldown</Badge> : null}
              </Row>

              {candidates.length > 1 ? (
                <Row gap="xs" align="center">
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={index === 0 || busy}
                    tooltip="Move higher priority"
                    onPress={() => moveCandidate(role, index, -1)}
                  >
                    ↑
                  </Button>
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={index === candidates.length - 1 || busy}
                    tooltip="Move lower priority"
                    onPress={() => moveCandidate(role, index, 1)}
                  >
                    ↓
                  </Button>
                  <IconButton
                    icon="delete"
                    label={`Remove candidate ${index + 1}`}
                    tooltip="Remove fallback"
                    size="xs"
                    variant="ghost"
                    tone="danger"
                    disabled={busy}
                    onPress={() => removeCandidate(role, index)}
                  />
                </Row>
              ) : null}
            </Row>

            {modelUnsupported && !cand.model ? (
              <Stack gap="xs">
                <Select
                  label="CLI"
                  value={cand.agent || DEFAULT_VALUE}
                  options={agentOptions}
                  onChange={(value) => {
                    const nextAgent = value === DEFAULT_VALUE ? '' : value
                    updateCandidate(role, index, { agent: nextAgent, model: '', effort: '' })
                  }}
                />
                <Text muted size="xs">
                  Uses {resolvedAgent}&apos;s own default model (Orca does not pass --model for {resolvedAgent}
                  {resolvedAgent === 'opencode2' ? '; pick OpenCode for per-role models' : ''}).
                </Text>
              </Stack>
            ) : (
              <Stack gap="xs">
                <Grid columns={3} gap="xs">
                  <Select
                    label="CLI"
                    value={cand.agent || DEFAULT_VALUE}
                    options={agentOptions}
                    onChange={(value) => {
                      const nextAgent = value === DEFAULT_VALUE ? '' : value
                      updateCandidate(role, index, { agent: nextAgent, model: '', effort: '' })
                    }}
                  />
                  <Select
                    label="Model"
                    value={cand.model || DEFAULT_VALUE}
                    options={modelOptions}
                    onChange={(value) => {
                      const nextModel = value === DEFAULT_VALUE ? '' : value
                      updateCandidate(role, index, { model: nextModel, effort: '' })
                    }}
                  />
                  <Select
                    label="Effort"
                    value={cand.effort || DEFAULT_VALUE}
                    options={effortOptions}
                    disabled={!cand.model || !hasEfforts}
                    onChange={(value) => {
                      const nextEffort = value === DEFAULT_VALUE ? '' : value
                      updateCandidate(role, index, { effort: nextEffort })
                    }}
                  />
                </Grid>

                {modelError ? (
                  <Text tone="warning" size="xs">{modelError}</Text>
                ) : null}
              </Stack>
            )}
          </Box>
        )
      })}

      <Row justify="between" align="center" gap="xs">
        <Button
          size="xs"
          variant="outline"
          icon="add"
          disabled={candidates.length >= MAX_CANDIDATES || busy}
          onPress={() => addFallback(role)}
        >
          Add fallback
        </Button>
        <Button
          size="xs"
          variant="ghost"
          disabled={busy}
          onPress={() => void resetRole(role)}
        >
          Reset
        </Button>
      </Row>
    </Stack>
  )
}

function PromptSection(role: RoleName, prompt: RolePromptResult | undefined, promptLoading: boolean) {
  const filename = role === 'orchestrator' ? 'orchestrator.md' : `roles/${role}.md`
  const chunks = prompt?.content ? splitMarkdownSections(prompt.content) : []

  return (
    <Stack gap="xs">
      <Row justify="between" align="center" gap="xs">
        <Heading level={3}>Prompt</Heading>
        <Code>{filename}</Code>
      </Row>
      <Box direction="column" gap="sm" padding="sm" border radius="md" background="card">
        {promptLoading && !prompt ? (
          <Row gap="sm" align="center">
            <Spinner label="Loading prompt" />
            <Text muted size="xs">Loading role prompt...</Text>
          </Row>
        ) : prompt?.error ? (
          <Text tone="warning" size="xs">{prompt.error}</Text>
        ) : chunks.length > 0 ? (
          chunks.map((chunk, idx) => <Markdown key={`${role}-md-${idx}`} content={chunk} />)
        ) : (
          <Text muted size="xs">No prompt content available.</Text>
        )}
      </Box>
    </Stack>
  )
}

export default function Panel() {
  const state = read(stateAtom)
  const loading = read(loadingAtom)
  const savingRole = read(savingRoleAtom)
  const launching = read(launchingAtom)
  const syncingEnv = read(syncingEnvAtom)
  const toast = read(toastAtom)
  const role = read(selectedRole)
  const promptCache = read(promptCacheAtom)
  const promptLoading = read(promptLoadingAtom)
  const isRemote = state?.workspace?.mode === 'remote'

  const toastBar = toast ? (
    <Row justify="between" align="center">
      <Text tone={toast.tone} size="xs">{toast.text}</Text>
      <IconButton
        icon="close"
        label="Dismiss notice"
        size="xs"
        variant="ghost"
        onPress={() => set(toastAtom, null)}
      />
    </Row>
  ) : null

  if (role) {
    return (
      <Box direction="column" height="100%" gap="sm">
        <Box direction="column" gap="xs" shrink={false}>
          <Row justify="between" align="center" gap="xs">
            <Row gap="xs" align="center">
              <Button size="xs" variant="ghost" onPress={backToList}>
                ← Roles
              </Button>
              <Heading level={2}>{role}</Heading>
            </Row>
            <Row gap="xs" align="center">
              {role === 'orchestrator' ? (
                <Button
                  size="xs"
                  variant="solid"
                  tone="accent"
                  icon="play"
                  tooltip="Launch the configured Orchestrator in the focused workspace (any direct Orca chat also works)"
                  disabled={launching || !state?.policyPresent}
                  onPress={launchOrchestratorSession}
                >
                  {launching ? 'Launching...' : 'Launch'}
                </Button>
              ) : null}
              <IconButton
                icon="refresh"
                label="Refresh"
                tooltip="Refresh installed CLIs, models and prompt"
                size="xs"
                variant="ghost"
                disabled={loading || promptLoading}
                onPress={() => {
                  void loadState(true)
                  void loadRolePrompt(role, true)
                }}
              />
            </Row>
          </Row>

          <Text muted size="xs">{ROLE_HINTS[role]}</Text>
          {toastBar}
          <Separator />
        </Box>

        <Box direction="column" grow minHeight={0} scroll="y" gap="md">
          {loading && !state ? (
            <Row gap="sm" align="center">
              <Spinner label="Loading role" />
              <Text muted size="sm">Loading CLIs and models...</Text>
            </Row>
          ) : state ? (
            <>
              {isRemote ? RemoteModeBanner(state, syncingEnv) : null}
              {CatalogStatusCallout(state, loading)}
              {isRemote ? ReadOnlyCandidatesSection(role, state) : RoleConfigSection(role, state, savingRole)}
              <Separator />
              {PromptSection(role, promptCache[role], promptLoading)}
            </>
          ) : (
            <EmptyState
              title="Unable to load MyWorkbench"
              description={toast?.text ?? 'Check plugin logs for details.'}
              icon="error"
            />
          )}
        </Box>
      </Box>
    )
  }

  const configuredCount = state
    ? ROLE_ORDER.filter((r) =>
        (state.roles[r]?.candidates ?? []).some((c) => Boolean(c.agent || c.model))
      ).length
    : 0
  const activeCooldowns = state ? Object.values(state.cooldowns) : []

  return (
    <Stack gap="sm">
      <Row justify="between" align="center" gap="xs">
        <Row gap="xs" align="center">
          <Heading level={2}>MyWorkbench</Heading>
          <Badge tone={configuredCount > 0 ? 'accent' : 'neutral'}>
            {configuredCount}/{ROLE_ORDER.length}
          </Badge>
        </Row>
        <Row gap="xs" align="center">
          <Button
            size="xs"
            variant="solid"
            tone="accent"
            icon="play"
            tooltip="Launch the configured Orchestrator in the focused workspace (any direct Orca chat also works)"
            disabled={launching || !state?.policyPresent}
            onPress={launchOrchestratorSession}
          >
            {launching ? 'Launching...' : 'Launch'}
          </Button>
          <IconButton
            icon="refresh"
            label="Refresh"
            tooltip="Refresh installed CLIs, models and cooldowns"
            size="xs"
            variant="ghost"
            disabled={loading}
            onPress={() => void loadState(true)}
          />
        </Row>
      </Row>

      {toastBar}

      {loading && !state ? (
        <Row gap="sm" align="center">
          <Spinner label="Loading roles" />
          <Text muted size="sm">Loading CLIs and models...</Text>
        </Row>
      ) : state ? (
        <Stack gap="sm">
          {!state.policyPresent ? (
            <Callout tone="warning" title="Not deployed yet" icon="warning">
              <Stack gap="xs">
                <Text size="xs">Run the CLI once to deploy prompts and policy:</Text>
                <Code block>{`npx my-workbench --orca`}</Code>
              </Stack>
            </Callout>
          ) : null}

          {isRemote ? RemoteModeBanner(state, syncingEnv) : null}

          {CatalogStatusCallout(state, loading)}

          {activeCooldowns.length > 0 ? (
            <Callout tone="warning" title={`Cooldowns (${state.cooldownHours}h)`} icon="warning">
              <Stack gap="xs">
                {activeCooldowns.map((cd) => (
                  <Row key={cd.key} justify="between" align="center" gap="xs">
                    <Text size="xs">
                      {cd.agent}{cd.model ? ` · ${cd.model}` : ''} — <RelativeTime at={cd.expiresAt} />
                    </Text>
                    <Button size="xs" variant="ghost" onPress={() => void clearCooldown(cd.key)}>
                      Clear
                    </Button>
                  </Row>
                ))}
                {activeCooldowns.length > 1 ? (
                  <Button size="xs" variant="outline" onPress={() => void clearCooldown('all')}>
                    Clear all
                  </Button>
                ) : null}
              </Stack>
            </Callout>
          ) : null}

          <List label="Roles">
            {ROLE_ORDER.map((item) => {
              const meta = roleBadgeMeta(state.roles[item], state.installedAgents, state.modelsByAgent, state.cooldowns)
              return (
                <ListItem
                  key={item}
                  title={item}
                  description={ROLE_HINTS[item]}
                  icon={item === 'orchestrator' ? 'rocket' : 'bot'}
                  onPress={() => openRole(item)}
                >
                  <Row gap="xs" wrap>
                    <Badge tone={meta.tone}>{meta.label}</Badge>
                    {meta.fallbackCount > 0 ? (
                      <Badge tone="neutral">{`+${meta.fallbackCount} fallback`}</Badge>
                    ) : null}
                  </Row>
                </ListItem>
              )
            })}
          </List>

          <Text muted size="xs">
            {isRemote
              ? 'Synced from local ~/.my-workbench/orca/roles.json'
              : (
                <>
                  Auto-saved to <Code>{`${state.root.replace(/\\/g, '/')}/roles.json`}</Code> · {state.cooldownHours}h cooldown
                </>
              )}
          </Text>

          {!isRemote ? RemoteSyncSection(state, syncingEnv) : null}
        </Stack>
      ) : (
        <EmptyState
          title="Unable to load MyWorkbench"
          description={toast?.text ?? 'Check plugin logs for details.'}
          icon="error"
        />
      )}
    </Stack>
  )
}
