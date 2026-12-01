/**
 * The storyboard.
 *
 * A prompt is a cast list, not a story. This turns a beat chain into panels
 * that read in order — place, cast, action, reaction — and fills every panel
 * the way a manga artist would: sky, terrain behind the cast, the cast on the
 * ground line, foreground clutter, and the feeling the beat implies. Emoji do
 * four jobs at once here (place, character, motion, emotion) instead of one
 * noun per frame.
 */

import { isSkyProp } from "./lexicon.js";
import { TILE, emojiBaseline, emojiCoverage } from "./tiles.js";

/** Row a standing sprite's ink rests on. */
export const GROUND = 62;
const SHEET_CELLS = 96;
const MAX_BEATS = 12;
export const MAX_FRAMES = 24;

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

/**
 * What an artist puts in a place: sky first, then ground clutter. The painted
 * backdrop already owns the sun, moon and starfield, so the sky list holds only
 * things that move — clouds, birds, snow, embers.
 */
const PLACE = {
  day: { sky: ["☁️", "🕊️", "☁️"], ground: ["🌳", "🌷", "🌾", "🪨"] },
  sunset: { sky: ["☁️", "🕊️"], ground: ["🌾", "🌳", "🪨", "🌸"] },
  night: { sky: ["✨", "✨"], ground: ["🌲", "🪨", "🍂", "🌲"] },
  snow: { sky: ["❄️", "❄️"], ground: ["🌲", "⛄", "🪨", "🌲"] },
  sea: { sky: ["☁️", "🕊️"], ground: ["🐚", "🐟", "🌊", "🐟"] },
  forest: { sky: ["☁️", "🦋", "🕊️"], ground: ["🌲", "🌳", "🍄", "🌸"] },
  city: { sky: ["✨", "🕊️"], ground: ["🏮", "🚦", "🏢", "🌃"] },
  lava: { sky: ["✨", "🔥"], ground: ["🪨", "🔥", "🌋", "🔥"] },
  space: { sky: ["✨", "☄️"], ground: ["🪨", "🌑", "🪨"] },
};

/** The beat's emotion, drawn above the subject's head. */
const FEELING = [
  [/sleep|nap|yawn|tired|doze|rest/i, "💤"],
  [/attack|fight|kick|punch|bite|claw|threat|anger|angry/i, "💢"],
  [/meet|greet|thank|friend|invite|teach|talk|say|ask/i, "💬"],
  [/climb|carry|lift|push|pull|run|chase|heavy/i, "💦"],
  [/fly|jump|leap|launch|dash|ride|flee/i, "💨"],
  [/bird|sing|song|dawn|music|whistle/i, "🎶"],
  [/surprise|wake|sudden|shock|startle/i, "❗"],
  [/firework|festival|lantern|celebrat|party/i, "✨"],
  [/love|heart|hug|kiss|kind/i, "💛"],
  [/scared|fear|danger|dark|snow|storm/i, "💧"],
];

/** Time and place line, the way a caption box opens a chapter. */
const CLOCK = {
  day: "Morning.",
  sunset: "Dusk.",
  night: "Nightfall.",
  snow: "First snow.",
  sea: "Offshore.",
  forest: "Deep in the trees.",
  city: "Neon quarter.",
  lava: "At the crater's edge.",
  space: "Above the world.",
};

/** One line of dialogue per beat, so the panels have voices, not labels. */
const LINE = [
  [/serve|noodle|cook|feed|eat|ramen|tea/i, "Eat it while it's hot."],
  [/meet|greet|old man|wise|stranger|teacher/i, "So you came after all."],
  [/climb|mountain|summit|snow|peak/i, "Higher. Keep going."],
  [/dawn|bird|morning|wake|sunrise/i, "Listen — the birds."],
  [/attack|leopard|wolf|tiger|threat|enemy/i, "Back off."],
  [/kick|punch|strike|hit|fight|defeat|beat/i, "Ha!"],
  [/lantern|firework|festival|celebrat|party/i, "Look up!"],
  [/fly|run|escape|chase|dash/i, "Faster!"],
  [/sleep|nap|dream|tired/i, "Five more minutes…"],
];

const FALLBACK_LINE = ["…", "You saw that, right?", "Well then."];

const SFX = [
  [/(kick|punch|hit|strike|slam|smash|defeat)/i, "BAM"],
  [/(attack|bite|claw|fight|battle|threat)/i, "SLASH"],
  [/(firework|explod|blast|boom)/i, "BOOM"],
  [/(climb|heave|lift|carry)/i, "HEAVE"],
  [/(run|dash|chase|escape)/i, "DASH"],
  [/(fly|jump|leap|launch)/i, "WHOOSH"],
  [/(bird|flap|wing)/i, "FLAP"],
];

const ACTION = /kick|punch|hit|strike|attack|fight|battle|slam|crash|explod|smash|defeat|bite|claw|threat|firework|burst/i;

/** A face emoji is a reaction, not a character: keep it out of the cast. */
const FACE = /face$|^face|zzz|speech balloon|thought balloon|anger symbol|sweat droplets|speech bubble/i;
const MOTION = /climb|run|fly|chase|escape|ride|travel|jump|leap|dash|sprint|swim|launch|fall/i;

export function splitBeats(text) {
  return String(text || "")
    .split(/\s*(?:->|→|\|)\s*/)
    .map((part) => part.trim())
    .filter(Boolean)
    .slice(0, MAX_BEATS);
}

function sentence(text) {
  const clean = String(text || "").trim().replace(/\s+/g, " ");
  if (!clean) return "";
  const capped = clean[0].toUpperCase() + clean.slice(1);
  return /[.!?…]$/.test(capped) ? capped : `${capped}.`;
}

const pickFrom = (table, beat) => {
  for (const [pattern, value] of table) if (pattern.test(beat)) return value;
  return "";
};

const feelingFor = (beat) => pickFrom(FEELING, beat);
const lineFor = (beat) => pickFrom(LINE, beat);
const sfxFor = (beat) => pickFrom(SFX, beat);

function effectFor(beat) {
  if (ACTION.test(beat)) return "impact";
  if (MOTION.test(beat)) return "speed";
  return "quiet";
}

/**
 * One stamp. `bottom` is the row the sprite's ink should sit on, and `x` is the
 * left edge of its 16-cell box; the box is bottom-aligned around the ink.
 */
function make(lexicon, emoji, x, bottom, scale = 1) {
  const base = emojiBaseline(emoji) || 0;
  const size = TILE * scale;
  return {
    emoji,
    name: lexicon.lookup(emoji)?.name || "",
    x: Math.round(clamp(x, 0, SHEET_CELLS - TILE)),
    y: Math.round(clamp(bottom - size + base * scale, 0, SHEET_CELLS - TILE)),
    scale: Math.round(scale * 100) / 100,
  };
}

/**
 * Fill a panel. Back to front: sky, terrain behind the cast, the cast on the
 * ground line, foreground clutter, then the beat's emotion and sparks. Terrain
 * slots are skipped when they would land on a character.
 */
function compose(lexicon, { mood, cast, feeling, fx, close }) {
  const place = PLACE[mood] || PLACE.day;
  const stamps = [];
  const usable = (list) => list.filter((emoji) => emojiCoverage(emoji) <= 0.7);
  const put = (emoji, x, bottom, scale) => stamps.push(make(lexicon, emoji, x, bottom, scale));

  const castSpots = close
    ? cast.length > 1
      ? [30, 54]
      : [40]
    : cast.length === 1
      ? [42]
      : cast.length === 2
        ? [24, 64]
        : [16, 42, 68];
  const castX = cast.slice(0, 3).map((_, i) => castSpots[i] ?? 42);
  const clear = (x, gap = 14) => castX.every((cx) => Math.abs(cx - x) >= gap);

  const sky = usable(place.sky).slice(0, close ? 2 : 5);
  const skySpots = [[10, 30], [64, 22], [34, 12], [74, 34], [22, 10], [84, 26]];
  // Nothing in the sky goes below 0.55: smaller than that a cloud reads as a
  // smudge instead of a cloud.
  sky.forEach((emoji, i) => put(emoji, skySpots[i][0], skySpots[i][1], i % 2 ? 0.55 : 0.7));

  const back = usable(place.ground).slice(0, close ? 1 : 3);
  const backSpots = [[72, 60], [6, 60], [56, 62], [30, 61], [84, 60], [44, 61]];
  let slot = 0;
  for (const emoji of back) {
    while (slot < backSpots.length && !clear(backSpots[slot][0])) slot += 1;
    if (slot >= backSpots.length) break;
    put(emoji, backSpots[slot][0], backSpots[slot][1], slot === 0 ? 1 : 0.55);
    slot += 1;
  }

  // A mid row fills the band between the horizon and the reader.
  const midSpots = [[4, 68, 0.8], [50, 66, 0.55], [86, 70, 0.8], [32, 67, 0.5]];
  let mid = 0;
  for (const emoji of usable(place.ground).slice(1, 4)) {
    while (mid < midSpots.length && !clear(midSpots[mid][0], 16)) mid += 1;
    if (mid >= midSpots.length) break;
    const [x, bottom, scale] = midSpots[mid];
    put(emoji, x, bottom, scale);
    mid += 1;
  }

  // The hero is drawn a little over tile size: a 16-cell emoji of a person is
  // mostly face, and half a cell more makes the protagonist readable.
  cast.slice(0, 3).forEach((entry, i) => put(entry.emoji, castX[i] ?? 42, GROUND, i === 0 ? 1.15 : 0.92));

  // Foreground sits low and slightly larger, so the near ground is not empty.
  if (!close) {
    const near = usable(place.ground).slice(-2).concat(["🌿", "🍃"]).slice(0, 4);
    const nearSpots = [[8, 86, 0.68], [84, 82, 0.6], [44, 90, 0.75], [64, 88, 0.55]];
    near.forEach((emoji, i) => {
      const [x, bottom, scale] = nearSpots[i];
      put(emoji, x, bottom, scale);
    });
  }

  if (feeling) put(feeling, (castX[0] ?? 42) + 9, GROUND - 12, 0.55);
  if (fx !== "quiet") {
    put("✨", (castX[0] ?? 42) - 7, GROUND - 3, 0.45);
    put("✨", (castX[1] ?? 50) + 9, GROUND - 1, 0.4);
  }

  const hero = stamps.find((stamp) => (stamp.scale || 1) >= 0.9) || stamps[0];
  return { stamps, focus: { x: clamp((hero?.x ?? 40) + TILE / 2, 12, 84), y: GROUND - 8 } };
}

/** A beat the vocabulary has nothing for still gets a panel: same place, new line. */
function repeatPanel(previous, beat, index) {
  return {
    ...previous,
    text: sentence(beat),
    balloon: lineFor(beat) || FALLBACK_LINE[index % FALLBACK_LINE.length],
    sfx: "",
    fx: "wide",
    zoom: 1.2,
    stamps: previous.stamps.map((stamp) => ({
      ...stamp,
      x: clamp(stamp.x + (index % 2 ? 4 : -4), 0, SHEET_CELLS - TILE),
    })),
  };
}

export function buildStory(lexicon, prompt) {
  const text = String(prompt || "").trim();
  let beats = splitBeats(text);
  if (!beats.length) beats = ["a small dragon at sunset"];

  const frames = [];
  let lead = null;
  // The place follows the beat that names one, so a chain can travel from a
  // daylit kitchen to a night mountainside instead of sitting in one hour.
  let mood = lexicon.backdropFor(text);

  beats.forEach((beat, index) => {
    const hinted = lexicon.backdropFor(beat);
    if (hinted !== "day") mood = hinted;

    const picks = lexicon
      .retrieve(beat, 6)
      .filter((entry) => emojiCoverage(entry.emoji) <= 0.7 && !isSkyProp(entry.name));
    // Prefer a real subject: "sleepy face" or "ZZZ" is a mood, not a player.
    const characters = picks.filter((entry) => !FACE.test(entry.name));
    const pool = characters.length ? characters : picks;
    if (!pool.length) {
      const previous = frames[frames.length - 1];
      if (previous) frames.push(repeatPanel(previous, beat, index));
      return;
    }

    const hero = pool[0];
    if (!lead) lead = hero;
    const cast = [hero];
    // A partner who shares the hero's nouns is the same subject twice ("old
    // man" next to "old woman"), so skip those.
    const nouns = (name) => new Set(String(name).toLowerCase().split(/\s+/).filter((word) => word.length > 2));
    const heroNouns = nouns(hero.name);
    const partner = pool.find(
      (entry) =>
        entry.emoji !== hero.emoji && ![...nouns(entry.name)].some((word) => heroNouns.has(word)),
    );
    if (partner) cast.push(partner);
    if (lead.emoji !== hero.emoji && !cast.some((entry) => entry.emoji === lead.emoji)) cast.push(lead);

    const feeling = feelingFor(beat);
    const fx = effectFor(beat);
    const caption = cast.map((entry) => entry.emoji).join("");

    const wide = compose(lexicon, { mood, cast, feeling, fx: "wide", close: false });
    frames.push({
      backdrop: mood,
      stamps: wide.stamps,
      caption,
      text: index === 0 ? `${CLOCK[mood] || ""} ${sentence(beat)}`.trim() : sentence(beat),
      balloon: fx === "quiet" ? lineFor(beat) : "",
      sfx: "",
      fx: "wide",
      zoom: 1.15,
      focus: wide.focus,
    });

    // The second panel is the reaction: who got hit, who said it, who moved.
    const focusCast = fx === "impact" && cast[1] ? [cast[1], cast[0]] : cast;
    const close = compose(lexicon, { mood, cast: focusCast, feeling, fx, close: true });
    frames.push({
      backdrop: mood,
      stamps: close.stamps,
      caption,
      text: "",
      // A quiet close-up stays wordless: the vignette and the face carry it.
      balloon: "",
      sfx: fx === "quiet" ? "" : sfxFor(beat) || "!",
      fx,
      zoom: fx === "quiet" ? 1.28 : 1.4,
      focus: close.focus,
    });
  });

  if (!frames.length) return repeatPanel({ backdrop: mood, stamps: [], caption: "" }, text, 0);

  return {
    title: sentence(beats[0]).slice(0, 60),
    frames: frames.slice(0, MAX_FRAMES),
    mode: "local",
  };
}
