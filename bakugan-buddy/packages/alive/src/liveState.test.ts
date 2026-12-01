import assert from "node:assert/strict";
import { test } from "node:test";
import { formatStateLine, type LiveState } from "./liveState.ts";
import { setLiveState, toModelMessages } from "./chatTurn.ts";

test("formatStateLine says nothing when there is no state", () => {
  assert.equal(formatStateLine(null), "");
  assert.equal(formatStateLine(undefined), "");
  assert.equal(formatStateLine({}), "");
});

test("formatStateLine describes rest and calm truthfully", () => {
  const line = formatStateLine({ skill: "idle-roll", mood: "neutral" });
  assert.match(line, /I feel calm/);
  assert.match(line, /resting/);
  assert.ok(!line.includes("battle"), "no scripted battle language");
});

test("formatStateLine claims notice only when sensed", () => {
  const seen = formatStateLine({ skill: "follow", mood: "happy", noticedPlayer: true, playerMoving: true });
  assert.match(seen, /I see you/);
  const unseen = formatStateLine({ skill: "follow", mood: "happy", noticedPlayer: false });
  assert.ok(!unseen.includes("I see you"), "must not claim to see when not noticed");
});

test("formatStateLine keeps motion honest and never invents a skill", () => {
  const rolling = formatStateLine({ mood: "excited", motion: "rolling around" });
  assert.match(rolling, /rolling around/);
  assert.ok(!rolling.includes("resting"), "no skill means no skill word");
});

test("setLiveState feeds a truth line into the next chat turn", () => {
  setLiveState({ skill: "idle-roll", mood: "thinking", noticedPlayer: false });
  const messages = toModelMessages([], "", "hello");
  assert.match(messages[0].content, /Right now/);
  assert.match(messages[0].content, /I feel thinking/);
  assert.equal(messages[messages.length - 1].content, "hello");
  setLiveState(null);
  assert.ok(!toModelMessages([], "", "hi")[0].content.includes("Right now"), "clearing state removes the line");
});

test("the live state line never changes the user turn or the persona", () => {
  setLiveState({ mood: "happy", skill: "explore" });
  const messages = toModelMessages([], "remembered memory", "real user text");
  assert.equal(messages[messages.length - 1].content, "real user text");
  assert.match(messages[0].content, /remembered memory/);
  assert.match(messages[0].content, /You are Preyas/);
  setLiveState(null);
});

test("describeState is a stable alias of formatStateLine", async () => {
  const { describeState } = await import("./liveState.ts");
  assert.equal(describeState({ mood: "sad" }), formatStateLine({ mood: "sad" }));
});
