/**
 * Build the browser lexicon from official Unicode data.
 *
 *   node emoji-canvas/build-lexicon.mjs
 *
 * Sources (Unicode License v3):
 *   emoji-test.txt   Unicode 18  https://www.unicode.org/Public/emoji/latest/emoji-test.txt
 *   CLDR 49 keywords already compiled into
 *   bakugan-buddy/brain-server/lib/emoji/emoji-data.json
 *
 * The compiled dataset only keeps 1,935 "base" glyphs, so the full list of
 * fully-qualified sequences (skin tones, gendered and multi-person variants)
 * is read from emoji-test.txt here. Keywords are inherited from the base
 * glyph, plus the qualifier words of the variant name ("light", "skin",
 * "tone", "woman", ...).
 *
 * Output: emoji-canvas/data/lexicon.json
 *   { unicode, cldr, license, source, count, bases, rows }
 *   rows: [[emoji, name, "a|b|c" keywords, groupLetter, baseFlag]]
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(HERE, "../bakugan-buddy/brain-server/lib/emoji/emoji-data.json");
const OUT = path.join(HERE, "data/lexicon.json");
const EMOJI_TEST_URL = "https://www.unicode.org/Public/emoji/latest/emoji-test.txt";

const GROUP = {
  "Smileys & Emotion": "s",
  "People & Body": "p",
  "Animals & Nature": "a",
  "Food & Drink": "f",
  "Travel & Places": "t",
  Activities: "c",
  Objects: "o",
  Symbols: "y",
  Flags: "g",
};

const VS = /[\uFE0E\uFE0F]/g;
const SKIN = /[\u{1F3FB}-\u{1F3FF}]/gu;
const norm = (emoji) => String(emoji).replace(VS, "").replace(SKIN, "");

const data = JSON.parse(fs.readFileSync(SRC, "utf8"));
const baseRows = (data.rows || []).filter((row) => Array.isArray(row) && typeof row[0] === "string" && row[0]);
const baseByName = new Map();
const baseExact = new Map();
for (const row of baseRows) {
  if (!baseByName.has(norm(row[0]))) baseByName.set(norm(row[0]), row);
  baseExact.set(String(row[0]).replace(VS, ""), row);
}

async function readEmojiTest() {
  if (process.env.EMOJI_TEST) return fs.readFileSync(process.env.EMOJI_TEST, "utf8");
  const local = path.join(HERE, "data/emoji-test.txt");
  if (fs.existsSync(local)) return fs.readFileSync(local, "utf8");
  const res = await fetch(EMOJI_TEST_URL);
  if (!res.ok) throw new Error(`${EMOJI_TEST_URL} -> ${res.status}`);
  const text = await res.text();
  fs.mkdirSync(path.dirname(local), { recursive: true });
  fs.writeFileSync(local, text);
  return text;
}

function qualifierTokens(name) {
  const [, after] = String(name).split(":");
  if (!after) return [];
  return after
    .split(/[^A-Za-z0-9]+/)
    .map((word) => word.toLowerCase())
    .filter((word) => word.length >= 3 && word !== "tone" && word !== "type");
}

function keywordsFor(emoji, name) {
  const base = baseByName.get(norm(emoji));
  const words = [];
  for (const word of String(base?.[2] || "").split("|").filter(Boolean)) if (!words.includes(word)) words.push(word);
  for (const word of qualifierTokens(name)) if (!words.includes(word)) words.push(word);
  return words.slice(0, 14).join("|");
}

async function main() {
  const text = await readEmojiTest();
  const version = text.match(/^# Version:\s*(\S+)/m);
  const rows = [];
  const seen = new Set();
  let group = "";

  for (const line of text.split("\n")) {
    if (line.startsWith("# group:")) {
      group = line.slice("# group:".length).trim();
      continue;
    }
    if (!line.includes("; fully-qualified")) continue;
    const match = line.slice(line.indexOf("#") + 1).trim().match(/^(\S+)\s+E[\d.]+\s+(.+)$/);
    if (!match) continue;
    const emoji = match[1];
    const name = match[2].trim();
    const exact = String(emoji).replace(VS, "");
    if (seen.has(exact)) continue;
    seen.add(exact);
    const ownRow = baseExact.get(exact);
    const displayName = ownRow ? String(ownRow[1]) : name;
    rows.push([emoji, displayName, keywordsFor(emoji, name), GROUP[group] || "o", ownRow ? 1 : 0]);
  }

  if (rows.length < 3900) throw new Error(`expected >= 3900 fully-qualified emoji, got ${rows.length}`);

  const payload = {
    unicode: version ? version[1] : "18.0",
    cldr: data.cldr || "49",
    license: data.license || "Unicode-3.0",
    source: "unicode.org emoji-test.txt + CLDR keywords",
    count: rows.length,
    bases: rows.filter((row) => row[4]).length,
    rows,
  };

  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(payload) + "\n");
  const bytes = fs.statSync(OUT).size;
  console.log(
    `wrote ${payload.count} emoji (${payload.bases} base) -> ${path.relative(process.cwd(), OUT)} (${(bytes / 1024).toFixed(0)} KB)`,
  );
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
