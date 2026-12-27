import { buildStoryMap } from "@bookbind/core/graph";
import { buildThreadLineage, summarizeThreadContext } from "@bookbind/core/lineage";
import type { Snapshot } from "@bookbind/core/protocol";
import type { SeriesReport, SeriesTimelineIssueKind } from "@bookbind/core/series";
import { analyzeTimelineContinuity } from "@bookbind/core/timeline";
import { ArrowRight, BookCheck, CircleAlert, GitBranch, Layers, Network, Plus } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useAction } from "../common";
import { formatSkillRole } from "../conversation/model";
import { read, session } from "../session";
import { Button } from "../ui/button";
import "./StoryMap.css";

const TIMELINE_ISSUE_LABELS: Record<SeriesTimelineIssueKind, string> = {
  "age-regression": "age regression",
  "cross-volume-location-jump": "location jump",
  "cross-volume-injury-reset": "injury reset",
};

type Props = {
  book: Snapshot;
  onOpenBook: (projectId: string) => Promise<void>;
  onSettings: () => void;
  onOpenScene: (sceneId: string) => void;
  onOpenEntry: (entityId: string) => void;
  onOpenThread?: (threadId: string) => void;
};

export function StoryMap({
  book,
  onOpenBook,
  onSettings,
  onOpenScene,
  onOpenEntry,
  onOpenThread,
}: Props) {
  const map = useMemo(() => buildStoryMap(book), [book]);
  const continuity = useMemo(() => analyzeTimelineContinuity(book), [book]);
  const lineage = useMemo(() => buildThreadLineage(book), [book]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [briefThreadId, setBriefThreadId] = useState<string | null>(null);
  const [series, setSeries] = useState<SeriesReport | null>(null);
  const { run, busy } = useAction();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    void book.sequence;
    setFailed(false);
    if (!book.project.series || book.project.seriesPaused) {
      setSeries(null);
      return;
    }
    let active = true;
    read({ method: "series", projectId: book.project.id })
      .then((report) => {
        if (active) setSeries(report);
      })
      .catch(() => {
        if (active) {
          setSeries(null);
          setFailed(true);
        }
      });
    return () => {
      active = false;
    };
  }, [book.project.id, book.project.series, book.project.seriesPaused, book.sequence]);
  const brief = useMemo(() => {
    if (!briefThreadId || !book.threads.some((t) => t.id === briefThreadId)) return null;
    return summarizeThreadContext(book, briefThreadId);
  }, [book, briefThreadId]);
  const nodesById = useMemo(() => new Map(map.nodes.map((node) => [node.id, node])), [map.nodes]);
  const selected = (selectedId ? nodesById.get(selectedId) : undefined) ?? map.nodes[0];
  const graphViewBox = useMemo(() => {
    if (map.nodes.length === 0 || map.nodes.length > 3) return "0 0 720 420";
    const ys = map.nodes.map((node) => node.y);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    const top = Math.max(0, Math.round(minY - 56));
    const height = Math.max(144, Math.min(420 - top, Math.round(maxY - top + 76)));
    return `0 ${top} 720 ${height}`;
  }, [map.nodes]);

  return (
    <section className="story-map" aria-label="Story map">
      <header className="pane-heading">
        <Network size={16} />
        <h2>Story map</h2>
      </header>
      <div className="story-map-body">
        <div className="story-map-summary">
          <span>
            <strong>{map.summary.establishedEntities}</strong> approved canon
          </span>
          <span>
            <strong>{map.summary.totalScenes}</strong>{" "}
            {map.summary.totalScenes === 1 ? "scene" : "scenes"}
          </span>
          <span>
            <strong>{map.summary.totalWords}</strong> words
          </span>
          <span>
            <strong>{map.summary.unresolvedIssues}</strong> continuity{" "}
            {map.summary.unresolvedIssues === 1 ? "issue" : "issues"}
          </span>
          {continuity.issues.length > 0 && (
            <span>
              <strong>{continuity.issues.length}</strong> cross-scene{" "}
              {continuity.issues.length === 1 ? "note" : "notes"}
            </span>
          )}
          {series && (
            <span>
              <strong>{series.summary.volumeCount}</strong>{" "}
              {series.summary.volumeCount === 1 ? "series volume" : "series volumes"}
            </span>
          )}
        </div>

        {book.project.seriesPaused && book.project.series && (
          <div className="story-map-section">
            <h3>{book.project.series} · Series paused</h3>
            <p className="hint">
              This volume stays separate from the other books. You can include it again in Book settings.
            </p>
            <div>
              <Button variant="outline" size="sm" onClick={onSettings}>
                Manage series
              </Button>
            </div>
          </div>
        )}
        {failed && <p role="alert">Series checks could not run. Reopen Story map to retry.</p>}
        {series && (
          <div className="story-map-section">
            {series.summary.truncated && (
              <p role="status" className="hint">
                Partial report. Some volumes or findings exceed the display limits. The current book is
                included.
              </p>
            )}
            <div className="story-map-section-head">
              <h3>
                <Layers size={15} style={{ verticalAlign: "-2px", marginRight: 6 }} />
                Series: {series.seriesName}
              </h3>
              <span className="hint">
                {series.summary.volumeCount} {series.summary.volumeCount === 1 ? "volume" : "volumes"} ·{" "}
                {series.summary.totalWords} words · {series.summary.sharedEntityCount} shared canon
              </span>
            </div>

            <ul className="story-map-timeline">
              {series.volumes.map((vol) => (
                <li className="story-map-scene" key={vol.projectId}>
                  <div className="story-map-scene-head">
                    <div className="story-map-scene-title">
                      {vol.volume !== null && <span className="story-map-chip">Vol. {vol.volume}</span>}
                      <strong>{vol.title}</strong>
                      <span className="hint">
                        {vol.sceneCount} {vol.sceneCount === 1 ? "scene" : "scenes"} · {vol.wordCount}{" "}
                        words · {vol.establishedCount} canon
                      </span>
                    </div>
                    {vol.projectId !== book.project.id && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() => run(() => onOpenBook(vol.projectId))}
                      >
                        Open book
                        <ArrowRight size={14} />
                      </Button>
                    )}
                  </div>
                </li>
              ))}
            </ul>

            {series.conflicts.length > 0 && (
              <>
                <div className="story-map-section-head">
                  <h4>Cross-book canon conflicts ({series.conflicts.length})</h4>
                  <span className="hint">Established facts disagree across volumes.</span>
                </div>
                <ul className="story-map-timeline">
                  {series.conflicts.map((conflict) => (
                    <li
                      className="story-map-scene"
                      key={`${conflict.kind}:${conflict.entityName}:${conflict.factKey}`}
                    >
                      <div className="story-map-scene-head">
                        <div className="story-map-scene-title">
                          <span className="story-map-chip">{conflict.severity}</span>
                          <strong>{conflict.entityName}</strong>
                          <span className="hint">{conflict.factKey}</span>
                        </div>
                      </div>
                      <div className="story-map-facts">
                        {conflict.volumes.map((v) => (
                          <span className="story-map-chip" key={`${v.projectId}:${v.entityId}`}>
                            {v.bookTitle}: {v.value} ({v.status})
                          </span>
                        ))}
                      </div>
                    </li>
                  ))}
                </ul>
              </>
            )}

            {series.crossBookIssues.length > 0 && (
              <>
                <div className="story-map-section-head">
                  <h4>Cross-book continuity ({series.crossBookIssues.length})</h4>
                  <span className="hint">
                    Scenes in this book that contradict established series canon.
                  </span>
                </div>
                <ul className="story-map-timeline">
                  {series.crossBookIssues.map((issue) => (
                    <li
                      className="story-map-scene"
                      key={`${issue.sourceProjectId}:${issue.sceneId}:${issue.diagnostic.entityId}:${issue.diagnostic.from}`}
                    >
                      <div className="story-map-scene-head">
                        <div className="story-map-scene-title">
                          <span className="story-map-chip">From {issue.sourceBookTitle}</span>
                          <strong>{issue.entityName}</strong>
                          <span className="hint">{issue.sceneTitle}</span>
                        </div>
                        <Button size="sm" variant="outline" onClick={() => onOpenScene(issue.sceneId)}>
                          Open scene
                          <ArrowRight size={14} />
                        </Button>
                      </div>
                      <p className="story-map-excerpt">{issue.diagnostic.message}</p>
                      <blockquote className="series-evidence">{issue.diagnostic.evidence}</blockquote>
                      <span className="hint">
                        {issue.diagnostic.severity} · {Math.round(issue.diagnostic.confidence * 100)}%
                        confidence · {issue.diagnostic.resolution}
                      </span>
                    </li>
                  ))}
                </ul>
              </>
            )}

            {series.timelineIssues.length > 0 && (
              <>
                <div className="story-map-section-head">
                  <h4>Cross-volume timeline progression ({series.timelineIssues.length})</h4>
                  <span className="hint">
                    Deterministic age, location, and injury transitions across numbered volumes.
                  </span>
                </div>
                <ul className="story-map-timeline">
                  {series.timelineIssues.map((issue) => (
                    <li className="story-map-scene" key={issue.id}>
                      <div className="story-map-scene-head">
                        <div className="story-map-scene-title">
                          <span className="story-map-chip">
                            Vol. {issue.fromVolume} → Vol. {issue.toVolume}
                          </span>
                          <span className="story-map-chip">{TIMELINE_ISSUE_LABELS[issue.kind]}</span>
                          <strong>{issue.entityName}</strong>
                        </div>
                        <div className="action-row">
                          {issue.fromProjectId === book.project.id && issue.fromSceneId && (
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => issue.fromSceneId && onOpenScene(issue.fromSceneId)}
                            >
                              Open scene
                              <ArrowRight size={14} />
                            </Button>
                          )}
                          {issue.toProjectId === book.project.id && issue.toSceneId ? (
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => issue.toSceneId && onOpenScene(issue.toSceneId)}
                            >
                              Open scene
                              <ArrowRight size={14} />
                            </Button>
                          ) : issue.toProjectId !== book.project.id ? (
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={busy}
                              onClick={() => run(() => onOpenBook(issue.toProjectId))}
                            >
                              Open book
                              <ArrowRight size={14} />
                            </Button>
                          ) : null}
                        </div>
                      </div>
                      <p className="story-map-excerpt">{issue.message}</p>
                      <blockquote className="series-evidence">{issue.evidence}</blockquote>
                      <p className="hint">{issue.suggestion}</p>
                    </li>
                  ))}
                </ul>
              </>
            )}

            {series.volumes.length >= 2 && series.progression.length > 0 && (
              <>
                <div className="story-map-section-head">
                  <h4>Character progression across volumes ({series.progression.length})</h4>
                  <span className="hint">
                    Tracked age, locations, appearances, and injury state by volume.
                  </span>
                </div>
                <ul className="story-map-timeline">
                  {series.progression.map((arc) => (
                    <li className="story-map-scene" key={arc.entityName}>
                      <div className="story-map-scene-head">
                        <div className="story-map-scene-title">
                          <strong>{arc.entityName}</strong>
                          <span className="hint">
                            {arc.volumes.length} {arc.volumes.length === 1 ? "volume" : "volumes"}
                          </span>
                        </div>
                      </div>
                      <div className="story-map-facts">
                        {arc.volumes.map((step) => {
                          const parts: string[] = [];
                          if (step.age) parts.push(`age ${step.age}`);
                          const place = step.lastLocation ?? step.canonLocation;
                          if (place) parts.push(place);
                          if (step.endsInjured) parts.push("injured");
                          if (step.sceneAppearances > 0)
                            parts.push(
                              `${step.sceneAppearances} ${step.sceneAppearances === 1 ? "scene" : "scenes"}`,
                            );
                          const label = step.volume !== null ? `Vol. ${step.volume}` : step.bookTitle;
                          return (
                            <span className="story-map-chip" key={step.projectId}>
                              {label}
                              {parts.length > 0 ? `: ${parts.join(" · ")}` : ""}
                            </span>
                          );
                        })}
                      </div>
                    </li>
                  ))}
                </ul>
              </>
            )}

            {series.inheritable.length > 0 && (
              <>
                <div className="story-map-section-head">
                  <h4>Available from other books ({series.inheritable.length})</h4>
                  <span className="hint">
                    Approve a separate copy in this book. Later edits stay in their own volume.
                  </span>
                </div>
                <ul className="story-map-timeline">
                  {series.inheritable.map((entry) => (
                    <li
                      className="story-map-scene"
                      key={`${entry.sourceProjectId}:${entry.entityId}:${entry.version}`}
                    >
                      <div className="story-map-scene-head">
                        <div className="story-map-scene-title">
                          <span className="story-map-chip">{entry.status}</span>
                          <strong>{entry.name}</strong>
                          <span className="hint">
                            {entry.kind} · {entry.sourceBookTitle} · v{entry.version}
                          </span>
                        </div>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busy}
                          onClick={() =>
                            run(() =>
                              session.dispatch({
                                type: "canon.inherit",
                                projectId: book.project.id,
                                sourceProjectId: entry.sourceProjectId,
                                sourceEntityId: entry.entityId,
                                sourceVersion: entry.version,
                              }),
                            )
                          }
                        >
                          <Plus size={14} />
                          Approve a copy
                        </Button>
                      </div>
                      <p className="series-description">{entry.description}</p>
                      <div className="story-map-facts">
                        {entry.facts.map((f) => (
                          <span key={JSON.stringify(f)} className="story-map-chip">
                            {f.key} · {f.value}
                          </span>
                        ))}
                      </div>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        )}

        {continuity.issues.length > 0 && (
          <div className="story-map-section">
            <div className="story-map-section-head">
              <h3>Cross-scene continuity</h3>
              <span className="hint">
                Deterministic transitions and character-arc checks across ordered scenes.
              </span>
            </div>
            <ul className="story-map-timeline">
              {continuity.issues.map((issue) => (
                <li className="story-map-scene" key={issue.id}>
                  <div className="story-map-scene-head">
                    <div className="story-map-scene-title">
                      <span className="story-map-chip">
                        {issue.toOrder
                          ? `Scene ${String(issue.fromOrder).padStart(2, "0")} → ${String(issue.toOrder).padStart(2, "0")}`
                          : `From scene ${String(issue.fromOrder).padStart(2, "0")}`}
                      </span>
                      <strong>{issue.entityName}</strong>
                    </div>
                    <div className="action-row">
                      <Button size="sm" variant="ghost" onClick={() => onOpenEntry(issue.entityId)}>
                        Story bible
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => onOpenScene(issue.toSceneId ?? issue.fromSceneId)}
                      >
                        Open scene
                        <ArrowRight size={14} />
                      </Button>
                    </div>
                  </div>
                  <p className="story-map-excerpt">{issue.message}</p>
                  <p className="hint">{issue.suggestion}</p>
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="story-map-section">
          <div className="story-map-section-head">
            <h3>Scene timeline</h3>
            <span className="hint">Narrative sequence, appearances, and continuity status.</span>
          </div>
          {map.timeline.length === 0 ? (
            <p className="hint">Create or import a scene to build your manuscript timeline.</p>
          ) : (
            <ol className="story-map-timeline">
              {map.timeline.map((item) => (
                <li className="story-map-scene" key={item.sceneId}>
                  <div className="story-map-scene-head">
                    <div className="story-map-scene-title">
                      <span className="eyebrow">Scene {String(item.order).padStart(2, "0")}</span>
                      <strong>{item.title}</strong>
                      <span className="hint">{item.words} words</span>
                    </div>
                    <div className="action-row">
                      <span className="story-map-status" data-issues={item.issueCount > 0}>
                        {item.issueCount > 0 ? <CircleAlert size={14} /> : <BookCheck size={14} />}
                        {item.issueCount > 0
                          ? `${item.issueCount} ${item.issueCount === 1 ? "issue" : "issues"}`
                          : item.exceptionCount > 0
                            ? `${item.exceptionCount} intentional`
                            : "Clear"}
                      </span>
                      <Button size="sm" variant="ghost" onClick={() => onOpenScene(item.sceneId)}>
                        Open scene
                        <ArrowRight size={14} />
                      </Button>
                    </div>
                  </div>
                  {item.excerpt && <p className="story-map-excerpt">{item.excerpt}</p>}
                  {item.entityIds.length > 0 && (
                    <div className="story-map-facts">
                      {item.entityIds.map((entityId) => {
                        const entity = nodesById.get(entityId);
                        if (!entity) return null;
                        return (
                          <button
                            type="button"
                            className="story-map-chip"
                            key={entity.id}
                            onClick={() => onOpenEntry(entity.id)}
                          >
                            {entity.name}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </li>
              ))}
            </ol>
          )}
        </div>

        <div className="story-map-section">
          <div className="story-map-section-head">
            <h3>Entity connections</h3>
            <span className="hint">Solid lines link canon facts; dashed lines show shared scenes.</span>
          </div>
          {map.nodes.length === 0 ? (
            <div className="quiet-state">
              <Network size={22} />
              <p>
                Add or approve characters, locations, or objects in the story bible to map their
                connections across scenes.
              </p>
            </div>
          ) : (
            <div className="story-map-canvas-wrap">
              <svg
                className="story-map-svg"
                data-sparse={map.nodes.length <= 3}
                viewBox={graphViewBox}
                role="img"
                aria-label="Story entity relationship graph"
              >
                {map.edges.map((edge) => {
                  const source = nodesById.get(edge.source);
                  const target = nodesById.get(edge.target);
                  if (!source || !target) return null;
                  const midX = (source.x + target.x) / 2;
                  const midY = (source.y + target.y) / 2 - 6;
                  return (
                    <g key={edge.id}>
                      <line
                        className="story-map-edge"
                        data-kind={edge.kind}
                        x1={source.x}
                        y1={source.y}
                        x2={target.x}
                        y2={target.y}
                      />
                      <text className="story-map-edge-label" x={midX} y={midY}>
                        {edge.label}
                      </text>
                    </g>
                  );
                })}
                {map.nodes.map((node) => {
                  const active = selected?.id === node.id;
                  const radius = node.kind === "character" ? 26 : 22;
                  return (
                    <a
                      key={node.id}
                      href={`#entity-${node.id}`}
                      className="story-map-node"
                      data-kind={node.kind}
                      data-selected={active}
                      aria-label={`${node.name}, ${node.kind}, ${node.status}`}
                      onClick={(e) => {
                        e.preventDefault();
                        setSelectedId(node.id);
                      }}
                    >
                      <title>{`${node.name} (${node.kind}, ${node.status})`}</title>
                      <circle cx={node.x} cy={node.y} r={radius} />
                      <text className="story-map-node-label" x={node.x} y={node.y + radius + 16}>
                        {node.name}
                      </text>
                      <text className="story-map-node-meta" x={node.x} y={node.y + 4}>
                        {node.sceneCount > 0 ? `${node.sceneCount}s` : node.kind.slice(0, 3)}
                      </text>
                    </a>
                  );
                })}
              </svg>
              {map.nodes.length > 1 && (
                <div className="story-map-node-bar">
                  {map.nodes.map((node) => (
                    <button
                      key={node.id}
                      type="button"
                      className="story-map-chip"
                      aria-pressed={selected?.id === node.id}
                      onClick={() => setSelectedId(node.id)}
                    >
                      {node.name}
                    </button>
                  ))}
                </div>
              )}
              {selected && (
                <div className="story-map-inspector">
                  <div className="story-map-inspector-info">
                    <div className="story-map-inspector-title">
                      <span>{selected.name}</span>
                      <span className="story-map-chip">{selected.kind}</span>
                      <span className="story-map-chip">{selected.status}</span>
                      <span className="hint">
                        {selected.sceneCount} {selected.sceneCount === 1 ? "scene" : "scenes"}
                      </span>
                    </div>
                    {selected.facts.length > 0 && (
                      <div className="story-map-facts">
                        {selected.facts.map((item) => (
                          <span className="story-map-chip" key={`${item.key}:${item.value}`}>
                            {item.key}: {item.value}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                  <Button size="sm" variant="outline" onClick={() => onOpenEntry(selected.id)}>
                    Open in story bible
                    <ArrowRight size={14} />
                  </Button>
                </div>
              )}
            </div>
          )}
        </div>

        {lineage.nodes.length > 0 && (
          <div className="story-map-section">
            <div className="story-map-section-head">
              <h3>Creative thread lineage</h3>
              <span className="hint">Branch history, active partners, and resume briefs.</span>
            </div>
            <ul className="story-map-timeline">
              {lineage.nodes.map((node) => {
                const visibleSkills = node.skillsUsed.filter(
                  (s) =>
                    s !== "lead-editor-plan" &&
                    s !== "lead-editor-critique" &&
                    s !== "lead-editor-synthesize",
                );
                return (
                  <li
                    className="story-map-scene"
                    key={node.threadId}
                    style={{ marginLeft: `${Math.min(node.depth, 4) * 18}px` }}
                  >
                    <div className="story-map-scene-head">
                      <div className="story-map-scene-title">
                        {node.depth > 0 && <GitBranch size={14} />}
                        <strong>{node.title}</strong>
                        <span className="hint">
                          {node.messageCount} {node.messageCount === 1 ? "message" : "messages"} ·{" "}
                          {node.proposalCount} {node.proposalCount === 1 ? "proposal" : "proposals"}
                        </span>
                      </div>
                      <div className="action-row">
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() =>
                            setBriefThreadId((current) =>
                              current === node.threadId ? null : node.threadId,
                            )
                          }
                        >
                          {briefThreadId === node.threadId ? "Hide brief" : "Context brief"}
                        </Button>
                        {onOpenThread && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => onOpenThread(node.threadId)}
                          >
                            Open thread
                            <ArrowRight size={14} />
                          </Button>
                        )}
                      </div>
                    </div>
                    {(node.delegated || visibleSkills.length > 0 || node.hasUnsentDraft) && (
                      <div className="story-map-facts">
                        {node.delegated && (
                          <span className="story-map-chip">
                            delegated · {formatSkillRole(node.delegated.role)}
                          </span>
                        )}
                        {visibleSkills.map((skill) => (
                          <span className="story-map-chip" key={skill}>
                            {formatSkillRole(skill)}
                          </span>
                        ))}
                        {node.hasUnsentDraft && <span className="story-map-chip">unsent draft</span>}
                      </div>
                    )}
                    {brief && brief.threadId === node.threadId && (
                      <pre className="story-map-brief">{brief.markdown}</pre>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </div>
    </section>
  );
}
