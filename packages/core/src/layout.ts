import { z } from "zod";
import { type Canon, entityKinds, id, title } from "./index";

export const spreadSchemaVersion = "bookbind.spread/1" as const;

export const spreadKinds = ["picture-book", "comic", "reference-sheet"] as const;
export const readingDirections = ["ltr", "rtl"] as const;
export const pageUnits = ["mm", "in", "pt"] as const;
export const sceneLinkRoles = ["primary", "reference", "adaptation"] as const;
export const assetKinds = ["artwork", "reference", "texture", "lettering-art"] as const;
export const assetOrigins = [
  "author-original",
  "commissioned",
  "licensed-stock",
  "public-domain",
  "ai-assisted",
] as const;
export const assetMediaTypes = ["image/png", "image/jpeg", "image/webp", "image/tiff"] as const;
export const rightsStatuses = ["cleared", "pending", "missing", "restricted"] as const;
export const panelRoles = [
  "scene",
  "inset",
  "full-bleed",
  "turnaround",
  "expression",
  "detail",
  "callout",
] as const;
export const layerKinds = [
  "background",
  "lineart",
  "color",
  "character",
  "foreground",
  "effect",
  "reference",
  "guide",
] as const;
export const letteringKinds = ["narration", "dialogue", "thought", "caption", "sfx", "label"] as const;
export const fontWeights = ["regular", "medium", "semibold", "bold"] as const;
export const textAlignments = ["left", "center", "right"] as const;
export const characterFacings = [
  "left",
  "right",
  "front",
  "back",
  "three-quarter-left",
  "three-quarter-right",
] as const;
export const preflightCodes = [
  "duplicate-id",
  "invalid-reference",
  "invalid-reading-order",
  "missing-rights",
  "stale-reference",
  "geometry-error",
  "gutter-overlap",
  "safe-margin-violation",
  "typography-warning",
  "continuity-shift",
  "unapproved-canon",
] as const;

const timestamp = z.int().min(0).max(8.64e15);
const rawPathOrExecutablePattern =
  /(?:^|\s)(?:\/[^\s]|~[\\/]|\.[\\/])|(?:^|[\s/\\])\.\.(?:[/\\]|$)|[A-Za-z]:[\\/]|\\\\|\b(?:file|javascript|vbscript|data|http|https):|<\s*\/?\s*script\b/i;

function isSafeControlFree(value: string) {
  return !value.includes("\r") && !value.includes("\0");
}

function isPortableMetadata(value: string) {
  return isSafeControlFree(value) && !rawPathOrExecutablePattern.test(value);
}

const portableText = (max: number) =>
  z.string().trim().min(1).max(max).refine(isPortableMetadata, {
    message: "Value must be portable text without raw paths or executable markup",
  });

const fontFamily = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .refine((value) => isPortableMetadata(value) && !value.includes("/") && !value.includes("\\"), {
    message: "Font family must be a portable name, not a path or URI",
  });

const contentHash = z.string().regex(/^sha256:[0-9a-f]{64}$/, {
  message: "Asset source must use an immutable sha256 content digest",
});

export const rect = z.strictObject({
  x: z.number(),
  y: z.number(),
  width: z.number().positive(),
  height: z.number().positive(),
});

export const pageGeometry = z.strictObject({
  pages: z.enum(["single", "double"]),
  unit: z.enum(pageUnits),
  trim: z.strictObject({
    width: z.number().positive(),
    height: z.number().positive(),
  }),
  bleed: z.strictObject({
    top: z.number().nonnegative(),
    right: z.number().nonnegative(),
    bottom: z.number().nonnegative(),
    left: z.number().nonnegative(),
  }),
  gutter: z.number().nonnegative(),
  safeMargin: z.number().nonnegative(),
});

export const typographyStyle = z.strictObject({
  id,
  name: title,
  family: fontFamily,
  sizePt: z.number().positive().max(400),
  lineHeight: z.number().positive().max(10),
  tracking: z.number().min(-5).max(5),
  weight: z.enum(fontWeights),
  italic: z.boolean(),
  align: z.enum(textAlignments),
  uppercase: z.boolean(),
});

export const typography = z.strictObject({
  styles: z.array(typographyStyle).max(100),
});

export const sceneLink = z.strictObject({
  sceneId: id,
  revisionId: id,
  role: z.enum(sceneLinkRoles),
});

export const canonLink = z.strictObject({
  entityId: id,
  kind: z.enum(entityKinds),
  version: z.int().positive(),
});

export const assetSource = z.strictObject({
  origin: z.enum(assetOrigins),
  contentHash,
  creator: portableText(160),
  note: portableText(400).optional(),
});

export const assetRights = z.strictObject({
  status: z.enum(rightsStatuses),
  holder: portableText(200).nullable(),
  license: portableText(200).nullable(),
  commercialUse: z.boolean(),
  territories: z.array(portableText(60)).max(50),
  attributionRequired: z.boolean(),
  attributionText: portableText(300).nullable(),
  expiresAt: timestamp.nullable().optional(),
});

export const spreadAsset = z.strictObject({
  id,
  kind: z.enum(assetKinds),
  label: title,
  mediaType: z.enum(assetMediaTypes),
  dimensions: z.strictObject({
    widthPx: z.int().positive(),
    heightPx: z.int().positive(),
  }),
  source: assetSource,
  rights: assetRights.nullable(),
});

export const panel = z.strictObject({
  id,
  name: title,
  role: z.enum(panelRoles),
  bounds: rect,
  bleed: z.boolean(),
});

export const layer = z.strictObject({
  id,
  name: title,
  kind: z.enum(layerKinds),
  panelId: id.nullable(),
  zIndex: z.int(),
  visible: z.boolean(),
  opacity: z.number().min(0).max(1),
  assetId: id.nullable(),
  canonEntityIds: z.array(id).max(50),
});

export const letteringItem = z.strictObject({
  id,
  kind: z.enum(letteringKinds),
  panelId: id.nullable(),
  layerId: id.nullable(),
  styleId: id,
  speakerEntityId: id.nullable(),
  text: z
    .string()
    .min(1)
    .max(4000)
    .refine((value) => isSafeControlFree(value) && value.trim().length > 0, {
      message: "Lettering text must be non-empty without CR or NUL characters",
    }),
  bounds: rect,
});

export const characterState = z.strictObject({
  id,
  entityId: id,
  canonVersion: z.int().positive(),
  panelId: id.nullable(),
  layerId: id.nullable(),
  referenceAssetId: id.nullable(),
  pose: z.strictObject({
    description: portableText(200),
    expression: portableText(120),
    facing: z.enum(characterFacings),
  }),
  state: z.strictObject({
    wardrobe: portableText(200),
    props: z.array(portableText(120)).max(12),
    condition: portableText(200),
    changeReason: portableText(240).nullable(),
  }),
});

export const readingOrderEntry = z.strictObject({
  targetType: z.enum(["panel", "lettering"]),
  targetId: id,
});

export const spread = z.strictObject({
  schema: z.literal(spreadSchemaVersion),
  id,
  projectId: id,
  kind: z.enum(spreadKinds),
  title,
  spreadNumber: z.int().positive(),
  direction: z.enum(readingDirections),
  page: pageGeometry,
  links: z.strictObject({
    scenes: z.array(sceneLink).max(50),
    canon: z.array(canonLink).max(200),
  }),
  typography,
  assets: z.array(spreadAsset).max(200),
  panels: z.array(panel).max(100),
  layers: z.array(layer).max(500),
  lettering: z.array(letteringItem).max(300),
  characterStates: z.array(characterState).max(300),
  readingOrder: z.array(readingOrderEntry).max(400),
});

export const preflightIssue = z.strictObject({
  code: z.enum(preflightCodes),
  severity: z.enum(["error", "warning"]),
  path: z.string().min(1).max(300),
  message: z.string().min(1).max(500),
});

export const preflightReport = z.strictObject({
  ok: z.boolean(),
  issues: z.array(preflightIssue),
});

export type Rect = z.infer<typeof rect>;
export type PageGeometry = z.infer<typeof pageGeometry>;
export type TypographyStyle = z.infer<typeof typographyStyle>;
export type SceneLink = z.infer<typeof sceneLink>;
export type CanonLink = z.infer<typeof canonLink>;
export type AssetOrigin = (typeof assetOrigins)[number];
export type AssetSource = z.infer<typeof assetSource>;
export type AssetRights = z.infer<typeof assetRights>;
export type SpreadAsset = z.infer<typeof spreadAsset>;
export type Panel = z.infer<typeof panel>;
export type Layer = z.infer<typeof layer>;
export type LetteringItem = z.infer<typeof letteringItem>;
export type CharacterState = z.infer<typeof characterState>;
export type ReadingOrderEntry = z.infer<typeof readingOrderEntry>;
export type SpreadKind = (typeof spreadKinds)[number];
export type Spread = z.infer<typeof spread>;
export type PreflightCode = (typeof preflightCodes)[number];
export type PreflightIssue = z.infer<typeof preflightIssue>;
export type PreflightReport = z.infer<typeof preflightReport>;

export interface PreflightContext {
  scenes?: readonly { sceneId: string; revisionId: string }[];
  canon?: readonly Pick<Canon, "id" | "version" | "status">[];
  priorCharacterStates?: readonly {
    entityId: string;
    wardrobe: string;
    condition: string;
  }[];
  asOf?: number;
  commercialPublication?: boolean;
}

const MIN_READABLE_FONT_PT = 6;

function normalizeTrait(value: string) {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

export function preflightSpread(doc: Spread, context?: PreflightContext): PreflightReport {
  const issues: PreflightIssue[] = [];
  const push = (code: PreflightCode, severity: "error" | "warning", path: string, message: string) => {
    issues.push({ code, severity, path, message });
  };

  // 1. Unique immutable IDs and lookup tables
  const seenOwnedIds = new Set<string>([doc.id]);
  const registerOwnedId = (entityId: string, path: string) => {
    if (seenOwnedIds.has(entityId)) {
      push("duplicate-id", "error", path, `Duplicate immutable ID "${entityId}"`);
      return false;
    }
    seenOwnedIds.add(entityId);
    return true;
  };

  const stylesMap = new Map<string, TypographyStyle>();
  for (const [index, style] of doc.typography.styles.entries()) {
    if (registerOwnedId(style.id, `typography.styles[${index}].id`)) {
      stylesMap.set(style.id, style);
    }
    if (style.sizePt < MIN_READABLE_FONT_PT) {
      push(
        "typography-warning",
        "warning",
        `typography.styles[${index}].sizePt`,
        `Font size ${style.sizePt}pt is below the ${MIN_READABLE_FONT_PT}pt print legibility floor`,
      );
    }
  }

  const assetsMap = new Map<string, SpreadAsset>();
  for (const [index, asset] of doc.assets.entries()) {
    if (registerOwnedId(asset.id, `assets[${index}].id`)) {
      assetsMap.set(asset.id, asset);
    }
  }

  const panelsMap = new Map<string, Panel>();
  for (const [index, item] of doc.panels.entries()) {
    if (registerOwnedId(item.id, `panels[${index}].id`)) {
      panelsMap.set(item.id, item);
    }
  }

  const layersMap = new Map<string, Layer>();
  for (const [index, item] of doc.layers.entries()) {
    if (registerOwnedId(item.id, `layers[${index}].id`)) {
      layersMap.set(item.id, item);
    }
  }

  const letteringMap = new Map<string, LetteringItem>();
  for (const [index, item] of doc.lettering.entries()) {
    if (registerOwnedId(item.id, `lettering[${index}].id`)) {
      letteringMap.set(item.id, item);
    }
  }

  for (const [index, entry] of doc.characterStates.entries()) {
    registerOwnedId(entry.id, `characterStates[${index}].id`);
  }

  const seenSceneLinks = new Set<string>();
  for (const [index, link] of doc.links.scenes.entries()) {
    if (seenSceneLinks.has(link.sceneId)) {
      push(
        "duplicate-id",
        "error",
        `links.scenes[${index}].sceneId`,
        `Duplicate scene link for "${link.sceneId}"`,
      );
    } else {
      seenSceneLinks.add(link.sceneId);
    }
  }

  const canonMap = new Map<string, CanonLink>();
  for (const [index, link] of doc.links.canon.entries()) {
    if (canonMap.has(link.entityId)) {
      push(
        "duplicate-id",
        "error",
        `links.canon[${index}].entityId`,
        `Duplicate canon link for "${link.entityId}"`,
      );
    } else {
      canonMap.set(link.entityId, link);
    }
  }

  // 2. Print geometry (trim, bleed, gutter, safe margin)
  const { page } = doc;
  if (page.gutter >= page.trim.width) {
    push("geometry-error", "error", "page.gutter", "Gutter must be smaller than trim width");
  }
  const horizontalMarginSum = page.safeMargin * 2 + (page.pages === "double" ? page.gutter : 0);
  if (page.safeMargin * 2 >= page.trim.height || horizontalMarginSum >= page.trim.width) {
    push(
      "geometry-error",
      "error",
      "page.safeMargin",
      "Safe margin leaves no positive printable safe area within trim and gutter",
    );
  }

  const bleedMinX = -page.bleed.left;
  const bleedMinY = -page.bleed.top;
  const bleedMaxX = page.trim.width + page.bleed.right;
  const bleedMaxY = page.trim.height + page.bleed.bottom;

  for (const [index, item] of doc.panels.entries()) {
    const right = item.bounds.x + item.bounds.width;
    const bottom = item.bounds.y + item.bounds.height;
    if (
      item.bounds.x < bleedMinX ||
      item.bounds.y < bleedMinY ||
      right > bleedMaxX ||
      bottom > bleedMaxY
    ) {
      push(
        "geometry-error",
        "error",
        `panels[${index}].bounds`,
        "Panel extends outside the outer bleed box",
      );
    } else if (
      !item.bleed &&
      (item.bounds.x < 0 || item.bounds.y < 0 || right > page.trim.width || bottom > page.trim.height)
    ) {
      push(
        "geometry-error",
        "error",
        `panels[${index}].bounds`,
        "Non-bleed panel extends outside the trim box",
      );
    }
  }

  const gutterLeft = page.trim.width / 2 - page.gutter / 2;
  const gutterRight = page.trim.width / 2 + page.gutter / 2;

  for (const [index, item] of doc.lettering.entries()) {
    const right = item.bounds.x + item.bounds.width;
    const bottom = item.bounds.y + item.bounds.height;
    if (
      item.bounds.x < page.safeMargin ||
      item.bounds.y < page.safeMargin ||
      right > page.trim.width - page.safeMargin ||
      bottom > page.trim.height - page.safeMargin
    ) {
      push(
        "safe-margin-violation",
        "warning",
        `lettering[${index}].bounds`,
        "Lettering extends outside the print safe margin",
      );
    }
    if (
      page.pages === "double" &&
      page.gutter > 0 &&
      item.bounds.x < gutterRight &&
      right > gutterLeft
    ) {
      push(
        "gutter-overlap",
        "warning",
        `lettering[${index}].bounds`,
        "Lettering crosses the double-spread spine gutter",
      );
    }
  }

  // 3. Image rights clearance
  const requireCommercial = context?.commercialPublication ?? doc.kind !== "reference-sheet";
  for (const [index, asset] of doc.assets.entries()) {
    const rights = asset.rights;
    if (rights === null) {
      push("missing-rights", "error", `assets[${index}].rights`, "Asset is missing rights metadata");
      continue;
    }
    if (rights.status !== "cleared") {
      push(
        "missing-rights",
        "error",
        `assets[${index}].rights.status`,
        `Asset rights status is "${rights.status}" and must be "cleared"`,
      );
      continue;
    }
    if (rights.holder === null && asset.source.origin !== "public-domain") {
      push(
        "missing-rights",
        "error",
        `assets[${index}].rights.holder`,
        "Cleared non-public-domain asset must record a rights holder",
      );
    }
    if (rights.license === null) {
      push(
        "missing-rights",
        "error",
        `assets[${index}].rights.license`,
        "Cleared asset must record its license terms",
      );
    }
    if (rights.territories.length === 0) {
      push(
        "missing-rights",
        "error",
        `assets[${index}].rights.territories`,
        "Cleared asset must list at least one licensed territory",
      );
    }
    if (rights.attributionRequired && rights.attributionText === null) {
      push(
        "missing-rights",
        "error",
        `assets[${index}].rights.attributionText`,
        "Asset requires attribution but has no attribution text",
      );
    }
    if (requireCommercial && !rights.commercialUse) {
      push(
        "missing-rights",
        "error",
        `assets[${index}].rights.commercialUse`,
        "Asset is not cleared for commercial publication",
      );
    }
    if (rights.expiresAt != null && context?.asOf !== undefined && rights.expiresAt <= context.asOf) {
      push(
        "missing-rights",
        "error",
        `assets[${index}].rights.expiresAt`,
        "Asset rights license has expired",
      );
    }
  }

  // 4. Linked scene and canon version checks against project context
  if (context?.scenes) {
    const currentScenes = new Map<string, string>();
    for (const entry of context.scenes) {
      currentScenes.set(entry.sceneId, entry.revisionId);
    }
    for (const [index, link] of doc.links.scenes.entries()) {
      const currentRevision = currentScenes.get(link.sceneId);
      if (currentRevision === undefined) {
        push(
          "invalid-reference",
          "error",
          `links.scenes[${index}].sceneId`,
          `Linked scene "${link.sceneId}" does not exist in project context`,
        );
      } else if (currentRevision !== link.revisionId) {
        push(
          "stale-reference",
          "error",
          `links.scenes[${index}].revisionId`,
          `Linked scene revision "${link.revisionId}" is stale (current is "${currentRevision}")`,
        );
      }
    }
  }

  if (context?.canon) {
    const latestCanon = new Map<string, Pick<Canon, "id" | "version" | "status">>();
    for (const entry of context.canon) {
      const existing = latestCanon.get(entry.id);
      if (!existing || existing.version < entry.version) {
        latestCanon.set(entry.id, entry);
      }
    }
    for (const [index, link] of doc.links.canon.entries()) {
      const latest = latestCanon.get(link.entityId);
      if (!latest) {
        push(
          "invalid-reference",
          "error",
          `links.canon[${index}].entityId`,
          `Linked canon entity "${link.entityId}" does not exist in project context`,
        );
        continue;
      }
      if (link.version < latest.version) {
        push(
          "stale-reference",
          "error",
          `links.canon[${index}].version`,
          `Linked canon version ${link.version} is stale (current is v${latest.version})`,
        );
      } else if (link.version > latest.version) {
        push(
          "invalid-reference",
          "error",
          `links.canon[${index}].version`,
          `Linked canon version ${link.version} exceeds latest canon v${latest.version}`,
        );
      }
      if (latest.status === "deprecated") {
        push(
          "stale-reference",
          "error",
          `links.canon[${index}].entityId`,
          `Linked canon entity "${link.entityId}" is deprecated`,
        );
      } else if (latest.status !== "approved" && latest.status !== "locked") {
        push(
          "unapproved-canon",
          "warning",
          `links.canon[${index}].entityId`,
          `Linked canon entity "${link.entityId}" has status "${latest.status}" (not approved or locked)`,
        );
      }
    }
  }

  // 5. Internal reference integrity across layers, lettering, and character states
  for (const [index, item] of doc.layers.entries()) {
    if (item.panelId !== null && !panelsMap.has(item.panelId)) {
      push(
        "invalid-reference",
        "error",
        `layers[${index}].panelId`,
        `Layer references unknown panel "${item.panelId}"`,
      );
    }
    if (item.assetId !== null && !assetsMap.has(item.assetId)) {
      push(
        "invalid-reference",
        "error",
        `layers[${index}].assetId`,
        `Layer references unknown asset "${item.assetId}"`,
      );
    }
    for (const [canonIndex, entityId] of item.canonEntityIds.entries()) {
      if (!canonMap.has(entityId)) {
        push(
          "invalid-reference",
          "error",
          `layers[${index}].canonEntityIds[${canonIndex}]`,
          `Layer references unlinked canon entity "${entityId}"`,
        );
      }
    }
  }

  for (const [index, item] of doc.lettering.entries()) {
    if (item.panelId !== null && !panelsMap.has(item.panelId)) {
      push(
        "invalid-reference",
        "error",
        `lettering[${index}].panelId`,
        `Lettering references unknown panel "${item.panelId}"`,
      );
    }
    if (item.layerId !== null) {
      const targetLayer = layersMap.get(item.layerId);
      if (!targetLayer) {
        push(
          "invalid-reference",
          "error",
          `lettering[${index}].layerId`,
          `Lettering references unknown layer "${item.layerId}"`,
        );
      } else if (targetLayer.panelId !== null && targetLayer.panelId !== item.panelId) {
        push(
          "invalid-reference",
          "error",
          `lettering[${index}].layerId`,
          "Lettering references a layer owned by a different panel",
        );
      }
    }
    if (!stylesMap.has(item.styleId)) {
      push(
        "invalid-reference",
        "error",
        `lettering[${index}].styleId`,
        `Lettering references unknown typography style "${item.styleId}"`,
      );
    }
    if (item.speakerEntityId !== null) {
      const speaker = canonMap.get(item.speakerEntityId);
      if (!speaker) {
        push(
          "invalid-reference",
          "error",
          `lettering[${index}].speakerEntityId`,
          `Lettering speaker "${item.speakerEntityId}" is not in links.canon`,
        );
      } else if (speaker.kind !== "character") {
        push(
          "invalid-reference",
          "error",
          `lettering[${index}].speakerEntityId`,
          `Lettering speaker must link to a character canon entry, got "${speaker.kind}"`,
        );
      }
    }
  }

  for (const [index, entry] of doc.characterStates.entries()) {
    const linked = canonMap.get(entry.entityId);
    if (!linked) {
      push(
        "invalid-reference",
        "error",
        `characterStates[${index}].entityId`,
        `Character state references unlinked canon entity "${entry.entityId}"`,
      );
    } else if (linked.kind !== "character") {
      push(
        "invalid-reference",
        "error",
        `characterStates[${index}].entityId`,
        `Character state must link to a character canon entry, got "${linked.kind}"`,
      );
    } else if (entry.canonVersion < linked.version) {
      push(
        "stale-reference",
        "error",
        `characterStates[${index}].canonVersion`,
        `Character state pins canon v${entry.canonVersion} behind spread link v${linked.version}`,
      );
    } else if (entry.canonVersion > linked.version) {
      push(
        "invalid-reference",
        "error",
        `characterStates[${index}].canonVersion`,
        `Character state pins canon v${entry.canonVersion} ahead of spread link v${linked.version}`,
      );
    }

    if (entry.panelId !== null && !panelsMap.has(entry.panelId)) {
      push(
        "invalid-reference",
        "error",
        `characterStates[${index}].panelId`,
        `Character state references unknown panel "${entry.panelId}"`,
      );
    }
    if (entry.layerId !== null) {
      const targetLayer = layersMap.get(entry.layerId);
      if (!targetLayer) {
        push(
          "invalid-reference",
          "error",
          `characterStates[${index}].layerId`,
          `Character state references unknown layer "${entry.layerId}"`,
        );
      } else if (targetLayer.panelId !== null && targetLayer.panelId !== entry.panelId) {
        push(
          "invalid-reference",
          "error",
          `characterStates[${index}].layerId`,
          "Character state references a layer owned by a different panel",
        );
      }
    }
    if (entry.referenceAssetId !== null && !assetsMap.has(entry.referenceAssetId)) {
      push(
        "invalid-reference",
        "error",
        `characterStates[${index}].referenceAssetId`,
        `Character state references unknown reference asset "${entry.referenceAssetId}"`,
      );
    }
  }

  // 6. Reading order integrity
  const seenPanels = new Set<string>();
  const seenLettering = new Set<string>();
  const panelOrder = new Map<string, number>();
  let activePanelId: string | null = null;

  for (const [index, entry] of doc.readingOrder.entries()) {
    if (entry.targetType === "panel") {
      if (!panelsMap.has(entry.targetId)) {
        push(
          "invalid-reference",
          "error",
          `readingOrder[${index}].targetId`,
          `Reading order references unknown panel "${entry.targetId}"`,
        );
      } else if (seenPanels.has(entry.targetId)) {
        push(
          "invalid-reading-order",
          "error",
          `readingOrder[${index}]`,
          `Panel "${entry.targetId}" appears more than once in readingOrder`,
        );
      } else {
        seenPanels.add(entry.targetId);
        panelOrder.set(entry.targetId, index);
        activePanelId = entry.targetId;
      }
    } else {
      const target = letteringMap.get(entry.targetId);
      if (!target) {
        push(
          "invalid-reference",
          "error",
          `readingOrder[${index}].targetId`,
          `Reading order references unknown lettering "${entry.targetId}"`,
        );
      } else if (seenLettering.has(entry.targetId)) {
        push(
          "invalid-reading-order",
          "error",
          `readingOrder[${index}]`,
          `Lettering "${entry.targetId}" appears more than once in readingOrder`,
        );
      } else {
        seenLettering.add(entry.targetId);
        if (
          target.panelId !== null &&
          panelsMap.has(target.panelId) &&
          target.panelId !== activePanelId
        ) {
          push(
            "invalid-reading-order",
            "error",
            `readingOrder[${index}]`,
            `Panel-scoped lettering "${entry.targetId}" must follow its owning panel in readingOrder`,
          );
        }
      }
    }
  }

  for (const [index, item] of doc.panels.entries()) {
    if (panelsMap.get(item.id) === item && !seenPanels.has(item.id)) {
      push(
        "invalid-reading-order",
        "error",
        `panels[${index}].id`,
        `Panel "${item.id}" is missing from readingOrder`,
      );
    }
  }
  for (const [index, item] of doc.lettering.entries()) {
    if (letteringMap.get(item.id) === item && !seenLettering.has(item.id)) {
      push(
        "invalid-reading-order",
        "error",
        `lettering[${index}].id`,
        `Lettering "${item.id}" is missing from readingOrder`,
      );
    }
  }

  // 7. Character state continuity across reading order (non-reference spreads)
  if (doc.kind !== "reference-sheet") {
    const orderedStates = doc.characterStates
      .map((entry, index) => ({
        entry,
        index,
        order:
          entry.panelId !== null
            ? (panelOrder.get(entry.panelId) ?? Number.MAX_SAFE_INTEGER)
            : Number.MAX_SAFE_INTEGER,
      }))
      .sort((a, b) => a.order - b.order || a.index - b.index);

    const lastState = new Map<string, { wardrobe: string; condition: string }>();
    for (const prior of context?.priorCharacterStates ?? []) {
      lastState.set(prior.entityId, { wardrobe: prior.wardrobe, condition: prior.condition });
    }

    for (const { entry, index } of orderedStates) {
      const previous = lastState.get(entry.entityId);
      if (previous && entry.state.changeReason === null) {
        if (normalizeTrait(entry.state.wardrobe) !== normalizeTrait(previous.wardrobe)) {
          push(
            "continuity-shift",
            "warning",
            `characterStates[${index}].state.wardrobe`,
            `Wardrobe changed from "${previous.wardrobe}" to "${entry.state.wardrobe}" without a changeReason`,
          );
        }
        if (normalizeTrait(entry.state.condition) !== normalizeTrait(previous.condition)) {
          push(
            "continuity-shift",
            "warning",
            `characterStates[${index}].state.condition`,
            `Condition changed from "${previous.condition}" to "${entry.state.condition}" without a changeReason`,
          );
        }
      }
      lastState.set(entry.entityId, {
        wardrobe: entry.state.wardrobe,
        condition: entry.state.condition,
      });
    }
  }

  return {
    ok: issues.every((issue) => issue.severity !== "error"),
    issues,
  };
}

export function createSyntheticSpread(): Spread {
  const projectId = "10000000-0000-4000-8000-000000000001";
  const spreadId = "10000000-0000-4000-8000-000000000002";
  const sceneId = "10000000-0000-4000-8000-000000000003";
  const revisionId = "10000000-0000-4000-8000-000000000004";
  const heroId = "10000000-0000-4000-8000-000000000005";
  const pierId = "10000000-0000-4000-8000-000000000006";
  const dialogueStyleId = "10000000-0000-4000-8000-000000000007";
  const captionStyleId = "10000000-0000-4000-8000-000000000008";
  const artAssetId = "10000000-0000-4000-8000-000000000009";
  const refAssetId = "10000000-0000-4000-8000-000000000010";
  const panel1Id = "10000000-0000-4000-8000-000000000011";
  const panel2Id = "10000000-0000-4000-8000-000000000012";
  const layer1BgId = "10000000-0000-4000-8000-000000000013";
  const layer1CharId = "10000000-0000-4000-8000-000000000014";
  const layer2CharId = "10000000-0000-4000-8000-000000000015";
  const dialogueId = "10000000-0000-4000-8000-000000000016";
  const captionId = "10000000-0000-4000-8000-000000000017";
  const state1Id = "10000000-0000-4000-8000-000000000018";
  const state2Id = "10000000-0000-4000-8000-000000000019";

  return spread.parse({
    schema: spreadSchemaVersion,
    id: spreadId,
    projectId,
    kind: "comic",
    title: "Spread 1 — Lantern Pier",
    spreadNumber: 1,
    direction: "ltr",
    page: {
      pages: "double",
      unit: "mm",
      trim: { width: 340, height: 260 },
      bleed: { top: 3, right: 3, bottom: 3, left: 3 },
      gutter: 14,
      safeMargin: 10,
    },
    links: {
      scenes: [{ sceneId, revisionId, role: "primary" }],
      canon: [
        { entityId: heroId, kind: "character", version: 2 },
        { entityId: pierId, kind: "location", version: 1 },
      ],
    },
    typography: {
      styles: [
        {
          id: dialogueStyleId,
          name: "Speech Balloon",
          family: "CC Wild Words",
          sizePt: 9.5,
          lineHeight: 1.2,
          tracking: 0.01,
          weight: "regular",
          italic: false,
          align: "center",
          uppercase: true,
        },
        {
          id: captionStyleId,
          name: "Narration Caption",
          family: "Literata",
          sizePt: 10,
          lineHeight: 1.35,
          tracking: 0,
          weight: "medium",
          italic: true,
          align: "left",
          uppercase: false,
        },
      ],
    },
    assets: [
      {
        id: artAssetId,
        kind: "artwork",
        label: "Spread 1 Ink and Wash",
        mediaType: "image/png",
        dimensions: { widthPx: 4087, heightPx: 3142 },
        source: {
          origin: "author-original",
          contentHash: `sha256:${"1".repeat(64)}`,
          creator: "Bookbind Synthetic Studio",
          note: "Synthetic comic ink and watercolor test fixture",
        },
        rights: {
          status: "cleared",
          holder: "Bookbind Synthetic Studio",
          license: "All rights reserved (synthetic fixture)",
          commercialUse: true,
          territories: ["worldwide"],
          attributionRequired: false,
          attributionText: null,
          expiresAt: null,
        },
      },
      {
        id: refAssetId,
        kind: "reference",
        label: "Mara Turnaround Reference",
        mediaType: "image/webp",
        dimensions: { widthPx: 2400, heightPx: 1600 },
        source: {
          origin: "commissioned",
          contentHash: `sha256:${"2".repeat(64)}`,
          creator: "Bookbind Synthetic Studio",
        },
        rights: {
          status: "cleared",
          holder: "Bookbind Synthetic Studio",
          license: "Work-for-hire assignment",
          commercialUse: true,
          territories: ["worldwide"],
          attributionRequired: true,
          attributionText: "Character sheet by Bookbind Synthetic Studio",
          expiresAt: null,
        },
      },
    ],
    panels: [
      {
        id: panel1Id,
        name: "Panel 1 — Arrival on the Pier",
        role: "scene",
        bounds: { x: 10, y: 12, width: 146, height: 236 },
        bleed: false,
      },
      {
        id: panel2Id,
        name: "Panel 2 — Raising the Lantern",
        role: "scene",
        bounds: { x: 184, y: 12, width: 146, height: 236 },
        bleed: false,
      },
    ],
    layers: [
      {
        id: layer1BgId,
        name: "Pier Background",
        kind: "background",
        panelId: panel1Id,
        zIndex: 0,
        visible: true,
        opacity: 1,
        assetId: artAssetId,
        canonEntityIds: [pierId],
      },
      {
        id: layer1CharId,
        name: "Mara Panel 1",
        kind: "character",
        panelId: panel1Id,
        zIndex: 1,
        visible: true,
        opacity: 1,
        assetId: artAssetId,
        canonEntityIds: [heroId],
      },
      {
        id: layer2CharId,
        name: "Mara Panel 2",
        kind: "character",
        panelId: panel2Id,
        zIndex: 1,
        visible: true,
        opacity: 1,
        assetId: artAssetId,
        canonEntityIds: [heroId, pierId],
      },
    ],
    lettering: [
      {
        id: dialogueId,
        kind: "dialogue",
        panelId: panel1Id,
        layerId: layer1CharId,
        styleId: dialogueStyleId,
        speakerEntityId: heroId,
        text: "Hold the mooring rope—the tide is turning.",
        bounds: { x: 20, y: 22, width: 95, height: 28 },
      },
      {
        id: captionId,
        kind: "caption",
        panelId: panel2Id,
        layerId: null,
        styleId: captionStyleId,
        speakerEntityId: null,
        text: "Above the pilings, the brass lamp caught the first gust from the strait.",
        bounds: { x: 194, y: 208, width: 120, height: 30 },
      },
    ],
    characterStates: [
      {
        id: state1Id,
        entityId: heroId,
        canonVersion: 2,
        panelId: panel1Id,
        layerId: layer1CharId,
        referenceAssetId: refAssetId,
        pose: {
          description: "Stepping onto wet timber planks, weight forward",
          expression: "alert",
          facing: "three-quarter-right",
        },
        state: {
          wardrobe: "navy wool coat, brass compass",
          props: ["brass lantern", "coil of rope"],
          condition: "dry and unharmed",
          changeReason: null,
        },
      },
      {
        id: state2Id,
        entityId: heroId,
        canonVersion: 2,
        panelId: panel2Id,
        layerId: layer2CharId,
        referenceAssetId: refAssetId,
        pose: {
          description: "Lifting brass lantern shoulder-high toward the fog",
          expression: "determined",
          facing: "right",
        },
        state: {
          wardrobe: "navy wool coat, brass compass",
          props: ["brass lantern"],
          condition: "dry and unharmed",
          changeReason: null,
        },
      },
    ],
    readingOrder: [
      { targetType: "panel", targetId: panel1Id },
      { targetType: "lettering", targetId: dialogueId },
      { targetType: "panel", targetId: panel2Id },
      { targetType: "lettering", targetId: captionId },
    ],
  });
}
