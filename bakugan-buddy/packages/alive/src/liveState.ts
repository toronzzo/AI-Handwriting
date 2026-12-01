/**
 * Live state for chat: a truthful, plain snapshot of what Preyas actually
 * senses right now. This is the "speak from reality, not a script" line.
 *
 * The values come from the AliveController frame (skill, mood, pose, notice);
 * they are written by the room each tick and read when a chat turn is built.
 * Nothing here invents a state: when a value is missing or not sensed, the
 * line simply does not claim it.
 */
import type { SkillId } from "./types.ts";
import type { Mood } from "../../mood/src/index.ts";

/** The subset of a live frame that matters for words. Everything optional. */
export type LiveState = {
  skill?: SkillId | null;
  mood?: Mood | null;
  noticedPlayer?: boolean;
  playerMoving?: boolean;
  hubDistance?: number | null;
  hurry?: boolean;
  scanning?: boolean;
  sleeping?: boolean;
  /** Summarises motion for speech: rolling / hopping / still. Optional. */
  motion?: string | null;
};

const SKILL_WORDS: Record<SkillId, string> = {
  "idle-roll": "resting",
  follow: "staying with you",
  explore: "looking around my room",
  sleep: "resting",
};

const MOOD_WORDS: Record<Mood, string> = {
  neutral: "calm",
  happy: "happy",
  excited: "excited",
  angry: "upset",
  sad: "low",
  surprised: "surprised",
  thinking: "thinking",
  listening: "listening",
  battle: "focused",
};

/**
 * Build one honest sentence from what is actually sensed. Returns "" when
 * there is nothing to say (no frame yet, or all values unknown). The line is
 * kept short so it never crowds the persona or the summary.
 */
export function formatStateLine(state: LiveState | null | undefined): string {
  if (!state) return "";
  const parts: string[] = [];

  const mood = state.mood ? MOOD_WORDS[state.mood] ?? state.mood : null;
  if (!state.sleeping) {
    if (mood) parts.push(`I feel ${mood}`);
    const skill = state.skill ? SKILL_WORDS[state.skill] : null;
    if (skill) parts.push(skill);
    if (state.motion) parts.push(state.motion);
    if (state.scanning) parts.push("scanning the room");
    if (state.hurry) parts.push("rushing to catch up");
  } else {
    parts.push("resting with my eyes closed");
  }

  if (state.noticedPlayer) {
    parts.push(state.playerMoving ? "I see you, and you are moving" : "I see you");
  }

  if (parts.length === 0) return "";
  return `Right now${parts.length > 0 ? " " : ""}${parts.join(". ")}.`;
}

/** A short, plain label of the current live state for the chat line. */
export function describeState(state: LiveState | null | undefined): string {
  return formatStateLine(state);
}
