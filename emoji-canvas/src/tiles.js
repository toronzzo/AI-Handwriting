/**
 * Emoji -> pixel tile.
 *
 * The whole trick of the canvas: an emoji is not text here, it is a sprite.
 * We draw the glyph large, box-filter it down to TILE x TILE cells, drop the
 * anti-aliased fringe, and snap every surviving pixel to a coarse palette.
 * The result is real pixel art that keeps the emoji's silhouette and colour.
 */

export const TILE = 16;
/** Coarse palette: each channel snaps to 5 levels, like a 1980s sprite. */
const STEP = 51;

export const snap = (value) => Math.round(value / STEP) * STEP;

const cache = new Map();

let factory = null;

function makeCanvas(size) {
  if (typeof document !== "undefined") {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size;
    return canvas;
  }
  // Node (tests): a tiny stub is enough for the maths below.
  return factory(size);
}

export function __setCanvasFactory(fn) {
  factory = fn;
  cache.clear();
}

/** The 16x16 sprite for an emoji, built once and reused. */
export function emojiTile(emoji) {
  const hit = cache.get(emoji);
  if (hit) return hit;

  const S = TILE * 4;
  const hi = makeCanvas(S);
  const hctx = hi.getContext("2d", { willReadFrequently: true });
  hctx.clearRect(0, 0, S, S);
  hctx.textAlign = "center";
  hctx.textBaseline = "middle";
  hctx.font = `${Math.floor(S * 0.9)}px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji","Twemoji Mozilla",sans-serif`;
  hctx.fillText(emoji, S / 2, S * 0.52);

  const src = hctx.getImageData(0, 0, S, S).data;
  const out = makeCanvas(TILE);
  const octx = out.getContext("2d");
  const img = octx.createImageData(TILE, TILE);
  const block = S / TILE;

  for (let ty = 0; ty < TILE; ty++) {
    for (let tx = 0; tx < TILE; tx++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let alpha = 0;
      for (let y = 0; y < block; y++) {
        for (let x = 0; x < block; x++) {
          const i = ((ty * block + y) * S + (tx * block + x)) * 4;
          const a = src[i + 3];
          r += src[i] * a;
          g += src[i + 1] * a;
          b += src[i + 2] * a;
          alpha += a;
        }
      }
      const coverage = alpha / (255 * block * block);
      const o = (ty * TILE + tx) * 4;
      if (coverage < 0.34) {
        img.data[o + 3] = 0;
        continue;
      }
      img.data[o] = snap(r / alpha);
      img.data[o + 1] = snap(g / alpha);
      img.data[o + 2] = snap(b / alpha);
      img.data[o + 3] = 255;
    }
  }
  octx.putImageData(img, 0, 0);
  cache.set(emoji, out);
  return out;
}

/**
 * Every glyph as one downloadable sprite sheet, in chunks so a 1,900-tile
 * sheet does not freeze the page while it rasterizes.
 */
export async function emojiSheet(entries, options = {}) {
  const columns = options.columns || 48;
  const scale = options.scale || 2;
  const pad = 2;
  const cell = TILE * scale + pad;
  const rows = Math.ceil(entries.length / columns);
  const canvas = document.createElement("canvas");
  canvas.width = columns * cell;
  canvas.height = rows * cell;
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingEnabled = false;
  ctx.fillStyle = "#0b0d13";
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  for (let i = 0; i < entries.length; i++) {
    const x = (i % columns) * cell;
    const y = Math.floor(i / columns) * cell;
    ctx.drawImage(emojiTile(entries[i].emoji), x, y, TILE * scale, TILE * scale);
    if (i % 48 === 47) {
      options.onProgress?.((i + 1) / entries.length);
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }
  options.onProgress?.(1);
  return { canvas, columns, cell, scale };
}

/** Share of a tile that is opaque: near 1 means a full-bleed scene, not a sprite. */
const coverageCache = new Map();
export function emojiCoverage(emoji) {
  const hit = coverageCache.get(emoji);
  if (hit !== undefined) return hit;
  const tile = emojiTile(emoji);
  const data = tile.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, TILE, TILE).data;
  let ink = 0;
  for (let i = 3; i < data.length; i += 4) if (data[i] > 0) ink += 1;
  const coverage = ink / (TILE * TILE);
  coverageCache.set(emoji, coverage);
  return coverage;
}

/** Transparent rows under a sprite, so ground props can stand on the horizon. */
const baselineCache = new Map();
export function emojiBaseline(emoji) {
  const hit = baselineCache.get(emoji);
  if (hit !== undefined) return hit;
  const tile = emojiTile(emoji);
  const data = tile.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, TILE, TILE).data;
  let bottom = TILE - 1;
  outer: for (let y = TILE - 1; y >= 0; y--) {
    for (let x = 0; x < TILE; x++) {
      if (data[(y * TILE + x) * 4 + 3] > 0) {
        bottom = y;
        break outer;
      }
    }
  }
  const margin = TILE - 1 - bottom;
  baselineCache.set(emoji, margin);
  return margin;
}

/** Share the sprite cache across tabs of the same emoji. */
export function tilePreview(emoji, scale = 3) {
  const tile = emojiTile(emoji);
  const canvas = makeCanvas(TILE);
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(tile, 0, 0);
  return canvas.toDataURL();
}
