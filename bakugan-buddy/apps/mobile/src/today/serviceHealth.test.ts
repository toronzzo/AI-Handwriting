/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import type { PowerStatus } from "../settings/power.ts";
import {
  BRAIN_HELP,
  DEMO_TAG,
  TODAY_SERVICE_LABELS,
  demoTagText,
  problemText,
  retryNote,
  serviceProblems,
} from "./serviceHealth.ts";

function status(services: PowerStatus["services"]): PowerStatus {
  return { ok: true, checkedAt: "", services, autostart: { installed: false, supported: true } };
}

const row = (name: string, patch: Partial<PowerStatus["services"][number]> = {}): PowerStatus["services"][number] => ({
  name,
  label: name,
  port: 1,
  running: true,
  health: true,
  available: true,
  ...patch,
});

test("a healthy Mac has nothing to say", () => {
  const problems = serviceProblems({ status: status([row("llama"), row("kiwix"), row("brain")]), reachable: true });
  assert.deepEqual(problems, []);
});

test("a stopped model and a silent library are both named", () => {
  const problems = serviceProblems({
    status: status([row("llama", { running: false }), row("kiwix", { health: false }), row("brain")]),
    reachable: true,
  });
  assert.deepEqual(problems.map((problem) => problem.name), ["llama", "kiwix"]);
  assert.equal(problems[0].label, "Model");
  assert.equal(problems[1].label, "Offline library");
  assert.equal(problemText(problems[0]), "Model is down — stopped.");
  assert.equal(problemText(problems[1]), "Offline library is down — not answering.");
  assert.ok(problems.every((problem) => problem.retryable));
});

test("an unreachable brain is the one thing the app can know, and Retry only looks", () => {
  const problems = serviceProblems({ status: null, reachable: false });
  assert.equal(problems.length, 1);
  assert.equal(problems[0].name, "brain");
  assert.match(problemText(problems[0]), /^The brain is down — the Mac did not answer\.$/);
  assert.equal(problems[0].retryable, false);
  assert.equal(retryNote(problems[0]), `Checking the brain again. ${BRAIN_HELP}`);
});

test("the brain is never restarted by the app, even when the report lists it down", () => {
  const problems = serviceProblems({ status: status([row("llama"), row("kiwix"), row("brain", { running: false })]), reachable: true });
  assert.deepEqual(problems.map((problem) => problem.name), ["brain"]);
  assert.equal(problems[0].retryable, false);
});

test("a service the Mac cannot set up is named but not offered a restart", () => {
  const problems = serviceProblems({
    status: status([row("llama", { running: false, available: false, detail: "no model file" }), row("kiwix"), row("brain")]),
    reachable: true,
  });
  assert.equal(problems.length, 1);
  assert.equal(problems[0].retryable, false);
  assert.match(retryNote(problems[0]), /cannot restart/);
});

test("a controller that cannot report anything still says so honestly", () => {
  const problems = serviceProblems({
    status: { ok: false, checkedAt: "", services: [], autostart: { installed: false, supported: true }, error: "controller failed" },
    reachable: true,
  });
  assert.equal(problems.length, 1);
  assert.equal(problems[0].name, "brain");
  assert.match(problemText(problems[0]), /could not report its services/);
});

test("demo numbers are labelled, and real ones are not", () => {
  assert.equal(demoTagText(true), DEMO_TAG);
  assert.match(DEMO_TAG, /DEMO/);
  assert.match(DEMO_TAG, /NOT LIVE/);
  assert.equal(demoTagText(false), "");
});
