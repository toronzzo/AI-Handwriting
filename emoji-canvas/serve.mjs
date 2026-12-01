/**
 * Serve the canvas and, optionally, let a local model plan scenes and stories.
 *
 *   node emoji-canvas/serve.mjs
 *   LLM_URL=http://127.0.0.1:8080/v1/chat/completions node emoji-canvas/serve.mjs
 *
 * With no model running, /api/plan and /api/story answer 503 and the browser
 * falls back to the local lexicon planner, so the app always draws something.
 *
 * The model never sees 3000 emoji: it receives a ~36 item shortlist retrieved
 * from the same Unicode index, and may only use glyphs from that shortlist.
 * That is the whole "understand the emoji vocabulary" trick.
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BACKDROPS, createLexicon } from "./src/lexicon.js";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
// Some shells export PORT=0; treat that (and junk) as "pick the default".
const PORT = Number(process.env.PORT) || 8799;
const HOST = process.env.HOST || "127.0.0.1";
const LLM_URL = process.env.LLM_URL || "http://127.0.0.1:8080/v1/chat/completions";
const LLM_MODEL = process.env.LLM_MODEL || "";

const lexicon = createLexicon(JSON.parse(fs.readFileSync(path.join(ROOT, "data/lexicon.json"), "utf8")));
const GRID = 96;
const TILE = 16;

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
};

function sendJson(res, code, body) {
  res.writeHead(code, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "access-control-allow-origin": "*",
  });
  res.end(JSON.stringify(body));
}

function serveFile(res, pathname) {
  const rel = decodeURIComponent(pathname === "/" ? "/index.html" : pathname);
  const file = path.normalize(path.join(ROOT, rel));
  if (file !== ROOT && !file.startsWith(ROOT + path.sep)) {
    sendJson(res, 403, { error: "outside the app folder" });
    return;
  }
  fs.readFile(file, (error, data) => {
    if (error) {
      sendJson(res, 404, { error: "not found" });
      return;
    }
    res.writeHead(200, {
      "content-type": TYPES[path.extname(file).toLowerCase()] || "application/octet-stream",
      "cache-control": "no-cache",
      "access-control-allow-origin": "*",
    });
    res.end(data);
  });
}

async function readBody(req, limit = 16 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error("body too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function readPrompt(req, res) {
  let prompt = "";
  try {
    const body = JSON.parse(await readBody(req));
    prompt = String(body?.prompt || "").trim().slice(0, 240);
  } catch {
    sendJson(res, 400, { error: "expected JSON { prompt }" });
    return null;
  }
  if (!prompt) {
    sendJson(res, 400, { error: "empty prompt" });
    return null;
  }
  return prompt;
}

function paletteLines(palette) {
  return palette.map((entry) => `${entry.emoji} ${entry.name}`).join("\n");
}

/** Wide palette for asks that match no keyword at all (Unicode has no glyph
 *  for plenty of things). The model then composes from what does exist. */
const FALLBACK_GLYPHS = ["❤️", "🔥", "🌹", "💋", "🛌", "🌙", "✨", "🍑", "💏", "😘", "🕯️", "🍷", "🚿", "💘", "😍", "🌃", "🎶", "🫦"];

function paletteFor(prompt) {
  const palette = lexicon.retrieve(prompt, 36);
  if (palette.length) return palette;
  return FALLBACK_GLYPHS.map((glyph) => lexicon.lookup(glyph)).filter(Boolean);
}

function sceneShape() {
  return `{"title":"short name","backdrop":"${Object.keys(BACKDROPS).join(" | ")}","stamps":[{"emoji":"🐉","x":40,"y":38}],"caption":"🐉🔥"}`;
}

const COMMON_RULES = [
  `The canvas is a ${GRID}x${GRID} grid of pixels. Every emoji is stamped as a ${TILE}x${TILE} tile.`,
  "Use ONLY emoji from the palette you are given.",
  "x and y are integers 0 to 80; x,y is the tile's top-left corner.",
  "Keep tiles at least 18 cells apart so they do not overlap.",
  "backdrop must be one of the listed keys.",
  "Answer with JSON only, no prose and no code fence.",
];

function buildPlanPrompt(prompt, palette) {
  return {
    system: [
      "You compose tiny pixel-art scenes out of emoji tiles.",
      ...COMMON_RULES,
      "Answer in exactly this shape:",
      sceneShape(),
      "Use 3 to 7 stamps. Put the main subject near x=40,y=38; props near the edges or on the ground (y between 46 and 70).",
      "caption is the emoji sequence in the order they should be drawn.",
    ].join("\n"),
    user: `Ask: ${prompt}\n\nPalette (the only allowed glyphs):\n${paletteLines(palette)}`,
  };
}

function buildStoryPrompt(prompt, palette) {
  return {
    system: [
      "You storyboard a very short wordless cartoon, 2 to 4 frames, made of emoji tiles.",
      ...COMMON_RULES,
      "Answer in exactly this shape:",
      `{"title":"short name","frames":[{"backdrop":"${Object.keys(BACKDROPS).join(" | ")}","stamps":[{"emoji":"🐉","x":40,"y":38}],"caption":"🐉🌅"}]}`,
      "Each frame has 2 to 6 stamps and its own backdrop and caption.",
      "The main subject must appear in every frame near x=40,y=38; add 1 to 3 other stamps (props, scenery, effects) so a frame is never just one tile.",
      "Keep each character the same emoji across frames, and move it 4 to 14 cells between frames so playback reads as animation.",
      "Frame 1 establishes the setting, the middle frame changes something, the last frame resolves it.",
    ].join("\n"),
    user: `Story ask: ${prompt}\n\nPalette (the only allowed glyphs):\n${paletteLines(palette)}`,
  };
}

async function callModel(system, user) {
  const upstream = await fetch(LLM_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: LLM_MODEL || "local",
      temperature: 0.7,
      max_tokens: 1200,
      stream: false,
      // The local Qwen3 thinks by default and spends the whole budget on
      // reasoning; disabled thinking is what makes it actually answer JSON.
      chat_template_kwargs: { enable_thinking: false },
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
    }),
    signal: AbortSignal.timeout(60_000),
  });
  if (!upstream.ok) throw new Error(`model answered ${upstream.status}`);
  const data = await upstream.json();
  const message = data?.choices?.[0]?.message ?? {};
  return String(message.content || message.reasoning_content || "");
}

/** Pull the first JSON object out of a reply. */
function extractJson(text) {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}

function clampInt(value, min, max) {
  const number = Math.round(Number(value));
  if (!Number.isFinite(number)) return min;
  return Math.max(min, Math.min(max, number));
}

function tidyStamps(stamps, allowed, limit) {
  return (Array.isArray(stamps) ? stamps : [])
    .filter((stamp) => stamp && typeof stamp.emoji === "string" && allowed.has(stamp.emoji))
    .slice(0, limit)
    .map((stamp) => ({
      emoji: stamp.emoji,
      x: clampInt(stamp.x, 0, GRID - TILE),
      y: clampInt(stamp.y, 0, GRID - TILE),
    }));
}

function parseScene(raw, allowed) {
  if (!raw || typeof raw !== "object") return null;
  const stamps = tidyStamps(raw.stamps, allowed, 7);
  if (stamps.length < 1) return null;
  return {
    title: String(raw.title || "untitled").slice(0, 60),
    backdrop: BACKDROPS[raw.backdrop] ? raw.backdrop : "day",
    stamps,
    caption: String(raw.caption || stamps.map((stamp) => stamp.emoji).join("")).slice(0, 80),
  };
}

async function plan(req, res) {
  const prompt = await readPrompt(req, res);
  if (!prompt) return;
  const palette = paletteFor(prompt);
  if (!palette.length) {
    sendJson(res, 400, { error: "no emoji matched that ask" });
    return;
  }
  const allowed = new Set(palette.map((entry) => entry.emoji));
  let reply;
  try {
    const { system, user } = buildPlanPrompt(prompt, palette);
    reply = await callModel(system, user);
  } catch (error) {
    sendJson(res, 503, { error: `no model: ${error.message}`, mode: "unavailable" });
    return;
  }
  const scene = parseScene(extractJson(reply), allowed);
  if (!scene) {
    sendJson(res, 502, { error: "model did not return a usable scene" });
    return;
  }
  sendJson(res, 200, { ...scene, mode: "llm" });
}

async function story(req, res) {
  const prompt = await readPrompt(req, res);
  if (!prompt) return;
  const palette = paletteFor(prompt);
  if (!palette.length) {
    sendJson(res, 400, { error: "no emoji matched that ask" });
    return;
  }
  const allowed = new Set(palette.map((entry) => entry.emoji));
  let reply;
  try {
    const { system, user } = buildStoryPrompt(prompt, palette);
    reply = await callModel(system, user);
  } catch (error) {
    sendJson(res, 503, { error: `no model: ${error.message}`, mode: "unavailable" });
    return;
  }

  const raw = extractJson(reply);
  const frames = (Array.isArray(raw?.frames) ? raw.frames : [])
    .slice(0, 4)
    .map((frame) => {
      const stamps = tidyStamps(frame?.stamps, allowed, 6);
      if (stamps.length < 1) return null;
      return {
        backdrop: BACKDROPS[frame?.backdrop] ? frame.backdrop : "day",
        stamps,
        caption: String(frame?.caption || stamps.map((stamp) => stamp.emoji).join("")).slice(0, 80),
      };
    })
    .filter(Boolean);

  if (frames.length < 2) {
    sendJson(res, 502, { error: "model did not return a usable story" });
    return;
  }
  sendJson(res, 200, {
    title: String(raw?.title || prompt).slice(0, 60),
    frames,
    mode: "llm",
  });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);
  if (url.pathname === "/api/health" && (req.method === "GET" || req.method === "HEAD")) {
    // The Preyas app polls this from the Canvas tab to decide between the
    // embedded canvas and a "not running" card.
    sendJson(res, 200, { ok: true, glyphs: lexicon.count, unicode: lexicon.meta.unicode, planner: "local" });
    return;
  }
  if (url.pathname === "/api/plan" || url.pathname === "/api/story") {
    if (req.method !== "POST") {
      sendJson(res, 405, { error: "POST only" });
      return;
    }
    const handler = url.pathname === "/api/plan" ? plan : story;
    handler(req, res).catch((error) => sendJson(res, 500, { error: error.message }));
    return;
  }
  if (req.method !== "GET" && req.method !== "HEAD") {
    sendJson(res, 405, { error: "method not allowed" });
    return;
  }
  serveFile(res, url.pathname);
});

server.listen(PORT, HOST, () => {
  console.log(`emoji-canvas · http://${HOST}:${PORT}/`);
  console.log(`vocabulary · ${lexicon.count} glyphs · Unicode ${lexicon.meta.unicode}`);
  console.log(`planner    · local lexicon, plus ${LLM_URL}`);
});
