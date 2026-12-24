import { z } from "zod";
import {
  MAX_ARTWORK_BASE64_CHARS,
  MAX_ARTWORK_BYTES,
  MAX_ARTWORK_DIMENSION,
  MAX_ARTWORK_PIXELS,
  MAX_PROJECT_ASSETS,
  rasterMediaTypes,
} from "./artwork";
import { canon, concept, diagnostic, formats, id, manuscript, title } from "./index";
import {
  assetKinds,
  assetOrigins,
  assetRights,
  assetSource,
  readingDirections,
  spread,
  spreadKinds,
} from "./layout";
import {
  allSkills,
  creativeSkills,
  delegatableRoles,
  draftProposal,
  draftProposalMode,
  orchestrationBatch,
  orchestrationDepth,
  revisionProvenance,
  writingMode,
  writingSkills,
} from "./orchestration";
import { seriesReport } from "./series";

const timestamp = z.int().min(0).max(8.64e15);
const shortText = z.string().max(4000);
export const provider = z.enum(["antigravity", "codex", "opencode", "gemini", "acp", "local"]);
export type ProviderKind = z.infer<typeof provider>;
const modelId = z
  .string()
  .min(1)
  .max(180)
  .regex(/^[a-z0-9._:/-]+$/i);
export const acpAgentId = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9][a-z0-9._-]*$/);
export const model = z.strictObject({
  id: modelId,
  provider,
  name: title,
  agentId: acpAgentId.optional(),
  agentName: title.optional(),
});
export const providerState = z.enum(["ready", "needs-auth", "not-installed", "error"]);
export const providerInfo = z.strictObject({
  provider,
  detail: z.string().max(300),
  status: providerState.optional(),
  version: z.string().max(80).nullable().optional(),
  binaryPath: z.string().max(512).nullable().optional(),
  agentId: acpAgentId.optional(),
  agentName: title.optional(),
});
export const catalog = z.strictObject({
  models: z.array(model).max(500),
  providers: z.array(providerInfo).max(32),
});
export const acpAgentConfig = z.strictObject({
  id: acpAgentId,
  name: title,
  command: z.string().trim().min(1).max(512),
  args: z.array(z.string().max(256)).max(32),
  enabled: z.boolean(),
  registryId: z.string().max(128).optional(),
  description: z.string().max(400).optional(),
});
export type AcpAgentConfig = z.infer<typeof acpAgentConfig>;
export const providerConfig = z.strictObject({
  antigravityBinary: z.string().max(512).optional(),
  codexBinary: z.string().max(512).optional(),
  opencodeBinary: z.string().max(512).optional(),
  acpAgents: z.array(acpAgentConfig).max(20),
});
export type ProviderConfig = z.infer<typeof providerConfig>;
export const acpRegistryEntry = z.strictObject({
  id: z.string().min(1).max(128),
  name: z.string().min(1).max(160),
  version: z.string().max(80),
  description: z.string().max(500),
  repository: z.string().max(512).optional(),
  distributions: z.array(z.string().max(32)).max(8),
  command: z.string().max(256).optional(),
  args: z.array(z.string().max(256)).max(16).optional(),
});
export type AcpRegistryEntry = z.infer<typeof acpRegistryEntry>;
export const antigravityAuthState = z.strictObject({
  phase: z.enum(["idle", "starting", "waiting", "verifying", "authenticated", "error"]),
  authorizationUrl: z.string().max(4096).nullable(),
  message: z.string().max(500).nullable(),
});
export type AntigravityAuthState = z.infer<typeof antigravityAuthState>;
export const project = z.strictObject({
  id,
  title,
  format: z.enum(formats),
  series: title.nullable().optional(),
  volume: z.int().positive().max(999).nullable().optional(),
  seriesPaused: z.boolean().optional(),
  createdAt: timestamp,
  updatedAt: timestamp,
});
export type {
  CoordinatorSkill,
  CreativeSkill,
  DelegatableRole,
  DraftProposal,
  DraftProposalMode,
  EditorialSkill,
  OrchestrationBatch,
  OrchestrationConflict,
  OrchestrationCritique,
  OrchestrationDepth,
  OrchestrationSynthesis,
  RevisionProvenance,
  SkillId,
  TaskBrief,
  WritingMode,
  WritingSkill,
} from "./orchestration";
export {
  allSkills,
  creativeSkills,
  delegatableRoles,
  draftProposal,
  draftProposalMode,
  orchestrationBatch,
  orchestrationDepth,
  revisionProvenance,
  writingMode,
  writingSkills,
};
export const threadDelegation = z.strictObject({
  batchId: id,
  role: z.enum(delegatableRoles),
});
export const thread = z.strictObject({
  id,
  title,
  createdAt: timestamp,
  modelId: modelId.nullable(),
  forkAt: z.int().nonnegative().optional(),
  note: z.strictObject({ id, text: z.string().max(32000) }).optional(),
  parentId: id.nullable(),
  delegated: threadDelegation.optional(),
});
export const message = z.strictObject({
  id,
  threadId: id,
  role: z.enum(["author", "agent"]),
  text: z.string().min(1).max(32000),
  createdAt: timestamp,
  runId: id,
});
export const run = z.strictObject({
  id,
  threadId: id,
  modelId,
  skill: z.enum(allSkills),
  createdAt: timestamp,
  status: z.enum(["queued", "running", "cancelled", "failed", "interrupted", "completed"]),
  error: z.string().max(500).nullable(),
  finishedAt: timestamp.nullable(),
  inputId: id,
  batchId: id.optional(),
  taskId: id.optional(),
});
export const revision = z.strictObject({
  id,
  sceneId: id,
  parentId: id.nullable(),
  sourceId: id.nullable(),
  createdAt: timestamp,
  title,
  reason: z.enum([
    "created",
    "edited",
    "correction",
    "restored",
    "forked",
    "snapshot",
    "agent-draft",
    "agent-revision",
    "agent-expansion",
  ]),
  changeId: id.nullable(),
  words: z.int().nonnegative(),
  provenance: revisionProvenance.optional(),
});
export const scene = revision.extend({ doc: manuscript });
export const change = z.strictObject({
  id,
  sceneId: id,
  baseId: id,
  runId: id,
  createdAt: timestamp,
  diagnostic,
  replacement: z.string().min(1).max(200),
  rationale: z.string().min(1).max(1200),
  status: z.enum(["pending", "accepted", "rejected", "outdated"]),
  decidedAt: timestamp.nullable(),
});
export const exception = z.strictObject({
  id,
  sceneId: id,
  baseId: id,
  from: z.int().nonnegative(),
  entityId: id,
  version: z.int().positive(),
  reason: z.string().trim().min(1).max(400),
  origin: z.strictObject({ baseId: id, from: z.int().nonnegative() }).optional(),
  createdAt: timestamp,
});
export const contentHash = z.string().regex(/^sha256:[0-9a-f]{64}$/);
export const storedAssetMeta = z
  .strictObject({
    contentHash,
    mediaType: z.enum(rasterMediaTypes),
    widthPx: z.int().positive().max(MAX_ARTWORK_DIMENSION),
    heightPx: z.int().positive().max(MAX_ARTWORK_DIMENSION),
    byteLength: z.int().positive().max(MAX_ARTWORK_BYTES),
  })
  .refine((item) => item.widthPx * item.heightPx <= MAX_ARTWORK_PIXELS, {
    message: "Artwork pixel count exceeds the safety limit",
  });
export const archivedAsset = z
  .strictObject({
    contentHash,
    mediaType: z.enum(rasterMediaTypes),
    widthPx: z.int().positive().max(MAX_ARTWORK_DIMENSION),
    heightPx: z.int().positive().max(MAX_ARTWORK_DIMENSION),
    dataBase64: z.string().min(1).max(MAX_ARTWORK_BASE64_CHARS),
  })
  .refine((item) => item.widthPx * item.heightPx <= MAX_ARTWORK_PIXELS, {
    message: "Artwork pixel count exceeds the safety limit",
  });
export const voice = z.strictObject({ preferences: shortText, sample: shortText });
export const book = z.strictObject({
  project,
  threads: z.array(thread),
  messages: z.array(message),
  runs: z.array(run),
  canon: z.array(canon),
  changes: z.array(change),
  exceptions: z.array(exception),
  voice,
  spreads: z.array(spread).max(200).optional(),
  batches: z.array(orchestrationBatch).max(200).optional(),
  draftProposals: z.array(draftProposal).max(400).optional(),
});
export const snapshot = book.extend({
  scenes: z.array(scene),
  revisions: z.array(revision),
  assets: z.array(storedAssetMeta).max(MAX_PROJECT_ASSETS).optional(),
  sequence: z.int().nonnegative(),
});
export const archive = z.strictObject({
  schema: z.literal("bookbind/1"),
  book,
  revisions: z.array(scene),
  assets: z.array(archivedAsset).max(MAX_PROJECT_ASSETS).optional(),
});
const scope = { projectId: id };
const entity = { ...scope, entityId: id, version: z.int().positive() };
const current = { ...scope, sceneId: id, baseId: id };
const finding = { ...current, entityId: id, version: z.int().positive(), from: z.int().nonnegative() };
const settings = z.strictObject({
  title,
  format: z.enum(formats),
  series: title.nullable().optional(),
  volume: z.int().positive().max(999).nullable().optional(),
  seriesPaused: z.boolean().optional(),
  voice,
});
export const command = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("project.create"),
    title,
    format: z.enum(formats),
    series: title.nullable().optional(),
    volume: z.int().positive().max(999).nullable().optional(),
  }),
  z.strictObject({ type: z.literal("project.import"), archive }),
  z.strictObject({ type: z.literal("project.settings"), ...scope, ...settings.shape, base: settings }),
  z.strictObject({
    type: z.literal("thread.create"),
    ...scope,
    title,
    parentId: id.optional(),
    draft: z.string().max(32000).optional(),
  }),
  z.strictObject({
    type: z.literal("thread.note"),
    ...scope,
    threadId: id,
    baseId: id.nullable(),
    text: z.string().max(32000),
  }),
  z.strictObject({ type: z.literal("thread.model"), ...scope, threadId: id, modelId }),
  z.strictObject({
    type: z.literal("idea.submit"),
    ...scope,
    threadId: id,
    modelId,
    skill: z.enum(creativeSkills).optional(),
    text: z
      .string()
      .min(1)
      .max(32000)
      .refine((text) => text.trim().length > 0),
  }),
  z.strictObject({
    type: z.literal("thread.delegate"),
    ...scope,
    parentThreadId: id,
    modelId,
    roles: z
      .array(z.enum(creativeSkills))
      .min(2)
      .max(4)
      .refine((items) => new Set(items).size === items.length, {
        message: "Choose distinct creative partners for parallel delegation.",
      }),
    text: z
      .string()
      .min(1)
      .max(32000)
      .refine((text) => text.trim().length > 0),
  }),
  z.strictObject({
    type: z.literal("orchestration.start"),
    ...scope,
    parentThreadId: id,
    coordinatorModelId: modelId,
    roles: z
      .array(z.enum(delegatableRoles))
      .min(1)
      .max(6)
      .refine((items) => new Set(items).size === items.length, {
        message: "Choose distinct partners for orchestration.",
      }),
    depth: orchestrationDepth.optional(),
    writingMode: writingMode.optional(),
    roleModels: z.partialRecord(z.enum(delegatableRoles), modelId).optional(),
    fallbackModelId: modelId.optional(),
    requirePlanApproval: z.boolean().optional(),
    targetSceneIds: z.array(id).max(8).optional(),
    goal: z
      .string()
      .min(1)
      .max(32000)
      .refine((text) => text.trim().length > 0),
  }),
  z.strictObject({
    type: z.literal("orchestration.approvePlan"),
    ...scope,
    batchId: id,
    edits: z
      .array(
        z.strictObject({
          taskId: id,
          focus: z.string().trim().min(1).max(600),
        }),
      )
      .max(8)
      .optional(),
  }),
  z.strictObject({
    type: z.literal("orchestration.cancel"),
    ...scope,
    batchId: id,
    taskId: id.optional(),
  }),
  z.strictObject({
    type: z.literal("orchestration.retryTask"),
    ...scope,
    batchId: id,
    taskId: id,
    modelId: modelId.optional(),
  }),
  z.strictObject({
    type: z.literal("orchestration.retrySynthesis"),
    ...scope,
    batchId: id,
  }),
  z.strictObject({
    type: z.literal("orchestration.resolveConflict"),
    ...scope,
    batchId: id,
    conflictId: id,
    option: z.string().trim().min(1).max(300).nullable(),
  }),
  z.strictObject({
    type: z.literal("orchestration.redraft"),
    ...scope,
    batchId: id,
    modelId: modelId.optional(),
    writingMode: writingMode.optional(),
  }),
  z.strictObject({
    type: z.literal("draft.request"),
    ...scope,
    threadId: id,
    modelId,
    skill: z.enum(writingSkills),
    mode: draftProposalMode,
    sceneId: id.optional(),
    baseId: id.optional(),
    writingMode: writingMode.optional(),
    selectedText: z
      .string()
      .min(1)
      .max(8000)
      .refine((text) => text.trim().length > 0 && !text.includes("\r") && !text.includes("\0"))
      .optional(),
    instruction: z
      .string()
      .min(1)
      .max(32000)
      .refine((text) => text.trim().length > 0),
  }),
  z.strictObject({
    type: z.literal("draft.decide"),
    ...scope,
    proposalId: id,
    decision: z.enum(["accept", "fork", "reject"]),
    title: title.optional(),
  }),
  z.strictObject({
    type: z.literal("draft.decideBatch"),
    ...scope,
    batchId: id,
    decision: z.enum(["accept", "reject"]),
  }),
  z.strictObject({ type: z.literal("run.cancel"), ...scope, runId: id }),
  z.strictObject({ type: z.literal("canon.create"), ...scope, concept }),
  z.strictObject({ type: z.literal("canon.edit"), ...entity, concept }),
  z.strictObject({
    type: z.literal("canon.decide"),
    ...entity,
    status: z.enum(["approved", "locked", "disputed", "deprecated"]),
  }),
  z.strictObject({
    type: z.literal("canon.inherit"),
    ...scope,
    sourceProjectId: id,
    sourceEntityId: id,
    sourceVersion: z.int().positive(),
  }),
  z.strictObject({ type: z.literal("scene.create"), ...scope, title, doc: manuscript.optional() }),
  z.strictObject({ type: z.literal("scene.save"), ...current, title, doc: manuscript }),
  z.strictObject({ type: z.literal("scene.snapshot"), ...current }),
  z.strictObject({ type: z.literal("scene.restore"), ...current, sourceId: id }),
  z.strictObject({ type: z.literal("scene.fork"), ...scope, sourceId: id, title }),
  z.strictObject({
    type: z.literal("spread.create"),
    ...scope,
    title,
    kind: z.enum(spreadKinds),
    pages: z.enum(["single", "double"]).optional(),
    direction: z.enum(readingDirections).optional(),
    sceneId: id.optional(),
  }),
  z.strictObject({ type: z.literal("spread.save"), ...scope, spread, base: spread }),
  z.strictObject({
    type: z.literal("spread.attachAsset"),
    ...scope,
    spreadId: id,
    base: spread,
    panelId: id.nullable(),
    label: title,
    kind: z.enum(assetKinds),
    origin: z.enum(assetOrigins),
    creator: assetSource.shape.creator,
    rights: assetRights.nullable(),
    dataBase64: z.string().min(1).max(MAX_ARTWORK_BASE64_CHARS),
  }),
  z.strictObject({ type: z.literal("spread.delete"), ...scope, spreadId: id }),
  z.strictObject({ type: z.literal("correction.request"), ...finding, threadId: id, modelId }),
  z.strictObject({
    type: z.literal("editorial.review"),
    ...current,
    threadId: id,
    modelId,
    skill: z.enum(["prose-refine", "dialogue-review"]),
  }),
  z.strictObject({ type: z.literal("exception.add"), ...finding, reason: exception.shape.reason }),
  z.strictObject({ type: z.literal("exception.remove"), ...scope, exceptionId: id }),
  z.strictObject({
    type: z.literal("change.decide"),
    ...scope,
    changeId: id,
    decision: z.enum(["accept", "reject"]),
  }),
]);
export type Command = z.infer<typeof command>;
export type Model = z.infer<typeof model>;
export type Catalog = z.infer<typeof catalog>;
export type Book = z.infer<typeof book>;
export type Snapshot = z.infer<typeof snapshot>;
export type Archive = z.infer<typeof archive>;
export type Scene = z.infer<typeof scene>;
export type Revision = z.infer<typeof revision>;
export type Run = z.infer<typeof run>;
export type Thread = z.infer<typeof thread>;
export type Message = z.infer<typeof message>;
export type Project = z.infer<typeof project>;
export type Change = z.infer<typeof change>;
export type Voice = z.infer<typeof voice>;
export type StoredAssetMeta = z.infer<typeof storedAssetMeta>;
export type ArchivedAsset = z.infer<typeof archivedAsset>;

export const event = z.strictObject({
  sequence: z.int().positive(),
  projectId: id,
  kind: z.string().max(48),
  at: timestamp,
});
export const notice = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("committed"), event }),
  z.strictObject({
    type: z.literal("progress"),
    projectId: id,
    runId: id,
    stage: z.string().max(180),
    preview: z.string().max(1200).optional(),
  }),
  z.strictObject({ type: z.literal("connection"), online: z.boolean() }),
]);
export type Notice = z.infer<typeof notice>;
export type AppEvent = z.infer<typeof event>;
export const receipt = z.strictObject({ id, sequence: z.int().positive() });
export type Receipt = z.infer<typeof receipt>;
export const query = z.discriminatedUnion("method", [
  z.strictObject({ method: z.literal("library") }),
  z.strictObject({ method: z.literal("catalog"), refresh: z.boolean().optional() }),
  z.strictObject({ method: z.literal("providers.config.get") }),
  z.strictObject({ method: z.literal("providers.config.set"), config: providerConfig }),
  z.strictObject({ method: z.literal("acp.registry.search"), search: z.string().max(120).optional() }),
  z.strictObject({ method: z.literal("antigravity.auth.status") }),
  z.strictObject({ method: z.literal("antigravity.auth.start") }),
  z.strictObject({
    method: z.literal("antigravity.auth.submit"),
    code: z.string().trim().min(1).max(4096),
  }),
  z.strictObject({ method: z.literal("antigravity.auth.cancel") }),
  z.strictObject({ method: z.literal("antigravity.auth.logout") }),
  z.strictObject({ method: z.literal("snapshot"), ...scope }),
  z.strictObject({ method: z.literal("series"), ...scope }),
  z.strictObject({ method: z.literal("asset"), ...scope, contentHash }),
  z.strictObject({ method: z.literal("revision"), ...scope, revisionId: id }),
  z.strictObject({ method: z.literal("export"), ...scope }),
  z.strictObject({ method: z.literal("events"), after: z.int().nonnegative() }),
  z.strictObject({ method: z.literal("dispatch"), command }),
]);
export const results = {
  library: z.array(project),
  catalog,
  "providers.config.get": providerConfig,
  "providers.config.set": providerConfig,
  "acp.registry.search": z.array(acpRegistryEntry),
  "antigravity.auth.status": antigravityAuthState,
  "antigravity.auth.start": antigravityAuthState,
  "antigravity.auth.submit": antigravityAuthState,
  "antigravity.auth.cancel": antigravityAuthState,
  "antigravity.auth.logout": antigravityAuthState,
  snapshot,
  series: seriesReport.nullable(),
  asset: archivedAsset,
  revision: scene,
  export: archive,
  events: z.array(event),
  dispatch: receipt,
};
export const request = z.strictObject({ requestId: id, query });
export const response = z.discriminatedUnion("ok", [
  z.strictObject({ requestId: id, ok: z.literal(true), result: z.unknown() }),
  z.strictObject({ requestId: id, ok: z.literal(false), error: z.string().max(500) }),
]);
export type Request = z.infer<typeof request>;
export type Response = z.infer<typeof response>;
export type Query = z.infer<typeof query>;
export type Result<Q extends Query> = z.infer<(typeof results)[Q["method"]]>;
export interface Bridge {
  request: (input: Request) => Promise<Response>;
  listen: (handler: (event: Notice) => void) => () => void;
}
export const MAX_FRAME = 16 * 1024 * 1024;

// Every UI export must also fit the import command. Larger projects can use
// the standalone library command with the server stopped.
export function portableJSON(value: Archive, maxBytes = MAX_FRAME) {
  const compact = JSON.stringify(value);
  const frame: Request = {
    requestId: "0".repeat(36),
    query: { method: "dispatch", command: { type: "project.import", archive: value } },
  };
  if (new TextEncoder().encode(JSON.stringify(frame)).length > maxBytes)
    throw new Error(
      "This backup exceeds the desktop transfer limit. Use the standalone library command.",
    );
  return compact;
}
