import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { saveNotes } from "./notes.mjs";
import {
  INDEX_VERSION,
  cosine,
  fuseRanks,
  indexFile,
  loadVectorIndex,
  planSync,
  pruneIndex,
  rankVectors,
  recallNotes,
  syncIndex,
  textHash,
} from "./noteRecall.mjs";

const NOW = 1_700_000_000_000;
const note = (id, text) => ({ id, text, kind: "fact", sourceChatId: "", created: NOW, updated: NOW });

function drive(notes = []) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "preyas-recall-"));
  if (notes.length) saveNotes(root, notes);
  return { root, done: () => fs.rmSync(root, { recursive: true, force: true }) };
}

/** A tiny deterministic "model": each topic is its own axis. */
function fakeEmbed(texts) {
  return texts.map((text) => {
    const value = String(text).toLowerCase();
    const vector = [0, 0, 0];
    if (/photo|picture|camera/.test(value)) vector[0] = 1;
    if (/study|school|engineering/.test(value)) vector[1] = 1;
    if (/emoji|smiley/.test(value)) vector[2] = 1;
    return vector;
  });
}

test("cosine is 1 for the same direction and 0 for orthogonal vectors", () => {
  assert.equal(cosine([1, 0], [1, 0]), 1);
  assert.equal(cosine([1, 0], [0, 1]), 0);
  assert.equal(cosine([], [1]), 0);
});

test("a cold index embeds every note, a warm one embeds nothing", async () => {
  const notes = [note("a", "Preyas looks at photos"), note("b", "Partner studies engineering")];
  const { root, done } = drive(notes);
  const calls = [];
  const embed = (texts) => {
    calls.push(texts.length);
    return fakeEmbed(texts);
  };
  const cold = await syncIndex({ root, notes, embed });
  assert.equal(cold.embedded, 2);
  assert.ok(fs.existsSync(indexFile(root)));
  const warm = await syncIndex({ root, notes, index: loadVectorIndex(root), embed });
  assert.equal(warm.embedded, 0);
  assert.deepEqual(calls, [2]);
  const saved = loadVectorIndex(root);
  assert.equal(saved.version, INDEX_VERSION);
  assert.equal(saved.dim, 3);
  assert.equal(saved.items.a.h, textHash("Preyas looks at photos"));
  done();
});

test("an edited note gets a new vector and a deleted note leaves the index", async () => {
  const notes = [note("a", "Preyas looks at photos"), note("b", "Partner studies engineering")];
  const { root, done } = drive(notes);
  await syncIndex({ root, notes, embed: fakeEmbed });
  const edited = [note("a", "Preyas looks at emoji"), notes[1]];
  const plan = planSync(edited, loadVectorIndex(root));
  assert.deepEqual(plan.map((row) => row.id), ["a"]);
  const pruned = pruneIndex([edited[0]], loadVectorIndex(root));
  assert.deepEqual(Object.keys(pruned.items), ["a"]);
  done();
});

test("vectors rank the closest note first", () => {
  const notes = [note("photo", "x"), note("study", "y"), note("emoji", "z")];
  const index = {
    version: INDEX_VERSION,
    dim: 3,
    items: { photo: { h: textHash("x"), v: [1, 0, 0] }, study: { h: textHash("y"), v: [0, 1, 0] }, emoji: { h: textHash("z"), v: [0, 0, 1] } },
  };
  const rows = rankVectors(notes, index, [0.1, 0.9, 0]);
  assert.equal(rows[0].note.id, "study");
  assert.ok(rows[0].score > rows[1].score);
});

test("fusion puts a note both lists agree on above one that only one list has", () => {
  const order = fuseRanks(["a", "b", "c"], ["c", "b", "d"], 3);
  assert.deepEqual([...order.slice(0, 2)].sort(), ["b", "c"], "the two notes both lists rank come first");
  assert.equal(order[2], "a", "a single-list note is not dropped, just ranked lower");
  assert.equal(fuseRanks(["a"], [], 1)[0], "a");
  assert.deepEqual(fuseRanks([], [], 5), []);
});

test("an unanswered embedder falls back to plain word matching", async () => {
  const notes = [note("a", "Preyas looks at photos"), note("b", "Partner studies engineering")];
  const { root, done } = drive(notes);
  let called = 0;
  const hits = await recallNotes(root, "photos", 2, {
    env: { EMBEDDINGS_URL: "" },
    embed: (texts) => {
      called += 1;
      return fakeEmbed(texts);
    },
  });
  assert.equal(called, 0, "no embedder configured, no calls");
  assert.equal(hits[0].id, "a");
  done();
});

test("a paraphrase with no shared words still finds the note through vectors", async () => {
  const notes = [note("a", "Preyas looks at photos"), note("b", "Partner studies engineering")];
  const { root, done } = drive(notes);
  const hits = await recallNotes(root, "pictures", 2, {
    env: { EMBEDDINGS_URL: "http://embed" },
    embed: fakeEmbed,
  });
  assert.equal(hits[0].id, "a");
  done();
});

test("a dead embedder mid-flight falls back instead of throwing", async () => {
  const notes = [note("a", "Preyas looks at photos")];
  const { root, done } = drive(notes);
  const hits = await recallNotes(root, "photos", 2, {
    env: { EMBEDDINGS_URL: "http://embed" },
    embed: () => null,
  });
  assert.equal(hits[0].id, "a");
  done();
});

test("recall drops a note once it is deleted from the store", async () => {
  const notes = [note("a", "Preyas looks at photos"), note("b", "Partner studies engineering")];
  const { root, done } = drive(notes);
  await syncIndex({ root, notes, embed: fakeEmbed });
  saveNotes(root, [notes[1]]);
  const hits = await recallNotes(root, "pictures", 5, {
    env: { EMBEDDINGS_URL: "http://embed" },
    embed: fakeEmbed,
  });
  assert.ok(hits.every((row) => row.id !== "a"));
  assert.deepEqual(Object.keys(loadVectorIndex(root).items), ["b"]);
  done();
});
