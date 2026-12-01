/**
 * Bringing a dead service back without being asked.
 *
 * The brain can restart the model and the offline library because it is still
 * alive to do it. It cannot restart itself: the process that would answer the
 * restart request is the one that is gone. That case belongs to the Desktop
 * launcher and its LaunchAgent, so this module watches only what it can bring
 * back and says nothing about the brain.
 *
 * Two rules keep a flapping service from being hammered: a restart needs
 * `after` consecutive bad readings (one blip is not a death), and a service
 * that was just restarted is left alone for `cooldownMs` so it has time to
 * finish starting. A service the controller says is not set up is never
 * restarted - there is nothing to start.
 */
export const HEALED_SERVICES = ["llama", "kiwix"];
export const HEAL_AFTER_MISSES = 2;
export const HEAL_COOLDOWN_MS = 10 * 60_000;

export function createHealer({
  power,
  services = HEALED_SERVICES,
  after = HEAL_AFTER_MISSES,
  cooldownMs = HEAL_COOLDOWN_MS,
  now = () => Date.now(),
  log = () => {},
} = {}) {
  if (!power || typeof power.status !== "function" || typeof power.restart !== "function") {
    throw new TypeError("createHealer needs a power controller");
  }
  const misses = new Map();
  const attempts = new Map();

  return {
    /** One reading. Returns what was down and what it tried to bring back. */
    async tick() {
      const stamp = Number(now());
      const status = await power.status();
      const rows = Array.isArray(status?.services) ? status.services : [];
      if (!rows.length) {
        return { down: [], restarted: [], note: status?.error || "the controller did not report any services" };
      }
      const down = [];
      const restarted = [];
      for (const name of services) {
        const row = rows.find((service) => service.name === name);
        const dead = !row || row.running !== true || row.health === false;
        if (!dead) {
          misses.delete(name);
          continue;
        }
        down.push(name);
        if (row && row.available === false) continue;
        const count = (misses.get(name) || 0) + 1;
        misses.set(name, count);
        if (count < after) continue;
        if (attempts.has(name) && stamp - attempts.get(name) < cooldownMs) continue;
        attempts.set(name, stamp);
        misses.delete(name);
        const result = await power.restart(name);
        if (result?.ok) {
          restarted.push(name);
          log(`heal: restarted ${name} after ${count} down check${count === 1 ? "" : "s"}`);
        } else {
          log(`heal: could not restart ${name}: ${result?.error || "no answer"}`);
        }
      }
      return { down, restarted };
    },
  };
}
