import { type Format, formats } from "@bookbind/core";
import type {
  AcpAgentConfig,
  AcpRegistryEntry,
  AntigravityAuthState,
  Catalog,
  ProviderConfig,
  Snapshot,
} from "@bookbind/core/protocol";
import {
  BookOpen,
  Check,
  Copy,
  ExternalLink,
  KeyRound,
  LogOut,
  Palette,
  Plug,
  Plus,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Sparkles,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Modal, Theme, useAction } from "../common";
import { ProviderGlyph } from "../conversation/ModelPicker";
import { type CredentialStatus, read, session } from "../session";
import { Button } from "../ui/button";
import "./SettingsDialog.css";

export type SettingsTab = "book" | "providers" | "acp" | "appearance";

function statusLabel(status: "ready" | "needs-auth" | "not-installed" | "error" | undefined): string {
  switch (status) {
    case "ready":
      return "Ready";
    case "needs-auth":
      return "Sign in required";
    case "not-installed":
      return "Not installed";
    case "error":
      return "Unavailable";
    default:
      return "Unknown";
  }
}

function slugifyId(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[^a-z0-9]+|[-._]+$/g, "")
    .slice(0, 48);
  return base || `agent-${Date.now().toString(36)}`;
}

function parseArgs(raw: string): string[] {
  const args: string[] = [];
  const pattern = /"([^"]*)"|'([^']*)'|(\S+)/g;
  for (const match of raw.matchAll(pattern)) {
    const value = (match[1] ?? match[2] ?? match[3] ?? "").trim();
    if (value) args.push(value);
    if (args.length >= 32) break;
  }
  return args;
}

export function SettingsDialog({
  book,
  catalog,
  catalogStatus = "ready",
  initialTab = "book",
  onClose,
}: {
  book: Snapshot;
  catalog: Catalog;
  catalogStatus?: "loading" | "ready" | "error";
  initialTab?: SettingsTab;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const [base] = useState(() => ({
    title: book.project.title,
    format: book.project.format,
    series: book.project.series ?? null,
    volume: book.project.volume ?? null,
    seriesPaused: Boolean(book.project.seriesPaused),
    voice: book.voice,
  }));
  const [voice, setVoice] = useState(base.voice);
  const [title, setTitle] = useState(base.title);
  const [format, setFormat] = useState<Format>(base.format);
  const [series, setSeries] = useState(base.series ?? "");
  const [seriesPaused, setSeriesPaused] = useState(base.seriesPaused);
  const [volume, setVolume] = useState(base.volume ? String(base.volume) : "");
  const { busy, run } = useAction();

  // Desktop OS-keychain Gemini key state & local host admin capability
  const desktopCreds = typeof window !== "undefined" ? window.bookbind?.credentials : undefined;
  const canManageHost =
    typeof window !== "undefined" && Boolean(window.bookbind && !window.bookbind.remoteHost);
  const [credStatus, setCredStatus] = useState<CredentialStatus | null>(null);
  const [geminiDraft, setGeminiDraft] = useState("");
  const [credNotice, setCredNotice] = useState<string | null>(null);
  const [credBusy, setCredBusy] = useState(false);

  // Server provider config + binary overrides + custom ACP agents
  const [config, setConfig] = useState<ProviderConfig>({ acpAgents: [] });
  const [configLoaded, setConfigLoaded] = useState(false);
  const [antigravityBin, setAntigravityBin] = useState("");
  const [codexBin, setCodexBin] = useState("");
  const [opencodeBin, setOpencodeBin] = useState("");
  const [configBusy, setConfigBusy] = useState(false);
  const [configNotice, setConfigNotice] = useState<string | null>(null);

  // Antigravity Google OAuth state
  const [agyAuth, setAgyAuth] = useState<AntigravityAuthState>({
    phase: "idle",
    authorizationUrl: null,
    message: null,
  });
  const [agyCode, setAgyCode] = useState("");
  const [agyBusy, setAgyBusy] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);

  // ACP custom agent draft & registry browser
  const [acpName, setAcpName] = useState("");
  const [acpCommand, setAcpCommand] = useState("");
  const [acpArgs, setAcpArgs] = useState("");
  const [registryQuery, setRegistryQuery] = useState("");
  const [registryEntries, setRegistryEntries] = useState<AcpRegistryEntry[]>([]);
  const [registryLoading, setRegistryLoading] = useState(false);
  const [registryError, setRegistryError] = useState<string | null>(null);
  const [registryLoaded, setRegistryLoaded] = useState(false);

  useEffect(() => {
    let active = true;
    read({ method: "providers.config.get" })
      .then((next) => {
        if (!active) return;
        setConfig(next);
        setAntigravityBin(next.antigravityBinary ?? "");
        setCodexBin(next.codexBinary ?? "");
        setOpencodeBin(next.opencodeBinary ?? "");
        setConfigLoaded(true);
      })
      .catch(() => {
        if (active) setConfigNotice("Could not load provider settings. Reopen Settings to retry.");
      });
    read({ method: "antigravity.auth.status" })
      .then((next) => {
        if (active) setAgyAuth(next);
      })
      .catch(() => {});
    if (desktopCreds) {
      desktopCreds
        .status()
        .then((next) => {
          if (active) setCredStatus(next);
        })
        .catch(() => {});
    }
    return () => {
      active = false;
    };
  }, [desktopCreds]);

  const loadRegistry = useCallback(async (query: string) => {
    setRegistryLoading(true);
    setRegistryError(null);
    try {
      const items = await read({
        method: "acp.registry.search",
        ...(query.trim() ? { search: query.trim() } : {}),
      });
      setRegistryEntries(items);
      setRegistryLoaded(true);
    } catch (error) {
      setRegistryError(
        error instanceof Error ? error.message : "Could not reach the ACP Registry right now.",
      );
    } finally {
      setRegistryLoading(false);
    }
  }, []);

  useEffect(() => {
    if (tab !== "acp" || registryLoaded) return;
    void loadRegistry("");
  }, [tab, registryLoaded, loadRegistry]);

  async function persistConfig(next: ProviderConfig, message: string) {
    setConfigBusy(true);
    setConfigNotice(null);
    try {
      const saved = await read({ method: "providers.config.set", config: next });
      setConfig(saved);
      setAntigravityBin(saved.antigravityBinary ?? "");
      setCodexBin(saved.codexBinary ?? "");
      setOpencodeBin(saved.opencodeBinary ?? "");
      setConfigNotice(message);
      session.models(true);
    } catch (error) {
      setConfigNotice(error instanceof Error ? error.message : "Could not save provider settings.");
    } finally {
      setConfigBusy(false);
    }
  }

  async function saveGeminiKey() {
    if (!desktopCreds || credBusy || !geminiDraft.trim()) return;
    setCredBusy(true);
    setCredNotice(null);
    try {
      const next = await desktopCreds.setGeminiKey(geminiDraft);
      setCredStatus(next);
      setGeminiDraft("");
      setCredNotice("Saved encrypted in your OS keychain. Refreshing available models…");
      session.models(true);
    } catch (error) {
      const refreshed = await desktopCreds.status().catch(() => null);
      if (refreshed) {
        setCredStatus(refreshed);
        if (refreshed.hasStoredKey) setGeminiDraft("");
      }
      setCredNotice(error instanceof Error ? error.message : "Could not save Gemini API key.");
    } finally {
      setCredBusy(false);
    }
  }

  async function clearGeminiKey() {
    if (!desktopCreds || credBusy) return;
    setCredBusy(true);
    setCredNotice(null);
    try {
      const next = await desktopCreds.clearGeminiKey();
      setCredStatus(next);
      setCredNotice(
        next.gemini === "env"
          ? "Removed from OS keychain. Still using BOOKBIND_GEMINI_KEY from your environment."
          : "Removed Gemini API key from OS keychain.",
      );
      session.models(true);
    } catch (error) {
      const refreshed = await desktopCreds.status().catch(() => null);
      if (refreshed) setCredStatus(refreshed);
      setCredNotice(error instanceof Error ? error.message : "Could not remove Gemini API key.");
    } finally {
      setCredBusy(false);
    }
  }

  async function startAntigravityLogin() {
    setAgyBusy(true);
    try {
      const next = await read({ method: "antigravity.auth.start" });
      setAgyAuth(next);
      if (next.authorizationUrl && desktopCreds?.openAuthUrl) {
        await desktopCreds.openAuthUrl(next.authorizationUrl).catch(() => {});
      }
    } catch (error) {
      setAgyAuth({
        phase: "error",
        authorizationUrl: null,
        message: error instanceof Error ? error.message : "Could not start Antigravity sign-in.",
      });
    } finally {
      setAgyBusy(false);
    }
  }

  async function submitAntigravityCode() {
    if (!agyCode.trim() || agyBusy) return;
    setAgyBusy(true);
    try {
      const next = await read({ method: "antigravity.auth.submit", code: agyCode.trim() });
      setAgyAuth(next);
      if (next.phase === "authenticated") {
        setAgyCode("");
        session.models(true);
      }
    } catch (error) {
      setAgyAuth((prev) => ({
        ...prev,
        message: error instanceof Error ? error.message : "Could not complete Google sign-in.",
      }));
    } finally {
      setAgyBusy(false);
    }
  }

  async function cancelAntigravityLogin() {
    setAgyBusy(true);
    try {
      const next = await read({ method: "antigravity.auth.cancel" });
      setAgyAuth(next);
      setAgyCode("");
    } catch (error) {
      setAgyAuth((prev) => ({
        ...prev,
        message: error instanceof Error ? error.message : "Could not cancel Google sign-in.",
      }));
    } finally {
      setAgyBusy(false);
    }
  }

  async function logoutAntigravity() {
    setAgyBusy(true);
    try {
      const next = await read({ method: "antigravity.auth.logout" });
      setAgyAuth(next);
      session.models(true);
    } catch (error) {
      setAgyAuth((prev) => ({
        ...prev,
        message: error instanceof Error ? error.message : "Could not sign out of Antigravity.",
      }));
    } finally {
      setAgyBusy(false);
    }
  }

  async function openGoogleLink(url: string) {
    if (desktopCreds?.openAuthUrl) {
      await desktopCreds.openAuthUrl(url).catch(() => {});
    } else {
      window.open(url, "_blank", "noopener,noreferrer");
    }
  }

  async function copyGoogleLink(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedUrl(true);
      setTimeout(() => setCopiedUrl(false), 2000);
    } catch {
      // Ignore clipboard denials.
    }
  }

  async function addAcpAgent(agent: AcpAgentConfig) {
    if (config.acpAgents.some((existing) => existing.id === agent.id)) {
      setConfigNotice(`ACP agent “${agent.name}” is already configured.`);
      return;
    }
    const next: ProviderConfig = { ...config, acpAgents: [...config.acpAgents, agent] };
    await persistConfig(next, `Added ACP agent “${agent.name}”. Probing models…`);
  }

  async function toggleAcpAgent(agentId: string) {
    const next: ProviderConfig = {
      ...config,
      acpAgents: config.acpAgents.map((item) =>
        item.id === agentId ? { ...item, enabled: !item.enabled } : item,
      ),
    };
    await persistConfig(next, "Updated ACP agent status.");
  }

  async function removeAcpAgent(agentId: string) {
    const next: ProviderConfig = {
      ...config,
      acpAgents: config.acpAgents.filter((item) => item.id !== agentId),
    };
    await persistConfig(next, "Removed ACP agent.");
  }

  const providerInfo = (kind: "antigravity" | "codex" | "opencode" | "gemini" | "local") =>
    catalog.providers.find((item) => item.provider === kind && !item.agentId);
  const providerModels = (kind: "antigravity" | "codex" | "opencode" | "gemini" | "local") =>
    catalog.models.filter((item) => item.provider === kind);

  const agyInfo = providerInfo("antigravity");
  const agyModels = providerModels("antigravity");
  const codexInfo = providerInfo("codex");
  const codexModels = providerModels("codex");
  const opencodeInfo = providerInfo("opencode");
  const opencodeModels = providerModels("opencode");
  const geminiInfo = providerInfo("gemini");
  const geminiModels = providerModels("gemini");

  return (
    <Modal title="Settings" onClose={onClose} wide>
      <div className="settings-shell">
        <nav className="settings-nav" aria-label="Settings sections">
          <button
            type="button"
            className="settings-nav-item"
            aria-current={tab === "providers" ? "page" : undefined}
            onClick={() => setTab("providers")}
          >
            <SlidersHorizontal size={15} aria-hidden="true" />
            <span>Providers</span>
          </button>
          <button
            type="button"
            className="settings-nav-item"
            aria-current={tab === "acp" ? "page" : undefined}
            onClick={() => setTab("acp")}
          >
            <Plug size={15} aria-hidden="true" />
            <span>ACP Agents</span>
            {config.acpAgents.length > 0 && <small>{config.acpAgents.length}</small>}
          </button>
          <button
            type="button"
            className="settings-nav-item"
            aria-current={tab === "book" ? "page" : undefined}
            onClick={() => setTab("book")}
          >
            <BookOpen size={15} aria-hidden="true" />
            <span>Book & Voice</span>
          </button>
          <button
            type="button"
            className="settings-nav-item"
            aria-current={tab === "appearance" ? "page" : undefined}
            onClick={() => setTab("appearance")}
          >
            <Palette size={15} aria-hidden="true" />
            <span>Appearance</span>
          </button>
        </nav>

        <div className="settings-content">
          {tab === "providers" && (
            <div className="settings-pane">
              <div className="settings-pane-head">
                <div>
                  <h3>Model providers</h3>
                  <p className="hint">
                    Connect subscriptions or API keys. Models propose ideas only—you approve every
                    change.
                  </p>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={catalogStatus === "loading"}
                  onClick={() => session.models(true)}
                >
                  <RotateCcw size={14} />
                  {catalogStatus === "loading" ? "Refreshing…" : "Refresh all"}
                </Button>
              </div>

              {catalogStatus === "error" && (
                <p className="settings-alert" role="alert">
                  Could not refresh providers. Check your CLI sign-in or network connection and try
                  again.
                </p>
              )}
              {!canManageHost && (
                <p className="hint" role="status">
                  Host provider binaries, ACP executables, and CLI sign-in are managed on the local
                  desktop host.
                </p>
              )}
              {configNotice && (
                <p className="hint" role="status">
                  {configNotice}
                </p>
              )}

              {/* Antigravity (ACP · Google account) */}
              <article className="provider-card">
                <div className="provider-card-head">
                  <span className="provider-card-icon">
                    <ProviderGlyph provider="antigravity" size={16} />
                  </span>
                  <div className="provider-card-title">
                    <strong>Antigravity</strong>
                    <small>
                      Google account · ACP
                      {agyModels.length > 0 ? ` · ${agyModels.length} models` : ""}
                    </small>
                  </div>
                  <span className="provider-pill" data-status={agyInfo?.status ?? "needs-auth"}>
                    {statusLabel(agyInfo?.status ?? (agyModels.length > 0 ? "ready" : "needs-auth"))}
                  </span>
                </div>
                <p className="provider-card-detail">
                  {agyInfo?.detail ?? "Sign in with Google to use Antigravity models via ACP."}
                </p>

                <div className="provider-card-actions">
                  {agyAuth.phase === "waiting" || agyAuth.phase === "verifying" ? (
                    <div className="auth-flow-box">
                      <p className="hint">{agyAuth.message}</p>
                      {agyAuth.authorizationUrl &&
                        (() => {
                          const authUrl = agyAuth.authorizationUrl;
                          return (
                            <div className="auth-flow-links">
                              <Button
                                type="button"
                                size="sm"
                                onClick={() => void openGoogleLink(authUrl)}
                              >
                                <ExternalLink size={14} />
                                Open Google sign-in
                              </Button>
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                onClick={() => void copyGoogleLink(authUrl)}
                              >
                                {copiedUrl ? <Check size={14} /> : <Copy size={14} />}
                                {copiedUrl ? "Copied link" : "Copy link"}
                              </Button>
                            </div>
                          );
                        })()}
                      <div className="credential-row">
                        <input
                          className="credential-input"
                          type="text"
                          autoComplete="off"
                          spellCheck={false}
                          aria-label="Antigravity authorization code"
                          placeholder="Paste authorization code or callback URL…"
                          value={agyCode}
                          disabled={agyBusy}
                          onChange={(e) => setAgyCode(e.target.value)}
                        />
                        <Button
                          type="button"
                          size="sm"
                          disabled={agyBusy || !agyCode.trim()}
                          onClick={() => void submitAntigravityCode()}
                        >
                          {agyAuth.phase === "verifying" ? "Verifying…" : "Complete sign-in"}
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={agyBusy}
                          onClick={() => void cancelAntigravityLogin()}
                        >
                          Cancel
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <div className="provider-btn-row">
                      <Button
                        type="button"
                        size="sm"
                        disabled={!canManageHost || agyBusy || agyInfo?.status === "not-installed"}
                        onClick={() => void startAntigravityLogin()}
                      >
                        <Sparkles size={14} />
                        {agyModels.length > 0 ? "Reconnect Google" : "Sign in with Google"}
                      </Button>
                      {agyModels.length > 0 && canManageHost && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={agyBusy}
                          onClick={() => void logoutAntigravity()}
                        >
                          <LogOut size={14} />
                          Sign out
                        </Button>
                      )}
                    </div>
                  )}
                  {agyAuth.message && agyAuth.phase !== "waiting" && agyAuth.phase !== "verifying" && (
                    <p className="hint" role="status">
                      {agyAuth.message}
                    </p>
                  )}
                </div>

                <details className="provider-advanced">
                  <summary>Details & CLI path</summary>
                  {agyInfo?.binaryPath && (
                    <p className="provider-card-path" title={agyInfo.binaryPath}>
                      CLI: <code>{agyInfo.binaryPath}</code>
                    </p>
                  )}
                  {agyModels.length > 0 && (
                    <div className="provider-model-chips">
                      {agyModels.map((item) => (
                        <span key={item.id} className="provider-model-chip">
                          {item.name}
                        </span>
                      ))}
                    </div>
                  )}
                  <div className="credential-row">
                    <input
                      className="credential-input"
                      type="text"
                      aria-label="Antigravity binary path"
                      placeholder="Auto-detect (agy / antigravity / T3 managed binary)"
                      value={antigravityBin}
                      onChange={(e) => setAntigravityBin(e.target.value)}
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={!canManageHost || !configLoaded || configBusy}
                      onClick={() =>
                        void persistConfig(
                          { ...config, antigravityBinary: antigravityBin.trim() || undefined },
                          "Saved Antigravity CLI path.",
                        )
                      }
                    >
                      Save
                    </Button>
                  </div>
                </details>
              </article>

              {/* Codex (ChatGPT subscription) */}
              <article className="provider-card">
                <div className="provider-card-head">
                  <span className="provider-card-icon">
                    <ProviderGlyph provider="codex" size={16} />
                  </span>
                  <div className="provider-card-title">
                    <strong>Codex</strong>
                    <small>
                      ChatGPT subscription
                      {codexModels.length > 0 ? ` · ${codexModels.length} models` : ""}
                    </small>
                  </div>
                  <span className="provider-pill" data-status={codexInfo?.status ?? "needs-auth"}>
                    {statusLabel(codexInfo?.status ?? (codexModels.length > 0 ? "ready" : "needs-auth"))}
                  </span>
                </div>
                <p className="provider-card-detail">
                  {codexInfo?.detail ?? "Run codex login in a terminal, then click Refresh all."}
                </p>
                <details className="provider-advanced">
                  <summary>Details & CLI path</summary>
                  {codexInfo?.binaryPath && (
                    <p className="provider-card-path" title={codexInfo.binaryPath}>
                      CLI: <code>{codexInfo.binaryPath}</code>
                    </p>
                  )}
                  {codexModels.length > 0 && (
                    <div className="provider-model-chips">
                      {codexModels.map((item) => (
                        <span key={item.id} className="provider-model-chip">
                          {item.name}
                        </span>
                      ))}
                    </div>
                  )}
                  <div className="credential-row">
                    <input
                      className="credential-input"
                      type="text"
                      aria-label="Codex binary path"
                      placeholder="Auto-detect (codex)"
                      value={codexBin}
                      onChange={(e) => setCodexBin(e.target.value)}
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={!canManageHost || !configLoaded || configBusy}
                      onClick={() =>
                        void persistConfig(
                          { ...config, codexBinary: codexBin.trim() || undefined },
                          "Saved Codex CLI path.",
                        )
                      }
                    >
                      Save
                    </Button>
                  </div>
                </details>
              </article>

              {/* OpenCode Go */}
              <article className="provider-card">
                <div className="provider-card-head">
                  <span className="provider-card-icon">
                    <ProviderGlyph provider="opencode" size={16} />
                  </span>
                  <div className="provider-card-title">
                    <strong>OpenCode Go</strong>
                    <small>
                      OpenCode subscription
                      {opencodeModels.length > 0 ? ` · ${opencodeModels.length} models` : ""}
                    </small>
                  </div>
                  <span className="provider-pill" data-status={opencodeInfo?.status ?? "needs-auth"}>
                    {statusLabel(
                      opencodeInfo?.status ?? (opencodeModels.length > 0 ? "ready" : "needs-auth"),
                    )}
                  </span>
                </div>
                <p className="provider-card-detail">
                  {opencodeInfo?.detail ??
                    "Run opencode auth login in a terminal, then click Refresh all."}
                </p>
                <details className="provider-advanced">
                  <summary>Details & CLI path</summary>
                  {opencodeInfo?.binaryPath && (
                    <p className="provider-card-path" title={opencodeInfo.binaryPath}>
                      CLI: <code>{opencodeInfo.binaryPath}</code>
                    </p>
                  )}
                  {opencodeModels.length > 0 && (
                    <div className="provider-model-chips">
                      {opencodeModels.map((item) => (
                        <span key={item.id} className="provider-model-chip">
                          {item.name}
                        </span>
                      ))}
                    </div>
                  )}
                  <div className="credential-row">
                    <input
                      className="credential-input"
                      type="text"
                      aria-label="OpenCode binary path"
                      placeholder="Auto-detect (opencode)"
                      value={opencodeBin}
                      onChange={(e) => setOpencodeBin(e.target.value)}
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={!canManageHost || !configLoaded || configBusy}
                      onClick={() =>
                        void persistConfig(
                          { ...config, opencodeBinary: opencodeBin.trim() || undefined },
                          "Saved OpenCode CLI path.",
                        )
                      }
                    >
                      Save
                    </Button>
                  </div>
                </details>
              </article>

              {/* Google Gemini API Key */}
              <article className="provider-card">
                <div className="provider-card-head">
                  <span className="provider-card-icon">
                    <ProviderGlyph provider="gemini" size={16} />
                  </span>
                  <div className="provider-card-title">
                    <strong>Google Gemini</strong>
                    <small>API key</small>
                  </div>
                  <span className="provider-pill" data-status={geminiInfo?.status ?? "needs-auth"}>
                    {statusLabel(
                      geminiInfo?.status ?? (geminiModels.length > 0 ? "ready" : "needs-auth"),
                    )}
                  </span>
                </div>
                <p className="provider-card-detail">
                  {geminiInfo?.detail ?? "Connect with a Google Gemini API key."}
                </p>
                {desktopCreds && credStatus && (
                  <div className="credential-box">
                    <div className="row-between">
                      <strong className="credential-head">
                        <KeyRound size={15} />
                        Google Gemini API key
                      </strong>
                      <span className="hint">
                        {credStatus.remote
                          ? "Managed on remote server"
                          : credStatus.gemini === "keychain"
                            ? "Stored in OS keychain"
                            : credStatus.gemini === "env"
                              ? "Provided by environment"
                              : credStatus.encryptionAvailable
                                ? "Not configured"
                                : "OS keychain unavailable"}
                      </span>
                    </div>
                    {!credStatus.remote &&
                      (credStatus.encryptionAvailable || credStatus.hasStoredKey) && (
                        <div className="credential-row">
                          {credStatus.encryptionAvailable && (
                            <>
                              <input
                                className="credential-input"
                                type="password"
                                autoComplete="off"
                                spellCheck={false}
                                aria-label="Google Gemini API key"
                                placeholder={
                                  credStatus.gemini === "keychain"
                                    ? "Enter a new key to replace saved key"
                                    : "Paste Gemini API key (stored encrypted in OS keychain)"
                                }
                                value={geminiDraft}
                                onChange={(e) => setGeminiDraft(e.target.value)}
                              />
                              <Button
                                type="button"
                                size="sm"
                                disabled={credBusy || !geminiDraft.trim()}
                                onClick={() => void saveGeminiKey()}
                              >
                                Save key
                              </Button>
                            </>
                          )}
                          {credStatus.hasStoredKey && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              disabled={credBusy}
                              onClick={() => void clearGeminiKey()}
                            >
                              <Trash2 size={14} />
                              Remove
                            </Button>
                          )}
                        </div>
                      )}
                    <p className="hint">
                      {credStatus.remote
                        ? "Remote libraries read provider credentials from the remote server environment."
                        : credStatus.encryptionAvailable
                          ? "Encrypted by your OS keychain via Electron safeStorage; never readable by the UI or written in plaintext."
                          : "OS keychain encryption is unavailable in this desktop session. Set BOOKBIND_GEMINI_KEY in your environment instead."}
                    </p>
                    {credNotice && (
                      <p className="hint" role="status">
                        {credNotice}
                      </p>
                    )}
                  </div>
                )}
              </article>

              {/* On-device rules */}
              <article className="provider-card">
                <div className="provider-card-head">
                  <span className="provider-card-icon">
                    <ProviderGlyph provider="local" size={16} />
                  </span>
                  <div className="provider-card-title">
                    <strong>On-device rules</strong>
                    <small>Offline non-AI pattern matching</small>
                  </div>
                  <span className="provider-pill" data-status="ready">
                    Ready
                  </span>
                </div>
                <p className="provider-card-detail">
                  Runs locally with zero external network calls for character trait capture, continuity
                  fixes, and prose cadence scans.
                </p>
              </article>
            </div>
          )}

          {tab === "acp" && (
            <div className="settings-pane">
              <div className="settings-pane-head">
                <div>
                  <h3>ACP Agents</h3>
                  <p className="hint">
                    Connect Agent Client Protocol (ACP) stdio agents. Bookbind denies ACP protocol
                    tool/permission requests and runs sessions in an empty temp folder, but ACP binaries
                    run as normal local processes—only add agents you trust.
                  </p>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={catalogStatus === "loading"}
                  onClick={() => session.models(true)}
                >
                  <RotateCcw size={14} />
                  {catalogStatus === "loading" ? "Probing…" : "Re-probe"}
                </Button>
              </div>

              {configNotice && (
                <p className="hint" role="status">
                  {configNotice}
                </p>
              )}

              <section className="stack tight">
                <h4>Configured ACP agents</h4>
                {config.acpAgents.length === 0 ? (
                  <p className="hint">
                    No custom ACP agents configured yet. Add one below or browse the ACP Registry.
                  </p>
                ) : (
                  <div className="acp-list">
                    {config.acpAgents.map((agent) => {
                      const info = catalog.providers.find(
                        (entry) => entry.provider === "acp" && entry.agentId === agent.id,
                      );
                      const count = catalog.models.filter(
                        (entry) => entry.provider === "acp" && entry.agentId === agent.id,
                      ).length;
                      return (
                        <article className="provider-card" key={agent.id}>
                          <div className="provider-card-head">
                            <span className="provider-card-icon">
                              <Plug size={15} aria-hidden="true" />
                            </span>
                            <div className="provider-card-title">
                              <strong>{agent.name}</strong>
                              <small>
                                <code>
                                  {agent.command} {agent.args.join(" ")}
                                </code>
                              </small>
                            </div>
                            <span
                              className="provider-pill"
                              data-status={
                                agent.enabled ? (info?.status ?? "needs-auth") : "not-installed"
                              }
                            >
                              {agent.enabled
                                ? count > 0
                                  ? `${count} ${count === 1 ? "model" : "models"}`
                                  : statusLabel(info?.status)
                                : "Disabled"}
                            </span>
                          </div>
                          {info?.detail && <p className="provider-card-detail">{info.detail}</p>}
                          <div className="provider-btn-row">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={!canManageHost || !configLoaded || configBusy}
                              onClick={() => void toggleAcpAgent(agent.id)}
                            >
                              {agent.enabled ? "Disable" : "Enable"}
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              disabled={!canManageHost || !configLoaded || configBusy}
                              onClick={() => void removeAcpAgent(agent.id)}
                            >
                              <Trash2 size={14} />
                              Remove
                            </Button>
                          </div>
                        </article>
                      );
                    })}
                  </div>
                )}

                <details
                  className="provider-card acp-add-fold"
                  open={Boolean(acpName || acpCommand || acpArgs)}
                >
                  <summary className="acp-add-summary">
                    <Plus size={14} aria-hidden="true" />
                    <span>Add custom ACP agent</span>
                  </summary>
                  <form
                    className="acp-add-form"
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (!acpName.trim() || !acpCommand.trim() || configBusy) return;
                      const name = acpName.trim();
                      void addAcpAgent({
                        id: slugifyId(name),
                        name,
                        command: acpCommand.trim(),
                        args: parseArgs(acpArgs),
                        enabled: true,
                      }).then(() => {
                        setAcpName("");
                        setAcpCommand("");
                        setAcpArgs("");
                      });
                    }}
                  >
                    <div className="acp-form-grid">
                      <label className="field">
                        Display name
                        <input
                          value={acpName}
                          placeholder="e.g. Kimi ACP"
                          maxLength={120}
                          onChange={(e) => setAcpName(e.target.value)}
                        />
                      </label>
                      <label className="field">
                        Executable command
                        <input
                          value={acpCommand}
                          placeholder="e.g. /usr/local/bin/my-agent or npx"
                          maxLength={512}
                          onChange={(e) => setAcpCommand(e.target.value)}
                        />
                      </label>
                    </div>
                    <label className="field">
                      Arguments (space-separated)
                      <input
                        value={acpArgs}
                        placeholder="e.g. acp --stdio"
                        maxLength={512}
                        onChange={(e) => setAcpArgs(e.target.value)}
                      />
                    </label>
                    <div className="action-row">
                      <Button
                        type="submit"
                        size="sm"
                        disabled={
                          !canManageHost ||
                          !configLoaded ||
                          configBusy ||
                          !acpName.trim() ||
                          !acpCommand.trim()
                        }
                      >
                        <Plus size={14} />
                        Add ACP agent
                      </Button>
                    </div>
                  </form>
                </details>
              </section>

              <section className="stack tight acp-registry-section">
                <div className="row-between">
                  <h4>ACP Registry</h4>
                  <small>cdn.agentclientprotocol.com</small>
                </div>
                <p className="hint">
                  Adding a registry agent configures Bookbind to run its package command locally on
                  refresh—only add trusted agents.
                </p>
                <form
                  className="credential-row"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void loadRegistry(registryQuery);
                  }}
                >
                  <div className="acp-search-box">
                    <Search size={14} className="acp-search-icon" aria-hidden="true" />
                    <input
                      className="credential-input acp-search-input"
                      type="text"
                      aria-label="Search ACP Registry"
                      placeholder="Search official ACP Registry agents…"
                      value={registryQuery}
                      onChange={(e) => setRegistryQuery(e.target.value)}
                    />
                  </div>
                  <Button type="submit" variant="outline" size="sm" disabled={registryLoading}>
                    {registryLoading ? "Searching…" : "Search"}
                  </Button>
                </form>

                {registryError && (
                  <p className="hint" role="alert">
                    {registryError}
                  </p>
                )}

                <div className="acp-registry-list">
                  {registryEntries.map((entry) => {
                    const alreadyAdded = config.acpAgents.some(
                      (item) => item.registryId === entry.id || item.id === entry.id,
                    );
                    return (
                      <article className="acp-registry-row" key={entry.id}>
                        <div className="acp-registry-info">
                          <div className="acp-registry-title">
                            <strong>{entry.name}</strong>
                            {entry.version && <small>v{entry.version}</small>}
                            {entry.distributions.map((dist) => (
                              <span key={dist} className="provider-model-chip">
                                {dist}
                              </span>
                            ))}
                          </div>
                          {entry.description && <p className="hint">{entry.description}</p>}
                        </div>
                        <Button
                          type="button"
                          variant={alreadyAdded ? "ghost" : "outline"}
                          size="sm"
                          disabled={!canManageHost || !configLoaded || alreadyAdded || configBusy}
                          onClick={() => {
                            if (entry.command) {
                              void addAcpAgent({
                                id: slugifyId(entry.id),
                                name: entry.name,
                                command: entry.command,
                                args: entry.args ?? [],
                                enabled: true,
                                registryId: entry.id,
                                description: entry.description.slice(0, 400),
                              });
                            } else {
                              setAcpName(entry.name);
                              setAcpCommand(entry.id);
                              setAcpArgs("acp");
                              setConfigNotice(
                                `Prefilled “${entry.name}”. Enter its installed executable path above and click Add ACP agent.`,
                              );
                            }
                          }}
                        >
                          {alreadyAdded ? "Added" : "Add"}
                        </Button>
                      </article>
                    );
                  })}
                  {registryLoaded &&
                    !registryLoading &&
                    registryEntries.length === 0 &&
                    !registryError && <p className="hint">No matching ACP Registry agents found.</p>}
                </div>
              </section>
            </div>
          )}

          {tab === "book" && (
            <form
              className="settings-pane"
              onSubmit={(e) => {
                e.preventDefault();
                const trimmedSeries = series.trim() || null;
                const parsedVolume = trimmedSeries && volume.trim() ? Number(volume) : null;
                const nextVolume =
                  parsedVolume &&
                  Number.isInteger(parsedVolume) &&
                  parsedVolume > 0 &&
                  parsedVolume <= 999
                    ? parsedVolume
                    : null;
                run(async () => {
                  await session.dispatch({
                    type: "project.settings",
                    projectId: book.project.id,
                    title,
                    format,
                    series: trimmedSeries,
                    volume: nextVolume,
                    seriesPaused: Boolean(trimmedSeries && seriesPaused),
                    voice,
                    base,
                  });
                  onClose();
                });
              }}
            >
              <h3>Book & Author Voice</h3>
              <label className="field">
                Working title
                <input
                  value={title}
                  maxLength={140}
                  onChange={(e) => setTitle(e.target.value)}
                  required
                />
              </label>
              <label className="field">
                Book format
                <select value={format} onChange={(e) => setFormat(e.target.value as Format)}>
                  {formats.map((item) => (
                    <option key={item} value={item}>
                      {item}
                    </option>
                  ))}
                </select>
              </label>
              <div className="metadata">
                <label className="field">
                  Series
                  <input
                    value={series}
                    maxLength={140}
                    placeholder="Optional series title"
                    onChange={(e) => setSeries(e.target.value)}
                  />
                </label>
                <label className="field">
                  Volume
                  <input
                    type="number"
                    min={1}
                    max={999}
                    step={1}
                    disabled={!series.trim()}
                    value={volume}
                    placeholder="e.g. 1"
                    onChange={(e) => setVolume(e.target.value)}
                  />
                </label>
              </div>
              {series.trim() && (
                <label className="inline-check">
                  <input
                    type="checkbox"
                    checked={seriesPaused}
                    onChange={(e) => setSeriesPaused(e.target.checked)}
                  />
                  <span>Pause cross-book series continuity for this volume</span>
                </label>
              )}
              <label className="field">
                Voice preferences
                <textarea
                  rows={3}
                  value={voice.preferences}
                  maxLength={4000}
                  placeholder="Tone, sentence rhythm, words to avoid."
                  onChange={(e) => setVoice({ ...voice, preferences: e.target.value })}
                />
              </label>
              <label className="field">
                <span className="row-between">
                  <span>Voice sample</span>
                  {voice.sample.trim() && <small>{voice.sample.trim().split(/\s+/).length} words</small>}
                </span>
                <textarea
                  rows={3}
                  value={voice.sample}
                  maxLength={4000}
                  placeholder="A paragraph of your own prose that feels right for this book."
                  onChange={(e) => setVoice({ ...voice, sample: e.target.value })}
                />
              </label>
              <div className="action-row">
                <Button variant="ghost" type="button" onClick={onClose}>
                  Cancel
                </Button>
                <Button type="submit" disabled={busy || !title.trim()}>
                  Save preferences
                </Button>
              </div>
            </form>
          )}

          {tab === "appearance" && (
            <div className="settings-pane">
              <h3>Appearance & Shortcuts</h3>
              <div className="provider-card">
                <div className="row-between">
                  <div>
                    <strong>Theme</strong>
                    <p className="hint">Switch between warm paper light mode and charcoal dark mode.</p>
                  </div>
                  <Theme />
                </div>
              </div>
              <div className="provider-card">
                <strong>Keyboard shortcuts</strong>
                <div className="help-list">
                  {[
                    ["New scene", "Ctrl N"],
                    ["New thread", "Ctrl Shift N"],
                    ["Send idea", "Ctrl Enter"],
                    ["Save now", "Ctrl S"],
                    ["Toggle navigation", "Ctrl \\"],
                    ["Toggle thread", "Ctrl J"],
                    ["Toggle workspace", "Ctrl Shift J"],
                    ["Open settings", "Ctrl ,"],
                    ["Inspect an underlined word", "Alt Enter"],
                  ].map(([label, keys]) => (
                    <div className="row-between" key={label}>
                      <span>{label}</span>
                      <kbd>{keys}</kbd>
                    </div>
                  ))}
                </div>
                <p className="hint">On macOS, use Command in place of Ctrl.</p>
              </div>
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}
