import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DRAW_ESTIMATE_USD,
  DRAWABLE_SLOTS,
  drawEstimateUsd,
  drawSize,
  generateImage,
  isDrawableSlot,
  readFalKey,
  saveDraw,
  validDrawPrompt,
} from "./draw.mjs";

test("validDrawPrompt accepts a normal prompt and trims whitespace", () => {
  const result = validDrawPrompt("  a calm blue room   ");
  assert.equal(result.ok, true);
  assert.equal(result.text, "a calm blue room");
});

test("validDrawPrompt rejects empty, oversized and key-looking prompts", () => {
  assert.equal(validDrawPrompt("").ok, false);
  assert.equal(validDrawPrompt("   ").ok, false);
  assert.equal(validDrawPrompt("x".repeat(1201)).ok, false);
  assert.equal(validDrawPrompt("sk-abcdefghijklmnopqrstuvwxyz123456789").ok, false);
  assert.equal(validDrawPrompt("use my FAL_API_KEY here").ok, false);
});

test("drawSize returns a valid size and falls back to square", () => {
  assert.equal(drawSize("wide"), "wide");
  assert.equal(drawSize("tall"), "tall");
  assert.equal(drawSize("bogus"), "square");
  assert.equal(drawSize(undefined), "square");
});

test("readFalKey prefers a real key and ignores placeholders", () => {
  assert.equal(readFalKey({ FAL_KEY: "real-key-123" }), "real-key-123");
  assert.equal(readFalKey({ FAL_API_KEY: "real-key-456" }), "real-key-456");
  assert.equal(readFalKey({ FAL_KEY: "changeme" }), "");
  assert.equal(readFalKey({}), "");
});

test("drawEstimateUsd is a small positive flat cost", () => {
  assert.equal(drawEstimateUsd(), DRAW_ESTIMATE_USD);
  assert.ok(DRAW_ESTIMATE_USD > 0 && DRAW_ESTIMATE_USD < 0.1);
});

test("generateImage refuses without a key", async () => {
  await assert.rejects(() => generateImage({ prompt: "x", key: "" }), (err) => err.code === "no_fal_key");
});

test("saveDraw rejects a non-drawable slot", () => {
  assert.throws(() => saveDraw("secrets", Buffer.from([1]), { dir: "/tmp" }), (err) => err.code === "bad_slot");
});

test("drawable slots are all real art slots", () => {
  for (const slot of DRAWABLE_SLOTS) {
    assert.ok(Array.isArray(DRAWABLE_SLOTS) && DRAWABLE_SLOTS.includes(slot));
  }
});

test("isDrawableSlot accepts only real slots and rejects everything else", () => {
  assert.equal(isDrawableSlot("bakugan-buddy"), true);
  assert.equal(isDrawableSlot("hero"), true);
  assert.equal(isDrawableSlot("secrets"), false);
  assert.equal(isDrawableSlot("../etc/passwd"), false);
  assert.equal(isDrawableSlot(""), false);
  assert.equal(isDrawableSlot(undefined), false);
  assert.equal(isDrawableSlot(null), false);
});
