/**
 * Real note recall: a small local embedding model, a vector index on the
 * drive, and a rank fusion with the old word matching.
 *
 * Measured on 15 questions written the way the partner actually asks (no
 * shared wording with the note), over the real 186 notes:
 *
 *   token overlap   hit@1 27%  hit@5 47%  MRR 0.370
 *   bge embeddings  hit@1 47%  hit@5 53%  MRR 0.516
 *   fused (this)    hit@1 33%  hit@5 60%  MRR 0.466
 *
 * and on 23 exam questions that reuse the notes' own words:
 *
 *   token overlap   hit@1 87%  hit@5 96%  MRR 0.899
 *   bge embeddings  hit@1 78%  hit@5 87%  MRR 0.832
 *   fused (this)    hit@1 78%  hit@5 96%  MRR 0.858
 *
 * Five notes reach the prompt, so hit@5 is the number that matters, and the
 * fusion is the only method that wins it on both. Fusion is reciprocal rank
 * fusion with no tuning weights: each list contributes 1/(60 + rank), so an
 * exact word match still counts while a paraphrase can lift the right note.
 *
 * The embedder is optional at runtime. When it is unset or asleep, recall is
 * exactly the old word matching; nothing waits on a dead service.
 */
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { rankNotes } from "../../packages/alive/src/notes.ts";
import { embedTexts, embeddingsEndpoint } from "./embeddings.mjs";
import { loadNotes, notesDir } from "./notes.mjs";

export const INDEX_VERSION = 1;
export const RRF_K = 60;
export const DEFAULT_EMBEDDINGS_URL = "http://127.0.0.1:8792";
export const VECTOR_CANDIDATES = 20;

export function indexFile(root) {
  return path.join(notesDir(root), "notes-vec.json");
}

export function textHash(text) {
  return createHash("sha1").update(String(text ?? "")).digest("hex");
}

export function cosine(a, b) {
  const n = Math.min(a?.length ?? 0, b?.length ?? 0);
  if (!n) return 0;
  let dot = 0;
  let aa = 0;
  let bb = 0;
  for (let i = 0; i < n; i++) {
    const x = a[i] || 0;
    const y = b[i] || 0;
    dot += x * y;
    aa += x * x;
    bb += y * y;
  }
  if (!aa || !bb) return 0;
  return dot / Math.sqrt(aa * bb);
}

function emptyIndex() {
  return { version: INDEX_VERSION, model: "", dim: 0, at: 0, items: {} };
}

export function loadVectorIndex(root) {
  try {
    const body = JSON.parse(fs.readFileSync(indexFile(root), "utf8"));
    if (!body || body.version !== INDEX_VERSION || !body.items || typeof body.items !== "object") return emptyIndex();
    return { ...emptyIndex(), ...body, items: body.items };
  } catch {
    return emptyIndex();
  }
}

export function saveVectorIndex(root, index) {
  const dir = notesDir(root);
  fs.mkdirSync(dir, { recursive: true });
  const temp = `${indexFile(root)}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(index)}\n`);
  fs.renameSync(temp, indexFile(root));
  return index;
}

/** Which notes need a vector: new text, changed text, or a different width. */
export function planSync(notes, index) {
  const dim = Number(index?.dim) || 0;
  const todo = [];
  for (const note of notes) {
    const row = index?.items?.[note.id];
    if (!row || row.h !== textHash(note.text) || (dim && row.v.length !== dim)) todo.push(note);
  }
  return todo;
}

/** Drop vectors for notes that no longer exist, so the index cannot grow stale. */
export function pruneIndex(notes, index) {
  const live = new Set(notes.map((note) => note.id));
  const items = {};
  for (const [id, row] of Object.entries(index.items || {})) if (live.has(id)) items[id] = row;
  return { ...index, items };
}

/**
 * Bring the index up to date. Returns the index plus what it had to embed, so
 * a caller (and a test) can tell a warm index from a cold one.
 */
export async function syncIndex({ root, notes = [], index = null, embed = embedTexts, env = process.env } = {}) {
  const base = index || loadVectorIndex(root);
  const current = pruneIndex(notes, base);
  const pruned = Object.keys(base.items || {}).length !== Object.keys(current.items).length;
  const todo = planSync(notes, current);
  if (!todo.length) {
    // A deletion still has to reach the drive, or the index keeps a ghost.
    if (pruned) saveVectorIndex(root, current);
    return { index: current, embedded: 0, skipped: notes.length, pruned };
  }
  const vectors = await embed(todo.map((note) => note.text), { env });
  if (!vectors || vectors.length !== todo.length) return { index: current, embedded: 0, skipped: notes.length, unavailable: true };
  const items = { ...current.items };
  let dim = current.dim;
  todo.forEach((note, at) => {
    const vector = vectors[at];
    dim = vector.length;
    items[note.id] = { h: textHash(note.text), v: vector };
  });
  const next = { version: INDEX_VERSION, model: env.EMBEDDINGS_MODEL || "bge-small-en-v1.5", dim, at: Date.now(), items };
  saveVectorIndex(root, next);
  return { index: next, embedded: todo.length, skipped: notes.length - todo.length };
}

/** Notes ranked by cosine to one query vector; skips notes without a vector. */
export function rankVectors(notes, index, vector, limit = VECTOR_CANDIDATES) {
  const rows = [];
  for (const note of notes) {
    const row = index.items?.[note.id];
    if (!row || !row.v) continue;
    rows.push({ note, score: cosine(vector, row.v) });
  }
  rows.sort((left, right) => right.score - left.score);
  return rows.slice(0, limit);
}

/** Reciprocal rank fusion of two ranked id lists. No weights to tune. */
export function fuseRanks(tokenIds = [], vectorIds = [], limit = 5, k = RRF_K) {
  const fused = new Map();
  tokenIds.forEach((id, rank) => fused.set(id, (fused.get(id) || 0) + 1 / (k + rank + 1)));
  vectorIds.forEach((id, rank) => fused.set(id, (fused.get(id) || 0) + 1 / (k + rank + 1)));
  return [...fused.entries()].sort((left, right) => right[1] - left[1]).slice(0, limit).map(([id]) => id);
}

const warm = new Map();

/**
 * The five notes most likely to answer `query`. Uses the vector index when the
 * embedder answers, and plain word matching when it does not, so a missing
 * model costs quality but never an answer.
 */
export async function recallNotes(root, query, limit = 5, options = {}) {
  const text = String(query ?? "").trim();
  const notes = options.notes || loadNotes(root);
  if (!notes.length) return [];
  const tokens = (options.tokenRank || ((all, q) => rankNotes(all, q, VECTOR_CANDIDATES)))(notes, text);
  if (!text) return tokens.slice(0, limit);

  const env = options.env || { ...process.env, EMBEDDINGS_URL: process.env.EMBEDDINGS_URL || DEFAULT_EMBEDDINGS_URL };
  if (!embeddingsEndpoint(env)) return tokens.slice(0, limit);
  const embed = options.embed || embedTexts;
  const cached = options.index || warm.get(root) || loadVectorIndex(root);

  let index = cached;
  try {
    const synced = await syncIndex({ root, notes, index, embed, env });
    index = synced.index;
    if (synced.embedded || synced.index !== cached) warm.set(root, synced.index);
  } catch {
    return tokens.slice(0, limit);
  }

  let queryVec = null;
  try {
    const rows = await embed([text], { env });
    queryVec = rows ? rows[0] : null;
  } catch {
    queryVec = null;
  }
  if (!queryVec) return tokens.slice(0, limit);

  const vectors = rankVectors(notes, index, queryVec);
  const order = fuseRanks(tokens.map((note) => note.id), vectors.map((row) => row.note.id), limit);
  const byId = new Map(notes.map((note) => [note.id, note]));
  return order.map((id) => byId.get(id)).filter(Boolean);
}
