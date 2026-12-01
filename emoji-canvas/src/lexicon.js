/**
 * The emoji vocabulary.
 *
 * Every glyph is a token with a name and CLDR keywords, so "understand 3000
 * emojis" is an index problem, not a training problem: match the user's words
 * against names/keywords, hand the model a short palette, and it picks from
 * that palette. The same trick is used server-side in
 * bakugan-buddy/brain-server/lib/emoji.mjs.
 *
 * This module is DOM-free so serve.mjs can import it in Node.
 */

const STOP = new Set([
  "the", "and", "for", "with", "that", "this", "from", "into", "about", "just",
  "draw", "paint", "make", "make me", "please", "pixel", "pixels", "canvas",
  "image", "picture", "scene", "show", "give", "want", "some", "very", "like",
  "here", "there", "then", "when", "what", "where", "which", "who", "how", "why",
  "can", "could", "would", "should", "your", "you", "our", "his", "her", "its",
  "are", "was", "were", "been", "being", "have", "has", "had", "does", "did",
  "not", "but", "all", "any", "out", "one", "two", "three", "much", "more",
  "emoji", "emojis", "small", "little", "real", "time", "style", "style",
]);

/** Sky/ground recipes, keyed by the mood word found in the prompt. */
export const BACKDROPS = {
  day: {
    top: [116, 186, 255], mid: [176, 220, 255], low: [226, 241, 255],
    ground: [88, 148, 74], groundDark: [64, 118, 58], accent: [255, 236, 140],
    deco: "clouds", label: "clear day",
  },
  sunset: {
    top: [74, 58, 122], mid: [232, 112, 108], low: [255, 194, 124],
    ground: [92, 62, 60], groundDark: [68, 44, 46], accent: [255, 242, 176],
    deco: "clouds", label: "sunset",
  },
  night: {
    top: [10, 14, 40], mid: [26, 34, 78], low: [56, 64, 122],
    ground: [32, 38, 50], groundDark: [22, 26, 36], accent: [255, 248, 206],
    deco: "stars", label: "night",
  },
  space: {
    top: [6, 6, 20], mid: [24, 14, 50], low: [54, 26, 88],
    ground: [18, 14, 34], groundDark: [12, 10, 24], accent: [255, 255, 255],
    deco: "stars", label: "deep space",
  },
  sea: {
    top: [140, 208, 255], mid: [92, 176, 236], low: [64, 146, 214],
    ground: [38, 108, 168], groundDark: [26, 84, 138], accent: [255, 250, 220],
    deco: "waves", label: "open water",
  },
  forest: {
    top: [166, 220, 190], mid: [198, 234, 198], low: [228, 244, 214],
    ground: [56, 112, 58], groundDark: [40, 88, 48], accent: [255, 230, 142],
    deco: "clouds", label: "forest",
  },
  snow: {
    top: [176, 206, 238], mid: [214, 232, 250], low: [240, 248, 255],
    ground: [234, 242, 252], groundDark: [206, 220, 238], accent: [255, 255, 255],
    deco: "stars", label: "snowfield",
  },
  city: {
    top: [8, 10, 24], mid: [36, 20, 62], low: [118, 40, 110],
    ground: [16, 16, 28], groundDark: [10, 10, 20], accent: [122, 242, 255],
    deco: "stars", label: "night city",
  },
  lava: {
    top: [36, 12, 14], mid: [96, 26, 18], low: [198, 74, 26],
    ground: [46, 22, 20], groundDark: [30, 14, 14], accent: [255, 196, 88],
    deco: "stars", label: "lava field",
  },
};

const INTENT_WORDS = [
  ["space", ["space", "galaxy", "cosmos", "cosmic", "planet", "mars", "moonbase", "astronaut", "rocket", "orbit"]],
  ["night", ["night", "midnight", "dark", "moon", "star", "stars", "dream", "sleep", "owl", "firework", "fireworks", "lantern", "lanterns", "festival"]],
  ["sunset", ["sunset", "sunrise", "dusk", "dawn", "evening", "orange", "warm", "desert"]],
  ["sea", ["sea", "ocean", "water", "beach", "island", "wave", "waves", "ship", "fish", "boat", "rain"]],
  ["forest", ["forest", "jungle", "woods", "tree", "trees", "garden", "flower", "spring", "leaf", "plant"]],
  ["snow", ["snow", "winter", "ice", "frozen", "cold", "arctic", "penguin"]],
  ["lava", ["lava", "volcano", "fire", "flame", "hell", "inferno", "burn"]],
  ["city", ["city", "neon", "cyberpunk", "street", "building", "skyline", "tokyo", "town"]],
];

/** Words that are useful for choosing a backdrop but are not emoji subjects. */
const DECO_WORDS = new Set([
  "a", "an", "the", "at", "on", "in", "of", "with", "and", "near", "under", "over",
  "very", "big", "small", "tiny", "bright", "dark", "colorful", "colourful",
]);

const isPicto = /[\p{Extended_Pictographic}\p{Regional_Indicator}]/u;

/** Emoji clusters in a string, including ZWJ, flags, keycaps and skin tones. */
export function glyphs(text) {
  const out = [];
  if (typeof Intl !== "undefined" && typeof Intl.Segmenter === "function") {
    const seg = new Intl.Segmenter("en", { granularity: "grapheme" });
    for (const part of seg.segment(String(text ?? ""))) {
      if (isPicto.test(part.segment)) out.push(part.segment);
    }
    return out;
  }
  for (const char of String(text ?? "")) if (isPicto.test(char)) out.push(char);
  return out;
}

function tokensOf(text) {
  return String(text ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter((word) => word.length >= 3 && !STOP.has(word));
}

function firstWords(name, n = 2) {
  return name.toLowerCase().split(/\s+/).slice(0, n).join(" ");
}

export function createLexicon(payload) {
  const rows = Array.isArray(payload?.rows) ? payload.rows : Array.isArray(payload) ? payload : [];
  const entries = rows.map((row, id) => ({
    id,
    emoji: row[0],
    name: String(row[1] || row[0]),
    keywords: String(row[2] || "").split("|").filter(Boolean),
    group: String(row[3] || "?"),
    // Base glyphs are the ones a prompt plans with; skin-tone and gendered
    // variants are still searchable and drawable from the picker.
    base: row[4] !== 0,
    // Name words are what the thing *is*; keywords are what it is near.
    // A name hit must outrank a keyword hit or "beach" beats "snowman".
    nameTokens: new Set(),
  }));

  const byEmoji = new Map();
  const byToken = new Map();
  const byPhrase = new Map();

  for (const entry of entries) {
    if (!byEmoji.has(entry.emoji)) byEmoji.set(entry.emoji, entry);
    for (const token of tokensOf(entry.name)) entry.nameTokens.add(token);
    const tokens = new Set();
    const phrases = new Set();
    for (const piece of [entry.name, ...entry.keywords]) {
      const lower = String(piece).toLowerCase();
      for (const token of tokensOf(lower)) tokens.add(token);
      const phrase = lower.replace(/[^a-z0-9]+/g, " ").trim();
      if (phrase.includes(" ") && phrase.length >= 5 && phrase.length <= 40) phrases.add(phrase);
    }
    for (const token of tokens) {
      let list = byToken.get(token);
      if (!list) byToken.set(token, (list = []));
      list.push(entry.id);
    }
    for (const phrase of phrases) {
      let list = byPhrase.get(phrase);
      if (!list) byPhrase.set(phrase, (list = []));
      list.push(entry.id);
    }
  }

  function posting(token) {
    const direct = byToken.get(token);
    if (direct) return direct;
    if (token.length > 3 && token.endsWith("s")) return byToken.get(token.slice(0, -1)) || [];
    return [];
  }

  /** Top emoji for a prompt, spread across Unicode groups so it is not all faces. */
  function retrieve(text, limit = 12) {
    const scores = new Map();
    const words = tokensOf(text).filter((word) => !DECO_WORDS.has(word));
    for (const word of words) {
      for (const id of posting(word)) {
        const entry = entries[id];
        const named =
          entry.nameTokens.has(word) || entry.nameTokens.has(word.replace(/s$/, ""));
        scores.set(id, (scores.get(id) || 0) + (named ? 12 : 5));
      }
    }
    const padded = ` ${String(text ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").replace(/\s+/g, " ").trim()} `;
    if (padded.trim()) {
      for (const [phrase, ids] of byPhrase) {
        if (!padded.includes(` ${phrase} `)) continue;
        for (const id of ids) scores.set(id, (scores.get(id) || 0) + 9);
      }
    }
    for (const glyph of glyphs(text)) {
      const entry = byEmoji.get(glyph);
      if (entry) scores.set(entry.id, (scores.get(entry.id) || 0) + 80);
    }

    const ranked = [...scores.entries()]
      .sort((a, b) => {
        if (b[1] !== a[1]) return b[1] - a[1];
        const diff = entries[a[0]].name.length - entries[b[0]].name.length;
        return diff !== 0 ? diff : a[0] - b[0];
      })
      .map(([id]) => id);

    const chosen = [];
    const perGroup = new Map();
    const seenNames = new Set();
    const chosenTokens = [];
    for (const id of ranked) {
      const entry = entries[id];
      const groupCount = perGroup.get(entry.group) || 0;
      const stem = firstWords(entry.name);
      if (groupCount >= 2 || seenNames.has(stem)) continue;
      // "astronaut" already drawn -> skip "man astronaut" and "dragon face"
      // next to "dragon": a candidate whose name is a superset of one we
      // already have is the same subject in a costume.
      const tokens = new Set(tokensOf(entry.name));
      const redundant = chosenTokens.some(
        (kept) => kept.size > 0 && [...kept].every((token) => tokens.has(token)),
      );
      if (redundant) continue;
      perGroup.set(entry.group, groupCount + 1);
      seenNames.add(stem);
      chosenTokens.push(entry.nameTokens);
      chosen.push(entry);
      if (chosen.length >= limit) break;
    }
    return chosen;
  }

  function backdropFor(text) {
    const words = [...new Set(tokensOf(text))];
    // "snowy" and "climbing" are the words people actually write, so a hint
    // matches a word it starts ("snow" -> snowy, "fire" -> fireworks).
    const hits = (hint) =>
      words.some((word) => word === hint || (hint.length >= 4 && word.startsWith(hint)));
    let best = "day";
    let bestHits = 0;
    for (const [key, hints] of INTENT_WORDS) {
      let count = 0;
      for (const hint of hints) if (hits(hint)) count += 1;
      if (count > bestHits) {
        best = key;
        bestHits = count;
      }
    }
    return best;
  }

  function lookup(emoji) {
    return byEmoji.get(emoji) || null;
  }

  return {
    entries,
    count: entries.length,
    bases: entries.filter((entry) => entry.base).length,
    meta: {
      unicode: payload?.unicode || "",
      cldr: payload?.cldr || "",
      license: payload?.license || "",
      source: payload?.source || "",
    },
    retrieve,
    backdropFor,
    lookup,
  };
}

/**
 * A local plan, used when no LLM endpoint answers. It is deliberately simple:
 * the highest scoring glyph becomes the subject, the rest become props on a
 * fixed composition of positions, and the prompt picks the sky.
 */
/** Things that belong in the sky rather than on the ground line. */
const SKY_PROP = /sun|moon|cloud|star|sky|rain|snowflake|bird|plane|rocket|balloon|kite|rainbow|lightning|firework|sparkle|comet|ufo/i;
export const isSkyProp = (name) => SKY_PROP.test(String(name || ""));

/**
 * Compose a panel the way a manga establishing shot reads: the subject stands
 * on the horizon line, props sit on the ground or float in the sky, and only a
 * handful of them are used so the silhouette stays legible.
 */
export function planLocally(lexicon, prompt) {
  const picks = lexicon.retrieve(prompt, 4);
  const horizon = 62;
  // Hero on the horizon line; props park in the corners so the silhouette reads.
  // A tile carries a little transparent margin, so ground stamps sit 3 cells
  // lower than the horizon to make their feet touch the grass line.
  // Keep x inside 10..70: a zoomed panel sees roughly rows/columns 8..88.
  const ground = [[40, horizon - 16], [66, horizon - 13], [14, horizon - 13], [26, horizon - 12], [60, horizon - 15]];
  const sky = [[12, 12], [62, 8], [40, 5], [70, 24], [10, 28]];
  const used = { ground: 0, sky: 0 };
  const stamps = picks.map((entry, index) => {
    const lane = isSkyProp(entry.name) ? "sky" : "ground";
    const slots = lane === "sky" ? sky : ground;
    const [x, y] = index === 0 ? [40, horizon - 16] : slots[Math.min(used[lane] + 1, slots.length - 1)];
    if (index > 0) used[lane] += 1;
    return {
      emoji: entry.emoji,
      name: entry.name,
      x: clamp(x + (index > 0 ? Math.round((Math.random() - 0.5) * 4) : 0), 0, 80),
      y: clamp(y + (index > 0 ? Math.round((Math.random() - 0.5) * 4) : 0), 0, 80),
    };
  });
  return {
    title: String(prompt || "").trim().slice(0, 60) || "untitled",
    backdrop: lexicon.backdropFor(prompt),
    stamps,
    caption: stamps.map((stamp) => stamp.emoji).join(""),
    mode: picks.length ? "local" : "empty",
  };
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}
