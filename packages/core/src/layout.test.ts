import { describe, expect, test } from "bun:test";
import {
  createSyntheticSpread,
  type PreflightContext,
  preflightReport,
  preflightSpread,
  type Spread,
  spread,
} from "./layout";

const HASH_A = `sha256:${"a".repeat(64)}`;
const HASH_B = `sha256:${"b".repeat(64)}`;

function clone<T>(value: T): T {
  return structuredClone(value);
}

function at<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) throw new Error(`Expected item at index ${index}`);
  return item;
}

function matchingContext(doc: Spread): PreflightContext {
  return {
    scenes: doc.links.scenes.map((link) => ({
      sceneId: link.sceneId,
      revisionId: link.revisionId,
    })),
    canon: doc.links.canon.map((link) => ({
      id: link.entityId,
      version: link.version,
      status: "approved" as const,
    })),
    asOf: 1_760_000_000_000,
  };
}

describe("illustrated spread contract and fixtures", () => {
  test("synthetic comic spread fixture parses and passes standalone and contextual preflight", () => {
    const fixture = createSyntheticSpread();
    expect(spread.parse(fixture)).toEqual(fixture);
    expect(fixture.schema).toBe("bookbind.spread/1");
    expect(fixture.kind).toBe("comic");

    const standalone = preflightSpread(fixture);
    expect(standalone.ok).toBe(true);
    expect(standalone.issues).toEqual([]);

    const contextual = preflightSpread(fixture, matchingContext(fixture));
    expect(preflightReport.parse(contextual)).toEqual({ ok: true, issues: [] });

    // Supports RTL comic/manga reading direction as well
    const rtl = clone(fixture);
    rtl.direction = "rtl";
    expect(spread.parse(rtl).direction).toBe("rtl");
    expect(preflightSpread(rtl, matchingContext(rtl))).toEqual({ ok: true, issues: [] });
  });

  test("supports picture-book double spread with full-bleed art and spread-level narration", () => {
    const assetId = crypto.randomUUID();
    const styleId = crypto.randomUUID();
    const panelId = crypto.randomUUID();
    const bgLayerId = crypto.randomUUID();
    const charLayerId = crypto.randomUUID();
    const narrationId = crypto.randomUUID();
    const sceneId = crypto.randomUUID();
    const revisionId = crypto.randomUUID();
    const heroId = crypto.randomUUID();

    const doc: Spread = {
      schema: "bookbind.spread/1",
      id: crypto.randomUUID(),
      projectId: crypto.randomUUID(),
      kind: "picture-book",
      title: "Spread 3 — Harbor Fog",
      spreadNumber: 3,
      direction: "ltr",
      page: {
        pages: "double",
        unit: "mm",
        trim: { width: 420, height: 260 },
        bleed: { top: 3, right: 3, bottom: 3, left: 3 },
        gutter: 16,
        safeMargin: 12,
      },
      links: {
        scenes: [{ sceneId, revisionId, role: "primary" }],
        canon: [{ entityId: heroId, kind: "character", version: 2 }],
      },
      typography: {
        styles: [
          {
            id: styleId,
            name: "Picture Book Body",
            family: "EB Garamond",
            sizePt: 15,
            lineHeight: 1.4,
            tracking: 0,
            weight: "regular",
            italic: false,
            align: "left",
            uppercase: false,
          },
        ],
      },
      assets: [
        {
          id: assetId,
          kind: "artwork",
          label: "Harbor Fog Watercolor",
          mediaType: "image/tiff",
          dimensions: { widthPx: 5031, heightPx: 3142 },
          source: {
            origin: "author-original",
            contentHash: HASH_A,
            creator: "Mina Park",
          },
          rights: {
            status: "cleared",
            holder: "Mina Park",
            license: "All rights reserved (author original)",
            commercialUse: true,
            territories: ["worldwide"],
            attributionRequired: false,
            attributionText: null,
          },
        },
      ],
      panels: [
        {
          id: panelId,
          name: "Full Spread Bleed",
          role: "full-bleed",
          bounds: { x: -3, y: -3, width: 426, height: 266 },
          bleed: true,
        },
      ],
      layers: [
        {
          id: bgLayerId,
          name: "Watercolor Background",
          kind: "background",
          panelId,
          zIndex: 0,
          visible: true,
          opacity: 1,
          assetId,
          canonEntityIds: [],
        },
        {
          id: charLayerId,
          name: "Mara Foreground",
          kind: "character",
          panelId,
          zIndex: 1,
          visible: true,
          opacity: 1,
          assetId,
          canonEntityIds: [heroId],
        },
      ],
      lettering: [
        {
          id: narrationId,
          kind: "narration",
          panelId: null,
          layerId: null,
          styleId,
          speakerEntityId: null,
          text: "The harbor bells rang twice before the lantern boat appeared.",
          bounds: { x: 24, y: 24, width: 150, height: 40 },
        },
      ],
      characterStates: [
        {
          id: crypto.randomUUID(),
          entityId: heroId,
          canonVersion: 2,
          panelId,
          layerId: charLayerId,
          referenceAssetId: null,
          pose: {
            description: "Leaning over the stone pier holding a brass lantern",
            expression: "curious",
            facing: "three-quarter-right",
          },
          state: {
            wardrobe: "yellow oilskin slicker, woolen cap",
            props: ["brass lantern"],
            condition: "damp hem from sea spray",
            changeReason: null,
          },
        },
      ],
      readingOrder: [
        { targetType: "panel", targetId: panelId },
        { targetType: "lettering", targetId: narrationId },
      ],
    };

    expect(spread.parse(doc)).toEqual(doc);
    expect(preflightSpread(doc, matchingContext(doc))).toEqual({ ok: true, issues: [] });
  });

  test("supports reference-sheet single page with pose/costume variations and public-domain texture", () => {
    const sheetAssetId = crypto.randomUUID();
    const paperAssetId = crypto.randomUUID();
    const labelStyleId = crypto.randomUUID();
    const frontPanelId = crypto.randomUUID();
    const winterPanelId = crypto.randomUUID();
    const layerFrontId = crypto.randomUUID();
    const layerWinterId = crypto.randomUUID();
    const labelFrontId = crypto.randomUUID();
    const labelWinterId = crypto.randomUUID();
    const heroId = crypto.randomUUID();

    const doc: Spread = {
      schema: "bookbind.spread/1",
      id: crypto.randomUUID(),
      projectId: crypto.randomUUID(),
      kind: "reference-sheet",
      title: "Mara — Turnaround & Wardrobe Sheet",
      spreadNumber: 1,
      direction: "ltr",
      page: {
        pages: "single",
        unit: "mm",
        trim: { width: 297, height: 210 },
        bleed: { top: 0, right: 0, bottom: 0, left: 0 },
        gutter: 0,
        safeMargin: 10,
      },
      links: {
        scenes: [],
        canon: [{ entityId: heroId, kind: "character", version: 4 }],
      },
      typography: {
        styles: [
          {
            id: labelStyleId,
            name: "Callout Label",
            family: "Inter",
            sizePt: 9,
            lineHeight: 1.25,
            tracking: 0.02,
            weight: "semibold",
            italic: false,
            align: "left",
            uppercase: true,
          },
        ],
      },
      assets: [
        {
          id: sheetAssetId,
          kind: "reference",
          label: "Mara Model Sheet Lineart",
          mediaType: "image/png",
          dimensions: { widthPx: 3508, heightPx: 2480 },
          source: {
            origin: "commissioned",
            contentHash: HASH_A,
            creator: "Dev Lin",
          },
          rights: {
            status: "cleared",
            holder: "Studio Author",
            license: "Work for hire — internal reference",
            commercialUse: false,
            territories: ["worldwide"],
            attributionRequired: false,
            attributionText: null,
          },
        },
        {
          id: paperAssetId,
          kind: "texture",
          label: "Cold Press Paper Grain",
          mediaType: "image/jpeg",
          dimensions: { widthPx: 2048, heightPx: 2048 },
          source: {
            origin: "public-domain",
            contentHash: HASH_B,
            creator: "Public Archive",
          },
          rights: {
            status: "cleared",
            holder: null,
            license: "CC0 1.0",
            commercialUse: true,
            territories: ["worldwide"],
            attributionRequired: false,
            attributionText: null,
          },
        },
      ],
      panels: [
        {
          id: frontPanelId,
          name: "Default Turnaround",
          role: "turnaround",
          bounds: { x: 10, y: 10, width: 130, height: 185 },
          bleed: false,
        },
        {
          id: winterPanelId,
          name: "Winter Coat Variant",
          role: "detail",
          bounds: { x: 155, y: 10, width: 130, height: 185 },
          bleed: false,
        },
      ],
      layers: [
        {
          id: layerFrontId,
          name: "Front Pose",
          kind: "reference",
          panelId: frontPanelId,
          zIndex: 1,
          visible: true,
          opacity: 1,
          assetId: sheetAssetId,
          canonEntityIds: [heroId],
        },
        {
          id: layerWinterId,
          name: "Winter Pose",
          kind: "reference",
          panelId: winterPanelId,
          zIndex: 1,
          visible: true,
          opacity: 1,
          assetId: sheetAssetId,
          canonEntityIds: [heroId],
        },
      ],
      lettering: [
        {
          id: labelFrontId,
          kind: "label",
          panelId: frontPanelId,
          layerId: null,
          styleId: labelStyleId,
          speakerEntityId: null,
          text: "FRONT — EVERYDAY COAT",
          bounds: { x: 14, y: 180, width: 90, height: 12 },
        },
        {
          id: labelWinterId,
          kind: "label",
          panelId: winterPanelId,
          layerId: null,
          styleId: labelStyleId,
          speakerEntityId: null,
          text: "WINTER VARIANT",
          bounds: { x: 160, y: 180, width: 90, height: 12 },
        },
      ],
      characterStates: [
        {
          id: crypto.randomUUID(),
          entityId: heroId,
          canonVersion: 4,
          panelId: frontPanelId,
          layerId: layerFrontId,
          referenceAssetId: sheetAssetId,
          pose: { description: "Neutral front turnaround", expression: "neutral", facing: "front" },
          state: {
            wardrobe: "canvas vest, rolled sleeves",
            props: ["brass compass"],
            condition: "clean",
            changeReason: null,
          },
        },
        {
          id: crypto.randomUUID(),
          entityId: heroId,
          canonVersion: 4,
          panelId: winterPanelId,
          layerId: layerWinterId,
          referenceAssetId: sheetAssetId,
          pose: {
            description: "Three-quarter winter coat",
            expression: "focused",
            facing: "three-quarter-left",
          },
          state: {
            wardrobe: "heavy wool greatcoat, scarf",
            props: ["brass compass", "gloves"],
            condition: "clean",
            changeReason: null,
          },
        },
      ],
      readingOrder: [
        { targetType: "panel", targetId: frontPanelId },
        { targetType: "lettering", targetId: labelFrontId },
        { targetType: "panel", targetId: winterPanelId },
        { targetType: "lettering", targetId: labelWinterId },
      ],
    };

    expect(spread.parse(doc)).toEqual(doc);
    // Reference sheets allow non-commercial internal reference assets and multi-outfit showcases
    expect(preflightSpread(doc, matchingContext(doc))).toEqual({ ok: true, issues: [] });
  });
});

describe("schema safety: immutable IDs, no raw paths, no executable code", () => {
  test("rejects unknown schema versions, non-UUID IDs, and executable or extra keys", () => {
    const base = createSyntheticSpread();

    expect(spread.safeParse({ ...base, schema: "bookbind.spread/2" }).success).toBe(false);
    expect(spread.safeParse({ ...base, id: "spread-01" }).success).toBe(false);
    expect(spread.safeParse({ ...base, script: "alert(1)" }).success).toBe(false);
    expect(spread.safeParse({ ...base, filePath: "/tmp/spread.json" }).success).toBe(false);

    const badAsset = clone(base);
    (at(badAsset.assets, 0) as Record<string, unknown>).render = "() => {}";
    expect(spread.safeParse(badAsset).success).toBe(false);
  });

  test("rejects raw paths, executable URIs, SVG scripts, and control characters", () => {
    const base = createSyntheticSpread();

    for (const badHash of [
      "/Users/author/art/page1.png",
      "C:\\art\\page1.png",
      "../art/page1.png",
      "file:///tmp/page1.png",
      "javascript:alert(1)",
      "sha256:not-a-hex-digest",
    ]) {
      const candidate = clone(base);
      at(candidate.assets, 0).source.contentHash = badHash;
      expect(spread.safeParse(candidate).success).toBe(false);
    }

    for (const badFamily of [
      "/usr/share/fonts/comic.ttf",
      "C:\\Windows\\Fonts\\arial.ttf",
      "../fonts/custom.otf",
      "file:///fonts/a.ttf",
      "javascript:alert(1)",
      "<script>alert(1)</script>",
    ]) {
      const candidate = clone(base);
      at(candidate.typography.styles, 0).family = badFamily;
      expect(spread.safeParse(candidate).success).toBe(false);
    }

    const svgAsset = clone(base);
    (at(svgAsset.assets, 0) as { mediaType: string }).mediaType = "image/svg+xml";
    expect(spread.safeParse(svgAsset).success).toBe(false);

    const badText = clone(base);
    at(badText.lettering, 0).text = "Line one\r\nLine two";
    expect(spread.safeParse(badText).success).toBe(false);

    const badCreator = clone(base);
    at(badCreator.assets, 0).source.creator = "/home/user/artist";
    expect(spread.safeParse(badCreator).success).toBe(false);

    const nestedTraversal = clone(base);
    at(nestedTraversal.assets, 0).source.note = "assets/../secret.png";
    expect(spread.safeParse(nestedTraversal).success).toBe(false);

    const validSlashNote = clone(base);
    at(validSlashNote.assets, 0).source.note = "Ink / Watercolor wash";
    expect(spread.safeParse(validSlashNote).success).toBe(true);
  });
});

describe("preflight catches invalid references with precise paths", () => {
  test("flags unknown panel, layer, asset, typography style, canon, and speaker references", () => {
    const doc = createSyntheticSpread();
    const missingId = crypto.randomUUID();
    const locationId = crypto.randomUUID();

    doc.links.canon.push({ entityId: locationId, kind: "location", version: 1 });
    at(doc.layers, 0).panelId = missingId;
    at(doc.layers, 0).assetId = missingId;
    at(doc.layers, 0).canonEntityIds = [missingId];
    at(doc.lettering, 0).styleId = missingId;
    at(doc.lettering, 0).speakerEntityId = locationId;
    at(doc.characterStates, 0).referenceAssetId = missingId;
    at(doc.characterStates, 0).entityId = locationId;

    const report = preflightSpread(doc);
    expect(report.ok).toBe(false);

    const byPath = new Map(report.issues.map((issue) => [issue.path, issue.code]));
    expect(byPath.get("layers[0].panelId")).toBe("invalid-reference");
    expect(byPath.get("layers[0].assetId")).toBe("invalid-reference");
    expect(byPath.get("layers[0].canonEntityIds[0]")).toBe("invalid-reference");
    expect(byPath.get("lettering[0].styleId")).toBe("invalid-reference");
    expect(byPath.get("lettering[0].speakerEntityId")).toBe("invalid-reference");
    expect(byPath.get("characterStates[0].referenceAssetId")).toBe("invalid-reference");
    expect(byPath.get("characterStates[0].entityId")).toBe("invalid-reference");
  });

  test("flags lettering or character state linked to a layer owned by a different panel", () => {
    const doc = createSyntheticSpread();
    const panel2Id = at(doc.panels, 1).id;
    const panel2Layer = doc.layers.find((layer) => layer.panelId === panel2Id);
    if (!panel2Layer) throw new Error("Expected layer for panel 2");

    at(doc.lettering, 0).layerId = panel2Layer.id;
    at(doc.characterStates, 0).layerId = panel2Layer.id;

    const report = preflightSpread(doc);
    expect(report.ok).toBe(false);
    expect(report.issues).toContainEqual(
      expect.objectContaining({
        code: "invalid-reference",
        severity: "error",
        path: "lettering[0].layerId",
      }),
    );
    expect(report.issues).toContainEqual(
      expect.objectContaining({
        code: "invalid-reference",
        severity: "error",
        path: "characterStates[0].layerId",
      }),
    );
  });

  test("flags duplicate IDs across spread items and links", () => {
    const doc = createSyntheticSpread();
    at(doc.panels, 1).id = at(doc.panels, 0).id;
    doc.links.scenes.push({ ...at(doc.links.scenes, 0) });
    doc.links.canon.push({ ...at(doc.links.canon, 0) });

    const report = preflightSpread(doc);
    expect(report.ok).toBe(false);
    expect(report.issues).toContainEqual(
      expect.objectContaining({ code: "duplicate-id", path: "panels[1].id" }),
    );
    expect(report.issues).toContainEqual(
      expect.objectContaining({ code: "duplicate-id", path: "links.scenes[1].sceneId" }),
    );
    expect(report.issues).toContainEqual(
      expect.objectContaining({ code: "duplicate-id", path: "links.canon[2].entityId" }),
    );
  });

  test("flags unknown scene, unknown canon entity, and future canon version against context", () => {
    const doc = createSyntheticSpread();
    const ctx = matchingContext(doc);
    const primaryCanon = at(doc.links.canon, 0);
    ctx.scenes = [];
    ctx.canon = [{ id: primaryCanon.entityId, version: 1, status: "approved" }];
    primaryCanon.version = 99;
    for (const state of doc.characterStates) {
      if (state.entityId === primaryCanon.entityId) state.canonVersion = 99;
    }

    const report = preflightSpread(doc, ctx);
    expect(report.ok).toBe(false);
    expect(report.issues).toContainEqual(
      expect.objectContaining({
        code: "invalid-reference",
        severity: "error",
        path: "links.scenes[0].sceneId",
      }),
    );
    expect(report.issues).toContainEqual(
      expect.objectContaining({
        code: "invalid-reference",
        severity: "error",
        path: "links.canon[0].version",
      }),
    );
    expect(report.issues).toContainEqual(
      expect.objectContaining({
        code: "invalid-reference",
        severity: "error",
        path: "links.canon[1].entityId",
      }),
    );
  });
});

describe("preflight catches reading order errors with precise paths", () => {
  test("flags unknown reading-order targets, duplicates, and omitted panels/lettering", () => {
    const doc = createSyntheticSpread();
    const unknownId = crypto.randomUUID();
    const removed = doc.readingOrder.splice(doc.readingOrder.length - 1, 1);
    expect(removed).toHaveLength(1);
    doc.readingOrder.push({ ...at(doc.readingOrder, 0) });
    doc.readingOrder.push({ targetType: "panel", targetId: unknownId });

    const report = preflightSpread(doc);
    expect(report.ok).toBe(false);

    const dupIndex = doc.readingOrder.length - 2;
    const unknownIndex = doc.readingOrder.length - 1;
    expect(report.issues).toContainEqual(
      expect.objectContaining({
        code: "invalid-reading-order",
        severity: "error",
        path: `readingOrder[${dupIndex}]`,
      }),
    );
    expect(report.issues).toContainEqual(
      expect.objectContaining({
        code: "invalid-reference",
        severity: "error",
        path: `readingOrder[${unknownIndex}].targetId`,
      }),
    );
    expect(report.issues).toContainEqual(
      expect.objectContaining({
        code: "invalid-reading-order",
        severity: "error",
        path: `lettering[${doc.lettering.length - 1}].id`,
      }),
    );
  });

  test("flags panel-scoped lettering ordered before or outside its owning panel", () => {
    const doc = createSyntheticSpread();
    const first = at(doc.readingOrder, 0);
    const second = at(doc.readingOrder, 1);
    doc.readingOrder[0] = second;
    doc.readingOrder[1] = first;

    const report = preflightSpread(doc);
    expect(report.ok).toBe(false);
    expect(report.issues).toContainEqual(
      expect.objectContaining({
        code: "invalid-reading-order",
        severity: "error",
        path: "readingOrder[0]",
      }),
    );
  });
});

describe("preflight catches missing or invalid rights with precise paths", () => {
  test("flags null rights and non-cleared rights statuses", () => {
    const doc = createSyntheticSpread();
    at(doc.assets, 0).rights = null;
    const nullReport = preflightSpread(doc);
    expect(nullReport.ok).toBe(false);
    expect(nullReport.issues).toContainEqual(
      expect.objectContaining({
        code: "missing-rights",
        severity: "error",
        path: "assets[0].rights",
      }),
    );

    const pendingDoc = createSyntheticSpread();
    const pendingRights = at(pendingDoc.assets, 0).rights;
    if (!pendingRights) throw new Error("Expected rights object");
    pendingRights.status = "pending";
    const pendingReport = preflightSpread(pendingDoc);
    expect(pendingReport.ok).toBe(false);
    expect(pendingReport.issues).toContainEqual(
      expect.objectContaining({
        code: "missing-rights",
        severity: "error",
        path: "assets[0].rights.status",
      }),
    );
  });

  test("flags incomplete cleared rights, missing attribution, non-commercial use, and expiration", () => {
    const doc = createSyntheticSpread();
    at(doc.assets, 0).rights = {
      status: "cleared",
      holder: null,
      license: null,
      commercialUse: false,
      territories: [],
      attributionRequired: true,
      attributionText: null,
      expiresAt: 1_700_000_000_000,
    };

    const report = preflightSpread(doc, { asOf: 1_760_000_000_000 });
    expect(report.ok).toBe(false);

    const paths = report.issues
      .filter((issue) => issue.code === "missing-rights")
      .map((issue) => issue.path);
    expect(paths).toContain("assets[0].rights.holder");
    expect(paths).toContain("assets[0].rights.license");
    expect(paths).toContain("assets[0].rights.commercialUse");
    expect(paths).toContain("assets[0].rights.territories");
    expect(paths).toContain("assets[0].rights.attributionText");
    expect(paths).toContain("assets[0].rights.expiresAt");
  });
});

describe("preflight catches stale references with precise paths", () => {
  test("flags stale scene revisions, outdated or deprecated canon versions, and unapproved canon", () => {
    const doc = createSyntheticSpread();
    const ctx = matchingContext(doc);
    const primaryScene = at(doc.links.scenes, 0);
    const primaryCanon = at(doc.links.canon, 0);
    const existingCanon = ctx.canon ?? [];

    ctx.scenes = [{ sceneId: primaryScene.sceneId, revisionId: crypto.randomUUID() }];
    ctx.canon = [
      { id: primaryCanon.entityId, version: primaryCanon.version + 2, status: "locked" },
      ...existingCanon.slice(1).map((entry) => ({ ...entry, status: "deprecated" as const })),
    ];

    const report = preflightSpread(doc, ctx);
    expect(report.ok).toBe(false);
    expect(report.issues).toContainEqual(
      expect.objectContaining({
        code: "stale-reference",
        severity: "error",
        path: "links.scenes[0].revisionId",
      }),
    );
    expect(report.issues).toContainEqual(
      expect.objectContaining({
        code: "stale-reference",
        severity: "error",
        path: "links.canon[0].version",
      }),
    );
    expect(report.issues).toContainEqual(
      expect.objectContaining({
        code: "stale-reference",
        severity: "error",
        path: "links.canon[1].entityId",
      }),
    );

    const proposedCtx = matchingContext(doc);
    proposedCtx.canon = (proposedCtx.canon ?? []).map((entry, idx) =>
      idx === 0 ? { ...entry, status: "proposed" as const } : entry,
    );
    const proposedReport = preflightSpread(doc, proposedCtx);
    expect(proposedReport.ok).toBe(true);
    expect(proposedReport.issues).toContainEqual(
      expect.objectContaining({
        code: "unapproved-canon",
        severity: "warning",
        path: "links.canon[0].entityId",
      }),
    );
  });

  test("flags internal canonVersion drift on character states even without external context", () => {
    const doc = createSyntheticSpread();
    at(doc.links.canon, 0).version = 5;
    const report = preflightSpread(doc);
    expect(report.ok).toBe(false);
    expect(report.issues).toContainEqual(
      expect.objectContaining({
        code: "stale-reference",
        severity: "error",
        path: "characterStates[0].canonVersion",
      }),
    );
  });
});

describe("preflight checks print geometry, typography, and character state continuity", () => {
  test("flags invalid trim/gutter/safeMargin geometry and panels outside trim or bleed", () => {
    const doc = createSyntheticSpread();
    doc.page.gutter = doc.page.trim.width;
    doc.page.safeMargin = doc.page.trim.height / 2;
    at(doc.panels, 0).bleed = false;
    at(doc.panels, 0).bounds = { x: -2, y: 10, width: 100, height: 100 };
    at(doc.panels, 1).bleed = true;
    at(doc.panels, 1).bounds = { x: 200, y: 10, width: 500, height: 100 };

    const report = preflightSpread(doc);
    expect(report.ok).toBe(false);
    expect(report.issues).toContainEqual(
      expect.objectContaining({ code: "geometry-error", path: "page.gutter" }),
    );
    expect(report.issues).toContainEqual(
      expect.objectContaining({ code: "geometry-error", path: "page.safeMargin" }),
    );
    expect(report.issues).toContainEqual(
      expect.objectContaining({ code: "geometry-error", path: "panels[0].bounds" }),
    );
    expect(report.issues).toContainEqual(
      expect.objectContaining({ code: "geometry-error", path: "panels[1].bounds" }),
    );
  });

  test("warns on lettering crossing spine gutter, escaping safe margin, or tiny typography", () => {
    const doc = createSyntheticSpread();
    at(doc.lettering, 0).bounds = {
      x: doc.page.trim.width / 2 - 20,
      y: 2,
      width: 40,
      height: 20,
    };
    at(doc.typography.styles, 0).sizePt = 5;

    const report = preflightSpread(doc);
    expect(report.ok).toBe(true);
    expect(report.issues).toContainEqual(
      expect.objectContaining({
        code: "gutter-overlap",
        severity: "warning",
        path: "lettering[0].bounds",
      }),
    );
    expect(report.issues).toContainEqual(
      expect.objectContaining({
        code: "safe-margin-violation",
        severity: "warning",
        path: "lettering[0].bounds",
      }),
    );
    expect(report.issues).toContainEqual(
      expect.objectContaining({
        code: "typography-warning",
        severity: "warning",
        path: "typography.styles[0].sizePt",
      }),
    );
  });

  test("warns on unexplained wardrobe or condition shifts across panels or prior spread, cleared by changeReason", () => {
    const doc = createSyntheticSpread();
    expect(doc.characterStates.length).toBeGreaterThanOrEqual(2);
    const secondState = at(doc.characterStates, 1);
    secondState.state.wardrobe = "evening gown";
    secondState.state.condition = "drenched in mud";
    secondState.state.changeReason = null;

    const withinReport = preflightSpread(doc);
    expect(withinReport.ok).toBe(true);
    expect(withinReport.issues).toContainEqual(
      expect.objectContaining({
        code: "continuity-shift",
        severity: "warning",
        path: "characterStates[1].state.wardrobe",
      }),
    );
    expect(withinReport.issues).toContainEqual(
      expect.objectContaining({
        code: "continuity-shift",
        severity: "warning",
        path: "characterStates[1].state.condition",
      }),
    );

    secondState.state.changeReason = "fell into the canal between panels";
    expect(preflightSpread(doc).issues).toEqual([]);

    const priorDoc = createSyntheticSpread();
    const priorReport = preflightSpread(priorDoc, {
      priorCharacterStates: [
        {
          entityId: at(priorDoc.characterStates, 0).entityId,
          wardrobe: "scarlet cloak",
          condition: "dry and unharmed",
        },
      ],
    });
    expect(priorReport.issues).toContainEqual(
      expect.objectContaining({
        code: "continuity-shift",
        severity: "warning",
        path: "characterStates[0].state.wardrobe",
      }),
    );
  });
});
