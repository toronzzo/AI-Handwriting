import assert from "node:assert/strict";
import test from "node:test";
import { HEALED_SERVICES, createHealer } from "./heal.mjs";

function controller(readings) {
  const calls = [];
  return {
    calls,
    // The last reading repeats, so a test can say "and it stays that way".
    status: async () => (readings.length > 1 ? readings.shift() : readings[0]),
    restart: async (name) => {
      calls.push(name);
      return { ok: true, restarting: name };
    },
  };
}

const row = (name, patch = {}) => ({ name, running: true, health: true, available: true, ...patch });
const healthy = (patch = {}) => ({ ok: true, services: [row("llama", patch), row("kiwix", patch), row("brain", patch)] });

test("the brain never tries to restart itself", () => {
  assert.deepEqual(HEALED_SERVICES, ["llama", "kiwix"]);
  assert.ok(!HEALED_SERVICES.includes("brain"));
});

test("one bad reading is a blip, the second is a death", async () => {
  const power = controller([
    { ok: true, services: [row("llama", { running: false }), row("kiwix")] },
    { ok: true, services: [row("llama", { running: false }), row("kiwix")] },
  ]);
  const healer = createHealer({ power, now: () => 1000 });
  const first = await healer.tick();
  assert.deepEqual(first.restarted, []);
  assert.deepEqual(first.down, ["llama"]);
  const second = await healer.tick();
  assert.deepEqual(second.restarted, ["llama"]);
  assert.deepEqual(power.calls, ["llama"]);
});

test("a healthy service is left alone, and a recovered one resets its count", async () => {
  const power = controller([
    { ok: true, services: [row("llama"), row("kiwix", { running: false })] },
    { ok: true, services: [row("llama"), row("kiwix", { running: false })] },
  ]);
  const healer = createHealer({ power, now: () => 1000 });
  const first = await healer.tick();
  const second = await healer.tick();
  assert.deepEqual(first.restarted, [], "one bad reading is a blip");
  assert.deepEqual(second.restarted, ["kiwix"]);
  assert.deepEqual(power.calls, ["kiwix"]);

  const flapping = controller([
    { ok: true, services: [row("llama", { running: false }), row("kiwix")] },
    { ok: true, services: [row("llama"), row("kiwix")] },
    { ok: true, services: [row("llama", { running: false }), row("kiwix")] },
  ]);
  const watch = createHealer({ power: flapping, now: () => 1000 });
  await watch.tick();
  await watch.tick();
  const third = await watch.tick();
  assert.deepEqual(third.down, ["llama"]);
  assert.deepEqual(third.restarted, [], "the healthy reading reset llama's miss count");
  assert.deepEqual(flapping.calls, []);
});

test("a just-restarted service is not restarted again during the cooldown", async () => {
  const status = { ok: true, services: [row("llama", { running: false }), row("kiwix")] };
  const power = controller([status]);
  let clock = 1000;
  const healer = createHealer({ power, now: () => clock, cooldownMs: 60_000 });
  await healer.tick();
  await healer.tick();
  assert.deepEqual(power.calls, ["llama"]);
  clock += 30_000;
  await healer.tick();
  await healer.tick();
  assert.deepEqual(power.calls, ["llama"], "still cooling down");
  clock += 60_000;
  await healer.tick();
  await healer.tick();
  assert.deepEqual(power.calls, ["llama", "llama"], "the cooldown expired and it tried again");
});

test("a service that is not set up is reported but never restarted", async () => {
  const power = controller([
    { ok: true, services: [row("llama", { running: false, available: false, detail: "no model file" }), row("kiwix")] },
  ]);
  const healer = createHealer({ power, now: () => 1000 });
  const first = await healer.tick();
  const second = await healer.tick();
  assert.deepEqual(first.down, ["llama"]);
  assert.deepEqual(second.restarted, []);
  assert.deepEqual(power.calls, []);
});

test("a missing controller service is down, and a broken controller is not a restart storm", async () => {
  const power = controller([{ ok: true, services: [row("kiwix")] }]);
  const healer = createHealer({ power, now: () => 1000 });
  await healer.tick();
  const second = await healer.tick();
  assert.deepEqual(second.down, ["llama"]);
  assert.deepEqual(second.restarted, ["llama"]);

  const broken = controller([{ ok: false, services: [], error: "controller failed" }]);
  const quiet = createHealer({ power: broken, now: () => 1000 });
  const result = await quiet.tick();
  assert.deepEqual(result.restarted, []);
  assert.match(result.note, /controller/);
  assert.deepEqual(broken.calls, []);
});

test("a restart that the controller refuses is not reported as a success", async () => {
  const power = {
    status: async () => ({ ok: true, services: [row("llama", { running: false }), row("kiwix")] }),
    restart: async () => ({ ok: false, error: "no controller" }),
  };
  const lines = [];
  const healer = createHealer({ power, now: () => 1000, log: (line) => lines.push(line) });
  await healer.tick();
  const second = await healer.tick();
  assert.deepEqual(second.restarted, []);
  assert.match(lines.join("\n"), /could not restart llama/);
});
