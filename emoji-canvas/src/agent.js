/**
 * The agent.
 *
 * A story is a small list of frames, each one the same scene DSL as a single
 * drawing: { backdrop, stamps, caption }. The agent plans the frames (remote
 * model if one is listening, otherwise the local lexicon), then streams each
 * frame into the canvas with timing so you watch it being drawn, and hands the
 * frames back to the app for playback.
 *
 * That streamed op order is the seam where a websocket / SSE transport to a
 * remote model would plug in.
 */

import { BACKDROPS, planLocally } from "./lexicon.js";
import { TILE } from "./tiles.js";

const MAX_FRAMES = 4;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function easeOut(t) {
  return 1 - Math.pow(1 - t, 3);
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

/** "a → b → c" (or |, or ->) is a hand-written storyboard. */
export function splitBeats(text) {
  return String(text || "")
    .split(/\s*(?:->|→|\|)\s*/)
    .map((part) => part.trim())
    .filter(Boolean)
    .slice(0, MAX_FRAMES);
}

export function createAgent({ scene, lexicon, onStatus, onPalette, onCaption }) {
  let runId = 0;
  let running = false;

  async function moveCursor(x, y, ms = 240, id = runId) {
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
      .slice(0, 7)
      .map((stamp) => ({
        emoji: stamp.emoji,
        name: lexicon.lookup(stamp.emoji)?.name || "pixel tile",
        x: clamp(Number(stamp.x) || 0, 0, scene.GRID - TILE),
        y: clamp(Number(stamp.y) || 0, 0, scene.GRID - TILE),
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
        .slice(0, MAX_FRAMES)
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
   * No model: beats become frames. One beat becomes three frames of the same
   * cast, each shifted a few cells, so playback reads as movement rather than
   * a slideshow of unrelated pictures.
   */
  function driftFrames(base) {
    return [0, 1, 2, 3].map((step) => ({
      backdrop: base.backdrop,
      caption: base.caption,
      stamps: base.stamps.map((stamp, index) => ({
        ...stamp,
        x: clamp(stamp.x + step * (index === 0 ? 8 : 2), 0, scene.GRID - TILE),
        y: clamp(stamp.y + (index === 0 ? Math.round(step * -1.5) : 0), 0, scene.GRID - TILE),
      })),
    }));
  }

  function localStory(prompt) {
    const beats = splitBeats(prompt);
    if (beats.length > 1) {
      const frames = [];
      for (const beat of beats) {
        const plan = planLocally(lexicon, beat);
        if (!plan.stamps.length) {
          // A beat the vocabulary has nothing for ("puddle") keeps the cast
          // and just moves it, instead of cutting to an empty frame.
          const previous = frames[frames.length - 1];
          if (!previous) continue;
          frames.push({
            backdrop: previous.backdrop,
            caption: previous.caption,
            stamps: previous.stamps.map((stamp) => ({
              ...stamp,
              x: clamp(stamp.x + 5, 0, scene.GRID - TILE),
            })),
          });
          continue;
        }
        frames.push({ backdrop: plan.backdrop, stamps: plan.stamps, caption: plan.caption });
      }
      if (frames.length >= 2) return { title: String(prompt).slice(0, 60), frames, mode: "local" };
    }

    const base = planLocally(lexicon, prompt);
    return { title: base.title, frames: driftFrames(base), mode: "local" };
  }

  async function paintFrame(frame, index, total, id) {
    const recipe = BACKDROPS[frame.backdrop] || BACKDROPS.day;

    scene.clearStamps();
    scene.setBackdrop(recipe);
    for (let rows = 0; rows <= scene.GRID; rows += 4) {
      if (id !== runId) return;
      scene.revealBackdrop(rows);
      await sleep(rows < scene.GRID ? 11 : 0);
    }

    onCaption?.([]);
    for (let step = 0; step < frame.stamps.length; step++) {
      if (id !== runId) return;
      const stamp = frame.stamps[step];
      onCaption?.(frame.stamps.slice(0, step + 1));

      const centerX = stamp.x + TILE / 2;
      const centerY = stamp.y + TILE / 2;
      scene.setGhost({ x: stamp.x, y: stamp.y });
      await moveCursor(centerX, centerY, step === 0 && index === 0 ? 300 : 170, id);
      if (id !== runId) return;
      scene.setGhost(null);

      const placed = scene.addStamp(stamp.emoji, stamp.x, stamp.y);
      for (let rows = 1; rows <= TILE; rows++) {
        if (id !== runId) return;
        scene.revealStamp(placed, rows);
        await sleep(rows < TILE ? 10 : 0);
      }
    }

    onStatus?.(`frame ${index + 1}/${total} · ${frame.caption || "…"}`);
    await sleep(180);
  }

  async function tellStory(prompt) {
    const id = ++runId;
    running = true;
    scene.setMotion(false);
    const text = String(prompt || "").trim() || "a small dragon at sunset";
    onStatus?.("planning…");
    onCaption?.([]);

    const story = (await askStory(text)) || localStory(text);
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
    stop() {
      runId += 1;
      running = false;
    },
    get running() {
      return running;
    },
  };
}
