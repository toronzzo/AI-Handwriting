# Emoji Canvas

A 96×96 sheet of squares. You ask for a story; the agent stamps emoji as 16×16
pixel tiles, frame by frame, while you watch — then cuts the frames into a tiny
wordless **manga**: panels, narration boxes, speech balloons, focus lines and
impact bursts.

Run it:

```bash
node emoji-canvas/serve.mjs      # http://127.0.0.1:8799/
# optional: back the director with a local model
LLM_URL=http://127.0.0.1:8080/v1/chat/completions node emoji-canvas/serve.mjs
```

No install, no build step. The vocabulary is prebuilt at `data/lexicon.json`:
**all 3,963 fully-qualified emoji** of Unicode 18, including skin-tone, gendered,
multi-person and flag sequences (1,923 of them are the base glyphs a prompt
plans with). Names come from `emoji-test.txt`; keywords from CLDR 49 via
`bakugan-buddy/brain-server/lib/emoji/emoji-data.json`. Rebuild with
`node emoji-canvas/build-lexicon.mjs` — it reuses `data/emoji-test.txt` if
present, otherwise downloads it once.

## The idea, made concrete

Three layers, each small enough to swap out:

1. **A vocabulary, not a trained model.** Every emoji is a token with a name and
   keyword list. Retrieval scores the ask against those words and returns a
   short palette. That is the whole "understand 3000 emoji" step — the same
   trick `brain-server/lib/emoji.mjs` already uses for chat. Fine-tuning comes
   later, if at all: an index is instant, explainable and free.
2. **A scene DSL.** `{ title, frames: [{ backdrop, stamps: [{ emoji, x, y }], caption }] }`.
   A story is a list of frames; a single drawing is a story of one. The LLM (or
   the local planner) only ever writes that JSON. `/api/plan` and `/api/story`
   validate every glyph against the shortlist they were given and clamp every
   coordinate.
3. **A streamed op log.** The agent walks the plan and emits ops — `backdrop`,
   `move`, `stamp`, `reveal row 1…16` — with timing between them. That is what
   "real time" means here, and it is the seam for a socket transport.

## Drawing with emoji

`src/tiles.js` renders each glyph large, box-filters it down to 16×16, drops the
anti-aliased fringe and snaps every survivor to a 5-level-per-channel palette.
An emoji becomes a real sprite: hard squares, limited colour, silhouette intact.
Sprites are stamped into a 16×16 block of the grid and revealed row by row, so
it looks drawn rather than pasted.

## Manga grammar

Animation cannot reach Pixar here, so the storytelling leans on the manga
vocabulary instead — still images that the eye connects:

- **Two panels per beat.** A wide panel establishes the place and carries the
  beat's words in a narration box; an action panel is a close-up of the hero,
  pushed in 1.45×, with the verb's effect and sound effect (`BAM`, `SLASH`,
  `WHOOSH`, `HEAVE`).
- **Panel furniture.** A heavy inked border, a narration box, a speech balloon
  with a tail, radial focus lines (集中線), horizontal speed lines and a jagged
  impact burst behind the subject.
- **Camera.** Every panel has a `zoom` and a `focus` cell; the establishing
  panel pushes in 1.12×, action panels 1.45×, so the 16-pixel subject still
  reads at panel size.
- **Composition.** Every panel is built back to front: moving sky (clouds,
  birds, snow, embers), terrain behind the cast, the cast on the horizon line,
  a mid row and foreground clutter at 0.55–0.75 scale, then the beat's emotion
  above the hero's head. A wide panel carries 12–17 stamps; a close-up 6–11. The
  painted backdrop owns the sun and moon, so those are never stamped twice.
  Sprites are aligned by their inked baseline, not their tile box, so feet touch
  the grass; full-bleed emoji (🎆, 🌌) are skipped because they paste as a
  square; and the story's protagonist stays in every wide panel even on another
  character's beat.
- **Story grammar.** Each beat becomes an establishing panel with a caption
  ("Nightfall. A sleepy panda serves noodles.") and, when the beat is quiet, one
  line of dialogue in a speech bubble; then a reaction panel — impact with
  burst, tone and lettered SFX for violence, speed lines for travel, a wordless
  vignetted close-up for everything else. The place follows the beat that names
  one, so a chain travels from night to dawn to snow instead of sitting in one
  hour.

## Stories

- Chain beats with `→` (or `->` / `|`): `a dragon wakes up → it flies over the city → fireworks`.
- One ask becomes four panels of the same cast — wide, rush-in, impact, hold — each moved a few cells, so playback reads as motion.
- A chain runs up to 12 beats, drawn as 24 panels, so a seven-beat chain is a short rather than a loop.
- With a model behind `LLM_URL`, `/api/story` storyboards the whole arc in one
  call: same character emoji across frames, 4–14 cells of movement, a change and
  a resolution.
- Playback holds each frame for 1.5 s and adds a one-cell bob, which is what
  makes a still sheet feel like a cartoon.

## Movable, and yours

- Drag a tile to move it; alt/right-click removes it.
- Click empty pixels to paint with the brush swatches; painting lives in its own
  layer, so the agent never covers it.
- "Add any emoji" searches all 3,963 sequences (or accepts a pasted glyph),
  then stamps where you click.

## Taking it with you

- **PNG frame** — the current frame at 2× device resolution.
- **story .json** — `{ title, sheet, frames: [{ backdrop, stamps, caption, manga }] }`,
  where `manga` carries `{ fx, text, balloon, zoom, focus }`, enough to replay
  the panels elsewhere.
- **emoji sheet** — every one of the 3,963 emoji rasterized into a single
  1632×2822 sprite sheet (48 columns, 32 px cells). One image, all tiles.
- **all emoji .json** — the full catalog as data: glyph, name, keywords, Unicode
  group and whether it is a base glyph. `data/lexicon.json` is the same list in
  compact form and is served at `/data/lexicon.json`.
- **animation .webm** — records the story's frames off the canvas with
  `MediaRecorder` (VP9) and downloads a playable clip, ~0.9 s per panel. The
  manga border, narration and balloon are drawn on the canvas, so they are in
  the video; only the strip caption is DOM.

## Where to take it

- **Swap the director.** Any endpoint returning the scene/story JSON works; set
  `LLM_URL` to llama.cpp, Ollama, or a hosted model.
- **Bigger vocabulary, smaller tiles.** `TILE` in `src/tiles.js` and `GRID` in
  `src/scene.js` are the only knobs. 24×24 reads better for people and animals;
  8×8 turns the canvas into an abstract mosaic.
- **Real sprites instead of font glyphs.** Rasterize once into a sheet at build
  time (Twemoji/Noto PNGs) and output stops depending on the OS emoji font.
- **Audio and timing.** Frames already carry a duration slot in the JSON; add
  beats, holds and a caption track to get closer to a cartoon.
- **Multiplayer / remote agent.** The op log is serializable; send the same ops
  over a websocket and every client replays them.
- **Learn the composition.** Log `(prompt → story JSON)` pairs and fine-tune a
  small model. The DSL is the training format.

## Limits

- Tile quality depends on the system emoji font; the rasterizer is per-tile, not
  a curated sprite set.
- The local planner is keyword composition: fine for a demo, not for nuance, and
  a beat with no vocabulary match keeps the previous cast. Props can be literal
  (a kick pulls in a kick scooter).
- Effects are canned per verb, not storyboarded: one impact panel per beat, no
  true page layouts, no speech text beyond the sound effect.
- Playback is hard cuts plus a bob — no tweening, no persistence, no sync.
