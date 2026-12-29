import {
  atom,
  Badge,
  Box,
  Button,
  Callout,
  Code,
  CodeView,
  Collapsible,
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
  Tab,
  Tabs,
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
  'visual'
]

const ROLE_HINTS: Record<RoleName, string> = {
  orchestrator: 'Primary coordinator · any direct Orca chat also acts as Orchestrator',
  developer: 'Scoped logic, state/API wiring, backend, tests & pattern UI updates',
  explorer: 'Codebase search & dependency tracing',
  oracle: 'Architecture decisions, risk review & retrospectives',
  driver: 'Independent acceptance checks',
  ui: 'Design mockups, specs & high-fidelity UI presentation code',
  librarian: 'External docs & versioned API lookups',
  visual: 'Media analysis & live screen capture'
}

type MainTab = 'roles' | 'queue' | 'remote'

const selectedRole = atom<RoleName | null>('selectedRole', null, { persist: 'plugin' })
const activeTabAtom = atom<MainTab>('activeTab', 'roles', { persist: 'plugin' })
const stateAtom = atom<WorkbenchState | null>(null)
const loadingAtom = atom(true)
const savingRoleAtom = atom<RoleName | null>(null)
const launchingAtom = atom(false)
const syncingEnvAtom = atom<string | null>(null)
const syncingIntakerAtom = atom(false)
const savingIntakerConcurrencyAtom = atom(false)
const copyingIntakerSoulAtom = atom(false)
const toastAtom = atom<{ tone: 'success' | 'danger' | 'neutral'; text: string } | null>(null)

const CONCURRENCY_OPTIONS = [
  { value: '1', label: '1 (serial default)' },
  { value: '2', label: '2' },
  { value: '3', label: '3' },
  { value: '4', label: '4' }
]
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

function compactModelName(label: string): string {
  if (!label) return ''
  if (label.includes(' / ')) {
    const parts = label.split(' / ')
    return parts[parts.length - 1].trim() || label
  }
  if (label.includes('/')) {
    const parts = label.split('/')
    return parts[parts.length - 1].trim() || label
  }
  return label
}

type RoleCandidateRow = {
  key: string
  index: number
  cli: string
  model: string
  trailing: string
  onCooldown: boolean
}

function roleCandidateRows(
  cfg: RoleRouting | undefined,
  installed: InstalledAgentOption[],
  modelsByAgent: Record<string, ModelOption[]>,
  cooldowns: Record<string, CooldownEntry>
): { unconfigured: boolean; rows: RoleCandidateRow[] } {
  const cands = cfg?.candidates?.length ? cfg.candidates : [{ agent: '', model: '', effort: '' }]
  const unconfigured = cands.length === 1 && !cands[0].agent && !cands[0].model
  if (unconfigured) {
    return { unconfigured: true, rows: [] }
  }
  const rows = cands.map((cand, idx) => {
    const resolved = effectiveAgentId(cand.agent, installed)
    const rawModel = shortModelLabel(resolved, cand.model, modelsByAgent)
    const model = compactModelName(rawModel) || 'Default model'
    const cli = cand.agent || 'Default'
    const onCooldown = Boolean(cooldownForCandidate(cand, installed, cooldowns))
    const trailing = [cand.effort, onCooldown ? 'cooldown' : ''].filter(Boolean).join(' · ')
    return {
      key: `${idx}-${cand.agent}-${cand.model}-${cand.effort}`,
      index: idx + 1,
      cli,
      model,
      trailing,
      onCooldown
    }
  })
  return { unconfigured: false, rows }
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

async function syncIntakerModelAction(): Promise<void> {
  set(syncingIntakerAtom, true)
  set(toastAtom, null)
  try {
    const res = await plugin.request('workbench.syncIntakerModel', {})
    if (!res.ok) {
      set(toastAtom, { tone: 'danger', text: `Sync intaker failed: ${res.error ?? 'unknown error'}` })
      return
    }
    const detail = [res.agent, res.model, res.effort].filter(Boolean).join(' · ')
    const fb = res.candidateIndex > 0 ? ` (#${res.candidateIndex + 1})` : ''
    set(toastAtom, { tone: 'success', text: `Synced intaker to ${detail}${fb}` })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    set(toastAtom, { tone: 'danger', text: `Sync intaker failed: ${message}` })
  } finally {
    set(syncingIntakerAtom, false)
  }
}

async function saveIntakerConcurrencyAction(nextValue: number): Promise<void> {
  set(savingIntakerConcurrencyAtom, true)
  set(toastAtom, null)
  try {
    const res = await plugin.request('workbench.saveIntakerConcurrency', { maxConcurrency: nextValue })
    const latest = read(stateAtom)
    if (latest) set(stateAtom, { ...latest, intaker: res.intaker })
    set(toastAtom, { tone: 'success', text: `Saved intaker concurrency: ${nextValue}` })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    set(toastAtom, { tone: 'danger', text: `Save concurrency failed: ${message}` })
  } finally {
    set(savingIntakerConcurrencyAtom, false)
  }
}

async function copyIntakerSoulAction(): Promise<void> {
  set(copyingIntakerSoulAtom, true)
  set(toastAtom, null)
  try {
    const res = await plugin.request('workbench.copyIntakerSoul', {})
    if (!res.ok) {
      set(toastAtom, { tone: 'danger', text: `Copy failed: ${res.error ?? 'unknown error'}` })
      return
    }
    set(toastAtom, { tone: 'success', text: 'Copied intaker SOUL.md loader' })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    set(toastAtom, { tone: 'danger', text: `Copy failed: ${message}` })
  } finally {
    set(copyingIntakerSoulAtom, false)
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
    plugin.on('workbench.intakerChanged', ({ intaker }) => {
      const prev = read(stateAtom)
      if (prev) set(stateAtom, { ...prev, intaker })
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

function IntakerBotTab(
  state: WorkbenchState,
  syncingIntaker: boolean,
  savingConcurrency: boolean,
  copyingSoul: boolean,
  loading: boolean,
  isRemote: boolean
) {
  const { intaker } = state
  const modelSummary = [intaker.agent, intaker.model, intaker.effort].filter(Boolean).join(' · ')

  return (
    <Stack gap="sm">
      <Box direction="column" gap="sm" padding="sm" border radius="md" background="card">
        <Row justify="between" align="center" gap="xs">
          <Heading level={3}>intaker</Heading>
          <Badge tone={intaker.present ? 'success' : 'warning'}>
            {intaker.present ? 'Ready' : 'Not created'}
          </Badge>
        </Row>

        {intaker.present ? (
          <>
            <Text size="xs" muted>
              {modelSummary || 'Uses Orca bot default model'}
            </Text>
            {!isRemote ? (
              <Row gap="xs" align="center">
                <Button
                  size="xs"
                  variant="solid"
                  tone="accent"
                  disabled={!state.policyPresent || syncingIntaker}
                  onPress={() => void syncIntakerModelAction()}
                >
                  {syncingIntaker ? 'Syncing...' : 'Sync model'}
                </Button>
              </Row>
            ) : null}
          </>
        ) : null}

        <Separator />

        {isRemote ? (
          <Text size="xs" muted>{`Max concurrent tasks: ${intaker.maxConcurrency} (read-only on remote)`}</Text>
        ) : (
          <Stack gap="xs">
            <Select
              label="Max concurrent tasks"
              value={String(intaker.maxConcurrency)}
              options={CONCURRENCY_OPTIONS}
              disabled={savingConcurrency}
              onChange={(value) => void saveIntakerConcurrencyAction(Number(value))}
            />
            <Text size="xs" muted>
              Global cap across projects; review rework runs immediately.
            </Text>
          </Stack>
        )}
      </Box>

      <Box direction="column" gap="sm" padding="sm" border radius="md" background="card">
        <Row justify="between" align="center" gap="xs">
          <Heading level={3}>SOUL.md</Heading>
          <Button
            size="xs"
            variant="outline"
            icon="copy"
            disabled={copyingSoul}
            onPress={() => void copyIntakerSoulAction()}
          >
            {copyingSoul ? 'Copying...' : 'Copy SOUL.md'}
          </Button>
        </Row>

        {intaker.present ? (
          <Collapsible title="Preview loader">
            <CodeView code={intaker.soulLoader} language="markdown" wrap />
          </Collapsible>
        ) : (
          <>
            <Text size="xs" muted>
              Create a bot named &quot;intaker&quot; in Orca&apos;s Bots sidebar, paste this into its SOUL.md, then refresh.
            </Text>
            <CodeView code={intaker.soulLoader} language="markdown" wrap />
            <Row gap="xs" align="center">
              <Button
                size="xs"
                variant="outline"
                icon="refresh"
                disabled={loading}
                onPress={() => void loadState(true)}
              >
                Refresh
              </Button>
            </Row>
            {intaker.error ? <Text tone="warning" size="xs">{intaker.error}</Text> : null}
          </>
        )}
      </Box>
    </Stack>
  )
}

function RemoteSyncTab(state: WorkbenchState, syncingEnv: string | null) {
  return (
    <Stack gap="sm">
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
      <Text muted size="xs">
        Remote hosts are read-only and synced from local configuration.
      </Text>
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
  const syncingIntaker = read(syncingIntakerAtom)
  const savingIntakerConcurrency = read(savingIntakerConcurrencyAtom)
  const copyingIntakerSoul = read(copyingIntakerSoulAtom)
  const activeTab = read(activeTabAtom)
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
  const hasRemoteTab = Boolean(state && !isRemote && state.remoteEnvironments.length > 0)
  const currentTab: MainTab = activeTab === 'remote' && !hasRemoteTab ? 'roles' : activeTab

  return (
    <Box direction="column" height="100%" gap="sm">
      <Box direction="column" gap="xs" shrink={false}>
        <Row justify="between" align="center" gap="xs">
          <Row gap="xs" align="center">
            <Heading level={2}>MyWorkbench</Heading>
            <Badge tone="neutral">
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

        {state && !state.policyPresent ? (
          <Callout tone="warning" title="Not deployed yet" icon="warning">
            <Stack gap="xs">
              <Text size="xs">Run the CLI once to deploy prompts and policy:</Text>
              <CodeView code="npx my-workbench --orca" language="bash" wrap />
            </Stack>
          </Callout>
        ) : null}

        {state && isRemote ? RemoteModeBanner(state, syncingEnv) : null}
        {state ? CatalogStatusCallout(state, loading) : null}
        <Separator />
      </Box>

      <Box direction="column" grow minHeight={0} scroll="y" gap="sm">
        {loading && !state ? (
          <Row gap="sm" align="center">
            <Spinner label="Loading roles" />
            <Text muted size="sm">Loading CLIs and models...</Text>
          </Row>
        ) : state ? (
          <Tabs
            label="MyWorkbench sections"
            value={currentTab}
            onChange={(value) => set(activeTabAtom, value as MainTab)}
          >
            <Tab value="roles" label="Roles" icon="bot">
              <Stack gap="sm">
                {activeCooldowns.length > 0 ? (
                  <Callout tone="warning" title={`Cooldowns (${state.cooldownHours}h)`} icon="warning">
                    <Stack gap="xs">
                      {activeCooldowns.map((cd) => (
                        <Row key={cd.key} justify="between" align="center" gap="xs">
                          <Box grow minWidth={0}>
                            <Text size="xs" truncate>
                              {cd.agent}{cd.model ? ` · ${compactModelName(cd.model)}` : ''} — <RelativeTime at={cd.expiresAt} />
                            </Text>
                          </Box>
                          <Box shrink={false}>
                            <Button size="xs" variant="ghost" onPress={() => void clearCooldown(cd.key)}>
                              Clear
                            </Button>
                          </Box>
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

                <Stack gap="sm">
                  {ROLE_ORDER.map((item) => {
                    const routing = roleCandidateRows(
                      state.roles[item],
                      state.installedAgents,
                      state.modelsByAgent,
                      state.cooldowns
                    )
                    return (
                      <Box
                        key={item}
                        direction="column"
                        gap="none"
                        padding="xs"
                        border
                        radius="md"
                        background="card"
                      >
                        <List>
                          <ListItem
                            key={item}
                            icon={item === 'orchestrator' ? 'rocket' : 'bot'}
                            onPress={() => openRole(item)}
                          >
                            <Row align="center" justify="between" gap="xs">
                              <Box direction="column" gap="none" grow minWidth={0}>
                                <Text size="sm" weight="medium" truncate>{item}</Text>
                                <Text size="xs" muted truncate>{ROLE_HINTS[item]}</Text>
                              </Box>
                              <Box shrink={false}>
                                <Text size="md" muted>›</Text>
                              </Box>
                            </Row>
                          </ListItem>
                        </List>

                        <Box paddingX="sm">
                          <Separator />
                        </Box>

                        <Box direction="column" gap="xs" paddingX="sm" paddingY="xs">
                          {routing.unconfigured ? (
                            <Text size="xs" muted>Default CLI</Text>
                          ) : (
                            routing.rows.map((row) => (
                              <Row key={row.key} align="center" gap="xs">
                                <Box width={14} shrink={false}>
                                  <Text size="xs" muted={!row.onCooldown} tone={row.onCooldown ? 'warning' : undefined}>
                                    {String(row.index)}
                                  </Text>
                                </Box>
                                <Box width={68} shrink={false}>
                                  <Text
                                    size="xs"
                                    muted={!row.onCooldown}
                                    tone={row.onCooldown ? 'warning' : undefined}
                                    truncate
                                  >
                                    {row.cli}
                                  </Text>
                                </Box>
                                <Box grow minWidth={0}>
                                  <Text
                                    size="xs"
                                    weight="medium"
                                    muted={!row.onCooldown}
                                    tone={row.onCooldown ? 'warning' : undefined}
                                    truncate
                                  >
                                    {row.model}
                                  </Text>
                                </Box>
                                {row.trailing ? (
                                  <Box shrink={false}>
                                    <Text
                                      size="xs"
                                      muted={!row.onCooldown}
                                      tone={row.onCooldown ? 'warning' : undefined}
                                    >
                                      {row.trailing}
                                    </Text>
                                  </Box>
                                ) : null}
                              </Row>
                            ))
                          )}
                        </Box>
                      </Box>
                    )
                  })}
                </Stack>

                <Text muted size="xs" truncate>
                  {isRemote
                    ? 'Read-only · synced from local roles.json'
                    : `roles.json · ${state.cooldownHours}h cooldown`}
                </Text>
              </Stack>
            </Tab>

            <Tab value="queue" label="Queue Bot" icon="layers">
              {IntakerBotTab(state, syncingIntaker, savingIntakerConcurrency, copyingIntakerSoul, loading, isRemote)}
            </Tab>

            {hasRemoteTab ? (
              <Tab value="remote" label="Remote" icon="cloud">
                {RemoteSyncTab(state, syncingEnv)}
              </Tab>
            ) : null}
          </Tabs>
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
