import type { Catalog, Model } from "@bookbind/core/protocol";
import {
  Check,
  ChevronDown,
  Cpu,
  Gem,
  Laptop,
  Plug,
  Plus,
  Search,
  Sparkles,
  Star,
  Terminal,
  X,
} from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import * as m from "./model.ts";
import "./ModelPicker.css";

const FAVORITES_KEY = "bookbind.modelFavorites.v1";

function loadFavorites(): string[] {
  try {
    const raw = localStorage.getItem(FAVORITES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string").slice(0, 64)
      : [];
  } catch {
    return [];
  }
}

function saveFavorites(ids: readonly string[]) {
  try {
    localStorage.setItem(FAVORITES_KEY, JSON.stringify(ids));
  } catch {
    // Ignore storage quota errors.
  }
}

export type ProviderTab = {
  key: string;
  provider: Model["provider"];
  agentId?: string;
  label: string;
  shortLabel: string;
  status: "ready" | "needs-auth" | "not-installed" | "error";
  detail: string;
  models: Model[];
};

export function ProviderGlyph({ provider, size = 15 }: { provider: Model["provider"]; size?: number }) {
  switch (provider) {
    case "antigravity":
      return <Sparkles size={size} aria-hidden="true" />;
    case "codex":
      return <Terminal size={size} aria-hidden="true" />;
    case "opencode":
      return <Cpu size={size} aria-hidden="true" />;
    case "gemini":
      return <Gem size={size} aria-hidden="true" />;
    case "acp":
      return <Plug size={size} aria-hidden="true" />;
    case "local":
      return <Laptop size={size} aria-hidden="true" />;
  }
}

const BUILTIN_ORDER: readonly Model["provider"][] = [
  "antigravity",
  "codex",
  "opencode",
  "gemini",
  "local",
];

export function buildProviderTabs(catalog: Catalog, remote = false): ProviderTab[] {
  const tabs: ProviderTab[] = [];
  const seenKeys = new Set<string>();

  for (const kind of BUILTIN_ORDER) {
    const info = catalog.providers.find((entry) => entry.provider === kind && !entry.agentId);
    const models = catalog.models.filter((item) => item.provider === kind);
    if (!info && models.length === 0) continue;
    const status =
      info?.status ?? (models.length > 0 ? "ready" : kind === "local" ? "ready" : "needs-auth");
    tabs.push({
      key: kind,
      provider: kind,
      label: m.providerGroupLabel(kind, remote),
      shortLabel: m.providerLabel(kind),
      status,
      detail: info?.detail ?? "",
      models,
    });
    seenKeys.add(kind);
  }

  for (const info of catalog.providers) {
    if (info.provider !== "acp" || !info.agentId) continue;
    const key = `acp:${info.agentId}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    const models = catalog.models.filter(
      (item) => item.provider === "acp" && item.agentId === info.agentId,
    );
    tabs.push({
      key,
      provider: "acp",
      agentId: info.agentId,
      label: info.agentName ? `ACP · ${info.agentName}` : `ACP · ${info.agentId}`,
      shortLabel: info.agentName ?? info.agentId,
      status: info.status ?? (models.length > 0 ? "ready" : "error"),
      detail: info.detail,
      models,
    });
  }

  for (const item of catalog.models) {
    if (item.provider !== "acp") continue;
    const key = `acp:${item.agentId ?? "custom"}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    const models = catalog.models.filter(
      (entry) => entry.provider === "acp" && (entry.agentId ?? "custom") === (item.agentId ?? "custom"),
    );
    tabs.push({
      key,
      provider: "acp",
      agentId: item.agentId,
      label: item.agentName ? `ACP · ${item.agentName}` : "ACP Agent",
      shortLabel: item.agentName ?? item.agentId ?? "ACP",
      status: "ready",
      detail: "Connected via ACP",
      models,
    });
  }

  return tabs;
}

export type ModelPickerProps = {
  id: string;
  catalog: Catalog;
  catalogStatus: "loading" | "ready" | "error";
  activeModelId: string;
  selectedModel: Model | undefined;
  isUnavailable: boolean;
  remote: boolean;
  disabled: boolean;
  onSelect: (modelId: string) => void;
  onOpenSettings: (tab?: "providers" | "acp") => void;
};

export function ModelPicker({
  id,
  catalog,
  catalogStatus,
  activeModelId,
  selectedModel,
  isUnavailable,
  remote,
  disabled,
  onSelect,
  onOpenSettings,
}: ModelPickerProps) {
  const listboxId = useId();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [favorites, setFavorites] = useState<string[]>(() => loadFavorites());
  const [activeTab, setActiveTab] = useState<string>("all");
  const [highlight, setHighlight] = useState(0);
  const [coords, setCoords] = useState<{ left: number; bottom: number; width: number } | null>(null);

  const triggerRef = useRef<HTMLButtonElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const tabs = useMemo(() => buildProviderTabs(catalog, remote), [catalog, remote]);
  const favoriteSet = useMemo(() => new Set(favorites), [favorites]);

  const defaultTabKey = useMemo(() => {
    if (selectedModel) {
      return selectedModel.provider === "acp" && selectedModel.agentId
        ? `acp:${selectedModel.agentId}`
        : selectedModel.provider;
    }
    const firstReady = tabs.find((tab) => tab.models.length > 0);
    return firstReady?.key ?? tabs[0]?.key ?? "favorites";
  }, [selectedModel, tabs]);

  const effectiveTab = useMemo(() => {
    if (activeTab === "favorites") return "favorites";
    if (tabs.some((tab) => tab.key === activeTab)) return activeTab;
    return defaultTabKey;
  }, [activeTab, tabs, defaultTabKey]);

  const currentTab = tabs.find((tab) => tab.key === effectiveTab);

  const visibleModels = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (query) {
      return catalog.models.filter((item) => {
        const providerName = m.providerGroupLabel(item.provider, remote).toLowerCase();
        const agentName = item.agentName?.toLowerCase() ?? "";
        return (
          item.name.toLowerCase().includes(query) ||
          item.id.toLowerCase().includes(query) ||
          providerName.includes(query) ||
          agentName.includes(query)
        );
      });
    }
    if (effectiveTab === "favorites") {
      return catalog.models.filter((item) => favoriteSet.has(item.id));
    }
    return currentTab?.models ?? [];
  }, [search, catalog.models, effectiveTab, favoriteSet, currentTab, remote]);

  const activeHighlight = visibleModels.length > 0 ? Math.min(highlight, visibleModels.length - 1) : 0;

  useEffect(() => {
    if (!open) return;
    const position = () => {
      const rect = triggerRef.current?.getBoundingClientRect();
      if (!rect) return;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const width = Math.min(430, Math.max(300, vw - 20));
      const left = Math.max(10, Math.min(rect.left, vw - width - 10));
      const bottom = Math.max(10, vh - rect.top + 8);
      setCoords({ left, bottom, width });
    };
    position();
    requestAnimationFrame(() => searchRef.current?.focus());

    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (popupRef.current?.contains(target) || triggerRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open]);

  const toggleOpen = () => {
    if (disabled) return;
    setOpen((prev) => {
      if (!prev) {
        setSearch("");
        setActiveTab(defaultTabKey);
      }
      return !prev;
    });
  };

  const pickModel = (modelId: string) => {
    onSelect(modelId);
    setOpen(false);
    triggerRef.current?.focus();
  };

  const toggleFavorite = (modelId: string) => {
    setFavorites((prev) => {
      const next = prev.includes(modelId) ? prev.filter((item) => item !== modelId) : [modelId, ...prev];
      saveFavorites(next);
      return next;
    });
  };

  const triggerText = selectedModel
    ? m.formatGroupedModelLabel(selectedModel, remote)
    : isUnavailable && activeModelId
      ? catalogStatus === "loading"
        ? "Checking models…"
        : `${m.formatModelBadge(activeModelId, catalog, remote)} (Unavailable)`
      : catalogStatus === "loading"
        ? "Checking models…"
        : catalog.models.length === 0
          ? "No models available"
          : "Select a model…";

  return (
    <div className="model-picker">
      <button
        ref={triggerRef}
        id={id}
        type="button"
        role="combobox"
        aria-label="Model"
        aria-expanded={open}
        aria-controls={listboxId}
        aria-haspopup="listbox"
        data-model-id={activeModelId}
        data-unavailable={isUnavailable ? "true" : "false"}
        className="conversation-model-select model-picker-trigger"
        disabled={disabled}
        onClick={toggleOpen}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            if (!open) toggleOpen();
          }
        }}
      >
        <span className="model-picker-trigger-lead">
          {selectedModel ? (
            <ProviderGlyph provider={selectedModel.provider} size={14} />
          ) : (
            <Sparkles size={14} className="model-picker-muted-icon" aria-hidden="true" />
          )}
          <span className="model-picker-trigger-label">{triggerText}</span>
        </span>
        <ChevronDown size={14} className="model-picker-trigger-chevron" aria-hidden="true" />
      </button>

      {open && (
        <div
          ref={popupRef}
          role="dialog"
          aria-label="Model selector"
          className="model-picker-popover"
          style={
            coords
              ? { left: `${coords.left}px`, bottom: `${coords.bottom}px`, width: `${coords.width}px` }
              : undefined
          }
          onKeyDown={(e) => {
            if (e.key !== "Tab") return;
            const focusable = popupRef.current?.querySelectorAll<HTMLElement>(
              'button:not(:disabled), input:not(:disabled), [tabindex="0"]',
            );
            if (!focusable || focusable.length === 0) return;
            const first = focusable[0];
            const last = focusable[focusable.length - 1];
            if (e.shiftKey && document.activeElement === first) {
              e.preventDefault();
              last?.focus();
            } else if (!e.shiftKey && document.activeElement === last) {
              e.preventDefault();
              first?.focus();
            }
          }}
        >
          <div className="model-picker-rail" role="toolbar" aria-label="Model providers">
            <button
              type="button"
              className="model-picker-rail-btn"
              aria-pressed={!search && effectiveTab === "favorites"}
              aria-label="Favorites"
              title="Favorites"
              onClick={() => {
                setSearch("");
                setActiveTab("favorites");
                setHighlight(0);
              }}
            >
              <Star size={15} aria-hidden="true" />
            </button>

            <div className="model-picker-rail-divider" />

            <div className="model-picker-rail-scroll">
              {tabs.map((tab) => (
                <button
                  key={tab.key}
                  type="button"
                  className="model-picker-rail-btn"
                  aria-pressed={!search && effectiveTab === tab.key}
                  aria-label={`${tab.label} (${tab.models.length})`}
                  title={`${tab.label}${tab.detail ? ` — ${tab.detail}` : ""}`}
                  onClick={() => {
                    setSearch("");
                    setActiveTab(tab.key);
                    setHighlight(0);
                  }}
                >
                  <ProviderGlyph provider={tab.provider} size={16} />
                  <span className="model-picker-dot" data-status={tab.status} aria-hidden="true" />
                </button>
              ))}
            </div>

            <div className="model-picker-rail-divider" />

            <button
              type="button"
              className="model-picker-rail-btn"
              aria-label="Add provider or ACP agent"
              title="Add provider or ACP agent"
              onClick={() => {
                setOpen(false);
                onOpenSettings("providers");
              }}
            >
              <Plus size={15} aria-hidden="true" />
            </button>
          </div>

          <div className="model-picker-body">
            <div className="model-picker-search">
              <Search size={14} className="model-picker-search-icon" aria-hidden="true" />
              <input
                ref={searchRef}
                type="text"
                role="combobox"
                aria-label="Search models"
                aria-expanded={true}
                aria-controls={listboxId}
                aria-autocomplete="list"
                aria-activedescendant={
                  visibleModels[activeHighlight] ? `${listboxId}-opt-${activeHighlight}` : undefined
                }
                className="model-picker-search-input"
                placeholder="Search models…"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setHighlight(0);
                }}
                onKeyDown={(e) => {
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    setHighlight((prev) =>
                      visibleModels.length > 0 ? (prev + 1) % visibleModels.length : 0,
                    );
                  } else if (e.key === "ArrowUp") {
                    e.preventDefault();
                    setHighlight((prev) =>
                      visibleModels.length > 0
                        ? (prev - 1 + visibleModels.length) % visibleModels.length
                        : 0,
                    );
                  } else if (e.key === "Enter" && visibleModels[activeHighlight]) {
                    e.preventDefault();
                    pickModel(visibleModels[activeHighlight].id);
                  }
                }}
              />
              {search && (
                <button
                  type="button"
                  className="model-picker-search-clear"
                  aria-label="Clear search"
                  onClick={() => setSearch("")}
                >
                  <X size={13} aria-hidden="true" />
                </button>
              )}
            </div>

            <div className="model-picker-section-head">
              <span>
                {search.trim()
                  ? `Search results`
                  : effectiveTab === "favorites"
                    ? "Favorites"
                    : (currentTab?.label ?? "Models")}
              </span>
              <small>{visibleModels.length}</small>
            </div>

            <div
              id={listboxId}
              role="listbox"
              aria-label="Available models"
              className="model-picker-list"
            >
              {visibleModels.length > 0 ? (
                visibleModels.map((item, index) => {
                  const isSelected = item.id === activeModelId;
                  const isFav = favoriteSet.has(item.id);
                  return (
                    <div
                      key={item.id}
                      className="model-picker-row-wrap"
                      data-selected={isSelected ? "true" : "false"}
                      data-highlighted={index === activeHighlight ? "true" : "false"}
                    >
                      <button
                        type="button"
                        id={`${listboxId}-opt-${index}`}
                        role="option"
                        aria-selected={isSelected}
                        data-model-id={item.id}
                        className="model-picker-row"
                        onMouseEnter={() => setHighlight(index)}
                        onClick={() => pickModel(item.id)}
                      >
                        <span className="model-picker-row-icon">
                          <ProviderGlyph provider={item.provider} size={14} />
                        </span>
                        <span className="model-picker-row-main">
                          <span className="model-picker-row-name" title={item.name}>
                            {m.formatGroupedModelLabel(item, remote)}
                          </span>
                          {(search.trim() || effectiveTab === "favorites") && (
                            <span className="model-picker-row-sub">
                              {item.agentName ?? m.providerLabel(item.provider)}
                            </span>
                          )}
                        </span>
                        {m.isLocalModel(item) && <span className="model-picker-badge">non-AI</span>}
                        {item.provider === "acp" && <span className="model-picker-badge">ACP</span>}
                        {isSelected && (
                          <Check size={14} className="model-picker-check" aria-hidden="true" />
                        )}
                      </button>
                      <button
                        type="button"
                        className="model-picker-star"
                        data-starred={isFav ? "true" : "false"}
                        aria-label={isFav ? `Unfavorite ${item.name}` : `Favorite ${item.name}`}
                        title={isFav ? "Remove from favorites" : "Add to favorites"}
                        onClick={() => toggleFavorite(item.id)}
                      >
                        <Star size={13} fill={isFav ? "currentColor" : "none"} aria-hidden="true" />
                      </button>
                    </div>
                  );
                })
              ) : effectiveTab === "favorites" && !search.trim() ? (
                <div className="model-picker-empty">
                  <p>Star any model to pin it here for quick switching.</p>
                </div>
              ) : search.trim() ? (
                <div className="model-picker-empty">
                  <p>No models match “{search.trim()}”.</p>
                </div>
              ) : (
                <div className="model-picker-empty">
                  <p>{currentTab?.detail || "No models are connected for this provider yet."}</p>
                  <button
                    type="button"
                    className="conversation-btn"
                    data-variant="primary"
                    onClick={() => {
                      setOpen(false);
                      onOpenSettings(currentTab?.provider === "acp" ? "acp" : "providers");
                    }}
                  >
                    {currentTab?.provider === "antigravity"
                      ? "Connect Antigravity"
                      : "Open provider settings"}
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
