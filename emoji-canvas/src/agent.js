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

import { BACKDROPS, isSkyProp, planLocally } from "./lexicon.js";
import { TILE, emojiBaseline, emojiCoverage } from "./tiles.js";

/** Hand-written beat chains may run as long as a short; the model still gets 4. */
const MAX_BEATS = 12;
const MAX_LLM_FRAMES = 4;
/** Each beat is drawn as a wide panel plus a manga action panel. */
const MAX_FRAMES = MAX_BEATS * 2;

/** Which manga effect fits the verb in a beat. */
function effectFor(beat) {
  if (/kick|punch|hit|strike|attack|fight|battle|slam|crash|explod|smash|defeat|bite|claw/i.test(beat)) return "impact";
  if (/climb|run|fly|chase|escape|ride|travel|jump|leap|dash|sprint|swim|launch/i.test(beat)) return "speed";
  return "focus";
}

/** A short sound effect, the way manga lettering punctuates an action panel. */
function soundFor(beat) {
  const table = [
    [/kick|punch|hit|strike|slam|smash/i, "BAM"],
    [/attack|bite|claw|fight|battle/i, "SLASH"],
    [/explod|firework|blast/i, "BOOM"],
    [/climb|train|heave/i, "HEAVE"],
    [/run|dash|chase/i, "DASH"],
    [/fly|jump|leap|launch/i, "WHOOSH"],
    [/crane|bird/i, "FLAP"],
    [/celebrat|party|lantern/i, "YAY"],
    [/leopard|tiger|dragon|wolf/i, "GRRR"],
  ];
  for (const [pattern, sound] of table) if (pattern.test(beat)) return sound;
  return "!";
}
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
    .slice(0, MAX_BEATS);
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
   * No model: one beat becomes four manga panels — establishing wide shot,
   * rush-in, impact close-up, hold — with the same cast moved a few cells, so
   * playback reads as movement rather than a slideshow of unrelated pictures.
   */
  function driftFrames(base, prompt) {
    const effects = ["wide", "speed", "impact", "focus"];
    const hero = base.stamps[0];
    return effects.map((fx, step) => ({
      backdrop: base.backdrop,
      caption: base.caption,
      text: step === 0 ? prompt : "",
      fx,
      balloon: fx === "impact" ? soundFor(prompt) : undefined,
      zoom: fx === "impact" ? 1.45 : 1.1,
      focus: hero ? { x: hero.x + 8, y: hero.y + 8 } : undefined,
      stamps: base.stamps.map((stamp, index) => {
        const placed = grounded(stamp);
        return {
          ...placed,
          x: clamp(placed.x + step * (index === 0 ? 8 : 2), 0, scene.GRID - TILE),
          y: clamp(placed.y + (index === 0 ? Math.round(step * -1.5) : 0), 0, scene.GRID - TILE),
        };
      }),
    }));
  }

  /**
   * A sprite has 2–3 rows of transparent margin under its feet, so a ground
   * stamp is nudged down by that margin — its ink, not its box, touches the
   * grass. Sky things keep their slots.
   */
  const GROUND_Y = 46; // tile top that puts a 16-row sprite's feet on row 62
  const grounded = (stamp) =>
    isSkyProp(stamp.name)
      ? stamp
      : { ...stamp, y: clamp(GROUND_Y + emojiBaseline(stamp.emoji), 0, scene.GRID - TILE) };

  /** A beat is two panels: where we are, then what happens. */
  function mangaFrames(plan, beat, lead) {
    // Emoji like 🎆 or 🌌 are opaque little scenes; stamped on a landscape they
    // read as a pasted square, so they are skipped when a real sprite exists.
    const sprites = plan.stamps.filter((stamp) => emojiCoverage(stamp.emoji) <= 0.7);
    // Hero plus one prop: a manga establishing panel is not a collage.
    const cast = (sprites.length ? sprites : plan.stamps).slice(0, 2).map(grounded);
    // Keep the story's protagonist in every wide panel, even on a beat that
    // names someone else, so the reader always knows whose story this is.
    if (lead && cast.length < 3 && !cast.some((stamp) => stamp.emoji === lead.emoji)) {
      // Park the lead in a free slot, never on top of the beat's own cast.
      const free = [14, 66, 26, 60, 34, 48].find((x) =>
        cast.every((stamp) => Math.abs(stamp.x - x) >= TILE),
      );
      if (free !== undefined) cast.push(grounded({ ...lead, x: free, y: GROUND_Y }));
      // Last resort: the protagonist outranks a second prop.
      else if (cast.length > 1) cast[cast.length - 1] = grounded({ ...lead, x: cast[cast.length - 1].x, y: GROUND_Y });
    }
    const hero = cast[0];
    const frames = [
      {
        backdrop: plan.backdrop,
        stamps: cast,
        caption: plan.caption,
        text: beat,
        fx: "wide",
        // A small push-in keeps a 16px subject readable on a 96-cell panel.
        zoom: 1.2,
        focus: hero
          ? { x: clamp(hero.x + TILE / 2, 10, scene.GRID - 10), y: clamp(hero.y + TILE / 2, 10, scene.GRID - 10) }
          : undefined,
      },
    ];
    if (!hero) return frames;
    // Action panels are close-ups: the hero alone, pushed toward the reader.
    const moved = {
      ...hero,
      x: clamp(hero.x + 7, 0, scene.GRID - TILE),
      y: clamp(hero.y - 4, 0, scene.GRID - TILE),
    };
    frames.push({
      backdrop: plan.backdrop,
      stamps: [moved],
      caption: plan.caption,
      text: "",
      fx: effectFor(beat),
      balloon: soundFor(beat),
      zoom: 1.45,
      focus: {
        x: clamp(moved.x + TILE / 2, 10, scene.GRID - 10),
        y: clamp(moved.y + TILE / 2, 10, scene.GRID - 10),
      },
    });
    return frames;
  }

  function localStory(prompt) {
    const beats = splitBeats(prompt);
    if (beats.length > 1) {
      const frames = [];
      let lead = null;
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
            text: beat,
            fx: "focus",
            stamps: previous.stamps.map((stamp) => ({
              ...stamp,
              x: clamp(stamp.x + 5, 0, scene.GRID - TILE),
            })),
          });
          continue;
        }
        if (!lead && plan.stamps[0]) lead = plan.stamps[0];
        frames.push(...mangaFrames(plan, beat, lead));
      }
      if (frames.length >= 2) {
        return { title: String(prompt).slice(0, 60), frames: frames.slice(0, MAX_FRAMES), mode: "local" };
      }
    }

    const base = planLocally(lexicon, prompt);
    return { title: base.title, frames: driftFrames(base, prompt), mode: "local" };
  }

  async function paintFrame(frame, index, total, id) {
    const recipe = BACKDROPS[frame.backdrop] || BACKDROPS.day;

    scene.setFrame(frame);
    scene.clearStamps();
    scene.setBackdrop(recipe);
    for (let rows = 0; rows <= scene.GRID; rows += 8) {
      if (id !== runId) return;
      scene.revealBackdrop(rows);
      await sleep(rows < scene.GRID ? 9 : 0);
    }

    onCaption?.([]);
    for (let step = 0; step < frame.stamps.length; step++) {
      if (id !== runId) return;
      const stamp = frame.stamps[step];
      onCaption?.(frame.stamps.slice(0, step + 1));

      const centerX = stamp.x + TILE / 2;
      const centerY = stamp.y + TILE / 2;
      scene.setGhost({ x: stamp.x, y: stamp.y });
      await moveCursor(centerX, centerY, step === 0 && index === 0 ? 220 : 110, id);
      if (id !== runId) return;
      scene.setGhost(null);

      const placed = scene.addStamp(stamp.emoji, stamp.x, stamp.y);
      for (let rows = 1; rows <= TILE; rows++) {
        if (id !== runId) return;
        scene.revealStamp(placed, rows);
        await sleep(rows < TILE ? 6 : 0);
      }
    }

    onStatus?.(`frame ${index + 1}/${total} · ${frame.caption || "…"}`);
    // Hold the finished panel long enough to read it, but not so long that the
    // short drags: a wide panel with narration, then a quick action beat.
    await sleep(frame.text ? 460 : 220);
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
    /** The planned frames, without animating them (playback, tests, export). */
    planStory: localStory,
    stop() {
      runId += 1;
      running = false;
    },
    get running() {
      return running;
    },
  };
}
