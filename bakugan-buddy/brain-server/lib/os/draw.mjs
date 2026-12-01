/**
 * Draw: generate an image with fal.ai and save it into the user's own art
 * slots. Preyas can draw, but only through the guard and the daily spend cap:
 * a draw is a paid action (kind "draw_image"), so it always shows a confirm
 * card first, and the fal key never leaves this Mac except to fal.ai itself.
 *
 * The key is read the same way every other provider key is read: from the
 * merged environment (process env + brain.env + secrets/.env), never from a
 * route response, a log line, or the prompt.
 */
import fs from "node:fs";
import path from "node:path";
import { resolveSafePath } from "../safeFs.mjs";
import { saveArt } from "../art.mjs";
import { providerEnvFromSources } from "../providerHealth.mjs";

/** Default fal.ai image endpoint (flux schnell) and the model id. */
export const FAL_DRAW_URL = "https://fal.run/fal-ai/flux/schnell";
export const FAL_MODEL_ID = "fal-ai/flux/schnell";

/** One image is priced flat for the spend estimate, until real prices exist. */
export const DRAW_ESTIMATE_USD = 0.005;

export const MAX_PROMPT_CHARS = 1200;

/** The two sizes we draw: "square" or the wide/tall room-art shapes. */
export const DRAW_SIZES = {
  square: { width: 1024, height: 1024 },
  wide: { width: 1536, height: 1024 },
  tall: { width: 1024, height: 1536 },
};

/** The art slots a generated image may be saved into. */
export const DRAWABLE_SLOTS = ["hero", "bg", "house", "car", "study", "bakugan-buddy", "studio"];

/** A key name that looks like the user typed a real fal key into the prompt. */
export function falKeyName() {
  return "FAL_KEY";
}

/** Read the fal key from the merged provider environment. Never logs it. */
export function readFalKey(env = {}) {
  const candidates = ["FAL_KEY", "FAL_API_KEY"];
  for (const name of candidates) {
    const value = String(env[name] ?? "").trim();
    if (value && !/changeme|your-?key|placeholder/i.test(value)) return value;
  }
  return "";
}

/**
 * Read the fal key the same way proxy.mjs merges every provider key: process
 * env + brain.env + secrets/.env under a dataDir (and the Agent-drive root).
 * Returns "" when no real key is configured.
 */
export function readFalKeyFromDataDir(dataDir) {
  const texts = [];
  const brainEnv = path.join(path.dirname(new URL(import.meta.url).pathname), "..", "brain.env");
  try {
    texts.push(fs.readFileSync(brainEnv, "utf8"));
  } catch {
    /* optional */
  }
  const secretDirs = [dataDir, "/Volumes/Agent/agent"].filter(Boolean);
  for (const dir of secretDirs) {
    try {
      texts.push(fs.readFileSync(path.join(dir, "secrets", ".env"), "utf8"));
    } catch {
      /* optional */
    }
  }
  const merged = providerEnvFromSources({ processEnv: process.env, texts });
  return readFalKey(merged);
}

/** A clean, non-empty prompt within the length cap. */
export function validDrawPrompt(raw) {
  const text = String(raw ?? "")
    .replace(/\0/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return { ok: false, error: "Describe what to draw." };
  if (text.length > MAX_PROMPT_CHARS) {
    return { ok: false, error: `That prompt is ${text.length} characters; keep it under ${MAX_PROMPT_CHARS}.` };
  }
  // Never let a pasted key be used as (or leak into) the prompt.
  if (/sk-[a-z0-9]{20,}|fal[-_][a-z0-9._-]*key/i.test(text)) {
    return { ok: false, error: "The prompt looked like it contained a key. Removed." };
  }
  return { ok: true, text };
}

/** A valid size name, falling back to square. */
export function drawSize(name) {
  return DRAW_SIZES[name] ? name : "square";
}

/** True when a slot name is one of the drawable art slots. */
export function isDrawableSlot(slot) {
  return typeof slot === "string" && DRAWABLE_SLOTS.includes(slot);
}

/** The flat spend estimate for one image, used by the guard's R4. */
export function drawEstimateUsd() {
  return DRAW_ESTIMATE_USD;
}

/**
 * Call fal.ai and return the image bytes. Pure: no dataDir, no logging, no
 * files. The caller handles the guard and spend-line before this runs.
 */
export async function generateImage({ prompt, size = "square", key, fetchImpl = fetch, timeoutMs = 120_000 }) {
  if (!key) {
    const err = new Error("fal.ai is not configured");
    err.code = "no_fal_key";
    throw err;
  }
  const dims = DRAW_SIZES[size] ?? DRAW_SIZES.square;
  const res = await fetchImpl(FAL_DRAW_URL, {
    method: "POST",
    headers: {
      Authorization: `Key ${key}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      prompt,
      image_size: { width: dims.width, height: dims.height },
      num_images: 1,
      // Private, local agent: the user's own requests are not censored here.
      enable_safety_checker: false,
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    // Surface fal.ai's real reason instead of a bare status code.
    let detail = "";
    try {
      const body = await res.json();
      detail = String(body?.detail || body?.error || "").slice(0, 200);
    } catch {
      /* keep the status text */
    }
    const err = new Error(detail ? `fal.ai answered ${res.status}: ${detail}` : `fal.ai answered ${res.status}`);
    err.code = res.status === 401 ? "bad_fal_key" : "fal_error";
    throw err;
  }
  const json = await res.json();
  const url = json?.images?.[0]?.url || json?.image?.url;
  if (!url) {
    const err = new Error("fal.ai returned no image");
    err.code = "fal_error";
    throw err;
  }
  const img = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!img.ok) {
    const err = new Error("could not fetch the generated image");
    err.code = "fal_error";
    throw err;
  }
  const bytes = Buffer.from(await img.arrayBuffer());
  return { bytes, requestId: json?.request_id || "" };
}

/**
 * Save generated bytes into a drawable art slot through the shared saveArt
 * (safeFs-guarded, old pictures moved to art/old). Returns the slot on success.
 */
export function saveDraw(slot, bytes, options = {}) {
  if (!DRAWABLE_SLOTS.includes(slot)) {
    const err = new Error("not a drawable slot");
    err.code = "bad_slot";
    throw err;
  }
  saveArt(slot, bytes, options);
  return slot;
}

export { resolveSafePath };
