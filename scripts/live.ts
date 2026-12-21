import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Providers } from "../apps/server/src/agents/providers";
import { Studio } from "../apps/server/src/studio";
import { diagnose } from "../packages/core/src/compiler";
import { currentCanon } from "../packages/core/src/index";

const providers = new Providers();
const catalog = await providers.catalog();
const requested = process.argv.slice(2);
if (!requested.length) {
  console.log(
    "Pass a model ID to send synthetic material to that provider.",
    catalog.models.map((item) => item.id),
  );
}
for (const modelId of requested) {
  const work = await mkdtemp(join(tmpdir(), "bookbind-live-"));
  const path = join(work, "proof.sqlite");
  let studio = new Studio(path, providers, (n) =>
    console.log(
      modelId,
      n.type === "committed" ? n.event.kind : n.type === "progress" ? n.stage : n.type,
    ),
  );
  try {
    assert(
      catalog.models.some((item) => item.id === modelId),
      "The requested model was not discovered",
    );
    const projectId = (
      await studio.dispatch({
        type: "project.create",
        format: "Short story",
        title: "The House of Unsent Letters",
      })
    ).id;
    const threadId = (
      await studio.dispatch({ type: "thread.create", projectId, title: "The last courier" })
    ).id;
    const context = { projectId, threadId, modelId };
    const read = () => studio.library.snapshot(projectId);
    await studio.dispatch({ type: "thread.model", ...context });
    const raw =
      "Mira has amber eyes. A night courier with a bag full of letters that haven't been written yet. Maybe the city forgets a street every time she makes a delivery.\n";
    await studio.dispatch({ type: "idea.submit", ...context, text: raw });
    await studio.idle();
    const discovery = read();
    assert.equal(discovery.runs[0]?.status, "completed", discovery.runs[0]?.error ?? "Discovery failed");
    assert.equal(discovery.messages[0]?.text, raw);
    const mira = discovery.canon.find((entry) => entry.kind === "character" && entry.name === "Mira");
    assert(mira, "No character was extracted.");
    assert.equal(mira.status, "proposed");
    assert(
      mira.facts.some((f) => f.key === "eyes" && f.value === "amber"),
      "Missing amber eyes.",
    );
    await studio.dispatch({
      type: "canon.decide",
      projectId,
      entityId: mira.id,
      version: mira.version,
      status: "approved",
    });
    const text = "At the station the postbox was full of snow.\nMira’s eyes were green.";
    const sceneId = (
      await studio.dispatch({ type: "scene.create", title: "Snow", projectId, doc: { text, marks: [] } })
    ).id;
    const scene = read().scenes[0];
    assert(scene);
    const diag = diagnose(text, currentCanon(read().canon))[0];
    assert(diag);
    assert.equal(diag.actual, "green");
    await studio.dispatch({
      type: "correction.request",
      ...context,
      baseId: scene.id,
      sceneId,
      entityId: mira.id,
      version: diag.version,
      from: diag.from,
    });
    await studio.idle();
    const proposal = read().changes[0];
    assert(proposal, read().runs.at(-1)?.error ?? "No change proposed");
    assert.equal(proposal.replacement, "amber");
    assert.equal(read().scenes[0]?.doc.text, text);
    await studio.dispatch({
      type: "change.decide",
      projectId,
      changeId: proposal.id,
      decision: "accept",
    });
    const copy = await studio.dispatch({
      type: "project.import",
      archive: studio.library.export(projectId),
    });
    studio.close();
    studio = new Studio(path, providers);
    assert.equal(read().messages.length, 4);
    assert.equal(read().revisions.length, 2);
    assert.equal(read().scenes[0]?.doc.text, text.replace("green", "amber"));
    assert.deepEqual(studio.library.snapshot(copy.id).scenes, read().scenes);
    console.log(
      JSON.stringify({
        modelId,
        status: "passed",
        proposals: discovery.canon.length,
        authorInputPreserved: true,
        reviewed: "green → amber",
        restarted: true,
        restoredCopy: true,
      }),
    );
  } finally {
    studio.close();
    await rm(work, { recursive: true, force: true });
  }
}
