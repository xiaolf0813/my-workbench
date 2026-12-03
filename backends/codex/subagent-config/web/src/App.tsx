import { useEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode, type Ref } from "react";
import { callTool, getInvocationProjectRoot, initializeMcpApps, subscribeInvocationProjectRoot } from "./bridge/mcp-apps-client";
import { AgentList } from "./components/AgentList";
import { AgentModelForm, type FormValues } from "./components/AgentModelForm";
import type { AgentModelConfiguration, ModelCatalog, UpdateResult } from "./types";

type SshAuth = "agent" | "key-file" | "password";
type SshServer = { id: string; name: string; target: string; port?: number; codexHome: string; authentication: SshAuth; keyFilePath?: string; passwordSaved: boolean; passwordStoreAvailable: boolean };
type SshServerDraft = Omit<SshServer, "id" | "passwordSaved" | "passwordStoreAvailable"> & { id?: string };
type SshCheck = { target: string; port: number | null; remoteHome: string; codexHome: string; nodeVersion: string; codexVersion: string };
type SshSyncResults = { batchId: string; status: "running" | "completed" | "unknown"; startedAt: number; completedAt?: number; results: Array<{ id: string; name: string; state: "queued" | "syncing" | "synced" | "failed"; codexHome?: string; error?: string }>; syncedCount: number };
type ActionIconName = "refresh" | "plus" | "remove" | "key" | "check" | "edit" | "trash";
type IconButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "aria-label" | "title"> & { icon: ActionIconName; label: string; ref?: Ref<HTMLButtonElement> };

function ActionIcon({ name, spinning = false }: { name: ActionIconName; spinning?: boolean }) {
  const paths: Record<ActionIconName, ReactNode> = {
    refresh: <><path d="M20 7v5h-5" /><path d="M4.9 9a7.5 7.5 0 0 1 12.4-2L20 12M4 17v-5h5" /><path d="M19.1 15a7.5 7.5 0 0 1-12.4 2L4 12" /></>,
    plus: <><path d="M12 5v14M5 12h14" /></>,
    remove: <><path d="m6 6 12 12M18 6 6 18" /></>,
    key: <><circle cx="8" cy="15" r="4" /><path d="m11 12 8-8m-3 3 3 3m-6 0 3 3" /></>,
    check: <><path d="M12 3v3m0 12v3M3 12h3m12 0h3" /><circle cx="12" cy="12" r="6" /><path d="m9.5 12 1.7 1.7 3.5-3.5" /></>,
    edit: <><path d="m15 5 4 4M4 20l4-.8L19 8a2.1 2.1 0 0 0-3-3L5 16l-1 4Z" /></>,
    trash: <><path d="M4 7h16M10 11v6m4-6v6M6 7l1 13h10l1-13M9 7V4h6v3" /></>,
  };
  return <svg className={spinning ? "is-spinning" : undefined} viewBox="0 0 24 24" aria-hidden="true" focusable="false">{paths[name]}</svg>;
}

function IconButton({ icon, label, className = "", ...props }: IconButtonProps) {
  return <button {...props} className={`icon-button ${className}`.trim()} aria-label={label} title={label}><ActionIcon name={icon} spinning={props["aria-busy"] === true} /></button>;
}

export function App() {
  const [catalog, setCatalog] = useState<ModelCatalog | null>(null);
  const [agents, setAgents] = useState<AgentModelConfiguration[]>([]);
  const [projectRoot, setProjectRoot] = useState<string | null>(null);
  const [page, setPage] = useState<"agents" | "sync">("agents");
  const [selectedAgent, setSelectedAgent] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(true);
  const [dirty, setDirty] = useState(false);
  const loadSequence = useRef(0);
  const [sshServers, setSshServers] = useState<SshServer[]>([]);
  const [sshDraft, setSshDraft] = useState<SshServerDraft | null>(null);
  const [sshLoading, setSshLoading] = useState(false);
  const [sshSaving, setSshSaving] = useState(false);
  const [sshDeleting, setSshDeleting] = useState<string | null>(null);
  const [sshConfirmDeleteId, setSshConfirmDeleteId] = useState<string | null>(null);
  const [sshEditingPasswordId, setSshEditingPasswordId] = useState<string | null>(null);
  const [sshPassword, setSshPassword] = useState("");
  const [sshSavingPassword, setSshSavingPassword] = useState(false);
  const [sshCheck, setSshCheck] = useState<Record<string, SshCheck>>({});
  const [sshCheckErrors, setSshCheckErrors] = useState<Record<string, string>>({});
  const [sshCheckingId, setSshCheckingId] = useState<string | null>(null);
  const [sshSyncing, setSshSyncing] = useState(false);
  const [sshBatchId, setSshBatchId] = useState<string | null>(null);
  const [overwriteConfirmed, setOverwriteConfirmed] = useState(false);
  const [sshError, setSshError] = useState("");
  const [syncResults, setSyncResults] = useState<SshSyncResults | null>(null);

  async function load(root = getInvocationProjectRoot()) {
    const sequence = ++loadSequence.current;
    setBusy(true);
    setError("");
    setCatalog(null);
    const [snapshot, models] = await Promise.allSettled([
      callTool<{ agents: AgentModelConfiguration[]; projectRoot: string | null }>("get_agent_configurations", root ? { projectRoot: root } : {}),
      callTool<ModelCatalog>("list_models", {}, 35_000),
    ]);
    if (sequence !== loadSequence.current) return;
    if (snapshot.status === "fulfilled") {
      const data = snapshot.value;
      setAgents(data.agents);
      setProjectRoot(data.projectRoot);
      setSelectedAgent((current) => data.agents.some((agent) => agent.id === current) ? current : data.agents.find((agent) => agent.editable)?.id ?? null);
    } else {
      setAgents([]);
      setSelectedAgent(null);
      setProjectRoot(null);
    }
    if (models.status === "fulfilled") setCatalog(models.value);
    const errors = [snapshot, models].flatMap((result) => result.status === "rejected" ? [String(result.reason?.message ?? result.reason)] : []);
    setError(errors.join(" "));
    setBusy(false);
  }

  async function saveAgent(agent: AgentModelConfiguration, values: FormValues) {
    const result = await callTool<UpdateResult>("update_agent_model", {
      agentId: agent.id,
      fileRevision: agent.fileRevision,
      model: values.model || null,
      modelReasoningEffort: values.effort || null,
      modelReasoningSummary: values.summary || null,
      modelVerbosity: values.verbosity || null,
    }, 35_000);
    if (!result.saved || !result.fileRevision) throw new Error("Codex did not confirm the save.");
    setAgents((current) => current.map((entry) => entry.id === agent.id && entry.fileRevision === agent.fileRevision ? {
      ...entry,
      fileRevision: result.fileRevision!,
      model: values.model || null,
      modelReasoningEffort: values.effort || null,
      modelReasoningSummary: values.summary || null,
      modelVerbosity: values.verbosity || null,
    } : entry));
  }

  function selectAgent(agent: AgentModelConfiguration) {
    if (dirty || busy) return;
    setSelectedAgent(agent.id);
  }

  useEffect(() => {
    let cancelled = false;
    let unsubscribe: (() => void) | undefined;
    void initializeMcpApps().then(() => {
      if (!cancelled) unsubscribe = subscribeInvocationProjectRoot((root) => { void load(root); });
    }).catch((cause) => {
      if (!cancelled) {
        setError(cause instanceof Error ? cause.message : "Unable to connect.");
        setBusy(false);
      }
    });
    return () => { cancelled = true; unsubscribe?.(); ++loadSequence.current; };
  }, []);

  useEffect(() => {
    const handler = (event: BeforeUnloadEvent) => { if (dirty) event.preventDefault(); };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [dirty]);

  async function loadSshServers() {
    setSshLoading(true); setSshError("");
    try {
      const result = await callTool<{ servers: SshServer[] }>("get_ssh_servers");
      setSshServers(result.servers);
    } catch (cause) { setSshError(cause instanceof Error ? cause.message : "Unable to load saved SSH servers."); }
    finally { setSshLoading(false); }
  }

  useEffect(() => {
    if (page !== "sync") return;
    void loadSshServers();
    const batchId = sessionStorage.getItem("subagent-config-ssh-sync-batch");
    if (batchId) { setSshBatchId(batchId); setSshSyncing(true); void monitorSshBatch(batchId); }
  }, [page]);
  function updateSshDraft<K extends keyof SshServerDraft>(key: K, value: SshServerDraft[K]) {
    setSshDraft((current) => current ? { ...current, [key]: value } : current);
  }
  async function saveSshServer() {
    if (!sshDraft) return;
    setSshSaving(true); setSshError("");
    try {
      await callTool("save_ssh_server", {
        ...(sshDraft.id ? { id: sshDraft.id } : {}),
        name: sshDraft.name,
        target: sshDraft.target,
        ...(sshDraft.port ? { port: Number(sshDraft.port) } : {}),
        codexHome: sshDraft.codexHome,
        authentication: sshDraft.authentication,
        ...(sshDraft.authentication === "key-file" && sshDraft.keyFilePath ? { keyFilePath: sshDraft.keyFilePath } : {}),
      });
      setSshDraft(null); await loadSshServers();
    } catch (cause) { setSshError(cause instanceof Error ? cause.message : "Unable to save this SSH server."); }
    finally { setSshSaving(false); }
  }
  async function deleteSshServer(id: string) {
    setSshDeleting(id); setSshError("");
    try { await callTool("delete_ssh_server", { id }); setSshServers((current) => current.filter((server) => server.id !== id)); setSshCheck((current) => { const next = { ...current }; delete next[id]; return next; }); setSshCheckErrors((current) => { const next = { ...current }; delete next[id]; return next; }); }
    catch (cause) { setSshError(cause instanceof Error ? cause.message : "Unable to delete this SSH server."); }
    finally { setSshDeleting(null); }
  }
  async function saveSshPassword(id: string) {
    if (!sshPassword) return;
    const password = sshPassword;
    if (new TextEncoder().encode(password).byteLength > 4096) { setSshError("SSH passwords may contain at most 4096 UTF-8 bytes."); return; }
    setSshPassword(""); setSshSavingPassword(true); setSshError("");
    try {
      const entry = await callTool<{ url: string; ticket: string; proofKey: string; encryptionKey: string }>("begin_ssh_password_entry", { serverId: id, origin: window.location.origin });
      const post = async (body: unknown) => {
        const response = await fetch(entry.url, { method: "POST", mode: "cors", credentials: "omit", cache: "no-store", redirect: "error", headers: { "Content-Type": "text/plain;charset=UTF-8" }, body: JSON.stringify(body) });
        const result = await response.json() as { saved?: boolean; proof?: string; error?: string };
        if (!response.ok) throw new Error(result.error || "The local password channel could not be verified.");
        return result;
      };
      const nonce = `${crypto.randomUUID()}${crypto.randomUUID()}`;
      const challenge = await post({ phase: "challenge", nonce });
      const decode = (value: string) => Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((value.length + 3) % 4)), (character) => character.charCodeAt(0));
      const key = await crypto.subtle.importKey("raw", decode(entry.proofKey), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
      const expectedBytes = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`server\n${entry.ticket}\n${nonce}`)));
      const expectedProof = btoa(String.fromCharCode(...expectedBytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
      if (challenge.proof !== expectedProof) throw new Error("The local password endpoint is not the Subagent Config server. Password was not sent.");
      const saveBytes = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`client\n${entry.ticket}\n${nonce}`)));
      const saveProof = btoa(String.fromCharCode(...saveBytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
      const encryptionKey = await crypto.subtle.importKey("raw", decode(entry.encryptionKey), { name: "AES-GCM" }, false, ["encrypt"]);
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: new TextEncoder().encode(`${entry.ticket}\n${nonce}`) }, encryptionKey, new TextEncoder().encode(password)));
      const encode = (value: Uint8Array) => btoa(String.fromCharCode(...value)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
      const result = await post({ phase: "save", nonce, proof: saveProof, iv: encode(iv), ciphertext: encode(ciphertext) });
      if (!result.saved) throw new Error(result.error || "The system credential store did not confirm the password.");
      setSshEditingPasswordId(null); await loadSshServers();
    } catch (cause) { setSshError(cause instanceof Error ? cause.message : "Unable to save the SSH password."); }
    finally { setSshSavingPassword(false); }
  }
  async function checkSshTarget(server: SshServer) {
    setSshCheckingId(server.id); setSshError(""); setSyncResults(null); setOverwriteConfirmed(false);
    setSshCheck((current) => { const next = { ...current }; delete next[server.id]; return next; });
    setSshCheckErrors((current) => { const next = { ...current }; delete next[server.id]; return next; });
    try {
      const result = await callTool<SshCheck>("check_ssh_codex_target", { serverId: server.id }, 45000);
      setSshCheck((current) => ({ ...current, [server.id]: result }));
    } catch (cause) { setSshCheckErrors((current) => ({ ...current, [server.id]: cause instanceof Error ? cause.message : `Unable to check ${server.name}.` })); }
    finally { setSshCheckingId(null); }
  }
  async function monitorSshBatch(batchId: string) {
    try {
      while (true) {
        const result = await callTool<SshSyncResults>("get_ssh_sync_batch", { batchId }, 20000);
        setSyncResults(result);
        if (result.status === "completed") {
          sessionStorage.removeItem("subagent-config-ssh-sync-batch"); setSshBatchId(null); setSshSyncing(false); return;
        }
        if (result.status === "unknown") {
          setSshError("Sync progress could not be recovered after the plugin server restarted. Inspect each remote MyWorkbench deployment before retrying.");
          sessionStorage.removeItem("subagent-config-ssh-sync-batch"); setSshBatchId(null); setSshSyncing(false); return;
        }
        await new Promise((resolve) => window.setTimeout(resolve, 1800));
      }
    } catch (cause) {
      setSshError(cause instanceof Error ? cause.message : "Unable to refresh the sync status. The remote batch may still be running.");
      setSshSyncing(false);
    }
  }
  async function syncAllSshServers() {
    if (!overwriteConfirmed || !sshServers.length || sshBatchId) return;
    if (dirty) { setSshError("Save or discard your model changes first. Sync uses the saved configuration."); return; }
    setSshSyncing(true); setSshError(""); setSyncResults(null);
    try {
      const result = await callTool<SshSyncResults>("sync_subagent_config_to_all_ssh", { serverIds: sshServers.map((server) => server.id), confirmOverwrite: true });
      setSshBatchId(result.batchId); sessionStorage.setItem("subagent-config-ssh-sync-batch", result.batchId); setSyncResults(result);
      await monitorSshBatch(result.batchId);
    } catch (cause) { setSshError(cause instanceof Error ? cause.message : "Unable to start sync to all SSH servers."); setSshSyncing(false); }
  }

  const agent = agents.find((item) => item.id === selectedAgent) ?? null;
  return <div className="app">
    <header className="app-header"><h1>Subagent Config</h1></header>
    <div className="settings-shell">
      <nav className="settings-nav" aria-label="Configuration sections">
        <button type="button" className={page === "agents" ? "active" : ""} onClick={() => setPage("agents")}>Agents</button>
        <button type="button" className={page === "sync" ? "active" : ""} disabled={dirty} onClick={() => setPage("sync")}>SSH Sync</button>
      </nav>
      <section className="settings-content">
        {page === "agents" ? <>
          {error ? <p className="configuration-error" role="alert">{error}</p> : null}
          <div className="layout">
            <AgentList agents={agents} selectedId={selectedAgent} loading={busy} hasUnsavedChanges={dirty} projectRoot={projectRoot} onRefresh={() => void load()} onSelect={selectAgent} />
            {busy ? <p role="status">Loading agents and models…</p> : <AgentModelForm key={agent?.fileRevision ?? agent?.id} agent={agent} catalog={catalog} onSave={saveAgent} onDirtyChange={setDirty} />}
          </div>
        </> : <>
            <div className="page-heading sync-page-heading"><div><h2>SSH servers</h2><p>Manage remote Codex connections and sync MyWorkbench orchestration to all of them.</p></div><button className="sync-primary" type="button" onClick={() => void syncAllSshServers()} disabled={!sshServers.length || !overwriteConfirmed || sshSyncing || Boolean(sshBatchId) || sshLoading || dirty}>{sshSyncing ? "Syncing all…" : sshBatchId ? "Sync status needs refresh" : "Sync all"}</button></div>
            <div className="ssh-list-toolbar"><IconButton type="button" icon="plus" label="Add SSH server" onClick={() => setSshDraft({ name: "", target: "", codexHome: "", authentication: "agent" })} disabled={sshSaving || sshSyncing || Boolean(sshDraft)} /><IconButton type="button" icon="refresh" label={sshLoading ? "Refreshing SSH servers" : "Refresh SSH server list"} aria-busy={sshLoading} onClick={() => void loadSshServers()} disabled={sshLoading || sshSyncing} />{sshBatchId && !sshSyncing ? <IconButton type="button" icon="refresh" label="Refresh sync progress" onClick={() => { setSshSyncing(true); void monitorSshBatch(sshBatchId); }} /> : null}</div>
            {sshDraft ? <section className="sync-panel ssh-editor" aria-labelledby="ssh-editor-heading">
              <div className="sync-section-heading"><h3 id="ssh-editor-heading">{sshDraft.id ? "Edit SSH server" : "New SSH server"}</h3><p>Authentication uses your local SSH configuration, key file, or saved system credential.</p></div>
              <div className="sync-fields ssh-editor-fields">
                <label>Server name<input autoComplete="off" maxLength={80} value={sshDraft.name} onChange={(event) => updateSshDraft("name", event.target.value)} /></label>
                <label>SSH host or alias<input autoComplete="off" spellCheck={false} placeholder="lumina-pc or user@host" value={sshDraft.target} onChange={(event) => updateSshDraft("target", event.target.value)} /></label>
                <label>Port <span className="field-optional">Optional</span><input inputMode="numeric" type="number" min="1" max="65535" placeholder="Use SSH config" value={sshDraft.port ?? ""} onChange={(event) => updateSshDraft("port", event.target.value ? Number(event.target.value) : undefined)} /></label>
                <label className="codex-home-field">Remote CODEX_HOME<input autoComplete="off" spellCheck={false} placeholder="Auto-detect" value={sshDraft.codexHome} onChange={(event) => updateSshDraft("codexHome", event.target.value)} /><small>Leave blank to use the remote SSH environment's CODEX_HOME or ~/.codex.</small></label>
                <label>Authentication<select value={sshDraft.authentication} onChange={(event) => updateSshDraft("authentication", event.target.value as SshAuth)}><option value="agent">SSH config or agent</option><option value="key-file">Private key file</option><option value="password">Password</option></select></label>
                {sshDraft.authentication === "key-file" ? <label className="key-file-field">Private key file path<input autoComplete="off" spellCheck={false} placeholder="C:\\Users\\you\\.ssh\\id_ed25519" value={sshDraft.keyFilePath ?? ""} onChange={(event) => updateSshDraft("keyFilePath", event.target.value)} /><small>The key stays on this device. Host verification settings are preserved; ProxyJump, ProxyCommand, and KnownHostsCommand are not supported.</small></label> : null}
              </div>
              <div className="ssh-editor-actions"><IconButton type="button" icon="remove" label="Cancel editing SSH server" onClick={() => setSshDraft(null)} disabled={sshSaving} /><button className="sync-primary" type="button" onClick={() => void saveSshServer()} disabled={sshSaving || !sshDraft.name.trim() || !sshDraft.target.trim()}>{sshSaving ? "Saving…" : "Save server"}</button></div>
            </section> : null}
            {sshLoading && !sshServers.length ? <p className="sync-status sync-status-pending" role="status">Loading saved SSH servers…</p> : null}
            {!sshLoading && !sshServers.length && !sshDraft ? <p className="ssh-empty">No SSH servers saved. Add a server to configure where MyWorkbench syncs.</p> : null}
            {sshError ? <div className="sync-status sync-status-error" role="alert"><strong>SSH sync issue</strong><p>{sshError}</p></div> : null}
            {sshServers.length ? <>
              <ul className="ssh-server-list">{sshServers.map((server) => <li key={server.id}>
                <div className="ssh-server-main"><div className="ssh-server-copy"><strong>{server.name}</strong><span>{server.target}{server.port ? `:${server.port}` : ""}</span><small>{server.codexHome || "Auto-detect CODEX_HOME"} · {server.authentication === "agent" ? "SSH config or agent" : server.authentication === "key-file" ? "Private key file" : !server.passwordStoreAvailable ? "System keychain unavailable" : server.passwordSaved ? "Password saved in system keychain" : "Password not saved"}</small></div>
                  <div className="ssh-server-actions"><IconButton type="button" icon="edit" label={`Edit ${server.name}`} onClick={() => { setSshDraft({ ...server }); setSshEditingPasswordId(null); }} disabled={sshSyncing || Boolean(sshDraft)} /><IconButton type="button" icon="check" label={sshCheckingId === server.id ? `Checking ${server.name}` : sshCheck[server.id] ? `Check ${server.name} again` : `Check ${server.name}`} aria-busy={sshCheckingId === server.id} onClick={() => void checkSshTarget(server)} disabled={sshSyncing || sshCheckingId === server.id} />{server.authentication === "password" ? <IconButton type="button" icon="key" label={server.passwordSaved ? `Update saved password for ${server.name}` : `Save password for ${server.name}`} onClick={() => { setSshEditingPasswordId(sshEditingPasswordId === server.id ? null : server.id); setSshPassword(""); }} disabled={sshSyncing} /> : null}<IconButton type="button" icon="trash" label={`Delete ${server.name}`} aria-busy={sshDeleting === server.id} onClick={() => setSshConfirmDeleteId(sshConfirmDeleteId === server.id ? null : server.id)} disabled={sshSyncing || sshDeleting === server.id} /></div>
                </div>
                {sshEditingPasswordId === server.id ? <div className="ssh-password-entry"><label>SSH password<input type="password" autoComplete="new-password" maxLength={4096} value={sshPassword} onChange={(event) => setSshPassword(event.target.value)} /></label><button className="sync-primary" type="button" onClick={() => void saveSshPassword(server.id)} disabled={!sshPassword || sshSavingPassword}>{sshSavingPassword ? "Saving securely…" : "Save to system keychain"}</button><IconButton type="button" icon="remove" label="Cancel password entry" onClick={() => { setSshEditingPasswordId(null); setSshPassword(""); }} /></div> : null}
                {sshConfirmDeleteId === server.id ? <div className="ssh-delete-confirm"><span>Delete {server.name} and remove its saved password?</span><button type="button" onClick={() => { void deleteSshServer(server.id); setSshConfirmDeleteId(null); }}>Confirm delete</button><IconButton type="button" icon="remove" label="Cancel delete" onClick={() => setSshConfirmDeleteId(null)} /></div> : null}
                {sshCheckingId === server.id ? <p className="sync-status sync-status-pending ssh-check-result" role="status">Checking SSH and remote Codex requirements…</p> : null}
                {sshCheckErrors[server.id] ? <section className="sync-status sync-status-error ssh-check-result" role="alert"><strong>Connection check failed</strong><p>{sshCheckErrors[server.id]}</p></section> : null}
                {sshCheck[server.id] ? <section className="sync-status sync-status-success ssh-check-result" role="status"><strong>Connection verified</strong><p>SSH is connected and the remote Codex prerequisites are available.</p><dl className="sync-facts ssh-check-facts"><div><dt>Remote Codex home</dt><dd>{sshCheck[server.id].codexHome}</dd></div><div><dt>Codex CLI</dt><dd>{sshCheck[server.id].codexVersion}</dd></div><div><dt>Node.js</dt><dd>{sshCheck[server.id].nodeVersion}</dd></div></dl></section> : null}
              </li>)}</ul>
              <label className="overwrite-confirm ssh-all-confirm"><input type="checkbox" checked={overwriteConfirmed} onChange={(event) => { setOverwriteConfirmed(event.target.checked); setSyncResults(null); }} /><span>Sync all {sshServers.length} configured servers. This replaces the MyWorkbench agents, model settings, policy, and shared guides on each server.</span></label>
              {dirty ? <p className="sync-hint">Save or discard your model changes first. Sync uses the saved configuration.</p> : null}
            </> : null}
            {syncResults ? <section className={`sync-status ${syncResults.status === "completed" ? "sync-status-success" : "sync-status-pending"}`} role="status"><strong>{syncResults.status === "running" ? `Syncing all servers: ${syncResults.syncedCount} complete` : syncResults.status === "unknown" ? "Sync status unavailable" : `Sync finished: ${syncResults.syncedCount} of ${syncResults.results.length} servers`}</strong><ul className="ssh-sync-results">{syncResults.results.map((result) => <li key={result.id}><strong>{result.name}:</strong> {result.state === "synced" ? `MyWorkbench synced to ${result.codexHome}. Restart remote Codex to reload it.` : result.state === "failed" ? result.error : result.state === "syncing" ? "sync in progress…" : "waiting to sync…"}</li>)}</ul></section> : null}
          </>}
      </section>
    </div>
  </div>;
}
