/** Wire the page: vocabulary -> scene -> agent -> story playback -> exports. */

import { createAgent } from "./agent.js";
import { BACKDROPS, createLexicon, glyphs } from "./lexicon.js";
import { createScene } from "./scene.js";
import { emojiSheet } from "./tiles.js";

const $ = (selector) => document.querySelector(selector);

const EXAMPLES = [
  "a sleepy panda serves noodles → the panda meets a wise old man → climbing a snowy mountain → a bird at dawn → the snow leopard attacks → the panda kicks the leopard → lanterns and fireworks",
  "a small dragon wakes up at sunset → it flies over the city → fireworks at night",
  "night city with a rocket → launch → deep space whale",
  "my cat cooking ramen → the ramen spills → the cat naps",
  "a snowman on a beach → the sun comes out → puddle",
];

const COLORS = [
  "#0b0d13", "#f4f7ff", "#c6ff5e", "#6be3ff", "#ffd166", "#ff6b6b",
  "#ff9f45", "#b388ff", "#4ade80", "#2f6fd0", "#7a5230", "#8b93a7",
];

const state = {
  brush: COLORS[2],
  frames: [],
  activeFrame: 0,
  playing: false,
  title: "untitled",
  mode: "local planner",
  lexicon: null,
};

const els = {
  scene: null,
  caption: $("#caption"),
  palette: $("#palette"),
  status: $("#status"),
  mode: $("#mode"),
  title: $("#title"),
  meta: $("#meta"),
  strip: $("#strip"),
  frameLabel: $("#frame-label"),
  play: $("#play"),
  draw: $("#draw"),
  prompt: $("#prompt"),
  picker: $("#picker"),
  pickerHint: $("#picker-hint"),
  grid: $("#emoji-grid"),
  search: $("#emoji-search"),
  sheetNote: $("#sheet-note"),
};

const EMPTY_PALETTE = '<p class="empty">the emoji the agent picks will show up here, with their meaning.</p>';

let playTimer = null;

/* ---------------------------------------------------------------- helpers */

function setStatus(text) {
  els.status.textContent = text;
}

function slug(text) {
  return (
    String(text || "story")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 40) || "story"
  );
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function download(name, blob) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
}

function updateCaption(stamps) {
  els.caption.innerHTML = "";
  for (const stamp of stamps) {
    const span = document.createElement("span");
    span.textContent = stamp.emoji;
    span.title = stamp.name || "";
    els.caption.append(span);
  }
  if (stamps.length) {
    const arrow = document.createElement("span");
    arrow.className = "arrow";
    arrow.textContent = "=";
    const words = document.createElement("span");
    words.className = "arrow";
    const named = stamps.slice(0, 6).map((stamp) => stamp.name);
    if (stamps.length > 6) named.push(`+${stamps.length - 6} more`);
    words.textContent = named.join(" + ");
    els.caption.append(arrow, words);
  }
}

function renderPalette(stamps, lexicon) {
  if (!stamps.length) return;
  els.palette.innerHTML = "";
  for (const stamp of stamps.slice(0, 20)) {
    const row = document.createElement("div");
    row.className = "token";

    const glyph = document.createElement("span");
    glyph.className = "glyph";
    glyph.textContent = stamp.emoji;

    const name = document.createElement("span");
    name.className = "name";
    name.textContent = stamp.name || "pixel tile";

    const group = document.createElement("span");
    group.className = "group";
    group.textContent = lexicon.lookup(stamp.emoji)?.group || "";

    row.append(glyph, name, group);
    els.palette.append(row);
  }
}

function markActive(stamps) {
  els.palette.querySelectorAll(".token").forEach((row, index) => {
    row.classList.toggle("on", index < stamps.length);
  });
}

/* ----------------------------------------------------------------- story */

function renderStrip() {
  els.strip.innerHTML = "";
  state.frames.forEach((frame, index) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "frame-chip" + (index === state.activeFrame ? " active" : "");
    button.title = frame.caption || "";
    const number = document.createElement("span");
    number.className = "n";
    number.textContent = String(index + 1);
    const glyphs = document.createElement("span");
    glyphs.className = "g";
    glyphs.textContent = frame.caption || frame.stamps.map((stamp) => stamp.emoji).join("");
    button.append(number, glyphs);
    button.addEventListener("click", () => {
      pause();
      showFrame(index);
    });
    els.strip.append(button);
  });
  els.play.disabled = state.frames.length < 2;
  els.frameLabel.textContent = state.frames.length
    ? `frame ${state.activeFrame + 1} / ${state.frames.length}`
    : "no story yet";
}

function showFrame(index) {
  const frame = state.frames[index];
  if (!frame) return;
  state.activeFrame = index;
  els.title.textContent = state.title;
  els.scene.loadFrame(BACKDROPS[frame.backdrop] || BACKDROPS.day, frame.stamps, frame);
  updateCaption(frame.stamps);
  if (state.lexicon) renderPalette(frame.stamps, state.lexicon);
  renderStrip();
}

function play() {
  if (state.frames.length < 2 || state.playing) return;
  state.playing = true;
  els.scene.setMotion(true);
  els.play.textContent = "⏸ Pause";
  const step = () => {
    showFrame((state.activeFrame + 1) % state.frames.length);
    playTimer = setTimeout(step, 1500);
  };
  playTimer = setTimeout(step, 900);
}

function pause() {
  state.playing = false;
  els.scene.setMotion(false);
  if (playTimer) clearTimeout(playTimer);
  playTimer = null;
  els.play.textContent = "▶ Play";
}

/* ---------------------------------------------------------------- picker */

function searchEntries(query, lexicon) {
  const text = String(query || "").trim().toLowerCase();
  const typed = glyphs(text);
  const custom = typed
    .filter((glyph) => !lexicon.lookup(glyph))
    .map((glyph) => ({ emoji: glyph, name: "custom glyph", keywords: [], group: "" }));

  if (!text) return [...custom, ...lexicon.entries.slice(0, 96)];

  const words = text.split(/\s+/).filter(Boolean);
  const scored = [];
  for (const entry of lexicon.entries) {
    const hay = `${entry.name} ${entry.keywords.join(" ")}`.toLowerCase();
    let score = 0;
    for (const word of words) if (hay.includes(word)) score += 1;
    if (score) scored.push([score, entry]);
  }
  scored.sort((a, b) => b[0] - a[0] || a[1].name.length - b[1].name.length);
  return [...custom, ...scored.slice(0, 96).map(([, entry]) => entry)];
}

function renderPicker(query, lexicon) {
  const entries = searchEntries(query, lexicon);
  els.grid.innerHTML = "";
  if (!entries.length) {
    els.grid.innerHTML = '<p class="empty">no emoji matched that</p>';
    return;
  }
  const fragment = document.createDocumentFragment();
  for (const entry of entries) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "emoji-cell";
    button.textContent = entry.emoji;
    button.title = entry.name;
    button.addEventListener("click", () => {
      els.grid.querySelectorAll(".emoji-cell").forEach((cell) => cell.classList.remove("on"));
      button.classList.add("on");
      els.scene.setPendingEmoji(entry.emoji);
      els.pickerHint.textContent = `click the canvas to place ${entry.emoji} ${entry.name}`;
    });
    fragment.append(button);
  }
  els.grid.append(fragment);
}

/* ----------------------------------------------------------------- setup */

async function main() {
  const response = await fetch("./data/lexicon.json");
  if (!response.ok) throw new Error(`lexicon.json -> ${response.status}`);
  const lexicon = createLexicon(await response.json());
  state.lexicon = lexicon;

  $("#glyph-count").textContent = lexicon.count.toLocaleString("en-US");
  els.meta.textContent = `${lexicon.count} emoji (${lexicon.bases} base glyphs) · Unicode ${lexicon.meta.unicode} · ${lexicon.meta.license} · 16×16 tiles · 96×96 sheet`;

  const scene = createScene($("#canvas"), {
    getBrush: () => state.brush,
    onChange: (next) => {
      if (!state.frames.length) {
        els.title.textContent = next.stamps.length
          ? `${next.stamps.length} tile${next.stamps.length === 1 ? "" : "s"}`
          : "untitled";
      }
    },
    onPendingUsed: () => {
      els.grid.querySelectorAll(".emoji-cell").forEach((cell) => cell.classList.remove("on"));
      els.pickerHint.textContent = "pick one, then click the canvas to place it";
    },
  });
  els.scene = scene;

  const agent = createAgent({
    scene,
    lexicon,
    onStatus: (text) => setStatus(text),
    onPalette: (stamps) => {
      renderPalette(stamps, lexicon);
      markActive([]);
    },
    onCaption: (stamps) => {
      updateCaption(stamps);
      markActive(stamps);
    },
  });

  /* examples */
  const chips = $("#chips");
  for (const example of EXAMPLES) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "chip";
    chip.textContent = example.length > 44 ? `${example.slice(0, 42)}…` : example;
    chip.title = example;
    chip.addEventListener("click", () => {
      els.prompt.value = example;
      els.prompt.focus();
    });
    chips.append(chip);
  }

  /* brush swatches */
  const swatches = $("#swatches");
  for (const color of COLORS) {
    const swatch = document.createElement("button");
    swatch.type = "button";
    swatch.className = "swatch";
    swatch.style.background = color;
    swatch.title = color;
    swatch.setAttribute("aria-pressed", String(color === state.brush));
    swatch.addEventListener("click", () => {
      state.brush = color;
      swatches.querySelectorAll(".swatch").forEach((node) => {
        node.setAttribute("aria-pressed", String(node === swatch));
      });
    });
    swatches.append(swatch);
  }

  /* picker */
  renderPicker("", lexicon);
  els.search.addEventListener("input", () => renderPicker(els.search.value, lexicon));
  els.search.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      const first = els.grid.querySelector(".emoji-cell");
      if (first) first.click();
    }
  });

  $("#grid").addEventListener("change", (event) => scene.setGrid(event.target.checked));

  els.play.addEventListener("click", () => {
    if (state.playing) pause();
    else play();
  });

  /* ------------------------------------------------------------- drawing */

  $("#clear").addEventListener("click", () => {
    agent.stop();
    pause();
    state.frames = [];
    state.title = "untitled";
    scene.clear();
    els.palette.innerHTML = EMPTY_PALETTE;
    els.caption.innerHTML = "";
    els.strip.innerHTML = "";
    els.frameLabel.textContent = "no story yet";
    els.play.disabled = true;
    els.title.textContent = "untitled";
    setStatus("cleared");
  });

  $("#prompt-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    agent.stop();
    pause();
    scene.clear();
    state.frames = [];
    els.strip.innerHTML = "";
    els.frameLabel.textContent = "drawing…";
    els.draw.disabled = true;
    els.draw.textContent = "Drawing…";
    els.mode.textContent = "agent";
    setStatus("planning…");

    try {
      const story = await agent.tellStory(els.prompt.value);
      if (story) {
        state.frames = story.frames;
        state.title = story.title;
        state.mode = story.mode;
        els.mode.textContent = story.mode === "llm" ? "model" : "local planner";
        showFrame(0);
        play();
      }
    } catch (error) {
      setStatus(`failed: ${error.message}`);
    } finally {
      els.draw.disabled = false;
      els.draw.textContent = "Redraw story";
    }
  });

  /* ----------------------------------------------------------- downloads */

  $("#dl-png").addEventListener("click", () => {
    const canvas = $("#canvas");
    canvas.toBlob((blob) => {
      if (!blob) return setStatus("could not export the canvas");
      download(`emoji-canvas-${slug(state.title)}-frame-${state.activeFrame + 1}.png`, blob);
      setStatus("frame exported");
    }, "image/png");
  });

  $("#dl-story").addEventListener("click", () => {
    if (!state.frames.length) return setStatus("draw a story first");
    const payload = {
      title: state.title,
      sheet: { grid: 96, tile: 16, unit: "cells" },
      frames: state.frames.map((frame) => ({
        backdrop: frame.backdrop,
        stamps: frame.stamps.map((stamp) => ({ emoji: stamp.emoji, name: stamp.name, x: stamp.x, y: stamp.y })),
        caption: frame.caption,
        manga: {
          fx: frame.fx || null,
          text: frame.text || "",
          balloon: frame.balloon || "",
          zoom: frame.zoom || 1,
          focus: frame.focus || null,
        },
      })),
    };
    download(
      `emoji-story-${slug(state.title)}.json`,
      new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" }),
    );
    setStatus("story exported");
  });

  $("#dl-webm").addEventListener("click", async () => {
    if (state.frames.length < 2) return setStatus("draw a story first");
    const canvas = $("#canvas");
    if (!canvas.captureStream || typeof MediaRecorder === "undefined") {
      return setStatus("this browser cannot record the canvas");
    }
    const mime = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"].find((type) =>
      MediaRecorder.isTypeSupported(type),
    );
    pause();
    const stream = canvas.captureStream(24);
    const recorder = new MediaRecorder(stream, mime ? { mimeType: mime, videoBitsPerSecond: 4_000_000 } : undefined);
    const chunks = [];
    recorder.ondataavailable = (event) => {
      if (event.data.size) chunks.push(event.data);
    };
    const stopped = new Promise((resolve) => (recorder.onstop = resolve));
    recorder.start();
    setStatus("recording the story…");
    for (let index = 0; index < state.frames.length; index++) {
      showFrame(index);
      await sleep(900);
    }
    recorder.stop();
    await stopped;
    stream.getTracks().forEach((track) => track.stop());
    download(`emoji-story-${slug(state.title)}.webm`, new Blob(chunks, { type: mime || "video/webm" }));
    setStatus(`${state.frames.length} frames recorded`);
  });

  $("#dl-vocab").addEventListener("click", () => {
    const payload = {
      count: lexicon.count,
      bases: lexicon.bases,
      unicode: lexicon.meta.unicode,
      cldr: lexicon.meta.cldr,
      license: lexicon.meta.license,
      source: lexicon.meta.source,
      rows: lexicon.entries.map((entry) => ({
        emoji: entry.emoji,
        name: entry.name,
        keywords: entry.keywords,
        group: entry.group,
        base: entry.base,
      })),
    };
    download(
      `emoji-all-${lexicon.count}.json`,
      new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" }),
    );
    setStatus(`all ${lexicon.count} emoji exported`);
  });

  $("#dl-sheet").addEventListener("click", async () => {
    const button = $("#dl-sheet");
    button.disabled = true;
    els.sheetNote.textContent = `rasterizing 0% of ${lexicon.count}…`;
    try {
      const sheet = await emojiSheet(lexicon.entries, {
        columns: 48,
        scale: 2,
        onProgress: (progress) => {
          els.sheetNote.textContent = `rasterizing ${Math.round(progress * 100)}%…`;
        },
      });
      await new Promise((resolve, reject) => {
        sheet.canvas.toBlob((blob) => {
          if (!blob) return reject(new Error("sheet export failed"));
          download(`emoji-sheet-${lexicon.count}.png`, blob);
          resolve();
        }, "image/png");
      });
      els.sheetNote.textContent = `${lexicon.count} glyphs · ${sheet.canvas.width}×${sheet.canvas.height}px sheet, ${sheet.scale}× scale`;
      setStatus("emoji sheet exported");
    } catch (error) {
      els.sheetNote.textContent = `sheet failed: ${error.message}`;
    } finally {
      button.disabled = false;
    }
  });

  /* --------------------------------------------------------------- boot */

  els.mode.textContent = "local planner";
  setStatus("ready · ask for a story");
  window.__emojiCanvas = { scene, agent, lexicon, BACKDROPS, state };
  scene.setBackdrop(BACKDROPS.day);
  scene.revealBackdrop(scene.GRID);
  scene.setCursor(24, 24, false);
}

main().catch((error) => {
  setStatus(`could not start: ${error.message}`);
  console.error(error);
});
