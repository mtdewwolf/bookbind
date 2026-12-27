import { type Canon, entityKinds, established, type Fact } from "@bookbind/core";
import type { Command, Receipt, Snapshot } from "@bookbind/core/protocol";
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  ChevronDown,
  CircleAlert,
  Eye,
  EyeOff,
  GitCompareArrows,
  History,
  Lock,
  MessageSquareText,
  PenLine,
  Plus,
  Search,
  ShieldAlert,
  Sparkles,
  Unlock,
  X,
} from "lucide-react";
import { type FormEvent, useEffect, useId, useMemo, useRef, useState } from "react";
import { Button } from "../ui/button.tsx";
import * as m from "./model.ts";
import "./StoryBible.css";

export type StoryBibleProps = {
  book: Snapshot;
  selected?: string;
  onSelect: (id: string) => void;
  onThread: (id: string) => void;
  dispatch: (cmd: Command) => Promise<Receipt>;
};

const STATUS_FILTERS: ReadonlyArray<{ id: m.StatusFilter; label: string }> = [
  { id: "all", label: "All" },
  { id: "review", label: "Needs review" },
  { id: "approved", label: "Approved" },
  { id: "idea", label: "Ideas" },
  { id: "dismissed", label: "Dismissed" },
];

function DiffText({ parts }: { parts: readonly m.TextDiffPart[] }) {
  let cursor = 0;
  return (
    <p className="bible-diff-text">
      {parts.map((part) => {
        const key = `${part.kind}:${cursor}`;
        cursor += part.value.length;
        if (part.kind === "removed") {
          return (
            <del key={key} className="bible-diff-del">
              {part.value}
            </del>
          );
        }
        if (part.kind === "added") {
          return (
            <ins key={key} className="bible-diff-ins">
              {part.value}
            </ins>
          );
        }
        return <span key={key}>{part.value}</span>;
      })}
    </p>
  );
}

function VersionDiffView({
  comparison,
  showUnchanged = false,
}: {
  comparison: m.VersionComparison;
  showUnchanged?: boolean;
}) {
  if (comparison.changedFields.length === 0) {
    return (
      <div className="bible-diff-card">
        <p className="bible-muted-copy">No field differences between these versions.</p>
      </div>
    );
  }

  const factRows = showUnchanged
    ? comparison.facts.rows
    : comparison.facts.rows.filter((row) => row.kind !== "unchanged");

  const factKeyCounts = new Map<string, number>();

  return (
    <div className="bible-diff-card">
      {(comparison.name.changed || showUnchanged) && (
        <div className="bible-diff-field">
          <span className="bible-diff-label">Name</span>
          <DiffText parts={comparison.name.parts} />
        </div>
      )}
      {(comparison.kind.changed || showUnchanged) && (
        <div className="bible-diff-field">
          <span className="bible-diff-label">Type</span>
          <div className="bible-diff-inline">
            {comparison.kind.changed ? (
              <>
                <del className="bible-diff-del">{m.formatEntityKind(comparison.kind.before)}</del>
                <ArrowRight size={13} aria-hidden="true" />
                <ins className="bible-diff-ins">{m.formatEntityKind(comparison.kind.after)}</ins>
              </>
            ) : (
              <span>{m.formatEntityKind(comparison.kind.after)}</span>
            )}
          </div>
        </div>
      )}
      {(comparison.status.changed || showUnchanged) && (
        <div className="bible-diff-field">
          <span className="bible-diff-label">Status</span>
          <div className="bible-diff-inline">
            {comparison.status.changed ? (
              <>
                <span className="bible-status" data-tone={comparison.status.before}>
                  {m.formatCanonStatus(comparison.status.before)}
                </span>
                <ArrowRight size={13} aria-hidden="true" />
                <span className="bible-status" data-tone={comparison.status.after}>
                  {m.formatCanonStatus(comparison.status.after)}
                </span>
              </>
            ) : (
              <span className="bible-status" data-tone={comparison.status.after}>
                {m.formatCanonStatus(comparison.status.after)}
              </span>
            )}
          </div>
        </div>
      )}
      {(comparison.description.changed || showUnchanged) && (
        <div className="bible-diff-field">
          <span className="bible-diff-label">Description</span>
          <DiffText parts={comparison.description.parts} />
        </div>
      )}
      {(comparison.facts.changed || (showUnchanged && factRows.length > 0)) && (
        <div className="bible-diff-field">
          <span className="bible-diff-label">Facts</span>
          <ul className="bible-diff-facts">
            {factRows.map((row) => {
              const base =
                row.kind === "changed"
                  ? `${row.kind}:${row.key}:${row.before}:${row.after}`
                  : `${row.kind}:${row.key}:${row.value}`;
              const count = (factKeyCounts.get(base) ?? 0) + 1;
              factKeyCounts.set(base, count);
              const rowKey = count === 1 ? base : `${base}#${count}`;
              const label = row.key === "detail" ? "Detail" : m.formatFactKey(row.key);
              if (row.kind === "changed") {
                return (
                  <li key={rowKey} className="bible-diff-fact" data-diff="changed">
                    <strong>{label}:</strong>
                    <del className="bible-diff-del">{row.before}</del>
                    <ArrowRight size={12} aria-hidden="true" />
                    <ins className="bible-diff-ins">{row.after}</ins>
                  </li>
                );
              }
              const prefix = row.kind === "added" ? "+" : row.kind === "removed" ? "−" : "·";
              return (
                <li key={rowKey} className="bible-diff-fact" data-diff={row.kind}>
                  <span aria-hidden="true">{prefix}</span>
                  <span>
                    <strong>{label}:</strong> {row.value}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {comparison.quote.changed && (
        <div className="bible-diff-field">
          <span className="bible-diff-label">Source passage</span>
          <DiffText parts={comparison.quote.parts} />
        </div>
      )}
    </div>
  );
}

function FactEditor({
  facts,
  kind,
  disabled,
  onChange,
}: {
  facts: readonly m.DraftFact[];
  kind: Canon["kind"];
  disabled: boolean;
  onChange: (next: m.DraftFact[]) => void;
}) {
  const atLimit = facts.length >= m.MAX_FACTS;

  const addFact = (key: Fact["key"]) => {
    if (atLimit) return;
    onChange([...facts, { id: m.nextDraftFactId(), key, value: "" }]);
  };

  const updateFact = (id: string, patch: Partial<Pick<m.DraftFact, "key" | "value">>) => {
    onChange(facts.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  };

  const removeFact = (id: string) => {
    onChange(facts.filter((item) => item.id !== id));
  };

  const quickKeys: Fact["key"][] =
    kind === "character"
      ? ["eyes", "hair", "age", "location", "possession", "injury", "knowledge", "detail"]
      : ["detail"];

  return (
    <div className="bible-fact-editor">
      <div className="bible-field-label">
        <span>Facts</span>
        <span className="bible-field-hint">
          {facts.length > 0 ? `${facts.length} / ${m.MAX_FACTS}` : "Optional"}
        </span>
      </div>
      {facts.length > 0 && (
        <div className="bible-fact-editor">
          {facts.map((item) => (
            <div key={item.id} className="bible-fact-row">
              <div className="bible-select-wrap" style={{ minWidth: 0 }}>
                <select
                  aria-label="Fact type"
                  className="bible-select"
                  value={item.key}
                  disabled={disabled}
                  onChange={(e) => updateFact(item.id, { key: e.target.value as Fact["key"] })}
                >
                  {m.FACT_KEYS.map((key) => (
                    <option key={key} value={key}>
                      {m.formatFactKey(key)}
                    </option>
                  ))}
                </select>
                <ChevronDown size={13} className="bible-chevron" aria-hidden="true" />
              </div>
              <input
                type="text"
                aria-label={`${m.formatFactKey(item.key)} fact value`}
                className="bible-input"
                maxLength={m.MAX_FACT_VALUE_LENGTH}
                placeholder={m.factPlaceholder(item.key)}
                value={item.value}
                disabled={disabled}
                onChange={(e) => updateFact(item.id, { value: e.target.value })}
              />
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={`Remove ${m.formatFactKey(item.key)} fact`}
                disabled={disabled}
                onClick={() => removeFact(item.id)}
              >
                <X size={14} aria-hidden="true" />
              </Button>
            </div>
          ))}
        </div>
      )}
      <div className="bible-quick-facts">
        {quickKeys.map((key) => (
          <button
            key={key}
            type="button"
            className="bible-quick-chip"
            disabled={disabled || atLimit}
            onClick={() => addFact(key)}
          >
            <Plus size={12} aria-hidden="true" />
            {m.formatFactKey(key)}
          </button>
        ))}
      </div>
      <p className="bible-field-hint" style={{ margin: 0 }}>
        Use a single color or number for eyes, hair, or age (such as gray, auburn, or 34) so on-device
        continuity checks can catch contradictions in your scenes.
      </p>
    </div>
  );
}

export function StoryBible({ book, selected, onSelect, onThread, dispatch }: StoryBibleProps) {
  const [
    searchId,
    kindFilterId,
    createNameId,
    createKindId,
    createDescId,
    editNameId,
    editKindId,
    editDescId,
    compareFromId,
    compareToId,
  ] = [useId(), useId(), useId(), useId(), useId(), useId(), useId(), useId(), useId(), useId()];

  const [activeId, setActiveId] = useState<string | null>(() => selected || null);
  const [creating, setCreating] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftsByEntity, setDraftsByEntity] = useState<Record<string, m.CanonEditDraft>>({});
  const [createDraft, setCreateDraft] = useState<m.CanonDraftValues>(() => m.createEmptyDraft());
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<m.StatusFilter>("all");
  const [kindFilter, setKindFilter] = useState<Canon["kind"] | "all">("all");
  const [compareMap, setCompareMap] = useState<Record<string, { from: number; to: number }>>({});
  const [expanded, setExpanded] = useState<string>();
  const [showUnchangedDiff, setShowUnchangedDiff] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [validationErrors, setValidationErrors] = useState<string[]>([]);
  const [validationConflict, setValidationConflict] = useState<Canon | undefined>(undefined);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const busyRef = useRef(false);
  const prevSelectedRef = useRef(selected);
  const prevProjectIdRef = useRef(book.project.id);
  const draftsRef = useRef(draftsByEntity);
  draftsRef.current = draftsByEntity;
  const createDraftRef = useRef(createDraft);
  createDraftRef.current = createDraft;

  useEffect(() => {
    if (book.project.id !== prevProjectIdRef.current) {
      prevProjectIdRef.current = book.project.id;
      prevSelectedRef.current = selected;
      setActiveId(selected || null);
      setCreating(false);
      setEditingId(null);
      setDraftsByEntity({});
      setCreateDraft(m.createEmptyDraft());
      setSearch("");
      setStatusFilter("all");
      setKindFilter("all");
      setCompareMap({});
      setActionError(null);
      setValidationErrors([]);
      setValidationConflict(undefined);
    }
  }, [book.project.id, selected]);

  useEffect(() => {
    if (selected !== prevSelectedRef.current) {
      prevSelectedRef.current = selected;
      const nextId = selected || null;
      setActiveId(nextId);
      if (nextId) setCreating(false);
      setActionError(null);
      setValidationErrors([]);
      setValidationConflict(undefined);
    }
  }, [selected]);

  const projectId = book.project.id;
  const currentEntries = useMemo(() => m.getCurrentCanonList(book), [book]);
  const versionCounts = useMemo(() => m.versionCountMap(book.canon), [book.canon]);
  const filterCounts = useMemo(() => m.countByStatusFilter(currentEntries), [currentEntries]);
  const presentKinds = useMemo(() => m.availableKinds(currentEntries), [currentEntries]);
  const visibleEntries = useMemo(
    () => m.filterCanonEntries(currentEntries, search, statusFilter, kindFilter),
    [currentEntries, search, statusFilter, kindFilter],
  );

  const selectedEntry = useMemo(
    () => (activeId ? currentEntries.find((item) => item.id === activeId) : undefined),
    [activeId, currentEntries],
  );

  const history = useMemo(
    () => (selectedEntry ? m.getCanonHistory(book.canon, selectedEntry.id) : []),
    [book.canon, selectedEntry],
  );

  const provenance = useMemo(
    () => (selectedEntry ? m.resolveProvenance(book, selectedEntry, history) : undefined),
    [book, selectedEntry, history],
  );

  const approvalBlockers = useMemo(
    () => (selectedEntry ? m.getApprovalBlockers(selectedEntry, currentEntries) : []),
    [selectedEntry, currentEntries],
  );

  const activeDraft = selectedEntry ? draftsByEntity[selectedEntry.id] : undefined;
  const isEditing = Boolean(selectedEntry && editingId === selectedEntry.id && activeDraft);
  const hasRemoteConflict = Boolean(
    activeDraft && m.hasRemoteVersionConflict(activeDraft, selectedEntry),
  );

  const remoteDeltaComparison = useMemo(() => {
    if (!activeDraft || !selectedEntry || !hasRemoteConflict) return null;
    return m.compareCanonVersions(activeDraft.base, selectedEntry);
  }, [activeDraft, selectedEntry, hasRemoteConflict]);

  const draftVsRemoteComparison = useMemo(() => {
    if (!activeDraft || !selectedEntry || !hasRemoteConflict) return null;
    return m.compareDraftToCanon(activeDraft, selectedEntry);
  }, [activeDraft, selectedEntry, hasRemoteConflict]);

  const comparePair = useMemo(() => {
    if (!selectedEntry || history.length < 2) return null;
    const latest = history[history.length - 1];
    const previous = history[history.length - 2];
    if (!latest || !previous) return null;
    const saved = compareMap[selectedEntry.id];
    const fromVersion =
      saved && history.some((item) => item.version === saved.from) ? saved.from : previous.version;
    const toVersion =
      saved && history.some((item) => item.version === saved.to) ? saved.to : latest.version;
    const older = history.find((item) => item.version === fromVersion) ?? previous;
    const newer = history.find((item) => item.version === toVersion) ?? latest;
    return {
      fromVersion: older.version,
      toVersion: newer.version,
      comparison: m.compareCanonVersions(older, newer),
    };
  }, [selectedEntry, history, compareMap]);

  const runBusy = async (key: string, work: () => Promise<void>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusyKey(key);
    setActionError(null);
    try {
      await work();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "Bookbind could not save that change.");
    } finally {
      busyRef.current = false;
      setBusyKey(null);
    }
  };

  const pruneCleanDraft = (entityId: string | null) => {
    if (!entityId) return;
    setDraftsByEntity((prev) => {
      const existing = prev[entityId];
      if (!existing || m.isEditDraftDirty(existing)) return prev;
      const { [entityId]: _, ...rest } = prev;
      return rest;
    });
  };

  const openEntry = (id: string) => {
    if (activeId && activeId !== id) pruneCleanDraft(activeId);
    setCreating(false);
    setActiveId(id);
    setActionError(null);
    setValidationErrors([]);
    setValidationConflict(undefined);
    onSelect(id);
  };

  const backToList = () => {
    pruneCleanDraft(activeId);
    setCreating(false);
    setActiveId(null);
    setActionError(null);
    setValidationErrors([]);
    setValidationConflict(undefined);
    onSelect("");
  };

  const openCreate = () => {
    setCreating(true);
    setActionError(null);
    setValidationErrors([]);
    setValidationConflict(undefined);
  };

  const startEditing = (entry: Canon) => {
    if (!m.canEditCanon(entry)) return;
    setDraftsByEntity((prev) =>
      prev[entry.id] ? prev : { ...prev, [entry.id]: m.createEditDraft(entry) },
    );
    setEditingId(entry.id);
    setActionError(null);
    setValidationErrors([]);
    setValidationConflict(undefined);
  };

  const updateEditDraft = (entityId: string, updater: (draft: m.CanonEditDraft) => m.CanonEditDraft) => {
    setValidationErrors([]);
    setValidationConflict(undefined);
    setDraftsByEntity((prev) => {
      const current = prev[entityId];
      if (!current) return prev;
      return { ...prev, [entityId]: updater(current) };
    });
  };

  const discardEditDraft = (entityId: string) => {
    setDraftsByEntity((prev) => {
      const { [entityId]: _, ...rest } = prev;
      return rest;
    });
    if (editingId === entityId) setEditingId(null);
    setActionError(null);
    setValidationErrors([]);
    setValidationConflict(undefined);
  };

  const handleDecide = (entry: Canon, status: m.CanonDecisionStatus) => {
    if (!m.canTransition(entry.status, status)) return;
    void runBusy(`decide:${status}`, async () => {
      await dispatch(m.toDecideCommand(projectId, entry, status));
    });
  };

  const handleSaveEdit = (event: FormEvent) => {
    event.preventDefault();
    if (!selectedEntry || !activeDraft) return;
    const validation = m.validateConceptDraft(activeDraft, {
      quote: activeDraft.quote,
      isEstablished: established(selectedEntry),
      latest: currentEntries,
      entityId: selectedEntry.id,
    });
    if (!validation.ok) {
      setValidationErrors(validation.errors);
      setValidationConflict(validation.conflict);
      return;
    }
    const capturedDraft = activeDraft;
    const cmd = m.toEditCommand(projectId, capturedDraft, validation.concept);
    void runBusy("save-edit", async () => {
      await dispatch(cmd);
      setDraftsByEntity((prev) => {
        if (prev[capturedDraft.entityId] !== capturedDraft) return prev;
        const { [capturedDraft.entityId]: _, ...rest } = prev;
        return rest;
      });
      if (draftsRef.current[capturedDraft.entityId] === capturedDraft) {
        setEditingId(null);
      }
      setValidationErrors([]);
      setValidationConflict(undefined);
    });
  };

  const handleSaveAsNewFromDraft = () => {
    if (!activeDraft) return;
    const validation = m.validateConceptDraft(activeDraft, { quote: "" });
    if (!validation.ok) {
      setValidationErrors(validation.errors);
      setValidationConflict(undefined);
      return;
    }
    const capturedDraft = activeDraft;
    const cmd = m.toCreateCommand(projectId, validation.concept);
    void runBusy("save-copy", async () => {
      const receipt = await dispatch(cmd);
      setDraftsByEntity((prev) => {
        if (prev[capturedDraft.entityId] !== capturedDraft) return prev;
        const { [capturedDraft.entityId]: _, ...rest } = prev;
        return rest;
      });
      setEditingId(null);
      openEntry(receipt.id);
    });
  };

  const handleCreateSubmit = (event: FormEvent) => {
    event.preventDefault();
    const validation = m.validateConceptDraft(createDraft, { quote: "" });
    if (!validation.ok) {
      setValidationErrors(validation.errors);
      setValidationConflict(undefined);
      return;
    }
    const captured = createDraft;
    const cmd = m.toCreateCommand(projectId, validation.concept);
    void runBusy("create", async () => {
      const receipt = await dispatch(cmd);
      if (createDraftRef.current === captured) {
        setCreateDraft(m.createEmptyDraft());
      }
      setCreating(false);
      openEntry(receipt.id);
    });
  };

  const isBusy = busyKey !== null;

  // ---------------------------------------------------------------------------
  // Create view (manual entry, continuous within the pane)
  // ---------------------------------------------------------------------------
  if (creating) {
    const createDirty = m.isCreateDraftDirty(createDraft);
    return (
      <section className="bible-pane" aria-label="Story bible">
        <header className="bible-header">
          <div className="bible-header-start">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label="Back to story bible"
              onClick={backToList}
            >
              <ArrowLeft size={15} aria-hidden="true" />
              Story bible
            </Button>
            <h1 className="bible-header-title">New entry</h1>
          </div>
          <div className="bible-header-end">
            {createDirty && (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                disabled={isBusy}
                onClick={() => {
                  setCreateDraft(m.createEmptyDraft());
                  setValidationErrors([]);
                  setActionError(null);
                }}
              >
                Clear draft
              </Button>
            )}
          </div>
        </header>

        <div className="bible-scroll">
          <div className="bible-body">
            <p className="bible-muted-copy">
              Add a character, location, object, or rule directly. Your words stay exactly as written.
            </p>

            {actionError && (
              <div className="bible-alert" role="alert">
                <div className="bible-alert-head">
                  <CircleAlert size={15} className="bible-alert-icon" aria-hidden="true" />
                  <span>{actionError}</span>
                </div>
              </div>
            )}

            {validationErrors.length > 0 && (
              <div className="bible-alert" role="alert">
                <div className="bible-alert-head">
                  <CircleAlert size={15} className="bible-alert-icon" aria-hidden="true" />
                  <span>Check these details before saving</span>
                </div>
                <ul className="bible-alert-list">
                  {validationErrors.map((err) => (
                    <li key={err}>{err}</li>
                  ))}
                </ul>
              </div>
            )}

            <form className="bible-form-plain" onSubmit={handleCreateSubmit} noValidate>
              <div className="bible-form-grid">
                <div className="bible-field">
                  <label className="bible-field-label" htmlFor={createNameId}>
                    <span>Name</span>
                    <span className="bible-field-hint">Required</span>
                  </label>
                  <input
                    id={createNameId}
                    type="text"
                    className="bible-input"
                    required
                    maxLength={m.MAX_NAME_LENGTH}
                    placeholder="e.g. Mara Vance"
                    value={createDraft.name}
                    disabled={isBusy}
                    onChange={(e) => {
                      setValidationErrors([]);
                      setCreateDraft((prev) => ({ ...prev, name: e.target.value }));
                    }}
                  />
                </div>
                <div className="bible-field">
                  <label className="bible-field-label" htmlFor={createKindId}>
                    <span>Type</span>
                  </label>
                  <div className="bible-select-wrap" style={{ flex: "none", width: "100%" }}>
                    <select
                      id={createKindId}
                      className="bible-select"
                      value={createDraft.kind}
                      disabled={isBusy}
                      onChange={(e) =>
                        setCreateDraft((prev) => ({
                          ...prev,
                          kind: e.target.value as Canon["kind"],
                        }))
                      }
                    >
                      {entityKinds.map((kind) => (
                        <option key={kind} value={kind}>
                          {m.formatEntityKind(kind)}
                        </option>
                      ))}
                    </select>
                    <ChevronDown size={14} className="bible-chevron" aria-hidden="true" />
                  </div>
                </div>
              </div>

              <div className="bible-field">
                <label className="bible-field-label" htmlFor={createDescId}>
                  <span>Description</span>
                  <span className="bible-field-hint">
                    {createDraft.description.length > 900
                      ? `${createDraft.description.length} / ${m.MAX_DESCRIPTION_LENGTH}`
                      : "Required"}
                  </span>
                </label>
                <textarea
                  id={createDescId}
                  className="bible-textarea"
                  rows={4}
                  required
                  maxLength={m.MAX_DESCRIPTION_LENGTH}
                  placeholder="What should stay true about this entry?"
                  value={createDraft.description}
                  disabled={isBusy}
                  onChange={(e) => {
                    setValidationErrors([]);
                    setCreateDraft((prev) => ({ ...prev, description: e.target.value }));
                  }}
                />
              </div>

              <FactEditor
                facts={createDraft.facts}
                kind={createDraft.kind}
                disabled={isBusy}
                onChange={(facts) => {
                  setValidationErrors([]);
                  setCreateDraft((prev) => ({ ...prev, facts }));
                }}
              />

              <div className="bible-visibility-note" data-tone="private">
                <EyeOff size={15} className="bible-visibility-icon" aria-hidden="true" />
                <div>
                  <span className="bible-visibility-headline">Starts private as an Idea</span>
                  New entries stay private to your story bible until you approve them. Once approved,
                  they guide on-device continuity checks and are shared as read-only context with your
                  chosen thread model.
                </div>
              </div>

              <div className="bible-form-actions">
                <div className="bible-form-buttons">
                  <Button type="submit" size="sm" disabled={isBusy}>
                    {busyKey === "create" ? "Adding…" : "Add to story bible"}
                  </Button>
                  <Button type="button" variant="ghost" size="sm" disabled={isBusy} onClick={backToList}>
                    Cancel
                  </Button>
                </div>
              </div>
            </form>
          </div>
        </div>
      </section>
    );
  }

  // ---------------------------------------------------------------------------
  // Detail view (selected entry)
  // ---------------------------------------------------------------------------
  if (selectedEntry) {
    const decisions = m.getAllowedDecisions(selectedEntry.status);
    const visibility = m.describeVisibility(selectedEntry.status);
    const canEdit = m.canEditCanon(selectedEntry);
    const facts = m.keyedFacts(selectedEntry.facts);
    const hasSavedDraft = Boolean(activeDraft);
    const draftDirty = activeDraft ? m.isEditDraftDirty(activeDraft) : false;
    const blockerId = approvalBlockers.length > 0 ? `bible-blockers-${selectedEntry.id}` : undefined;
    const firstVersion = history[0];
    const reversedHistory = [...history].reverse();

    return (
      <section className="bible-pane" aria-label="Story bible">
        <header className="bible-header">
          <div className="bible-header-start">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label="Back to story bible"
              onClick={backToList}
            >
              <ArrowLeft size={15} aria-hidden="true" />
              Story bible
            </Button>
            <span className="bible-header-count">v{selectedEntry.version}</span>
          </div>
          <div className="bible-header-end">
            {!isEditing && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!canEdit || isBusy}
                title={canEdit ? "Edit entry" : "Unlock this entry before editing it."}
                onClick={() => startEditing(selectedEntry)}
              >
                <PenLine size={14} aria-hidden="true" />
                {hasSavedDraft && draftDirty ? "Resume edit" : "Edit"}
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label="New story bible entry"
              title="New entry"
              onClick={openCreate}
            >
              <Plus size={15} aria-hidden="true" />
              New entry
            </Button>
          </div>
        </header>

        <div className="bible-scroll">
          <article className="bible-body" aria-label={selectedEntry.name}>
            {actionError && (
              <div className="bible-alert" role="alert">
                <div className="bible-alert-head">
                  <CircleAlert size={15} className="bible-alert-icon" aria-hidden="true" />
                  <span>{actionError}</span>
                </div>
              </div>
            )}

            <div className="bible-detail-head">
              <h1 className="bible-detail-title">{selectedEntry.name}</h1>
              <div className="bible-detail-meta">
                <span>{m.formatEntityKind(selectedEntry.kind)}</span>
                <span className="bible-status" data-tone={selectedEntry.status}>
                  {selectedEntry.status === "locked" && <Lock size={10} aria-hidden="true" />}
                  {m.formatCanonStatus(selectedEntry.status)}
                </span>
                <span className="bible-meta-dot">
                  {selectedEntry.inheritedFrom
                    ? "Copied from series"
                    : selectedEntry.origin === "agent"
                      ? "Proposed by agent"
                      : "Created by author"}
                </span>
                <span className="bible-meta-dot">v{selectedEntry.version}</span>
                <span className="bible-meta-dot">{m.formatDate(selectedEntry.createdAt)}</span>
              </div>

              <fieldset className="bible-decision-bar">
                <legend className="bible-sr-only">Canon status decisions</legend>
                {decisions.map((option) => {
                  const blocked = option.status === "approved" && approvalBlockers.length > 0;
                  const variant =
                    option.emphasis === "primary"
                      ? "default"
                      : option.emphasis === "secondary"
                        ? "outline"
                        : "ghost";
                  return (
                    <Button
                      key={option.status}
                      type="button"
                      variant={variant}
                      size="sm"
                      disabled={isBusy || blocked}
                      aria-describedby={blocked ? blockerId : undefined}
                      onClick={() => handleDecide(selectedEntry, option.status)}
                    >
                      {option.status === "locked" && <Lock size={13} aria-hidden="true" />}
                      {selectedEntry.status === "locked" && option.status === "approved" && (
                        <Unlock size={13} aria-hidden="true" />
                      )}
                      {busyKey === `decide:${option.status}` ? "Saving…" : option.label}
                    </Button>
                  );
                })}
                {selectedEntry.status === "locked" && (
                  <span className="bible-lock-hint">
                    Locked against edits. Unlock to edit or change status.
                  </span>
                )}
              </fieldset>

              {approvalBlockers.length > 0 && (
                <div id={blockerId} className="bible-alert" data-tone="warning" role="status">
                  <div className="bible-alert-head">
                    <ShieldAlert size={15} className="bible-alert-icon" aria-hidden="true" />
                    <span>Resolve before approving</span>
                  </div>
                  <ul className="bible-alert-list">
                    {approvalBlockers.map((blocker) => (
                      <li key={blocker.code}>{blocker.message}</li>
                    ))}
                  </ul>
                  <div className="bible-alert-actions">
                    {approvalBlockers.map((blocker) =>
                      blocker.code === "duplicate-name" ? (
                        <Button
                          key={`open-${blocker.conflict.id}`}
                          type="button"
                          variant="outline"
                          size="xs"
                          onClick={() => openEntry(blocker.conflict.id)}
                        >
                          Open “{blocker.conflict.name}”
                        </Button>
                      ) : (
                        <Button
                          key="edit-traits"
                          type="button"
                          variant="outline"
                          size="xs"
                          disabled={!canEdit}
                          onClick={() => startEditing(selectedEntry)}
                        >
                          Edit facts
                        </Button>
                      ),
                    )}
                  </div>
                </div>
              )}
            </div>

            <details className="bible-visibility-note" data-tone={visibility.tone}>
              <summary className="bible-visibility-summary">
                {visibility.tone === "active" ? (
                  <Eye size={14} className="bible-visibility-icon" aria-hidden="true" />
                ) : (
                  <EyeOff size={14} className="bible-visibility-icon" aria-hidden="true" />
                )}
                <span className="bible-visibility-headline">{visibility.headline}</span>
              </summary>
              <p className="bible-visibility-detail">{visibility.detail}</p>
            </details>

            {hasSavedDraft && !isEditing && (
              <div className="bible-alert" data-tone="warning" role="status">
                <div className="bible-alert-head">
                  <PenLine size={15} className="bible-alert-icon" aria-hidden="true" />
                  <span>
                    You have an unsaved edit draft from v{activeDraft?.pinnedVersion}.
                    {hasRemoteConflict && ` This entry is now at v${selectedEntry.version}.`}
                  </span>
                </div>
                <div className="bible-alert-actions">
                  {canEdit && (
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      onClick={() => setEditingId(selectedEntry.id)}
                    >
                      Resume editing
                    </Button>
                  )}
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    disabled={isBusy}
                    onClick={handleSaveAsNewFromDraft}
                  >
                    Save draft as new entry
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    onClick={() => discardEditDraft(selectedEntry.id)}
                  >
                    Discard draft
                  </Button>
                </div>
              </div>
            )}

            {isEditing && activeDraft ? (
              <form className="bible-form" onSubmit={handleSaveEdit} noValidate>
                <div className="bible-section-head">
                  <h2 className="bible-section-label">Edit entry</h2>
                  <span className="bible-field-hint">Pinned to v{activeDraft.pinnedVersion}</span>
                </div>

                {hasRemoteConflict && (
                  <div className="bible-alert" data-tone="warning" role="alert">
                    <div className="bible-alert-head">
                      <ShieldAlert size={15} className="bible-alert-icon" aria-hidden="true" />
                      <span>
                        Updated to v{selectedEntry.version} while you were editing v
                        {activeDraft.pinnedVersion}. Your local edits are preserved below.
                      </span>
                    </div>
                    {selectedEntry.status === "locked" && (
                      <p className="bible-muted-copy">
                        v{selectedEntry.version} is locked. Unlock it first to save edits here, or save
                        your local edits as a new entry.
                      </p>
                    )}
                    {remoteDeltaComparison && remoteDeltaComparison.changedFields.length > 0 && (
                      <details className="bible-source-details">
                        <summary>
                          What changed from v{activeDraft.pinnedVersion} to v{selectedEntry.version}
                        </summary>
                        <div style={{ marginTop: "0.5rem" }}>
                          <VersionDiffView comparison={remoteDeltaComparison} />
                        </div>
                      </details>
                    )}
                    {draftVsRemoteComparison && draftVsRemoteComparison.changedFields.length > 0 && (
                      <details className="bible-source-details">
                        <summary>Compare your local draft against v{selectedEntry.version}</summary>
                        <div style={{ marginTop: "0.5rem" }}>
                          <VersionDiffView comparison={draftVsRemoteComparison} />
                        </div>
                      </details>
                    )}
                    <div className="bible-alert-actions">
                      {canEdit && (
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          disabled={isBusy}
                          onClick={() => {
                            setActionError(null);
                            updateEditDraft(selectedEntry.id, (prev) =>
                              m.rebaseEditDraft(prev, selectedEntry),
                            );
                          }}
                        >
                          Keep my edits on v{selectedEntry.version}
                        </Button>
                      )}
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        disabled={isBusy}
                        onClick={handleSaveAsNewFromDraft}
                      >
                        Save as new entry
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        disabled={isBusy}
                        onClick={() => {
                          setActionError(null);
                          setValidationErrors([]);
                          setValidationConflict(undefined);
                          setDraftsByEntity((prev) => ({
                            ...prev,
                            [selectedEntry.id]: m.createEditDraft(selectedEntry),
                          }));
                        }}
                      >
                        Discard my edits & load v{selectedEntry.version}
                      </Button>
                    </div>
                  </div>
                )}

                {validationErrors.length > 0 && (
                  <div className="bible-alert" role="alert">
                    <div className="bible-alert-head">
                      <CircleAlert size={15} className="bible-alert-icon" aria-hidden="true" />
                      <span>Check these details before saving</span>
                    </div>
                    <ul className="bible-alert-list">
                      {validationErrors.map((err) => (
                        <li key={err}>{err}</li>
                      ))}
                    </ul>
                    {validationConflict && (
                      <div className="bible-alert-actions">
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          onClick={() => openEntry(validationConflict.id)}
                        >
                          Open “{validationConflict.name}”
                        </Button>
                      </div>
                    )}
                  </div>
                )}

                <div className="bible-form-grid">
                  <div className="bible-field">
                    <label className="bible-field-label" htmlFor={editNameId}>
                      <span>Name</span>
                    </label>
                    <input
                      id={editNameId}
                      type="text"
                      className="bible-input"
                      required
                      maxLength={m.MAX_NAME_LENGTH}
                      value={activeDraft.name}
                      disabled={isBusy}
                      onChange={(e) =>
                        updateEditDraft(selectedEntry.id, (prev) => ({
                          ...prev,
                          name: e.target.value,
                        }))
                      }
                    />
                  </div>
                  <div className="bible-field">
                    <label className="bible-field-label" htmlFor={editKindId}>
                      <span>Type</span>
                    </label>
                    <div className="bible-select-wrap" style={{ flex: "none", width: "100%" }}>
                      <select
                        id={editKindId}
                        className="bible-select"
                        value={activeDraft.kind}
                        disabled={isBusy}
                        onChange={(e) =>
                          updateEditDraft(selectedEntry.id, (prev) => ({
                            ...prev,
                            kind: e.target.value as Canon["kind"],
                          }))
                        }
                      >
                        {entityKinds.map((kind) => (
                          <option key={kind} value={kind}>
                            {m.formatEntityKind(kind)}
                          </option>
                        ))}
                      </select>
                      <ChevronDown size={14} className="bible-chevron" aria-hidden="true" />
                    </div>
                  </div>
                </div>

                <div className="bible-field">
                  <label className="bible-field-label" htmlFor={editDescId}>
                    <span>Description</span>
                    <span className="bible-field-hint">
                      {activeDraft.description.length > 900
                        ? `${activeDraft.description.length} / ${m.MAX_DESCRIPTION_LENGTH}`
                        : ""}
                    </span>
                  </label>
                  <textarea
                    id={editDescId}
                    className="bible-textarea"
                    rows={4}
                    required
                    maxLength={m.MAX_DESCRIPTION_LENGTH}
                    value={activeDraft.description}
                    disabled={isBusy}
                    onChange={(e) =>
                      updateEditDraft(selectedEntry.id, (prev) => ({
                        ...prev,
                        description: e.target.value,
                      }))
                    }
                  />
                </div>

                <FactEditor
                  facts={activeDraft.facts}
                  kind={activeDraft.kind}
                  disabled={isBusy}
                  onChange={(facts) => updateEditDraft(selectedEntry.id, (prev) => ({ ...prev, facts }))}
                />

                <div className="bible-form-actions">
                  <div className="bible-form-buttons">
                    <Button
                      type="submit"
                      size="sm"
                      disabled={isBusy || !canEdit || hasRemoteConflict}
                      title={
                        hasRemoteConflict
                          ? "Choose how to handle the newer version above before saving"
                          : undefined
                      }
                    >
                      {busyKey === "save-edit"
                        ? "Saving…"
                        : `Save new version (v${activeDraft.pinnedVersion + 1})`}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={isBusy}
                      onClick={() => discardEditDraft(selectedEntry.id)}
                    >
                      Discard edits
                    </Button>
                  </div>
                </div>
              </form>
            ) : (
              <>
                <section className="bible-section-plain" aria-label="Description">
                  <h2 className="bible-section-label">Description</h2>
                  <p className="bible-description">{selectedEntry.description}</p>
                </section>

                <section className="bible-section" aria-label="Facts">
                  <h2 className="bible-section-label">Facts</h2>
                  {facts.length > 0 ? (
                    <ul className="bible-facts">
                      {facts.map((fact) => (
                        <li key={fact.id} className="bible-fact-chip">
                          {fact.label && <span className="bible-fact-key">{fact.label}:</span>}
                          {fact.value}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="bible-muted-copy">
                      No structured facts yet.{" "}
                      {canEdit && (
                        <button
                          type="button"
                          className="bible-link-btn"
                          onClick={() => startEditing(selectedEntry)}
                        >
                          Add traits or details
                        </button>
                      )}
                    </p>
                  )}
                </section>
              </>
            )}

            {/* Source passage & provenance */}
            {provenance && (
              <section className="bible-section" aria-label="Source and provenance">
                <h2 className="bible-section-label">Source & provenance</h2>
                {selectedEntry.inheritedFrom ? (
                  <p className="bible-muted-copy">
                    Copied from <strong>{selectedEntry.inheritedFrom.title}</strong>
                    {selectedEntry.inheritedFrom.volume
                      ? ` · Vol. ${selectedEntry.inheritedFrom.volume}`
                      : ""}{" "}
                    · v{selectedEntry.inheritedFrom.version} · {selectedEntry.inheritedFrom.status}. The
                    source entry was{" "}
                    {selectedEntry.inheritedFrom.origin === "agent"
                      ? "proposed by an agent"
                      : "created by the author"}
                    . Later edits are local to this book.
                  </p>
                ) : provenance.quote ? (
                  <blockquote className="bible-quote">“{provenance.quote}”</blockquote>
                ) : provenance.origin === "agent" ? (
                  <p className="bible-muted-copy">
                    Proposed by agent without a direct verbatim quote from your note.
                  </p>
                ) : null}

                <div className="bible-provenance-meta">
                  <span>
                    {provenance.origin === "agent" ? (
                      <>
                        <Sparkles
                          size={12}
                          style={{ display: "inline", verticalAlign: "-1px", marginRight: "0.25rem" }}
                          aria-hidden="true"
                        />
                        Proposed by agent
                      </>
                    ) : selectedEntry.inheritedFrom ? (
                      "Approved as a series copy"
                    ) : (
                      "Entered manually by author"
                    )}
                  </span>
                  {provenance.sourceRun && (
                    <span className="bible-meta-dot">
                      {m.formatModelId(provenance.sourceRun.modelId)}
                    </span>
                  )}
                  {firstVersion && (
                    <span className="bible-meta-dot">
                      First recorded {m.formatDate(firstVersion.createdAt)}
                    </span>
                  )}
                </div>

                {provenance.threadId && (
                  <div>
                    <button
                      type="button"
                      className="bible-thread-link"
                      onClick={() => provenance.threadId && onThread(provenance.threadId)}
                    >
                      <MessageSquareText size={13} aria-hidden="true" />
                      {provenance.sourceThread
                        ? `Open thread “${provenance.sourceThread.title}”`
                        : "Open source thread"}
                      <ArrowRight size={12} aria-hidden="true" />
                    </button>
                  </div>
                )}

                {provenance.sourceMessage &&
                  provenance.sourceMessage.text.trim() !== provenance.quote && (
                    <details className="bible-source-details">
                      <summary>Show full source note</summary>
                      <p className="bible-source-note">
                        {provenance.quoteHighlight ? (
                          <>
                            {provenance.quoteHighlight.before}
                            <mark className="bible-source-mark">{provenance.quoteHighlight.match}</mark>
                            {provenance.quoteHighlight.after}
                          </>
                        ) : (
                          provenance.sourceMessage.text
                        )}
                      </p>
                    </details>
                  )}
              </section>
            )}

            {/* Field-level version comparison */}
            {comparePair && (
              <details
                className="bible-section"
                aria-label="Version comparison"
                open={expanded === selectedEntry.id}
                onToggle={(event) =>
                  setExpanded(event.currentTarget.open ? selectedEntry.id : undefined)
                }
              >
                <summary className="bible-section-label" style={{ cursor: "pointer" }}>
                  Compare versions
                </summary>
                <div className="bible-section-head">
                  <h2 className="bible-section-label">
                    <GitCompareArrows
                      size={12}
                      style={{ display: "inline", verticalAlign: "-1px", marginRight: "0.3125rem" }}
                      aria-hidden="true"
                    />
                    Changes
                  </h2>
                  <button
                    type="button"
                    className="bible-link-btn"
                    style={{ fontSize: "0.75rem", fontWeight: 500 }}
                    onClick={() => setShowUnchangedDiff((prev) => !prev)}
                  >
                    {showUnchangedDiff ? "Changed fields only" : "Show all fields"}
                  </button>
                </div>

                <div className="bible-compare-bar">
                  <label className="bible-sr-only" htmlFor={compareFromId}>
                    Compare from version
                  </label>
                  <div className="bible-select-wrap" style={{ flex: "0 0 auto", minWidth: "5.5rem" }}>
                    <select
                      id={compareFromId}
                      className="bible-select bible-compare-select"
                      value={comparePair.fromVersion}
                      onChange={(e) => {
                        const from = Number(e.target.value);
                        setCompareMap((prev) => ({
                          ...prev,
                          [selectedEntry.id]: { from, to: comparePair.toVersion },
                        }));
                      }}
                    >
                      {history.map((ver) => (
                        <option key={ver.version} value={ver.version}>
                          v{ver.version} ({m.formatCanonStatus(ver.status)})
                        </option>
                      ))}
                    </select>
                    <ChevronDown size={13} className="bible-chevron" aria-hidden="true" />
                  </div>
                  <ArrowRight size={13} aria-hidden="true" />
                  <label className="bible-sr-only" htmlFor={compareToId}>
                    Compare with version
                  </label>
                  <div className="bible-select-wrap" style={{ flex: "0 0 auto", minWidth: "5.5rem" }}>
                    <select
                      id={compareToId}
                      className="bible-select bible-compare-select"
                      value={comparePair.toVersion}
                      onChange={(e) => {
                        const to = Number(e.target.value);
                        setCompareMap((prev) => ({
                          ...prev,
                          [selectedEntry.id]: { from: comparePair.fromVersion, to },
                        }));
                      }}
                    >
                      {history.map((ver) => (
                        <option key={ver.version} value={ver.version}>
                          v{ver.version} ({m.formatCanonStatus(ver.status)})
                        </option>
                      ))}
                    </select>
                    <ChevronDown size={13} className="bible-chevron" aria-hidden="true" />
                  </div>
                  <span>
                    {comparePair.comparison.changedFields.length === 0
                      ? "No changes"
                      : m.formatCount(
                          comparePair.comparison.changedFields.length,
                          "field changed",
                          "fields changed",
                        )}
                  </span>
                </div>

                <VersionDiffView comparison={comparePair.comparison} showUnchanged={showUnchangedDiff} />
              </details>
            )}

            {/* Revision history */}
            <details className="bible-section bible-history-fold" aria-label="Revision history">
              <summary className="bible-section-head bible-fold-summary">
                <h2 className="bible-section-label">
                  <History
                    size={12}
                    style={{ display: "inline", verticalAlign: "-1px", marginRight: "0.3125rem" }}
                    aria-hidden="true"
                  />
                  Revision history
                </h2>
                <span className="bible-field-hint">{m.formatCount(history.length, "version")}</span>
              </summary>
              <ol className="bible-history-list">
                {reversedHistory.map((item) => {
                  const prevVersion = history.find((v) => v.version === item.version - 1);
                  const isCurrent = item.version === selectedEntry.version;
                  return (
                    <li
                      key={item.version}
                      className="bible-history-item"
                      data-current={isCurrent ? "true" : undefined}
                    >
                      <div className="bible-history-main">
                        <span className="bible-version-tag">v{item.version}</span>
                        <span className="bible-status" data-tone={item.status}>
                          {item.status === "locked" && <Lock size={9} aria-hidden="true" />}
                          {m.formatCanonStatus(item.status)}
                        </span>
                        <span className="bible-history-summary">
                          {m.summarizeVersionChange(prevVersion, item)}
                        </span>
                      </div>
                      <div className="bible-history-side">
                        <span>{m.formatDate(item.createdAt)}</span>
                        {!isCurrent && (
                          <button
                            type="button"
                            className="bible-link-btn"
                            onClick={() => {
                              setExpanded(selectedEntry.id);
                              setCompareMap((prev) => ({
                                ...prev,
                                [selectedEntry.id]: {
                                  from: item.version,
                                  to: selectedEntry.version,
                                },
                              }));
                            }}
                          >
                            Compare
                          </button>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ol>
            </details>
          </article>
        </div>
      </section>
    );
  }

  // ---------------------------------------------------------------------------
  // List view (searchable currentCanon list)
  // ---------------------------------------------------------------------------
  const hasFilters = Boolean(search.trim() || statusFilter !== "all" || kindFilter !== "all");
  const createDirty = m.isCreateDraftDirty(createDraft);

  return (
    <section className="bible-pane" aria-label="Story bible">
      <header className="bible-header">
        <div className="bible-header-start">
          <h1 className="bible-header-title">Story bible</h1>
          {currentEntries.length > 0 && (
            <span className="bible-header-count">
              {m.formatCount(currentEntries.length, "entry", "entries")}
            </span>
          )}
        </div>
        <div className="bible-header-end">
          <Button type="button" variant="outline" size="sm" onClick={openCreate}>
            <Plus size={14} aria-hidden="true" />
            {createDirty ? "Resume draft" : "New entry"}
          </Button>
        </div>
      </header>

      <div className="bible-scroll">
        <div className="bible-body">
          {currentEntries.length === 0 ? (
            <div className="bible-empty">
              <BookOpen size={20} strokeWidth={1.75} className="bible-empty-icon" aria-hidden="true" />
              <h2>Your story bible is empty</h2>
              <p>
                Keep characters, places, objects, and rules here as living reference data. You can add
                entries yourself or review proposals from your creative threads.
              </p>
              <p>
                Approved and locked facts guide on-device continuity checks and are shared as read-only
                context with the creative thread model you choose. Ideas and proposals stay private until
                you approve them.
              </p>
              <Button type="button" size="sm" onClick={openCreate}>
                <Plus size={14} aria-hidden="true" />
                Add first entry
              </Button>
            </div>
          ) : (
            <>
              <div className="bible-controls">
                <div className="bible-search-row">
                  <div className="bible-search-box">
                    <label className="bible-sr-only" htmlFor={searchId}>
                      Search story bible
                    </label>
                    <Search size={14} className="bible-search-icon" aria-hidden="true" />
                    <input
                      id={searchId}
                      type="search"
                      className="bible-search-input"
                      placeholder="Search names, traits, notes…"
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                    />
                    {search && (
                      <button
                        type="button"
                        className="bible-search-clear"
                        aria-label="Clear search"
                        onClick={() => setSearch("")}
                      >
                        <X size={13} aria-hidden="true" />
                      </button>
                    )}
                  </div>
                  {presentKinds.length > 1 && (
                    <div className="bible-select-wrap">
                      <label className="bible-sr-only" htmlFor={kindFilterId}>
                        Filter by type
                      </label>
                      <select
                        id={kindFilterId}
                        className="bible-select"
                        value={kindFilter}
                        onChange={(e) => setKindFilter(e.target.value as Canon["kind"] | "all")}
                      >
                        <option value="all">All types</option>
                        {presentKinds.map((kind) => (
                          <option key={kind} value={kind}>
                            {m.formatEntityKind(kind)}
                          </option>
                        ))}
                      </select>
                      <ChevronDown size={14} className="bible-chevron" aria-hidden="true" />
                    </div>
                  )}
                </div>

                <fieldset className="bible-filters">
                  <legend className="bible-sr-only">Filter by approval state</legend>
                  {STATUS_FILTERS.map((filter) => {
                    const count = filterCounts[filter.id];
                    if (filter.id !== "all" && count === 0 && statusFilter !== filter.id) return null;
                    return (
                      <button
                        key={filter.id}
                        type="button"
                        className="bible-filter-pill"
                        aria-pressed={statusFilter === filter.id}
                        onClick={() => setStatusFilter(filter.id)}
                      >
                        <span>{filter.label}</span>
                        <span className="bible-filter-count">{count}</span>
                      </button>
                    );
                  })}
                </fieldset>
              </div>

              <div className="bible-visibility-note" data-tone="private">
                <Eye size={14} className="bible-visibility-icon" aria-hidden="true" />
                <span>
                  Approved and locked facts guide on-device continuity checks and are shared as read-only
                  context with your chosen thread model (including external AI providers). Ideas,
                  proposals, and dismissed entries stay private.
                </span>
              </div>

              {visibleEntries.length === 0 ? (
                <div className="bible-empty">
                  <h2>No matching entries</h2>
                  <p>No story bible entries match your current search or filter.</p>
                  {hasFilters && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setSearch("");
                        setStatusFilter("all");
                        setKindFilter("all");
                      }}
                    >
                      Clear filters
                    </Button>
                  )}
                </div>
              ) : (
                <ul className="bible-list">
                  {visibleEntries.map((item) => {
                    const facts = m.keyedFacts(item.facts);
                    const versions = versionCounts.get(item.id) ?? 1;
                    const draftForItem = draftsByEntity[item.id];
                    const hasDirtyDraft = draftForItem ? m.isEditDraftDirty(draftForItem) : false;
                    return (
                      <li key={item.id}>
                        <button
                          type="button"
                          className="bible-row"
                          data-status={item.status}
                          onClick={() => openEntry(item.id)}
                        >
                          <span className="bible-row-head">
                            <span className="bible-row-name">{item.name}</span>
                            <span className="bible-row-kind">{m.formatEntityKind(item.kind)}</span>
                            <span className="bible-row-badges">
                              {hasDirtyDraft && <span className="bible-draft-badge">Unsaved edit</span>}
                              <span className="bible-status" data-tone={item.status}>
                                {item.status === "locked" && <Lock size={10} aria-hidden="true" />}
                                {m.formatCanonStatus(item.status)}
                              </span>
                            </span>
                          </span>
                          <span className="bible-row-desc">{item.description}</span>
                          {facts.length > 0 && (
                            <span className="bible-facts">
                              {facts.map((fact) => (
                                <span key={fact.id} className="bible-fact-chip">
                                  {fact.label && <span className="bible-fact-key">{fact.label}:</span>}
                                  {fact.value}
                                </span>
                              ))}
                            </span>
                          )}
                          <span className="bible-row-meta">
                            <span>
                              {item.inheritedFrom
                                ? "Series copy"
                                : item.origin === "agent"
                                  ? "Agent proposal"
                                  : "Author"}
                            </span>
                            {versions > 1 && <span className="bible-meta-dot">v{item.version}</span>}
                            <span className="bible-meta-dot">{m.formatDate(item.createdAt)}</span>
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </>
          )}
        </div>
      </div>
    </section>
  );
}
