import { describe, expect, test } from "bun:test";
import { type Canon, statuses } from "@bookbind/core";
import { type Book, command, type Snapshot } from "@bookbind/core/protocol";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { editCanon } from "../../../server/src/editing.ts";
import * as m from "./model.ts";
import { StoryBible } from "./StoryBible.tsx";

const PROJECT_ID = "00000000-0000-4000-8000-000000000001";
const THREAD_MAIN = "00000000-0000-4000-8000-000000000010";
const RUN_DISCOVER = "00000000-0000-4000-8000-000000000100";
const MSG_AUTHOR = "00000000-0000-4000-8000-000000000101";
const MSG_AGENT = "00000000-0000-4000-8000-000000000102";
const ENTITY_MARA = "00000000-0000-4000-8000-000000000201";
const ENTITY_HARBOR = "00000000-0000-4000-8000-000000000202";
const ENTITY_DUP = "00000000-0000-4000-8000-000000000203";
const ENTITY_IDEA = "00000000-0000-4000-8000-000000000204";
const ENTITY_DISMISSED = "00000000-0000-4000-8000-000000000205";

function makeCanon(overrides: Partial<Canon> = {}): Canon {
  return {
    id: ENTITY_MARA,
    version: 1,
    kind: "character",
    name: "Mara Vance",
    description: "Harbor pilot with a scarred left thumb.",
    facts: [
      { key: "eyes", value: "gray" },
      { key: "detail", value: "Carries a brass compass" },
    ],
    quote: "Mara Vance has gray eyes and a scarred left thumb.",
    status: "proposed",
    sourceId: MSG_AUTHOR,
    createdAt: 2000,
    origin: "agent",
    ...overrides,
  };
}

function makeSnapshot(partial: Partial<Snapshot> = {}): Snapshot {
  return {
    project: {
      id: PROJECT_ID,
      title: "Glass Harbor",
      format: "Novel",
      createdAt: 1000,
      updatedAt: 2000,
    },
    threads: [
      {
        id: THREAD_MAIN,
        title: "Main plot",
        createdAt: 1000,
        modelId: "codex:gpt-5.4",
        parentId: null,
      },
    ],
    messages: [
      {
        id: MSG_AUTHOR,
        threadId: THREAD_MAIN,
        role: "author",
        text: "Opening notes: Mara Vance has gray eyes and a scarred left thumb. She knows every shoal.",
        createdAt: 1990,
        runId: RUN_DISCOVER,
      },
      {
        id: MSG_AGENT,
        threadId: THREAD_MAIN,
        role: "agent",
        text: "Captured Mara Vance as a character proposal.",
        createdAt: 2000,
        runId: RUN_DISCOVER,
      },
    ],
    runs: [
      {
        id: RUN_DISCOVER,
        threadId: THREAD_MAIN,
        modelId: "codex:gpt-5.4",
        skill: "discover",
        createdAt: 1990,
        status: "completed",
        error: null,
        finishedAt: 2000,
        inputId: MSG_AUTHOR,
      },
    ],
    canon: [],
    changes: [],
    exceptions: [],
    voice: { preferences: "", sample: "" },
    scenes: [],
    revisions: [],
    sequence: 1,
    ...partial,
  };
}

function toBook(snap: Snapshot): Book {
  return {
    project: snap.project,
    threads: snap.threads,
    messages: snap.messages,
    runs: snap.runs,
    canon: [...snap.canon],
    changes: [...snap.changes],
    exceptions: [...snap.exceptions],
    voice: snap.voice,
  };
}

describe("status transitions & server parity with apps/server/src/editing.ts", () => {
  const decisionTargets: readonly m.CanonDecisionStatus[] = [
    "approved",
    "locked",
    "disputed",
    "deprecated",
  ];

  test("ALLOWED_TRANSITIONS matches editCanon exactly for every (from, to) status pair", () => {
    for (const fromStatus of statuses) {
      for (const toStatus of decisionTargets) {
        const entry = makeCanon({ status: fromStatus, version: 1 });
        const book = toBook(makeSnapshot({ canon: [entry] }));
        const cmd = m.toDecideCommand(PROJECT_ID, entry, toStatus);
        expect(() => command.parse(cmd)).not.toThrow();

        const allowedByClient = m.canTransition(fromStatus, toStatus);
        if (allowedByClient) {
          expect(() => editCanon(book, cmd)).not.toThrow();
          expect(book.canon.at(-1)?.status).toBe(toStatus);
          expect(book.canon.at(-1)?.version).toBe(2);
        } else {
          expect(() => editCanon(book, cmd)).toThrow("This status change is not allowed.");
        }
      }
    }
  });

  test("locked entries expose only Unlock and reject editing on both client and server", () => {
    const locked = makeCanon({ status: "locked", version: 3 });
    expect(m.canEditCanon(locked)).toBe(false);
    expect(m.getAllowedDecisions("locked")).toEqual([
      { status: "approved", label: "Unlock", emphasis: "secondary" },
    ]);

    const draft = m.createEditDraft(locked);
    const valid = m.validateConceptDraft({ ...draft, description: "Changed description." });
    expect(valid.ok).toBe(true);
    if (!valid.ok) return;

    const book = toBook(makeSnapshot({ canon: [locked] }));
    const editCmd = m.toEditCommand(PROJECT_ID, draft, valid.concept);
    expect(() => editCanon(book, editCmd)).toThrow("Unlock this entry before editing it.");
  });

  test("detects NFC case-insensitive established name conflicts and duplicate tracked traits", () => {
    const approvedCafe = makeCanon({
      id: ENTITY_HARBOR,
      kind: "location",
      name: "Caf\u00e9 Pier",
      status: "approved",
      facts: [],
    });
    const proposedSameKind = makeCanon({
      id: ENTITY_DUP,
      kind: "location",
      name: "cafe\u0301 pier",
      status: "proposed",
      facts: [],
    });
    const proposedDifferentKind = makeCanon({
      id: ENTITY_IDEA,
      kind: "organization",
      name: "cafe\u0301 pier",
      status: "proposed",
      facts: [],
    });

    const latest = [approvedCafe, proposedSameKind, proposedDifferentKind];
    const blockers = m.getApprovalBlockers(proposedSameKind, latest);
    expect(blockers).toHaveLength(1);
    expect(blockers[0]?.code).toBe("duplicate-name");
    if (blockers[0]?.code === "duplicate-name") {
      expect(blockers[0].conflict.id).toBe(ENTITY_HARBOR);
    }

    // Different kind with same name is allowed by editing.ts
    expect(m.getApprovalBlockers(proposedDifferentKind, latest)).toHaveLength(0);

    // Duplicate tracked traits block approval, while multiple details are allowed
    const dupTraits = makeCanon({
      id: ENTITY_MARA,
      status: "proposed",
      facts: [
        { key: "eyes", value: "gray" },
        { key: "eyes", value: "blue" },
        { key: "detail", value: "Tall" },
        { key: "detail", value: "Left-handed" },
      ],
    });
    const traitBlockers = m.getApprovalBlockers(dupTraits, [dupTraits]);
    expect(traitBlockers).toHaveLength(1);
    expect(traitBlockers[0]?.code).toBe("duplicate-traits");
    if (traitBlockers[0]?.code === "duplicate-traits") {
      expect(traitBlockers[0].keys).toEqual(["eyes"]);
    }

    // Confirm server rejects the exact same approval
    const book = toBook(makeSnapshot({ canon: [dupTraits] }));
    expect(() => editCanon(book, m.toDecideCommand(PROJECT_ID, dupTraits, "approved"))).toThrow(
      "Choose one value for each character trait before approving.",
    );
  });
});

describe("edit draft preservation and version pinning through remote changes", () => {
  test("pins version at edit start, preserves local edits across remote updates, and rejects stale writes", () => {
    const v1 = makeCanon({ id: ENTITY_MARA, version: 1, status: "proposed" });
    const v2 = makeCanon({
      id: ENTITY_MARA,
      version: 2,
      status: "approved",
      description: "Harbor pilot on Pier Four.",
      createdAt: 2100,
    });
    const v3Remote = makeCanon({
      id: ENTITY_MARA,
      version: 3,
      status: "approved",
      description: "Senior harbor pilot on Pier Four.",
      facts: [
        { key: "eyes", value: "gray" },
        { key: "hair", value: "black" },
      ],
      createdAt: 2200,
    });

    // Author starts editing at v2
    const started = m.createEditDraft(v2);
    expect(started.pinnedVersion).toBe(2);
    expect(m.isEditDraftDirty(started)).toBe(false);

    // Author makes local edits
    const edited: m.CanonEditDraft = {
      ...started,
      description: "Harbor pilot who knows the fog bell schedule.",
      facts: [...started.facts, { id: "f-age", key: "age", value: "38" }],
    };
    expect(m.isEditDraftDirty(edited)).toBe(true);
    expect(m.hasRemoteVersionConflict(edited, v2)).toBe(false);

    // Remote v3 arrives — draft is NOT overwritten and pinnedVersion stays 2
    expect(m.hasRemoteVersionConflict(edited, v3Remote)).toBe(true);
    expect(edited.pinnedVersion).toBe(2);
    expect(edited.description).toBe("Harbor pilot who knows the fog bell schedule.");

    // Compare local draft against remote v3
    const draftVsRemote = m.compareDraftToCanon(edited, v3Remote);
    expect(draftVsRemote.changedFields).toContain("description");
    expect(draftVsRemote.changedFields).toContain("facts");

    // Attempting to save with pinned version 2 fails closed against server v3 (no silent overwrite)
    const validated = m.validateConceptDraft(edited, {
      quote: edited.quote,
      isEstablished: true,
      latest: [v3Remote],
      entityId: ENTITY_MARA,
    });
    expect(validated.ok).toBe(true);
    if (!validated.ok) return;

    const staleCmd = m.toEditCommand(PROJECT_ID, edited, validated.concept);
    expect(staleCmd.version).toBe(2);
    expect(() => command.parse(staleCmd)).not.toThrow();

    const book = toBook(makeSnapshot({ canon: [v1, v2, v3Remote] }));
    expect(() => editCanon(book, staleCmd)).toThrow("Canon changed. Review the current version.");

    // Author explicitly rebases local edits onto v3
    const rebased = m.rebaseEditDraft(edited, v3Remote);
    expect(rebased.pinnedVersion).toBe(3);
    expect(rebased.description).toBe("Harbor pilot who knows the fog bell schedule.");
    expect(rebased.facts.some((f) => f.key === "age" && f.value === "38")).toBe(true);
    expect(m.hasRemoteVersionConflict(rebased, v3Remote)).toBe(false);

    // Saving after explicit rebase produces v4 cleanly and preserves original quote
    const rebasedCmd = m.toEditCommand(PROJECT_ID, rebased, validated.concept);
    expect(rebasedCmd.version).toBe(3);
    editCanon(book, rebasedCmd);
    const v4 = book.canon.at(-1);
    expect(v4?.version).toBe(4);
    expect(v4?.description).toBe("Harbor pilot who knows the fog bell schedule.");
    expect(v4?.quote).toBe(v1.quote);
  });

  test("manual creation validates without silently dropping blank fact rows and creates an Idea", () => {
    const emptyDraft = m.createEmptyDraft();
    expect(m.isCreateDraftDirty(emptyDraft)).toBe(false);

    const invalid = m.validateConceptDraft({
      kind: "character",
      name: "  ",
      description: "Pilot",
      facts: [{ id: "f1", key: "eyes", value: "   " }],
    });
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) {
      expect(invalid.errors.some((e) => e.includes("Name is required"))).toBe(true);
      expect(invalid.errors.some((e) => e.includes("needs a value"))).toBe(true);
    }

    const valid = m.validateConceptDraft({
      kind: "location",
      name: "  Pier Four  ",
      description: "  Granite jetty with an iron fog bell.  ",
      facts: [{ id: "f2", key: "detail", value: "  Floods at spring tide  " }],
    });
    expect(valid.ok).toBe(true);
    if (!valid.ok) return;

    const createCmd = m.toCreateCommand(PROJECT_ID, valid.concept);
    expect(() => command.parse(createCmd)).not.toThrow();

    const book = toBook(makeSnapshot());
    const createdId = editCanon(book, createCmd);
    const created = book.canon.find((c) => c.id === createdId);
    expect(created?.name).toBe("Pier Four");
    expect(created?.status).toBe("idea");
    expect(created?.origin).toBe("author");
    expect(created?.sourceId).toBeNull();
    expect(created?.facts).toEqual([{ key: "detail", value: "Floods at spring tide" }]);
  });
});

describe("searchable currentCanon list, provenance, revision history, and version comparison", () => {
  test("filters currentCanon across multi-token search, status buckets, kind, and priority order", () => {
    const maraV1 = makeCanon({ id: ENTITY_MARA, version: 1, status: "proposed", name: "Mara Old" });
    const maraV2 = makeCanon({
      id: ENTITY_MARA,
      version: 2,
      status: "approved",
      name: "Mara Vance",
      createdAt: 2500,
    });
    const harbor = makeCanon({
      id: ENTITY_HARBOR,
      version: 1,
      kind: "location",
      name: "Pier Four",
      description: "Stone harbor quay.",
      facts: [{ key: "detail", value: "Iron fog bell" }],
      quote: "",
      status: "locked",
      origin: "author",
      sourceId: null,
      createdAt: 2400,
    });
    const idea = makeCanon({
      id: ENTITY_IDEA,
      version: 1,
      kind: "object",
      name: "Brass Compass",
      description: "Points toward the old lighthouse.",
      facts: [],
      quote: "",
      status: "idea",
      origin: "author",
      sourceId: null,
      createdAt: 2600,
    });
    const dismissed = makeCanon({
      id: ENTITY_DISMISSED,
      version: 1,
      kind: "character",
      name: "Ghost Captain",
      description: "Cut from chapter one.",
      facts: [],
      quote: "",
      status: "deprecated",
      origin: "agent",
      sourceId: MSG_AUTHOR,
      createdAt: 2700,
    });

    const book = makeSnapshot({ canon: [maraV1, maraV2, harbor, idea, dismissed] });
    const current = m.getCurrentCanonList(book);
    expect(current).toHaveLength(4);
    expect(current.some((item) => item.name === "Mara Old")).toBe(false);

    // Priority order: locked before approved before idea before deprecated
    const ordered = m.filterCanonEntries(current, "", "all", "all");
    expect(ordered.map((c) => c.id)).toEqual([
      ENTITY_HARBOR,
      ENTITY_MARA,
      ENTITY_IDEA,
      ENTITY_DISMISSED,
    ]);

    // Multi-token search hits fact value + name
    expect(m.filterCanonEntries(current, "mara compass", "all", "all").map((c) => c.id)).toEqual([
      ENTITY_MARA,
    ]);

    // Searching display status label "dismissed" matches deprecated entry
    expect(m.filterCanonEntries(current, "dismissed", "all", "all").map((c) => c.id)).toEqual([
      ENTITY_DISMISSED,
    ]);

    // Status buckets & counts
    expect(m.countByStatusFilter(current)).toEqual({
      all: 4,
      review: 0,
      approved: 2,
      idea: 1,
      dismissed: 1,
    });
    expect(m.filterCanonEntries(current, "", "approved", "location").map((c) => c.id)).toEqual([
      ENTITY_HARBOR,
    ]);
  });

  test("resolves agent provenance, thread link, and verbatim source passage highlight", () => {
    const mara = makeCanon({ id: ENTITY_MARA, version: 1 });
    const book = makeSnapshot({ canon: [mara] });
    const prov = m.resolveProvenance(book, mara);

    expect(prov.origin).toBe("agent");
    expect(prov.threadId).toBe(THREAD_MAIN);
    expect(prov.sourceThread?.title).toBe("Main plot");
    expect(prov.sourceRun?.modelId).toBe("codex:gpt-5.4");
    expect(prov.quoteHighlight).toEqual({
      before: "Opening notes: ",
      match: "Mara Vance has gray eyes and a scarred left thumb.",
      after: " She knows every shoal.",
    });

    const authorEntry = makeCanon({
      id: ENTITY_HARBOR,
      origin: "author",
      sourceId: null,
      quote: "",
    });
    const authorProv = m.resolveProvenance(book, authorEntry);
    expect(authorProv.origin).toBe("author");
    expect(authorProv.threadId).toBeUndefined();
    expect(authorProv.quoteHighlight).toBeNull();
  });

  test("builds revision history summaries and field-level diffs across versions", () => {
    const v1 = makeCanon({
      version: 1,
      status: "proposed",
      name: "Mara",
      description: "Harbor pilot.",
      facts: [
        { key: "eyes", value: "blue" },
        { key: "detail", value: "Wears oilskin" },
      ],
    });
    const v2 = makeCanon({
      version: 2,
      status: "approved",
      name: "Mara",
      description: "Harbor pilot.",
      facts: v1.facts,
      createdAt: 2100,
    });
    const v3 = makeCanon({
      version: 3,
      status: "approved",
      name: "Mara Vance",
      description: "Senior harbor pilot.",
      facts: [
        { key: "eyes", value: "gray" },
        { key: "age", value: "34" },
      ],
      createdAt: 2200,
    });
    const v4 = makeCanon({ ...v3, version: 4, status: "locked", createdAt: 2300 });
    const v5 = makeCanon({ ...v3, version: 5, status: "approved", createdAt: 2400 });

    const history = m.getCanonHistory([v4, v1, v5, v2, v3], ENTITY_MARA);
    expect(history.map((h) => h.version)).toEqual([1, 2, 3, 4, 5]);
    expect(m.summarizeVersionChange(undefined, v1)).toBe("Proposed by agent");
    expect(m.summarizeVersionChange(v1, v2)).toBe("Proposed → Approved");
    expect(m.summarizeVersionChange(v2, v3)).toBe("Updated name, description, facts");
    expect(m.summarizeVersionChange(v3, v4)).toBe("Locked canon");
    expect(m.summarizeVersionChange(v4, v5)).toBe("Unlocked canon");

    const diff = m.compareCanonVersions(v1, v3);
    expect(diff.changedFields).toEqual(["name", "status", "description", "facts"]);
    expect(diff.description.parts.some((p) => p.kind === "added" && p.value.includes("Senior"))).toBe(
      true,
    );
    expect(diff.facts.rows).toContainEqual({
      kind: "changed",
      key: "eyes",
      before: "blue",
      after: "gray",
    });
    expect(diff.facts.rows).toContainEqual({ kind: "added", key: "age", value: "34" });
    expect(diff.facts.rows).toContainEqual({
      kind: "removed",
      key: "detail",
      value: "Wears oilskin",
    });

    const same = m.compareCanonVersions(v3, v3);
    expect(same.changedFields).toEqual([]);
  });

  test("explains accurately who can see approved, disputed, and private entries", () => {
    const approved = m.describeVisibility("approved");
    expect(approved.tone).toBe("active");
    expect(approved.detail).toContain("on-device continuity checks");
    expect(approved.detail).toContain("external AI providers");

    const locked = m.describeVisibility("locked");
    expect(locked.tone).toBe("active");

    const disputed = m.describeVisibility("disputed");
    expect(disputed.tone).toBe("question");
    expect(disputed.detail).toContain("Excluded from continuity checks");
    expect(disputed.detail).toContain("and discovery context");

    for (const priv of ["idea", "proposed", "deprecated"] as const) {
      const info = m.describeVisibility(priv);
      expect(info.tone).toBe("private");
      expect(info.detail).toContain("Not checked");
    }
  });
});

describe("StoryBible component markup", () => {
  const noop = () => {};
  const noopDispatch = async () => ({ id: PROJECT_ID, sequence: 1 });

  test("renders warm empty state with visibility explanation and manual entry CTA", () => {
    const html = renderToStaticMarkup(
      createElement(StoryBible, {
        book: makeSnapshot(),
        onSelect: noop,
        onThread: noop,
        dispatch: noopDispatch,
      }),
    );
    expect(html).toContain("Story bible");
    expect(html).toContain("Your story bible is empty");
    expect(html).toContain("Approved and locked facts guide on-device continuity checks");
    expect(html).toContain("Add first entry");
  });

  test("renders searchable currentCanon list with approval badges and latest versions only", () => {
    const v1 = makeCanon({ id: ENTITY_MARA, version: 1, name: "Superseded Mara", status: "proposed" });
    const v2 = makeCanon({ id: ENTITY_MARA, version: 2, name: "Mara Vance", status: "approved" });
    const harbor = makeCanon({
      id: ENTITY_HARBOR,
      version: 1,
      kind: "location",
      name: "Pier Four",
      status: "locked",
      origin: "author",
      sourceId: null,
      quote: "",
      facts: [],
    });

    const html = renderToStaticMarkup(
      createElement(StoryBible, {
        book: makeSnapshot({ canon: [v1, v2, harbor] }),
        onSelect: noop,
        onThread: noop,
        dispatch: noopDispatch,
      }),
    );

    expect(html).toContain("Search story bible");
    expect(html).toContain("Mara Vance");
    expect(html).not.toContain("Superseded Mara");
    expect(html).toContain("Pier Four");
    expect(html).toContain("Approved");
    expect(html).toContain("Locked");
    expect(html).toContain("New entry");
    expect(html).toContain("read-only context with your chosen thread model");
  });

  test("renders detail view with back nav, exact source passage, thread link, history, and field diff", () => {
    const v1 = makeCanon({
      id: ENTITY_MARA,
      version: 1,
      status: "proposed",
      description: "Harbor pilot.",
      facts: [{ key: "eyes", value: "blue" }],
    });
    const v2 = makeCanon({
      id: ENTITY_MARA,
      version: 2,
      status: "approved",
      description: "Senior harbor pilot.",
      facts: [{ key: "eyes", value: "gray" }],
      createdAt: 2500,
    });

    const html = renderToStaticMarkup(
      createElement(StoryBible, {
        book: makeSnapshot({ canon: [v1, v2] }),
        selected: ENTITY_MARA,
        onSelect: noop,
        onThread: noop,
        dispatch: noopDispatch,
      }),
    );

    expect(html).toContain('aria-label="Back to story bible"');
    expect(html).toContain("Mara Vance");
    expect(html).toContain("Mara Vance has gray eyes and a scarred left thumb.");
    expect(html).toContain("Open thread “Main plot”");
    expect(html).toContain("Show full source note");
    expect(html).toContain("<mark");
    // Approved transitions: Lock, Dispute, Dismiss
    expect(html).toContain(">Lock</button>");
    expect(html).toContain(">Dispute</button>");
    expect(html).toContain(">Dismiss</button>");
    // Revision history & version comparison
    expect(html).toContain("Revision history");
    expect(html).toContain("Compare versions");
    expect(html).toContain("<del");
    expect(html).toContain("<ins");
    expect(html).toContain("blue");
    expect(html).toContain("gray");
  });

  test("renders locked detail view with Edit disabled and only Unlock decision", () => {
    const locked = makeCanon({ id: ENTITY_MARA, version: 2, status: "locked" });
    const html = renderToStaticMarkup(
      createElement(StoryBible, {
        book: makeSnapshot({ canon: [locked] }),
        selected: ENTITY_MARA,
        onSelect: noop,
        onThread: noop,
        dispatch: noopDispatch,
      }),
    );

    expect(html).toContain("Unlock</button>");
    expect(html).not.toContain(">Dispute</button>");
    expect(html).not.toContain(">Dismiss</button>");
    expect(html).toContain("Unlock this entry before editing it.");
    expect(html).toContain("Locked against edits");
  });

  test("renders duplicate approved name conflict notice and disables Approve", () => {
    const approved = makeCanon({
      id: ENTITY_MARA,
      version: 1,
      status: "approved",
      name: "Mara Vance",
    });
    const duplicate = makeCanon({
      id: ENTITY_DUP,
      version: 1,
      status: "proposed",
      name: "mara vance",
    });

    const html = renderToStaticMarkup(
      createElement(StoryBible, {
        book: makeSnapshot({ canon: [approved, duplicate] }),
        selected: ENTITY_DUP,
        onSelect: noop,
        onThread: noop,
        dispatch: noopDispatch,
      }),
    );

    expect(html).toContain("Resolve before approving");
    expect(html).toContain("Open “Mara Vance”");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Approve<\/button>/);
  });
});
