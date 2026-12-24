import { currentCanon, established } from "@bookbind/core";
import { encodeBase64Bytes, inspectRaster, MAX_ARTWORK_BYTES } from "@bookbind/core/artwork";
import { cbzLetteringIssue } from "@bookbind/core/cbz";
import {
  type AssetOrigin,
  assetOrigins,
  type LetteringItem,
  letteringKinds,
  preflightSpread,
  type ReadingOrderEntry,
  readingDirections,
  type Spread,
  type SpreadKind,
  spreadKinds,
} from "@bookbind/core/layout";
import type { Snapshot } from "@bookbind/core/protocol";
import {
  ArrowRight,
  BookCheck,
  CircleAlert,
  ImagePlus,
  LayoutGrid,
  MessageSquarePlus,
  Plus,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useAction } from "../common";
import { read, session } from "../session";
import { Button } from "../ui/button";
import "./Storyboard.css";

type Props = {
  book: Snapshot;
  onOpenScene: (sceneId: string) => void;
};

const KIND_LABELS: Record<SpreadKind, string> = {
  "picture-book": "Picture book",
  comic: "Comic spread",
  "reference-sheet": "Reference sheet",
};

function truncateLabel(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = max;
  const code = text.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end--;
  return `${text.slice(0, end)}…`;
}

function nextLetteringBounds(active: Spread, targetPanel: Spread["panels"][number] | null) {
  const { trim, safeMargin, gutter, pages } = active.page;
  const maxW = 90;
  const maxH = 28;
  let x = targetPanel ? Math.max(safeMargin, targetPanel.bounds.x + 6) : safeMargin;
  let y = targetPanel ? Math.max(safeMargin, targetPanel.bounds.y + 12) : safeMargin;
  const width = targetPanel
    ? Math.min(maxW, Math.max(36, targetPanel.bounds.width - 12))
    : Math.min(maxW, trim.width - safeMargin * 2);
  const height = Math.min(maxH, Math.max(18, trim.height - safeMargin * 2));
  if (x + width > trim.width - safeMargin) x = Math.max(safeMargin, trim.width - safeMargin - width);
  if (y + height > trim.height - safeMargin) y = Math.max(safeMargin, trim.height - safeMargin - height);
  if (pages === "double" && gutter > 0) {
    const gutterLeft = trim.width / 2 - gutter / 2;
    const gutterRight = trim.width / 2 + gutter / 2;
    if (x < gutterRight && x + width > gutterLeft) {
      x = x < trim.width / 2 ? Math.max(safeMargin, gutterLeft - width - 2) : gutterRight + 2;
    }
  }
  return { x, y, width, height };
}

export function Storyboard({ book, onOpenScene }: Props) {
  const spreads = book.spreads ?? [];
  const [selectedId, setSelectedId] = useState<string>("");
  const [creating, setCreating] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newKind, setNewKind] = useState<SpreadKind>(
    book.project.format === "Comic" || book.project.format === "Graphic novel"
      ? "comic"
      : "picture-book",
  );
  const [newPages, setNewPages] = useState<"single" | "double">("double");
  const [newDirection, setNewDirection] = useState<"ltr" | "rtl">("ltr");
  const [newSceneId, setNewSceneId] = useState<string>(book.scenes[0]?.sceneId ?? "");
  const [bubbleText, setBubbleText] = useState("");
  const [bubbleKind, setBubbleKind] = useState<LetteringItem["kind"]>("dialogue");
  const [bubblePanelId, setBubblePanelId] = useState<string>("");
  const [bubbleSpeakerId, setBubbleSpeakerId] = useState<string>("");
  const [artLabel, setArtLabel] = useState("");
  const [artPanelId, setArtPanelId] = useState<string>("");
  const [artOrigin, setArtOrigin] = useState<AssetOrigin>("author-original");
  const [artCreator, setArtCreator] = useState("Author");
  const [artCleared, setArtCleared] = useState(true);
  const [artFile, setArtFile] = useState<{ name: string; dataBase64: string; summary: string } | null>(
    null,
  );
  const [artError, setArtError] = useState<string | null>(null);
  const [artUrls, setArtUrls] = useState<Record<string, string>>({});
  const fetchedArtRef = useRef<Set<string>>(new Set());
  const mountedRef = useRef(true);
  const projectIdRef = useRef(book.project.id);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const clipPrefix = useId();
  const { run, busy } = useAction();

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Evict cached base64 artwork previews when switching books.
  useEffect(() => {
    projectIdRef.current = book.project.id;
    fetchedArtRef.current.clear();
    setArtUrls({});
  }, [book.project.id]);

  // Evict removed artwork previews when no spread in the book references them anymore.
  const bookAssetHashes = useMemo(() => {
    const hashes = new Set<string>();
    for (const spread of spreads) {
      for (const asset of spread.assets) hashes.add(`${book.project.id}:${asset.source.contentHash}`);
    }
    return hashes;
  }, [book.project.id, spreads]);
  const bookAssetKey = Array.from(bookAssetHashes).sort().join(",");
  useEffect(() => {
    void bookAssetKey;
    for (const key of Array.from(fetchedArtRef.current)) {
      if (!bookAssetHashes.has(key)) fetchedArtRef.current.delete(key);
    }
    setArtUrls((prev) => {
      let changed = false;
      const next: Record<string, string> = {};
      for (const [key, url] of Object.entries(prev)) {
        if (bookAssetHashes.has(key)) next[key] = url;
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [bookAssetKey, bookAssetHashes]);

  const active = spreads.find((item) => item.id === selectedId) ?? spreads[0];
  const activeAssetKey = active
    ? `${book.project.id}|${Array.from(new Set(active.assets.map((asset) => asset.source.contentHash)))
        .sort()
        .join(",")}`
    : "";
  useEffect(() => {
    if (!activeAssetKey) return;
    const [projectId, rawHashes] = activeAssetKey.split("|");
    if (!projectId || !rawHashes) return;
    for (const contentHash of rawHashes.split(",")) {
      if (!contentHash) continue;
      const cacheKey = `${projectId}:${contentHash}`;
      if (fetchedArtRef.current.has(cacheKey)) continue;
      fetchedArtRef.current.add(cacheKey);
      read({ method: "asset", projectId, contentHash })
        .then((asset) => {
          if (!mountedRef.current || projectIdRef.current !== projectId) {
            fetchedArtRef.current.delete(cacheKey);
            return;
          }
          setArtUrls((prev) =>
            prev[cacheKey]
              ? prev
              : { ...prev, [cacheKey]: `data:${asset.mediaType};base64,${asset.dataBase64}` },
          );
        })
        .catch(() => {
          fetchedArtRef.current.delete(cacheKey);
        });
    }
  }, [activeAssetKey]);
  const latestCanon = useMemo(() => currentCanon(book.canon), [book.canon]);
  const approvedCharacters = useMemo(
    () => latestCanon.filter((entry) => established(entry) && entry.kind === "character"),
    [latestCanon],
  );

  const preflight = useMemo(() => {
    if (!active) return null;
    return preflightSpread(active, {
      scenes: book.scenes.map((s) => ({ sceneId: s.sceneId, revisionId: s.id })),
      canon: latestCanon,
      commercialPublication: true,
    });
  }, [active, book.scenes, latestCanon]);

  const hasStaleLinks = Boolean(preflight?.issues.some((issue) => issue.code === "stale-reference"));

  const saveSpread = (next: Spread) => {
    if (!active) return;
    const base = active;
    run(() =>
      session.dispatch({
        type: "spread.save",
        projectId: book.project.id,
        spread: next,
        base,
      }),
    );
  };

  const addPanel = () => {
    if (!active) return;
    const { trim, safeMargin, gutter, pages } = active.page;
    const panelId = crypto.randomUUID();
    const n = active.panels.length + 1;
    const colWidth =
      pages === "double" ? (trim.width - gutter) / 2 - safeMargin - 4 : trim.width - safeMargin * 2;
    const onRight = pages === "double" && n % 2 === 0;
    const sidePanels = active.panels.filter((p) =>
      pages === "double" ? (onRight ? p.bounds.x >= trim.width / 2 : p.bounds.x < trim.width / 2) : true,
    );
    const tallest = sidePanels.reduce<Spread["panels"][number] | null>(
      (best, candidate) => (!best || candidate.bounds.height > best.bounds.height ? candidate : best),
      null,
    );
    const gap = 6;
    if (tallest && tallest.bounds.height >= 44) {
      const topHeight = Math.floor((tallest.bounds.height - gap) / 2);
      const bottomHeight = tallest.bounds.height - topHeight - gap;
      const nextPanels = active.panels.map((p) =>
        p.id === tallest.id ? { ...p, bounds: { ...p.bounds, height: topHeight } } : p,
      );
      nextPanels.push({
        id: panelId,
        name: `Panel ${n}`,
        role: "scene",
        bounds: {
          x: tallest.bounds.x,
          y: tallest.bounds.y + topHeight + gap,
          width: tallest.bounds.width,
          height: bottomHeight,
        },
        bleed: false,
      });
      saveSpread({
        ...active,
        panels: nextPanels,
        readingOrder: [...active.readingOrder, { targetType: "panel", targetId: panelId }],
      });
      return;
    }
    const widest = sidePanels.reduce<Spread["panels"][number] | null>(
      (best, candidate) => (!best || candidate.bounds.width > best.bounds.width ? candidate : best),
      null,
    );
    if (widest && widest.bounds.width >= 56) {
      const leftWidth = Math.floor((widest.bounds.width - gap) / 2);
      const rightWidth = widest.bounds.width - leftWidth - gap;
      const nextPanels = active.panels.map((p) =>
        p.id === widest.id ? { ...p, bounds: { ...p.bounds, width: leftWidth } } : p,
      );
      nextPanels.push({
        id: panelId,
        name: `Panel ${n}`,
        role: "scene",
        bounds: {
          x: widest.bounds.x + leftWidth + gap,
          y: widest.bounds.y,
          width: rightWidth,
          height: widest.bounds.height,
        },
        bleed: false,
      });
      saveSpread({
        ...active,
        panels: nextPanels,
        readingOrder: [...active.readingOrder, { targetType: "panel", targetId: panelId }],
      });
      return;
    }
    if (sidePanels.length > 0) {
      session.report(new Error("This page has no room for another panel."));
      return;
    }
    const x = onRight ? (trim.width + gutter) / 2 + 4 : safeMargin;
    const next: Spread = {
      ...active,
      panels: [
        ...active.panels,
        {
          id: panelId,
          name: `Panel ${n}`,
          role: "scene",
          bounds: {
            x,
            y: safeMargin,
            width: Math.max(40, colWidth),
            height: Math.max(24, trim.height - safeMargin * 2),
          },
          bleed: false,
        },
      ],
      readingOrder: [...active.readingOrder, { targetType: "panel", targetId: panelId }],
    };
    saveSpread(next);
  };

  const targetBubblePanel = active
    ? (active.panels.find((p) => p.id === bubblePanelId) ?? active.panels[0] ?? null)
    : null;
  const draftLetteringIssue = useMemo(() => {
    const trimmed = bubbleText.trim();
    if (!active || !trimmed) return null;
    return cbzLetteringIssue(active, {
      bounds: nextLetteringBounds(active, targetBubblePanel),
      text: trimmed,
    });
  }, [active, bubbleText, targetBubblePanel]);

  const addLettering = () => {
    if (!active || !bubbleText.trim()) return;
    const styleId = active.typography.styles[0]?.id;
    if (!styleId) return;
    const targetPanel = targetBubblePanel;
    const bounds = nextLetteringBounds(active, targetPanel);
    const itemId = crypto.randomUUID();
    const existingPanelIdx = targetPanel
      ? active.readingOrder.findIndex(
          (entry) => entry.targetType === "panel" && entry.targetId === targetPanel.id,
        )
      : -1;
    const nextOrder: ReadingOrderEntry[] = [...active.readingOrder];
    const newEntry: ReadingOrderEntry = { targetType: "lettering", targetId: itemId };
    if (existingPanelIdx >= 0) nextOrder.splice(existingPanelIdx + 1, 0, newEntry);
    else nextOrder.push(newEntry);

    const next: Spread = {
      ...active,
      lettering: [
        ...active.lettering,
        {
          id: itemId,
          kind: bubbleKind,
          panelId: targetPanel?.id ?? null,
          layerId: null,
          styleId,
          speakerEntityId: bubbleSpeakerId || null,
          text: bubbleText.trim(),
          bounds,
        },
      ],
      readingOrder: nextOrder,
    };
    setBubbleText("");
    saveSpread(next);
  };

  const removeLettering = (itemId: string) => {
    if (!active) return;
    saveSpread({
      ...active,
      lettering: active.lettering.filter((item) => item.id !== itemId),
      readingOrder: active.readingOrder.filter(
        (entry) => !(entry.targetType === "lettering" && entry.targetId === itemId),
      ),
    });
  };

  const selectArtworkFile = async (file: File | null) => {
    setArtError(null);
    if (!file) {
      setArtFile(null);
      return;
    }
    if (file.size === 0 || file.size > MAX_ARTWORK_BYTES) {
      setArtFile(null);
      setArtError("Choose a PNG, JPEG, or WebP image up to 4 MiB.");
      return;
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    const info = inspectRaster(bytes);
    if (!info) {
      setArtFile(null);
      setArtError("Only valid PNG, JPEG, or WebP raster artwork is supported.");
      return;
    }
    const baseName = file.name
      .replace(/\.[^.]+$/, "")
      .replace(/[\\/:*?"<>|]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 100);
    if (!artLabel.trim() && baseName) setArtLabel(baseName);
    setArtFile({
      name: file.name,
      dataBase64: encodeBase64Bytes(bytes),
      summary: `${info.mediaType.replace("image/", "").toUpperCase()} · ${info.widthPx}×${info.heightPx}px`,
    });
  };

  const effectiveArtPanelId =
    artPanelId === "__spread__"
      ? "__spread__"
      : active?.panels.some((p) => p.id === artPanelId)
        ? artPanelId
        : (active?.panels[0]?.id ?? "__spread__");

  const attachArtwork = () => {
    if (!active || !artFile) return;
    const creator = artCreator.trim() || "Author";
    const label = artLabel.trim() || "Panel artwork";
    const panelId = effectiveArtPanelId === "__spread__" ? null : effectiveArtPanelId;
    const base = active;
    run(async () => {
      await session.dispatch({
        type: "spread.attachAsset",
        projectId: book.project.id,
        spreadId: active.id,
        base,
        panelId,
        label,
        kind: "artwork",
        origin: artOrigin,
        creator,
        rights: artCleared
          ? {
              status: "cleared",
              holder: artOrigin === "public-domain" ? null : creator,
              license: artOrigin === "public-domain" ? "Public domain" : "Author original",
              commercialUse: true,
              territories: ["worldwide"],
              attributionRequired: false,
              attributionText: null,
            }
          : {
              status: "pending",
              holder: creator,
              license: null,
              commercialUse: false,
              territories: [],
              attributionRequired: false,
              attributionText: null,
            },
        dataBase64: artFile.dataBase64,
      });
      setArtFile(null);
      setArtLabel("");
      setArtError(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
    });
  };

  const removeArtwork = (assetId: string) => {
    if (!active) return;
    const removedLayerIds = new Set(
      active.layers.filter((layer) => layer.assetId === assetId).map((layer) => layer.id),
    );
    saveSpread({
      ...active,
      assets: active.assets.filter((item) => item.id !== assetId),
      layers: active.layers.filter((layer) => layer.assetId !== assetId),
      lettering: active.lettering.map((item) =>
        item.layerId && removedLayerIds.has(item.layerId) ? { ...item, layerId: null } : item,
      ),
      characterStates: active.characterStates.map((state) => ({
        ...state,
        layerId: state.layerId && removedLayerIds.has(state.layerId) ? null : state.layerId,
        referenceAssetId: state.referenceAssetId === assetId ? null : state.referenceAssetId,
      })),
    });
  };

  const syncLinks = () => {
    if (!active) return;
    const scenesById = new Map(book.scenes.map((s) => [s.sceneId, s.id]));
    const canonById = new Map(latestCanon.map((c) => [c.id, c]));
    saveSpread({
      ...active,
      links: {
        scenes: active.links.scenes
          .filter((link) => scenesById.has(link.sceneId))
          .map((link) => ({ ...link, revisionId: scenesById.get(link.sceneId) ?? link.revisionId })),
        canon: active.links.canon
          .filter((link) => {
            const current = canonById.get(link.entityId);
            return current && established(current);
          })
          .map((link) => ({
            ...link,
            version: canonById.get(link.entityId)?.version ?? link.version,
          })),
      },
    });
  };

  const orderIndex = useMemo(() => {
    const map = new Map<string, number>();
    active?.readingOrder.forEach((entry, index) => {
      map.set(`${entry.targetType}:${entry.targetId}`, index + 1);
    });
    return map;
  }, [active]);

  return (
    <section className="storyboard" aria-label="Storyboard">
      <header className="pane-heading">
        <LayoutGrid size={16} />
        <h2>Storyboard & spreads</h2>
      </header>
      <div className="storyboard-body">
        <div className="storyboard-bar">
          <div className="storyboard-tabs">
            {spreads.map((item) => (
              <button
                key={item.id}
                type="button"
                className="storyboard-tab"
                aria-pressed={active?.id === item.id}
                onClick={() => {
                  setSelectedId(item.id);
                  setCreating(false);
                }}
              >
                <span>
                  #{item.spreadNumber} {item.title}
                </span>
              </button>
            ))}
          </div>
          <Button size="sm" variant="outline" onClick={() => setCreating((v) => !v)}>
            <Plus size={14} />
            New spread
          </Button>
        </div>

        {(creating || spreads.length === 0) && (
          <form
            className="storyboard-create"
            onSubmit={(e) => {
              e.preventDefault();
              run(async () => {
                const { id } = await session.dispatch({
                  type: "spread.create",
                  projectId: book.project.id,
                  title: newTitle.trim() || `Spread ${spreads.length + 1}`,
                  kind: newKind,
                  pages: newKind === "reference-sheet" ? "single" : newPages,
                  direction: newDirection,
                  ...(newSceneId ? { sceneId: newSceneId } : {}),
                });
                setSelectedId(id);
                setNewTitle("");
                setCreating(false);
              });
            }}
          >
            <h3>Create illustrated spread</h3>
            <p className="hint">
              Uses the portable <code>bookbind.spread/1</code> contract with print trim, bleed, spine
              gutter, safe margins, reading order, and live scene/canon preflight.
            </p>
            <div className="storyboard-grid">
              <label className="field">
                Spread title
                <input
                  maxLength={140}
                  value={newTitle}
                  placeholder={`Spread ${spreads.length + 1}`}
                  onChange={(e) => setNewTitle(e.target.value)}
                />
              </label>
              <label className="field">
                Spread kind
                <select
                  aria-label="Spread kind"
                  value={newKind}
                  onChange={(e) => setNewKind(e.target.value as SpreadKind)}
                >
                  {spreadKinds.map((kind) => (
                    <option key={kind} value={kind}>
                      {KIND_LABELS[kind]}
                    </option>
                  ))}
                </select>
              </label>
              {newKind !== "reference-sheet" && (
                <label className="field">
                  Page format
                  <select
                    aria-label="Page format"
                    value={newPages}
                    onChange={(e) => setNewPages(e.target.value as "single" | "double")}
                  >
                    <option value="double">Double spread</option>
                    <option value="single">Single page</option>
                  </select>
                </label>
              )}
              <label className="field">
                Reading direction
                <select
                  aria-label="Reading direction"
                  value={newDirection}
                  onChange={(e) => setNewDirection(e.target.value as "ltr" | "rtl")}
                >
                  {readingDirections.map((dir) => (
                    <option key={dir} value={dir}>
                      {dir === "ltr" ? "Left to right (LTR)" : "Right to left (RTL)"}
                    </option>
                  ))}
                </select>
              </label>
              {book.scenes.length > 0 && (
                <label className="field">
                  Linked scene
                  <select
                    aria-label="Linked scene"
                    value={newSceneId}
                    onChange={(e) => setNewSceneId(e.target.value)}
                  >
                    <option value="">None</option>
                    {book.scenes.map((scene) => (
                      <option key={scene.sceneId} value={scene.sceneId}>
                        {scene.title}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
            <div className="action-row">
              {spreads.length > 0 && (
                <Button type="button" size="sm" variant="ghost" onClick={() => setCreating(false)}>
                  Cancel
                </Button>
              )}
              <Button type="submit" size="sm" disabled={busy}>
                <Plus size={14} />
                Create spread
              </Button>
            </div>
          </form>
        )}

        {active && preflight && (
          <>
            <div className="preflight-box" data-ready={preflight.ok}>
              <div className="row-between">
                <strong className="preflight-head">
                  {preflight.ok ? <BookCheck size={15} /> : <CircleAlert size={15} />}
                  {preflight.ok
                    ? "Spread preflight passed"
                    : `${preflight.issues.length} spread preflight ${preflight.issues.length === 1 ? "issue" : "issues"}`}
                </strong>
                <div className="action-row">
                  <span className="hint">
                    {KIND_LABELS[active.kind]} · {active.page.trim.width}×{active.page.trim.height}
                    {active.page.unit} · {active.direction.toUpperCase()}
                  </span>
                  {hasStaleLinks && (
                    <Button size="sm" variant="outline" disabled={busy} onClick={syncLinks}>
                      <RefreshCw size={13} />
                      Sync links
                    </Button>
                  )}
                </div>
              </div>
              {preflight.issues.length > 0 && (
                <ul className="preflight-list">
                  {preflight.issues.slice(0, 6).map((issue) => (
                    <li key={`${issue.code}:${issue.path}`}>
                      <strong>{issue.code}</strong> ({issue.path}) — {issue.message}
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="storyboard-canvas-wrap">
              <div className="row-between">
                <strong>{active.title}</strong>
                <div className="action-row">
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onClick={() =>
                      saveSpread({
                        ...active,
                        direction: active.direction === "ltr" ? "rtl" : "ltr",
                      })
                    }
                  >
                    Direction: {active.direction.toUpperCase()}
                  </Button>
                  <Button size="sm" variant="outline" disabled={busy} onClick={addPanel}>
                    <Plus size={14} />
                    Add panel
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onClick={() =>
                      run(() =>
                        session.dispatch({
                          type: "spread.delete",
                          projectId: book.project.id,
                          spreadId: active.id,
                        }),
                      )
                    }
                  >
                    <Trash2 size={14} />
                    Delete
                  </Button>
                </div>
              </div>

              {(() => {
                const { trim, bleed, safeMargin, gutter, pages } = active.page;
                const pad = 10;
                const vx = -bleed.left - pad;
                const vy = -bleed.top - pad;
                const vw = trim.width + bleed.left + bleed.right + pad * 2;
                const vh = trim.height + bleed.top + bleed.bottom + pad * 2;
                return (
                  <svg
                    className="storyboard-svg"
                    viewBox={`${vx} ${vy} ${vw} ${vh}`}
                    role="img"
                    aria-label={`${active.title} print layout preview`}
                  >
                    <rect
                      className="sb-bleed"
                      x={-bleed.left}
                      y={-bleed.top}
                      width={trim.width + bleed.left + bleed.right}
                      height={trim.height + bleed.top + bleed.bottom}
                    />
                    <rect className="sb-trim" x={0} y={0} width={trim.width} height={trim.height} />
                    {pages === "double" && gutter > 0 && (
                      <rect
                        className="sb-gutter"
                        x={trim.width / 2 - gutter / 2}
                        y={0}
                        width={gutter}
                        height={trim.height}
                      />
                    )}
                    <rect
                      className="sb-safe"
                      x={safeMargin}
                      y={safeMargin}
                      width={Math.max(1, trim.width - safeMargin * 2)}
                      height={Math.max(1, trim.height - safeMargin * 2)}
                    />
                    <defs>
                      <clipPath id={`${clipPrefix}-trim`}>
                        <rect x={0} y={0} width={trim.width} height={trim.height} />
                      </clipPath>
                      {active.panels.map((p) => (
                        <clipPath key={p.id} id={`${clipPrefix}-panel-${p.id}`}>
                          <rect
                            x={p.bounds.x}
                            y={p.bounds.y}
                            width={p.bounds.width}
                            height={p.bounds.height}
                          />
                        </clipPath>
                      ))}
                    </defs>
                    {active.panels.map((p) => (
                      <rect
                        key={`bg-${p.id}`}
                        className="sb-panel-bg"
                        x={p.bounds.x}
                        y={p.bounds.y}
                        width={p.bounds.width}
                        height={p.bounds.height}
                      />
                    ))}
                    {[...active.layers]
                      .filter((layer) => layer.visible && layer.assetId !== null && layer.opacity > 0)
                      .sort((a, b) => a.zIndex - b.zIndex || (a.id < b.id ? -1 : 1))
                      .map((layer) => {
                        const asset = active.assets.find((item) => item.id === layer.assetId);
                        if (!asset) return null;
                        const url = artUrls[`${book.project.id}:${asset.source.contentHash}`];
                        if (!url) return null;
                        const panel = layer.panelId
                          ? active.panels.find((p) => p.id === layer.panelId)
                          : null;
                        const bounds = panel
                          ? panel.bounds
                          : { x: 0, y: 0, width: trim.width, height: trim.height };
                        const clipId = panel ? `${clipPrefix}-panel-${panel.id}` : `${clipPrefix}-trim`;
                        return (
                          <image
                            key={layer.id}
                            href={url}
                            x={bounds.x}
                            y={bounds.y}
                            width={bounds.width}
                            height={bounds.height}
                            preserveAspectRatio="xMidYMid slice"
                            opacity={layer.opacity}
                            clipPath={`url(#${clipId})`}
                          />
                        );
                      })}
                    {active.panels.map((p) => {
                      const ord = orderIndex.get(`panel:${p.id}`);
                      return (
                        <g key={p.id}>
                          <rect
                            className="sb-panel"
                            x={p.bounds.x}
                            y={p.bounds.y}
                            width={p.bounds.width}
                            height={p.bounds.height}
                          />
                          <text className="sb-panel-label" x={p.bounds.x + 18} y={p.bounds.y + 11}>
                            {p.name} · {p.role}
                          </text>
                          {ord !== undefined && (
                            <>
                              <circle
                                className="sb-order-badge"
                                cx={p.bounds.x + 8}
                                cy={p.bounds.y + 8}
                                r={6}
                              />
                              <text className="sb-order-text" x={p.bounds.x + 8} y={p.bounds.y + 10.5}>
                                {ord}
                              </text>
                            </>
                          )}
                        </g>
                      );
                    })}
                    {active.lettering.map((item) => {
                      const ord = orderIndex.get(`lettering:${item.id}`);
                      const label = truncateLabel(item.text, 18);
                      return (
                        <g key={item.id}>
                          <rect
                            className="sb-lettering"
                            x={item.bounds.x}
                            y={item.bounds.y}
                            width={item.bounds.width}
                            height={item.bounds.height}
                          />
                          <text
                            className="sb-lettering-text"
                            x={item.bounds.x + 5}
                            y={item.bounds.y + 12}
                          >
                            {ord ? `${ord}. ` : ""}
                            {label}
                          </text>
                        </g>
                      );
                    })}
                  </svg>
                );
              })()}
            </div>

            <div className="storyboard-tools">
              <div className="storyboard-card storyboard-card-wide">
                <form
                  className="storyboard-art-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    addLettering();
                  }}
                >
                  <div className="row-between">
                    <h3>Linked scenes & lettering ({active.lettering.length})</h3>
                  </div>
                  <div className="storyboard-inline-row">
                    <label className="field storyboard-grow">
                      Text
                      <input
                        maxLength={400}
                        value={bubbleText}
                        placeholder="Add speech, caption, or narration line…"
                        aria-describedby={
                          draftLetteringIssue ? "storyboard-draft-proof-warn" : undefined
                        }
                        onChange={(e) => setBubbleText(e.target.value)}
                      />
                    </label>
                    <Button type="submit" size="sm" disabled={busy || !bubbleText.trim()}>
                      <MessageSquarePlus size={14} />
                      Add lettering
                    </Button>
                  </div>
                  <details className="storyboard-more">
                    <summary>
                      Lettering options ({bubbleKind} ·{" "}
                      {active.panels.find((p) => p.id === (bubblePanelId || active.panels[0]?.id))
                        ?.name ?? "Panel 1"}
                      )
                    </summary>
                    <div className="storyboard-grid">
                      <label className="field">
                        Kind
                        <select
                          aria-label="Lettering kind"
                          value={bubbleKind}
                          onChange={(e) => setBubbleKind(e.target.value as LetteringItem["kind"])}
                        >
                          {letteringKinds.map((kind) => (
                            <option key={kind} value={kind}>
                              {kind}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="field">
                        Panel
                        <select
                          aria-label="Target panel"
                          value={bubblePanelId || active.panels[0]?.id || ""}
                          onChange={(e) => setBubblePanelId(e.target.value)}
                        >
                          {active.panels.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name}
                            </option>
                          ))}
                        </select>
                      </label>
                      {approvedCharacters.length > 0 && (
                        <label className="field">
                          Speaker
                          <select
                            aria-label="Speaker"
                            value={bubbleSpeakerId}
                            onChange={(e) => setBubbleSpeakerId(e.target.value)}
                          >
                            <option value="">Narrator / none</option>
                            {approvedCharacters.map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.name}
                              </option>
                            ))}
                          </select>
                        </label>
                      )}
                    </div>
                  </details>
                  {draftLetteringIssue && (
                    <p id="storyboard-draft-proof-warn" className="storyboard-proof-warn" role="status">
                      <CircleAlert size={14} />
                      <span>Comic proof: {draftLetteringIssue}</span>
                    </p>
                  )}
                </form>

                {active.links.scenes.length > 0 && (
                  <ul className="storyboard-list">
                    {active.links.scenes.map((link) => {
                      const scene = book.scenes.find((s) => s.sceneId === link.sceneId);
                      return (
                        <li className="storyboard-item" key={link.sceneId}>
                          <span>
                            <strong>Scene:</strong> {scene?.title ?? "Unlinked scene"}
                          </span>
                          {scene && (
                            <Button size="sm" variant="ghost" onClick={() => onOpenScene(scene.sceneId)}>
                              Open
                              <ArrowRight size={13} />
                            </Button>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
                {active.lettering.length === 0 ? (
                  <p className="hint">No lettering items on this spread yet.</p>
                ) : (
                  <ul className="storyboard-list">
                    {active.lettering.map((item) => {
                      const proofIssue = cbzLetteringIssue(active, item);
                      return (
                        <li className="storyboard-item" key={item.id}>
                          <div className="storyboard-item-copy">
                            <span>
                              <strong>{item.kind}:</strong> {item.text}
                            </span>
                            {proofIssue && (
                              <small className="storyboard-item-warn">
                                <CircleAlert size={12} />
                                <span>Comic proof: {proofIssue}</span>
                              </small>
                            )}
                          </div>
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={busy}
                            onClick={() => removeLettering(item.id)}
                          >
                            Remove
                          </Button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>

              <div className="storyboard-card storyboard-card-wide">
                <form
                  className="storyboard-art-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    attachArtwork();
                  }}
                >
                  <h3>Artwork & illustration layers ({active.assets.length})</h3>
                  <div className="storyboard-inline-row">
                    <label className="field storyboard-grow">
                      Artwork file
                      <input
                        ref={fileInputRef}
                        type="file"
                        accept="image/png,image/jpeg,image/webp"
                        onChange={(e) => {
                          void selectArtworkFile(e.target.files?.[0] ?? null);
                        }}
                      />
                    </label>
                    <Button type="submit" size="sm" disabled={busy || !artFile}>
                      <ImagePlus size={14} />
                      Attach artwork
                    </Button>
                  </div>
                  <details className="storyboard-more">
                    <summary>
                      Artwork details ({artOrigin} · {artCleared ? "rights cleared" : "rights pending"})
                    </summary>
                    <div className="storyboard-grid">
                      <label className="field">
                        Artwork label
                        <input
                          maxLength={140}
                          value={artLabel}
                          placeholder="Panel artwork"
                          onChange={(e) => setArtLabel(e.target.value)}
                        />
                      </label>
                      <label className="field">
                        Placement
                        <select
                          aria-label="Artwork placement"
                          value={effectiveArtPanelId}
                          onChange={(e) => setArtPanelId(e.target.value)}
                        >
                          {active.panels.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name}
                            </option>
                          ))}
                          <option value="__spread__">Full spread</option>
                        </select>
                      </label>
                      <label className="field">
                        Origin
                        <select
                          aria-label="Artwork origin"
                          value={artOrigin}
                          onChange={(e) => setArtOrigin(e.target.value as AssetOrigin)}
                        >
                          {assetOrigins.map((origin) => (
                            <option key={origin} value={origin}>
                              {origin}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="field">
                        Creator
                        <input
                          maxLength={160}
                          value={artCreator}
                          placeholder="Author"
                          onChange={(e) => setArtCreator(e.target.value)}
                        />
                      </label>
                    </div>
                    <label className="storyboard-check">
                      <input
                        type="checkbox"
                        checked={artCleared}
                        onChange={(e) => setArtCleared(e.target.checked)}
                      />
                      <span>Rights cleared for publication</span>
                    </label>
                  </details>
                  {artFile && (
                    <p className="hint">
                      Ready: {artFile.name} ({artFile.summary})
                    </p>
                  )}
                  {artError && (
                    <p className="storyboard-proof-warn" role="alert">
                      <CircleAlert size={14} />
                      <span>{artError}</span>
                    </p>
                  )}
                </form>
                {active.assets.length > 0 && (
                  <ul className="storyboard-list">
                    {active.assets.map((asset) => {
                      const thumb = artUrls[`${book.project.id}:${asset.source.contentHash}`];
                      return (
                        <li className="storyboard-item" key={asset.id}>
                          <div className="storyboard-asset-row">
                            {thumb && (
                              <img
                                className="storyboard-thumb"
                                src={thumb}
                                alt={asset.label}
                                width={40}
                                height={40}
                              />
                            )}
                            <div className="storyboard-item-copy">
                              <strong>{asset.label}</strong>
                              <small className="hint">
                                {asset.mediaType.replace("image/", "").toUpperCase()} ·{" "}
                                {asset.dimensions.widthPx}×{asset.dimensions.heightPx}px ·{" "}
                                {asset.rights?.status ?? "missing"} rights
                              </small>
                            </div>
                          </div>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            disabled={busy}
                            onClick={() => removeArtwork(asset.id)}
                          >
                            Remove artwork
                          </Button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </section>
  );
}
