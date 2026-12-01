/**
 * The canvas: a GRID x GRID sheet of cell-sized pixels, an emoji sprite layer,
 * and a paint layer for the human. Everything is drawn from offscreen buffers
 * with smoothing off, so a sprite is always a crisp 16x16 block of squares.
 *
 * The scene is a view. Story frames live outside it (agent.js / app.js) and are
 * loaded here with loadFrame(), which is also what playback uses.
 */

import { TILE, emojiTile } from "./tiles.js";

export const GRID = 96;
export const CELL = 6;
const SHEET = GRID * CELL;

export function createScene(canvas, options = {}) {
  const ctx = canvas.getContext("2d");
  const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
  canvas.width = Math.round(SHEET * dpr);
  canvas.height = Math.round(SHEET * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  const bg = document.createElement("canvas");
  bg.width = bg.height = GRID;
  const bgCtx = bg.getContext("2d");

  const paint = document.createElement("canvas");
  paint.width = paint.height = GRID;
  const paintCtx = paint.getContext("2d");

  const state = {
    bgRows: 0,
    stamps: [],
    grid: true,
    motion: false, // idle bob, on while a story plays
    cursor: null, // { x, y, show }
    ghost: null, // { x, y }
    selectedId: null,
    // Manga layer: { fx, text, balloon, zoom, focus: {x,y}, shake: {x,y} }
    frame: null,
  };

  let nextId = 1;
  let drag = null;
  let painting = false;
  let lastCell = null;
  let pending = null; // emoji armed from the picker

  const getBrush = () => (typeof options.getBrush === "function" ? options.getBrush() : null);
  const notify = () => options.onChange?.(state);

  function cellFromEvent(event) {
    const rect = canvas.getBoundingClientRect();
    const x = ((event.clientX - rect.left) / rect.width) * GRID;
    const y = ((event.clientY - rect.top) / rect.height) * GRID;
    return { x: Math.floor(x), y: Math.floor(y) };
  }

  function hitTest(cx, cy) {
    for (let i = state.stamps.length - 1; i >= 0; i--) {
      const stamp = state.stamps[i];
      if (stamp.rows < TILE) continue;
      if (cx >= stamp.x && cx < stamp.x + TILE && cy >= stamp.y && cy < stamp.y + TILE) return stamp;
    }
    return null;
  }

  function placeStamp(emoji, x, y, scale = 1, phase = Math.random() * Math.PI * 2) {
    const stamp = {
      id: nextId++,
      emoji,
      x: Math.max(0, Math.min(GRID - TILE, Math.round(x))),
      y: Math.max(0, Math.min(GRID - TILE, Math.round(y))),
      // Scenery is drawn smaller than the cast, which gives a panel depth.
      scale: Math.max(0.3, Math.min(1.3, Number(scale) || 1)),
      rows: 0,
      phase,
    };
    state.stamps.push(stamp);
    notify();
    return stamp;
  }

  function paintCell(cx, cy) {
    if (cx < 0 || cy < 0 || cx >= GRID || cy >= GRID) return;
    const color = getBrush();
    if (!color) return;
    paintCtx.fillStyle = color;
    paintCtx.fillRect(cx, cy, 1, 1);
  }

  canvas.addEventListener("contextmenu", (event) => event.preventDefault());

  // Synthetic events (tests, automation) have no active pointer to capture.
  function capture(pointerId) {
    try {
      canvas.setPointerCapture(pointerId);
    } catch {
      /* nothing to capture */
    }
  }

  canvas.addEventListener("pointerdown", (event) => {
    const cell = cellFromEvent(event);

    // An armed picker emoji drops where you click, on top of everything.
    if (pending && event.button !== 2 && !event.altKey) {
      const placed = placeStamp(pending.emoji, cell.x - TILE / 2, cell.y - TILE / 2);
      placed.rows = TILE;
      pending = null;
      options.onPendingUsed?.();
      return;
    }

    if (event.button === 2 || event.altKey) {
      const stamp = hitTest(cell.x, cell.y);
      if (stamp) {
        state.stamps = state.stamps.filter((item) => item.id !== stamp.id);
        notify();
      }
      return;
    }
    const stamp = hitTest(cell.x, cell.y);
    if (stamp) {
      state.selectedId = stamp.id;
      drag = { id: stamp.id, dx: cell.x - stamp.x, dy: cell.y - stamp.y };
      state.stamps = [...state.stamps.filter((item) => item.id !== stamp.id), stamp];
      capture(event.pointerId);
      notify();
      return;
    }
    state.selectedId = null;
    painting = true;
    lastCell = cell;
    paintCell(cell.x, cell.y);
    capture(event.pointerId);
    notify();
  });

  canvas.addEventListener("pointermove", (event) => {
    const cell = cellFromEvent(event);
    if (drag) {
      const stamp = state.stamps.find((item) => item.id === drag.id);
      if (stamp) {
        stamp.x = Math.max(0, Math.min(GRID - TILE, cell.x - drag.dx));
        stamp.y = Math.max(0, Math.min(GRID - TILE, cell.y - drag.dy));
      }
      return;
    }
    if (painting) {
      // Bresenham-ish: fill the gap between two pointer samples.
      if (lastCell) {
        const steps = Math.max(Math.abs(cell.x - lastCell.x), Math.abs(cell.y - lastCell.y));
        for (let i = 0; i <= steps; i++) {
          const t = steps === 0 ? 0 : i / steps;
          paintCell(
            Math.round(lastCell.x + (cell.x - lastCell.x) * t),
            Math.round(lastCell.y + (cell.y - lastCell.y) * t),
          );
        }
      } else {
        paintCell(cell.x, cell.y);
      }
      lastCell = cell;
    }
  });

  const endStroke = () => {
    drag = null;
    painting = false;
    lastCell = null;
  };
  canvas.addEventListener("pointerup", endStroke);
  canvas.addEventListener("pointercancel", endStroke);
  canvas.addEventListener("pointerleave", () => {
    if (!drag) endStroke();
  });

  /** Compose a full-sheet backdrop from a BACKDROPS recipe. */
  function makeBackdrop(recipe) {
    const img = bgCtx.createImageData(GRID, GRID);
    const data = img.data;
    const horizon = 62;
    const seed = 0x5eed ^ (recipe.label?.length || 7) * 977;
    const rand = mulberry(seed);
    const put = (x, y, [r, g, b], alpha = 1) => {
      if (x < 0 || y < 0 || x >= GRID || y >= GRID) return;
      const i = (y * GRID + x) * 4;
      if (alpha >= 1) {
        data[i] = r;
        data[i + 1] = g;
        data[i + 2] = b;
        data[i + 3] = 255;
      } else {
        data[i] = data[i] * (1 - alpha) + r * alpha;
        data[i + 1] = data[i + 1] * (1 - alpha) + g * alpha;
        data[i + 2] = data[i + 2] * (1 - alpha) + b * alpha;
        data[i + 3] = 255;
      }
    };

    for (let y = 0; y < GRID; y++) {
      for (let x = 0; x < GRID; x++) {
        if (y < horizon) {
          const t = y / (horizon - 1);
          const color = skyColor(recipe, t);
          const dither = (x + y) % 2 === 0 ? 10 : -6;
          put(x, y, color.map((channel) => Math.max(0, Math.min(255, channel + dither))));
        } else {
          const t = (y - horizon) / (GRID - horizon);
          const base = mix(recipe.ground, recipe.groundDark, t * 0.65);
          const speck = rand() < 0.06 ? (rand() < 0.5 ? 14 : -14) : 0;
          put(x, y, base.map((channel) => Math.max(0, Math.min(255, channel + ditherAt(x, y) + speck))));
        }
      }
    }

    // A hard 2px horizon band keeps the pixel-art read.
    for (let x = 0; x < GRID; x++) {
      put(x, horizon, mix(recipe.ground, [0, 0, 0], 0.15));
      put(x, horizon + 1, mix(recipe.groundDark, [0, 0, 0], 0.1));
    }

    if (recipe.deco === "stars") {
      const count = recipe.label === "deep space" ? 90 : 55;
      for (let i = 0; i < count; i++) {
        const x = Math.floor(rand() * GRID);
        const y = Math.floor(rand() * (horizon - 6));
        const bright = rand() < 0.2 ? 1 : 0.55;
        put(x, y, mix(recipe.accent, recipe.top, 1 - bright), 0.9);
        if (rand() < 0.12) {
          put(x + 1, y, recipe.accent, 0.35);
          put(x, y + 1, recipe.accent, 0.35);
        }
      }
      disc(put, 76, 22, 9, mix(recipe.accent, recipe.mid, 0.18));
      for (let i = 0; i < 6; i++) {
        put(72 + Math.floor(rand() * 9), 18 + Math.floor(rand() * 9), mix(recipe.accent, recipe.top, 0.35), 0.6);
      }
    } else if (recipe.deco === "waves") {
      for (let y = horizon + 6; y < GRID; y += 4) {
        for (let x = y % 8; x < GRID; x += 9) {
          put(x, y, mix(recipe.accent, recipe.ground, 0.45), 0.55);
          put(x + 1, y, mix(recipe.accent, recipe.ground, 0.55), 0.4);
        }
      }
      disc(put, 74, 22, 8, mix(recipe.accent, recipe.mid, 0.1));
    } else {
      for (let i = 0; i < 7; i++) {
        const cx = 12 + Math.floor(rand() * 72);
        const cy = 12 + Math.floor(rand() * 26);
        const w = 6 + Math.floor(rand() * 9);
        for (let x = 0; x < w; x++) {
          for (let y = 0; y < 3; y++) {
            if (rand() < 0.15) continue;
            put(cx + x, cy + y, mix([255, 255, 255], recipe.low, 0.25), 0.8);
          }
        }
        put(cx + 1, cy + 3, mix([255, 255, 255], recipe.low, 0.4), 0.5);
      }
      disc(put, 74, 22, 8, recipe.accent);
      disc(put, 74, 22, 3, mix(recipe.accent, [255, 255, 255], 0.5));
    }

    bgCtx.putImageData(img, 0, 0);
  }

  function disc(put, cx, cy, radius, color) {
    for (let y = -radius; y <= radius; y++) {
      for (let x = -radius; x <= radius; x++) {
        if (x * x + y * y > radius * radius) continue;
        put(cx + x, cy + y, color);
      }
    }
  }

  /* ------------------------------------------------------- manga layer */

  const INK = "#12131a";
  const PAPER = "#f7f3ea";

  function wrapLines(text, maxWidth) {
    const words = String(text).split(/\s+/).filter(Boolean);
    const lines = [];
    let line = "";
    for (const word of words) {
      const next = line ? `${line} ${word}` : word;
      if (ctx.measureText(next).width > maxWidth && line) {
        lines.push(line);
        line = word;
      } else {
        line = next;
      }
    }
    if (line) lines.push(line);
    return lines.slice(0, 3);
  }

  function burst(cx, cy) {
    ctx.beginPath();
    for (let i = 0; i < 32; i++) {
      const a = (i / 32) * Math.PI * 2;
      const r = i % 2 === 0 ? 96 + (i % 4) * 8 : 64;
      const x = cx + Math.cos(a) * r * 1.25;
      const y = cy + Math.sin(a) * r * 0.9;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.fillStyle = "rgba(247,243,234,0.94)";
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = INK;
    ctx.stroke();
  }

  function focusLines(cx, cy, dense) {
    const step = dense ? Math.PI / 34 : Math.PI / 20;
    ctx.strokeStyle = dense ? "rgba(18,19,26,0.82)" : "rgba(18,19,26,0.55)";
    for (let i = 0; i < 68; i++) {
      const a = i * step + Math.sin(i * 12.9898) * 0.04;
      const near = 128 + Math.sin(i * 7.13) * 26;
      const far = 900;
      ctx.lineWidth = i % 3 === 0 ? 3 : 1.2;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * near, cy + Math.sin(a) * near);
      ctx.lineTo(cx + Math.cos(a) * far, cy + Math.sin(a) * far);
      ctx.stroke();
    }
  }

  function speedLines() {
    for (let i = 0; i < 26; i++) {
      const y = 30 + ((i * 71) % (SHEET - 60));
      const len = 60 + ((i * 53) % 190);
      const fromLeft = i % 2 === 0;
      const x = fromLeft ? 10 : SHEET - 10 - len;
      ctx.strokeStyle = i % 5 === 0 ? "rgba(247,243,234,0.65)" : "rgba(18,19,26,0.42)";
      ctx.lineWidth = i % 4 === 0 ? 4 : 2;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + len, y);
      ctx.stroke();
    }
  }

  function narration(text) {
    if (!text) return;
    const pad = 9;
    ctx.font = "600 14px Georgia,'Iowan Old Style',Palatino,serif";
    const lines = wrapLines(text, SHEET - 170);
    const width =
      Math.min(SHEET - 60, Math.max(...lines.map((line) => ctx.measureText(line).width)) + pad * 2);
    const height = lines.length * 17 + pad * 2;
    ctx.fillStyle = PAPER;
    ctx.fillRect(18, 18, width, height);
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = INK;
    ctx.strokeRect(18, 18, width, height);
    ctx.fillStyle = INK;
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    lines.forEach((line, index) => ctx.fillText(line, 18 + pad, 18 + pad + index * 17));
  }

  function roundRect(x, y, w, h, r) {
    ctx.beginPath();
    if (typeof ctx.roundRect === "function") {
      ctx.roundRect(x, y, w, h, r);
      return;
    }
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  /** A wrapped speech bubble with a tail aimed at the speaker. */
  function balloon(text, focus) {
    if (!text) return;
    ctx.font = "italic 600 15px Georgia,'Iowan Old Style',Palatino,serif";
    const lines = wrapLines(text, SHEET * 0.46);
    const pad = 14;
    const width = Math.min(
      SHEET - 80,
      Math.max(...lines.map((line) => ctx.measureText(line).width)) + pad * 2,
    );
    const height = lines.length * 19 + pad * 2 - 4;
    // Farthest corner: a bubble hovers over empty sky, never over the hero.
    // Top-left is the caption box, so it is never a candidate.
    const corners = [
      { x: SHEET - width - 26, y: 28 },
      { x: SHEET - width - 26, y: SHEET - height - 30 },
      { x: 26, y: SHEET - height - 30 },
    ];
    const subject = { x: focus.x * CELL, y: focus.y * CELL };
    const away = (spot) => Math.hypot(spot.x + width / 2 - subject.x, spot.y + height / 2 - subject.y);
    const spot = corners.reduce((best, next) => (away(next) >= away(best) ? next : best));
    const center = { x: spot.x + width / 2, y: spot.y + height / 2 };
    const angle = Math.atan2(subject.y - center.y, subject.x - center.x);

    const edge = {
      x: center.x + Math.cos(angle) * (width / 2 - 6),
      y: center.y + Math.sin(angle) * (height / 2 - 3),
    };
    const tip = {
      x: center.x + Math.cos(angle) * (width / 2 + 28),
      y: center.y + Math.sin(angle) * (height / 2 + 32),
    };

    ctx.save();
    ctx.globalAlpha = 0.26;
    ctx.fillStyle = INK;
    roundRect(spot.x + 4, spot.y + 5, width, height, 14);
    ctx.fill();
    ctx.restore();

    ctx.beginPath();
    ctx.moveTo(edge.x + Math.cos(angle + 1.5) * 12, edge.y + Math.sin(angle + 1.5) * 12);
    ctx.lineTo(tip.x, tip.y);
    ctx.lineTo(edge.x + Math.cos(angle - 1.5) * 12, edge.y + Math.sin(angle - 1.5) * 12);
    ctx.closePath();
    ctx.fillStyle = PAPER;
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = INK;
    ctx.stroke();

    roundRect(spot.x, spot.y, width, height, 14);
    ctx.fillStyle = PAPER;
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = INK;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    lines.forEach((line, index) => ctx.fillText(line, center.x, spot.y + pad + 9 + index * 19));
  }

  /** Onomatopoeia: hand-lettered, no bubble, floating over the panel like manga. */
  function sfxWord(text, focus) {
    if (!text) return;
    const subject = { x: focus.x * CELL, y: focus.y * CELL };
    ctx.save();
    ctx.font = "900 46px Impact,Haettenschweiler,'Arial Narrow Bold',sans-serif";
    const width = ctx.measureText(text).width;
    const spots = [
      { x: SHEET - width - 34, y: 58 },
      { x: 34, y: 58 },
      { x: SHEET - width - 34, y: SHEET - 116 },
      { x: 34, y: SHEET - 116 },
    ];
    const away = (spot) => Math.hypot(spot.x + width / 2 - subject.x, spot.y + 20 - subject.y);
    const spot = spots.reduce((best, next) => (away(next) >= away(best) ? next : best));
    ctx.translate(spot.x + width / 2, spot.y + 20);
    ctx.rotate(-0.07);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.lineJoin = "round";
    ctx.lineWidth = 10;
    ctx.strokeStyle = PAPER;
    ctx.strokeText(text, 0, 0);
    ctx.fillStyle = INK;
    ctx.fillText(text, 0, 0);
    ctx.restore();
  }

  /** Screentone: halftone dots around the edge of a dramatic panel. */
  function tone(cx, cy) {
    ctx.fillStyle = "rgba(18,19,26,0.13)";
    for (let y = 14; y < SHEET; y += 7) {
      for (let x = 14; x < SHEET; x += 7) {
        if ((x + y) % 14 !== 0) continue;
        if (Math.hypot(x - cx, y - cy) < 300) continue;
        ctx.fillRect(x, y, 2.2, 2.2);
      }
    }
  }

  /** Quiet beats get weight from the corners, not from speed lines. */
  function vignette() {
    const g = ctx.createRadialGradient(SHEET / 2, SHEET / 2, SHEET * 0.3, SHEET / 2, SHEET / 2, SHEET * 0.72);
    g.addColorStop(0, "rgba(18,19,26,0)");
    g.addColorStop(1, "rgba(18,19,26,0.3)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, SHEET, SHEET);
  }

  function panelBorder() {
    ctx.strokeStyle = INK;
    ctx.lineWidth = 9;
    ctx.strokeRect(4.5, 4.5, SHEET - 9, SHEET - 9);
    ctx.strokeStyle = "rgba(247,243,234,0.7)";
    ctx.lineWidth = 1;
    ctx.strokeRect(10.5, 10.5, SHEET - 21, SHEET - 21);
  }

  function render() {
    const now = performance.now();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, SHEET, SHEET);

    ctx.fillStyle = "#0b0d13";
    ctx.fillRect(0, 0, SHEET, SHEET);

    const frame = state.frame;
    const zoom = frame?.zoom && frame.zoom > 1 ? frame.zoom : 1;
    const focus = frame?.focus || { x: GRID / 2, y: GRID / 2 };
    const shake = frame?.shake || { x: 0, y: 0 };
    // The manga furniture only lands once the panel is actually painted.
    const ready =
      Boolean(frame?.fx) &&
      state.bgRows >= GRID &&
      state.stamps.every((stamp) => stamp.rows >= TILE);

    ctx.save();
    ctx.translate(shake.x, shake.y);
    if (zoom !== 1) {
      ctx.translate(focus.x * CELL, focus.y * CELL);
      ctx.scale(zoom, zoom);
      ctx.translate(-focus.x * CELL, -focus.y * CELL);
    }

    if (state.bgRows > 0) {
      ctx.drawImage(bg, 0, 0, GRID, state.bgRows, 0, 0, SHEET, state.bgRows * CELL);
    }

    if (ready && frame.fx === "impact") burst(focus.x * CELL, focus.y * CELL);

    for (const stamp of state.stamps) {
      if (stamp.rows <= 0) continue;
      const bob = state.motion ? Math.round(Math.sin(now / 460 + (stamp.phase || 0)) * 1.4) : 0;
      const tile = emojiTile(stamp.emoji);
      // Bottom-aligned inside the 16-cell footprint, so a scaled sprite stands
      // on the same ground line as a full-size one.
      const size = TILE * CELL * (stamp.scale || 1);
      const left = stamp.x * CELL + (TILE * CELL - size) / 2;
      const top = (stamp.y + TILE + bob) * CELL - size;
      if (stamp.rows < TILE) {
        ctx.drawImage(tile, 0, 0, TILE, stamp.rows, left, top, size, size * (stamp.rows / TILE));
      } else {
        ctx.drawImage(tile, left, top, size, size);
      }
      if (stamp.id === state.selectedId) {
        ctx.strokeStyle = "rgba(255,255,255,0.75)";
        ctx.setLineDash([3, 3]);
        ctx.lineWidth = 1;
        ctx.strokeRect(left + 0.5, top + 0.5, size - 1, size - 1);
        ctx.setLineDash([]);
      }
    }

    ctx.drawImage(paint, 0, 0, SHEET, SHEET);

    if (state.grid && !frame?.fx) {
      ctx.lineWidth = 1;
      ctx.strokeStyle = "rgba(255,255,255,0.055)";
      ctx.beginPath();
      for (let i = 0; i <= GRID; i += 8) {
        const p = Math.round(i * CELL) + 0.5;
        ctx.moveTo(p, 0);
        ctx.lineTo(p, SHEET);
        ctx.moveTo(0, p);
        ctx.lineTo(SHEET, p);
      }
      ctx.stroke();
    }

    if (state.ghost) {
      ctx.strokeStyle = "rgba(140,255,180,0.55)";
      ctx.setLineDash([2, 4]);
      ctx.lineWidth = 1;
      ctx.strokeRect(state.ghost.x * CELL + 0.5, state.ghost.y * CELL + 0.5, TILE * CELL - 1, TILE * CELL - 1);
      ctx.setLineDash([]);
    }

    ctx.restore();

    if (ready) {
      const fx = frame.fx;
      const cx = focus.x * CELL;
      const cy = focus.y * CELL;
      if (fx === "impact") {
        focusLines(cx, cy, true);
        tone(cx, cy);
      } else if (fx === "focus") focusLines(cx, cy, false);
      else if (fx === "speed") speedLines();
      else if (fx === "quiet") vignette();
      sfxWord(frame.sfx, focus);
      narration(frame.text);
      balloon(frame.balloon, focus);
      panelBorder();
    }

    if (state.cursor?.show) {
      const cx = state.cursor.x * CELL;
      const cy = state.cursor.y * CELL;
      ctx.save();
      ctx.shadowColor = "rgba(0,0,0,0.65)";
      ctx.shadowBlur = 6;
      ctx.fillStyle = "#eaffef";
      ctx.beginPath();
      ctx.arc(cx, cy, 3.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.font = "18px 'Apple Color Emoji','Segoe UI Emoji','Noto Color Emoji',sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("🖌️", cx + 12, cy - 12);
      ctx.restore();
    }
  }

  function loop() {
    render();
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);

  return {
    state,
    GRID,
    setBackdrop(recipe) {
      makeBackdrop(recipe);
      state.bgRows = 0;
      notify();
    },
    revealBackdrop(rows) {
      state.bgRows = Math.max(0, Math.min(GRID, Math.round(rows)));
    },
    addStamp: placeStamp,
    revealStamp(stamp, rows) {
      stamp.rows = Math.max(0, Math.min(TILE, rows));
    },
    clearStamps() {
      state.stamps = [];
      state.selectedId = null;
      notify();
    },
    /** Manga layer for the frame being drawn or played. */
    setFrame(frame) {
      state.frame = frame || null;
    },
    /** Show a finished frame immediately (playback, scrubbing, export). */
    loadFrame(recipe, stamps, frame = null) {
      state.frame = frame || null;
      makeBackdrop(recipe);
      state.bgRows = GRID;
      state.stamps = stamps.map((stamp, index) => ({
        id: nextId++,
        emoji: stamp.emoji,
        x: Math.max(0, Math.min(GRID - TILE, Math.round(stamp.x))),
        y: Math.max(0, Math.min(GRID - TILE, Math.round(stamp.y))),
        scale: Math.max(0.3, Math.min(1.3, Number(stamp.scale) || 1)),
        rows: TILE,
        phase: (index * 0.7) % (Math.PI * 2),
      }));
      state.selectedId = null;
      state.cursor = null;
      state.ghost = null;
      notify();
    },
    setCursor(x, y, show = true) {
      state.cursor = { x, y, show };
    },
    setGhost(ghost) {
      state.ghost = ghost;
    },
    setMotion(on) {
      state.motion = Boolean(on);
    },
    setPendingEmoji(emoji) {
      pending = emoji ? { emoji } : null;
    },
    setGrid(on) {
      state.grid = Boolean(on);
    },
    clear() {
      state.bgRows = 0;
      state.frame = null;
      state.stamps = [];
      state.selectedId = null;
      state.cursor = null;
      state.ghost = null;
      pending = null;
      bgCtx.clearRect(0, 0, GRID, GRID);
      paintCtx.clearRect(0, 0, GRID, GRID);
      notify();
    },
    hitTest,
  };
}

function ditherAt(x, y) {
  return (x + y) % 2 === 0 ? 8 : -5;
}

function mix(a, b, t) {
  const k = Math.max(0, Math.min(1, t));
  return [
    Math.round(a[0] + (b[0] - a[0]) * k),
    Math.round(a[1] + (b[1] - a[1]) * k),
    Math.round(a[2] + (b[2] - a[2]) * k),
  ];
}

function skyColor(recipe, t) {
  if (t < 0.55) return mix(recipe.top, recipe.mid, t / 0.55);
  return mix(recipe.mid, recipe.low, (t - 0.55) / 0.45);
}

/** Small deterministic PRNG so a recipe always paints the same sky. */
function mulberry(seed) {
  let a = seed >>> 0;
  return function next() {
    a += 0x6d2b79f5;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
