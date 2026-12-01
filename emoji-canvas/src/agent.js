/**
 * The agent.
 *
 * A story is a list of panels planned by story.js, then streamed panel by panel
 * into the canvas so you watch it being drawn. That streamed op order is the
 * seam where a websocket / SSE transport to a remote model would plug in.
 */

import { BACKDROPS } from "./lexicon.js";
import { buildStory, splitBeats } from "./story.js";
import { TILE } from "./tiles.js";

/** The model path stays short: its frames are a sketch, not the storyboard. */
const MAX_LLM_FRAMES = 4;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function easeOut(t) {
  return 1 - Math.pow(1 - t, 3);
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

export { splitBeats };

export function createAgent({ scene, lexicon, onStatus, onPalette, onCaption }) {
  let runId = 0;
  let running = false;

  async function moveCursor(x, y, ms = 200, id = runId) {
    const from = scene.state.cursor || { x, y };
    const start = performance.now();
    for (;;) {
      if (id !== runId) return;
      const t = Math.min(1, (performance.now() - start) / ms);
      const k = easeOut(t);
      scene.setCursor(from.x + (x - from.x) * k, from.y + (y - from.y) * k, true);
      if (t >= 1) return;
      await sleep(16);
    }
  }

  /** Normalise anything claiming to be a frame into the scene DSL. */
  function tidyFrame(raw, fallbackBackdrop) {
    const stamps = (Array.isArray(raw?.stamps) ? raw.stamps : [])
      .filter((stamp) => typeof stamp?.emoji === "string")
      .slice(0, 24)
      .map((stamp) => ({
        emoji: stamp.emoji,
        name: lexicon.lookup(stamp.emoji)?.name || "pixel tile",
        x: clamp(Number(stamp.x) || 0, 0, scene.GRID - TILE),
        y: clamp(Number(stamp.y) || 0, 0, scene.GRID - TILE),
        scale: clamp(Number(stamp.scale) || 1, 0.3, 1),
      }));
    const caption =
      String(raw?.caption || "").slice(0, 80) || stamps.map((stamp) => stamp.emoji).join("");
    return {
      backdrop: BACKDROPS[raw?.backdrop] ? raw.backdrop : fallbackBackdrop,
      stamps,
      caption,
    };
  }

  async function askStory(prompt) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const response = await fetch("./api/story", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ prompt, frames: 3 }),
        signal: controller.signal,
      });
      if (!response.ok) return null;
      const story = await response.json();
      if (!story || !Array.isArray(story.frames) || story.frames.length < 2) return null;
      const fallback = lexicon.backdropFor(prompt);
      const frames = story.frames
        .slice(0, MAX_LLM_FRAMES)
        .map((frame) => tidyFrame(frame, fallback))
        .filter((frame) => frame.stamps.length > 0);
      if (frames.length < 2) return null;
      return { title: String(story.title || prompt).slice(0, 60), frames, mode: "llm" };
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Draw one finished panel. Cast-sized stamps get the brush cursor and a
   * slower reveal; scenery and sparks are dabbed in quickly so a dense panel
   * does not turn into a minute of waiting.
   */
  async function paintFrame(frame, index, total, id) {
    const recipe = BACKDROPS[frame.backdrop] || BACKDROPS.day;

    scene.setFrame(frame);
    scene.clearStamps();
    scene.setBackdrop(recipe);
    for (let rows = 0; rows <= scene.GRID; rows += 8) {
      if (id !== runId) return;
      scene.revealBackdrop(rows);
      await sleep(rows < scene.GRID ? 8 : 0);
    }

    onCaption?.([]);
    for (let step = 0; step < frame.stamps.length; step++) {
      if (id !== runId) return;
      const stamp = frame.stamps[step];
      onCaption?.(frame.stamps.slice(0, step + 1));

      const actor = (stamp.scale || 1) >= 0.9;
      if (actor) {
        scene.setGhost({ x: stamp.x, y: stamp.y });
        await moveCursor(stamp.x + TILE / 2, stamp.y + TILE / 2, step === 0 && index === 0 ? 200 : 90, id);
        if (id !== runId) return;
        scene.setGhost(null);
      }

      const placed = scene.addStamp(stamp.emoji, stamp.x, stamp.y, stamp.scale || 1);
      const perRow = actor ? 4 : 2;
      for (let rows = 1; rows <= TILE; rows++) {
        if (id !== runId) return;
        scene.revealStamp(placed, rows);
        await sleep(rows < TILE ? perRow : 0);
      }
    }

    onStatus?.(`frame ${index + 1}/${total} · ${frame.caption || "…"}`);
    // Long enough to read a caption, short enough that a short keeps moving.
    await sleep(frame.text ? 700 : 300);
  }

  async function tellStory(prompt) {
    const id = ++runId;
    running = true;
    scene.setMotion(false);
    const text = String(prompt || "").trim() || "a small dragon at sunset";
    onStatus?.("planning…");
    onCaption?.([]);

    const story = (await askStory(text)) || buildStory(lexicon, text);
    if (id !== runId) return null;

    scene.clear();
    for (let index = 0; index < story.frames.length; index++) {
      if (id !== runId) return null;
      const frame = story.frames[index];
      onPalette?.(frame.stamps);
      await paintFrame(frame, index, story.frames.length, id);
    }
    if (id !== runId) return null;

    scene.setCursor(scene.state.cursor?.x ?? 0, scene.state.cursor?.y ?? 0, false);
    onStatus?.(`done · ${story.frames.length} frames · ${story.mode === "llm" ? "model" : "local planner"}`);
    running = false;
    return story;
  }

  return {
    tellStory,
    /** The planned frames, without animating them (playback, tests, export). */
    planStory: (prompt) => buildStory(lexicon, prompt),
    stop() {
      runId += 1;
      running = false;
    },
    get running() {
      return running;
    },
  };
}
