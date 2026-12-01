/**
 * The router hook shared by every Preyas OS slice. proxy.mjs calls
 * handleOsRoute once, right after the pairing/auth gate, and never needs
 * another change: later slices only add routes inside this file.
 */
import { PREYAS_CHAT_PERSONA } from "../../../packages/alive/src/persona.ts";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { asMs, appendEvent, crisisLine, dayKey, makeId, readEvents, readSettings, summarizeDay } from "./events.mjs";
import { createSendMemory, confirmLine, logParsedEvents, normalizeSentence, undoEvents } from "./eventsConfirm.mjs";
import { parseEvents } from "./eventsParse.mjs";
import { focusEvent, moodEvent, questEvent, rpgToday, waterEvent } from "./rpg.mjs";
import { reviewAction } from "./guard.mjs";
import { readGuardLog } from "./guardLog.mjs";
import { exampleStats, listExamples, removeExample, saveLastPair, savePair } from "./gold.mjs";
import { listVersions, loadPersona } from "./persona.mjs";
import { VISION_BODY_LIMIT, defaultVisionRuntime, handleVisionHttp } from "../vision.mjs";
import { allowPaid } from "../coach/spendGate.mjs";
import { loadSkills } from "../coach/skills.mjs";
import { createFakeAdapter } from "./computerAdapter.mjs";
import { shotFilePath, validShotId } from "./computerLog.mjs";
import { createMacAdapter } from "./computerMac.mjs";
import { createLocalProposer, createPaidProposer } from "./computerPropose.mjs";
import { createComputerSession } from "./computerSession.mjs";
import { loadTask, saveTask } from "../tasks.mjs";
import { confirmTaskStep } from "../taskRunner.mjs";
import { sharedBrain } from "./neurons.mjs";
import { drawEstimateUsd, drawSize, generateImage, isDrawableSlot, readFalKeyFromDataDir, saveDraw, validDrawPrompt } from "./draw.mjs";
import { ART_WRITE_DIR } from "../art.mjs";
import { appendTaskSpend } from "../coach/spendGate.mjs";

function sendJson(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

/** Answers with JSON and tells the caller the route handled it. */
function answered(res, status, body) {
  sendJson(res, status, body);
  return true;
}

const sendMemory = createSendMemory();

/**
 * The one computer-control session for the whole brain process, built lazily
 * on the first computer route. Tests inject their own session through
 * _setComputerSessionForTests before any computer route runs. The feature is
 * OFF until the user enables it, and no adapter call happens before that.
 */
let computerSession = null;
let computerSessionForTests = null;

function getComputerSession(ctx) {
  if (computerSessionForTests) return computerSessionForTests;
  if (!computerSession) {
    const adapter =
      process.platform === "darwin"
        ? createMacAdapter({ axScriptPath: fileURLToPath(new URL("../../tools/ax-dump.js", import.meta.url)) })
        : createFakeAdapter({});
    computerSession = createComputerSession({
      dataDir: ctx.dataDir,
      adapter,
      proposer: createLocalProposer({}),
      escalateProposer: createPaidProposer({}),
      review: reviewAction,
      gate: allowPaid,
    });
  }
  return computerSession;
}

/** Test-only injection; the proxy never calls this. */
export function _setComputerSessionForTests(session) {
  computerSessionForTests = session;
}

/** The brain the routes report through: the caller's own, else the shared one. */
function brainFor(ctx) {
  if (ctx.brain && typeof ctx.brain.emit === "function" && typeof ctx.brain.neurons === "function") {
    return ctx.brain;
  }
  return sharedBrain(ctx.dataDir);
}

/** Reads a JSON body through the proxy helper; a thrown HttpError keeps its status. */
async function readJsonOr(res, ctx) {
  try {
    return await ctx.readJson(ctx.req);
  } catch (err) {
    const status = err && typeof err.status === "number" ? err.status : 400;
    sendJson(res, status, { error: String((err && err.message) || "bad json") });
    return null;
  }
}

function recentFoods(dataDir, nowMs, tz) {
  const from = dayKey(nowMs - 4 * 3600 * 1000, tz);
  const to = dayKey(nowMs, tz);
  return readEvents(dataDir, { from, to, types: ["food"] }).filter((event) => Number(event.ts) >= nowMs - 4 * 3600 * 1000);
}

/** Appends ONE rpg event (append-only) and returns the fresh Today view. */
function appendRpgEvent(dataDir, type, data, nowMs, now) {
  const settings = readSettings(dataDir);
  appendEvent(dataDir, {
    v: 1,
    id: makeId(nowMs),
    ts: nowMs,
    day: dayKey(nowMs, settings.tz),
    type,
    data,
    src: "rpg",
    raw: "",
    parser: "rpg",
  });
  return rpgToday(dataDir, now);
}

/**
 * handleOsRoute(ctx) -> true when it answered, false when the path is not one
 * of its routes. ctx = { req, res, url, dataDir, readJson, readBody, now,
 * capabilities, selfKnowledge, power }.
 */
export async function handleOsRoute(ctx) {
  const { req, res, url, dataDir } = ctx;
  // ctx.now may return a Date or a number (proxy passes Date.now()); always hand out a Date.
  const now = () => {
    const value = typeof ctx.now === "function" ? ctx.now() : Date.now();
    return value instanceof Date ? value : new Date(value);
  };
  const nowMs = asMs(now());

  if (url.pathname === "/v1/persona" && req.method === "GET") {
    const persona = loadPersona(dataDir, { defaultText: PREYAS_CHAT_PERSONA, now });
    return answered(res, 200, persona);
  }

  if (url.pathname === "/v1/persona/versions" && req.method === "GET") {
    // Revision lines only; the persona text never leaves the live file.
    return answered(res, 200, { versions: listVersions(dataDir) });
  }

  // Self-knowledge (this PR): what Preyas can really do right now, plus the
  // changelog. Refreshed on every call so About Preyas is not stale.
  if (url.pathname === "/v1/capabilities" && req.method === "GET") {
    if (!ctx.capabilities) return answered(res, 503, { error: "capabilities_unavailable" });
    let snapshot = null;
    try {
      snapshot = await ctx.capabilities.refresh();
    } catch {
      snapshot = ctx.capabilities.snapshot ? ctx.capabilities.snapshot() : null;
    }
    if (!snapshot) return answered(res, 503, { error: "capabilities_unavailable" });
    const about = ctx.selfKnowledge && typeof ctx.selfKnowledge.about === "function" ? ctx.selfKnowledge.about() : null;
    return answered(res, 200, { ...snapshot, about });
  }

  // Power (this PR): status dots and the three buttons in Settings. All of
  // these sit behind the normal pairing gate in proxy.mjs.
  if (url.pathname === "/v1/power/status" && req.method === "GET") {
    if (!ctx.power) return answered(res, 503, { error: "power_unavailable" });
    return answered(res, 200, await ctx.power.status());
  }

  if (url.pathname === "/v1/power/restart" && req.method === "POST") {
    if (!ctx.power) return answered(res, 503, { error: "power_unavailable" });
    const body = await readJsonOr(res, ctx);
    if (body === null) return true;
    const result = await ctx.power.restart(String(body.service || ""));
    return answered(res, result.ok ? 202 : 400, result);
  }

  if (url.pathname === "/v1/power/off" && req.method === "POST") {
    if (!ctx.power) return answered(res, 503, { error: "power_unavailable" });
    const result = await ctx.power.off();
    return answered(res, result.ok ? 202 : 503, result);
  }

  if (url.pathname === "/v1/power/autostart" && req.method === "GET") {
    if (!ctx.power) return answered(res, 503, { error: "power_unavailable" });
    return answered(res, 200, await ctx.power.autostartStatus());
  }

  if (url.pathname === "/v1/power/autostart" && req.method === "POST") {
    if (!ctx.power) return answered(res, 503, { error: "power_unavailable" });
    const body = await readJsonOr(res, ctx);
    if (body === null) return true;
    if (typeof body.on !== "boolean") return answered(res, 400, { error: "on_must_be_boolean" });
    return answered(res, 200, await ctx.power.setAutostart(body.on));
  }

  // The brain (slice N2): a snapshot of every neuron, and the live SSE feed.
  if (url.pathname === "/v1/brain" && req.method === "GET") {
    const brain = brainFor(ctx);
    return answered(res, 200, { neurons: brain.neurons(), ts: nowMs });
  }

  if (url.pathname === "/v1/brain/stream" && req.method === "GET") {
    const brain = brainFor(ctx);
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    const write = (text) => {
      if (typeof res.write !== "function" || res.writableEnded || res.destroyed) return;
      try {
        res.write(text);
      } catch {
        /* the client left; nothing to do */
      }
    };
    write("retry: 3000\n\n");
    write(`event: snapshot\ndata: ${JSON.stringify({ neurons: brain.neurons(), ts: nowMs })}\n\n`);
    const unsubscribe = brain.subscribe((event) => {
      write(`event: neuron\ndata: ${JSON.stringify(event)}\n\n`);
    });
    // A comment line every 15 s keeps phones and proxies from dropping the
    // connection; the browser's EventSource ignores comments.
    const heartbeat = setInterval(() => write(": ping\n\n"), 15_000);
    if (typeof heartbeat.unref === "function") heartbeat.unref();
    res.on("close", () => {
      unsubscribe();
      clearInterval(heartbeat);
    });
    return true;
  }

  // The Yes/No card answer for a paused tool-loop step. Reads nothing else
  // and executes nothing; the running task loop does the work.
  const confirmRoute = url.pathname.match(/^\/v1\/tasks\/([^/]+)\/confirm$/);
  if (confirmRoute && req.method === "POST") {
    if (!dataDir) return answered(res, 503, { error: "drive_missing" });
    const body = await readJsonOr(res, ctx);
    if (body === null) return true;
    const task = loadTask(dataDir, decodeURIComponent(confirmRoute[1]));
    if (!task) return answered(res, 404, { error: "task not found" });
    const result = confirmTaskStep(task, Number(body.stepId), {
      yes: Boolean(body.yes),
      token: String(body.token || ""),
      now: () => nowMs,
    });
    if (!result.ok) {
      return answered(res, result.error === "expired" ? 410 : 409, result);
    }
    saveTask(dataDir, task);
    return answered(res, 200, { ok: true, task });
  }

  if (url.pathname === "/v1/events/log" && req.method === "POST") {
    if (!dataDir) return answered(res, 503, { error: "drive_missing" });
    const body = await readJsonOr(res, ctx);
    if (body === null) return true;
    const text = String(body.text || "").replace(/\s+/g, " ").trim();
    if (!text) return answered(res, 400, { error: "empty text" });
    if (text.length > 2000) return answered(res, 400, { error: "text too long (2000 chars max)" });
    const src = String(body.src || "chat").slice(0, 20);
    const settings = readSettings(dataDir);
    const key = `${src}\n${normalizeSentence(text)}`;
    const remembered = sendMemory.lookup(key, nowMs);
    if (remembered) return answered(res, 200, remembered);

    const parsed = parseEvents(text, {
      now: nowMs,
      tz: settings.tz,
      currency: settings.currency,
      recent: recentFoods(dataDir, nowMs, settings.tz),
    });
    let result;
    if (parsed.crisis) {
      // Nothing from a crisis sentence is ever written, not even raw.
      result = { saved: false, crisis: true, line: crisisLine(dataDir) };
    } else if (parsed.ask) {
      result = { saved: false, ask: parsed.ask };
    } else if (!parsed.events.length) {
      result = { saved: false, events: 0, line: null };
    } else {
      const events = logParsedEvents(dataDir, parsed, { src, rawText: text, ts: parsed.ts });
      result = {
        saved: true,
        ids: events.map((event) => event.id),
        line: confirmLine(events, text),
        undoUntil: parsed.ts + 10_500,
      };
    }
    sendMemory.put(key, result, nowMs);
    return answered(res, 200, result);
  }

  if (url.pathname === "/v1/events/undo" && req.method === "POST") {
    if (!dataDir) return answered(res, 503, { error: "drive_missing" });
    const body = await readJsonOr(res, ctx);
    if (body === null) return true;
    const ids = Array.isArray(body.ids) ? body.ids.map((id) => String(id)) : [];
    const settings = readSettings(dataDir);
    return answered(res, 200, undoEvents(dataDir, ids, nowMs, { tz: settings.tz }));
  }

  if (url.pathname === "/v1/events" && req.method === "GET") {
    if (!dataDir) return answered(res, 503, { error: "drive_missing" });
    const from = url.searchParams.get("from") || null;
    const to = url.searchParams.get("to") || null;
    const type = url.searchParams.get("type") || null;
    const events = readEvents(dataDir, {
      from,
      to,
      types: type ? [type] : null,
      raw: url.searchParams.get("raw") === "1",
    });
    return answered(res, 200, { events });
  }

  if (url.pathname === "/v1/events/summary" && req.method === "GET") {
    if (!dataDir) return answered(res, 503, { error: "drive_missing" });
    const settings = readSettings(dataDir);
    const day = url.searchParams.get("day") || dayKey(nowMs, settings.tz);
    return answered(res, 200, summarizeDay(dataDir, day, { tz: settings.tz }));
  }

  if (url.pathname === "/v1/rpg/today" && req.method === "GET") {
    if (!dataDir) return answered(res, 503, { error: "drive_missing" });
    return answered(res, 200, rpgToday(dataDir, now()));
  }

  if (url.pathname === "/v1/rpg/quest" && req.method === "POST") {
    if (!dataDir) return answered(res, 503, { error: "drive_missing" });
    const body = await readJsonOr(res, ctx);
    if (body === null) return true;
    const checked = questEvent(body);
    if (!checked.ok) return answered(res, 400, { error: checked.error });
    return answered(res, 200, appendRpgEvent(dataDir, "quest", checked.data, nowMs, now()));
  }

  if (url.pathname === "/v1/rpg/focus" && req.method === "POST") {
    if (!dataDir) return answered(res, 503, { error: "drive_missing" });
    const body = await readJsonOr(res, ctx);
    if (body === null) return true;
    const checked = focusEvent(body);
    if (!checked.ok) return answered(res, 400, { error: checked.error });
    return answered(res, 200, appendRpgEvent(dataDir, "focus", checked.data, nowMs, now()));
  }

  if (url.pathname === "/v1/rpg/water" && req.method === "POST") {
    if (!dataDir) return answered(res, 503, { error: "drive_missing" });
    const body = await readJsonOr(res, ctx);
    if (body === null) return true;
    const checked = waterEvent(body);
    if (!checked.ok) return answered(res, 400, { error: checked.error });
    return answered(res, 200, appendRpgEvent(dataDir, "water", checked.data, nowMs, now()));
  }

  if (url.pathname === "/v1/rpg/mood" && req.method === "POST") {
    if (!dataDir) return answered(res, 503, { error: "drive_missing" });
    const body = await readJsonOr(res, ctx);
    if (body === null) return true;
    const checked = moodEvent(body);
    if (!checked.ok) return answered(res, 400, { error: checked.error });
    return answered(res, 200, appendRpgEvent(dataDir, "mood", checked.data, nowMs, now()));
  }

  if (url.pathname === "/v1/guard/review" && req.method === "POST") {
    const body = await readJsonOr(res, ctx);
    if (body === null) return true;
    const action = body.action && typeof body.action === "object" ? body.action : null;
    if (!action || typeof action.kind !== "string") {
      return answered(res, 400, { error: "action.kind is required" });
    }
    // Dry run: nothing executes; the audit line is still written.
    const review = await reviewAction(action, {
      dataDir,
      now: () => nowMs,
      allowPaid: dataDir ? allowPaid : null,
    });
    return answered(res, 200, review);
  }

  if (url.pathname === "/v1/guard/log" && req.method === "GET") {
    if (!dataDir) return answered(res, 503, { error: "drive_missing" });
    const day = url.searchParams.get("day") || null;
    return answered(res, 200, { lines: readGuardLog(dataDir, day) });
  }

  if (url.pathname === "/v1/examples" && req.method === "POST") {
    if (!dataDir) return answered(res, 503, { error: "drive_missing" });
    const body = await readJsonOr(res, ctx);
    if (body === null) return true;
    const q = typeof body.q === "string" ? body.q : null;
    const a = typeof body.a === "string" ? body.a : null;
    const result = q && a ? savePair(dataDir, { q, a, source: "manual", now }) : saveLastPair(dataDir, now);
    return answered(res, 200, result);
  }

  if (url.pathname === "/v1/examples" && req.method === "GET") {
    if (!dataDir) return answered(res, 503, { error: "drive_missing" });
    const limit = Math.min(300, Math.max(1, Number(url.searchParams.get("limit")) || 300));
    return answered(res, 200, { examples: listExamples(dataDir, { limit }) });
  }

  if (url.pathname === "/v1/examples/stats" && req.method === "GET") {
    if (!dataDir) return answered(res, 503, { error: "drive_missing" });
    return answered(res, 200, exampleStats(dataDir));
  }

  const exampleRoute = url.pathname.match(/^\/v1\/examples\/([^/]+)$/);
  if (exampleRoute && req.method === "DELETE") {
    if (!dataDir) return answered(res, 503, { error: "drive_missing" });
    return answered(res, 200, removeExample(dataDir, exampleRoute[1], now));
  }

  if (url.pathname === "/v1/coach/voice-intent" && req.method === "POST") {
    const body = await readJsonOr(res, ctx);
    if (body === null) return true;
    const normalized = String(body.text || "")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, " ")
      .replace(/\s+/g, " ")
      .trim();
    const WORDS = new Set([
      "done",
      "ok",
      "next",
      "back",
      "why",
      "where am i",
      "stop",
      "готово",
      "дальше",
      "назад",
      "почему",
      "где я",
      "стоп",
    ]);
    let autoSend = WORDS.has(normalized);
    // On a Danger step only why/back may auto-send; nothing else goes by voice alone.
    if (autoSend && !["why", "почему", "back", "назад"].includes(normalized) && dangerOfCurrentStep(dataDir)) {
      autoSend = false;
    }
    return answered(res, 200, { autoSend, normalized });
  }

  if (url.pathname === "/v1/computer/state" && req.method === "GET") {
    if (!dataDir) return answered(res, 503, { error: "drive_missing" });
    return answered(res, 200, getComputerSession(ctx).state());
  }

  if (url.pathname === "/v1/computer/settings" && req.method === "POST") {
    if (!dataDir) return answered(res, 503, { error: "drive_missing" });
    const body = await readJsonOr(res, ctx);
    if (body === null) return true;
    // The only writer of the computer settings file. Enabling needs the Да/Нет card first.
    const result = await getComputerSession(ctx).updateSettings(body);
    if (!result.ok) return answered(res, 400, { error: result.error });
    return answered(res, 200, result);
  }

  if (url.pathname === "/v1/computer/start" && req.method === "POST") {
    if (!dataDir) return answered(res, 503, { error: "drive_missing" });
    const body = await readJsonOr(res, ctx);
    if (body === null) return true;
    const result = await getComputerSession(ctx).start(body);
    if (!result.ok) {
      return answered(res, result.error === "computer_off" ? 403 : 400, { error: result.error });
    }
    return answered(res, 200, result);
  }

  if (url.pathname === "/v1/computer/step" && req.method === "POST") {
    if (!dataDir) return answered(res, 503, { error: "drive_missing" });
    const result = await getComputerSession(ctx).step();
    if (result.error === "computer_off") return answered(res, 403, { error: result.error });
    return answered(res, 200, result);
  }

  if (url.pathname === "/v1/computer/decide" && req.method === "POST") {
    if (!dataDir) return answered(res, 503, { error: "drive_missing" });
    const body = await readJsonOr(res, ctx);
    if (body === null) return true;
    const result = await getComputerSession(ctx).decide(body);
    if (result.error === "computer_off") return answered(res, 403, { error: result.error });
    return answered(res, 200, result);
  }

  if (url.pathname === "/v1/computer/escalate" && req.method === "POST") {
    if (!dataDir) return answered(res, 503, { error: "drive_missing" });
    const body = await readJsonOr(res, ctx);
    if (body === null) return true;
    return answered(res, 200, await getComputerSession(ctx).escalatePreview(body));
  }

  if (url.pathname === "/v1/computer/escalate/confirm" && req.method === "POST") {
    if (!dataDir) return answered(res, 503, { error: "drive_missing" });
    const body = await readJsonOr(res, ctx);
    if (body === null) return true;
    return answered(res, 200, await getComputerSession(ctx).escalateConfirm(body));
  }

  if (url.pathname === "/v1/computer/stop" && req.method === "POST") {
    if (!dataDir) return answered(res, 503, { error: "drive_missing" });
    return answered(res, 200, await getComputerSession(ctx).stop());
  }

  const computerShot = url.pathname.match(/^\/v1\/computer\/shot\/([^/]+)$/);  if (computerShot && req.method === "GET") {
    if (!dataDir) return answered(res, 503, { error: "drive_missing" });
    // Only ids that match the pattern, only from the shots folder.
    const file = validShotId(computerShot[1]) ? shotFilePath(dataDir, computerShot[1]) : null;
    if (!file || !fs.existsSync(file)) return answered(res, 404, { error: "not_found" });
    res.writeHead(200, { "Content-Type": "image/jpeg", "Cache-Control": "no-store" });
    res.end(fs.readFileSync(file));
    return true;
  }

  // Draw (fal.ai): generate an image and save it into a user art slot. Paid:
  // the guard asks first, and the daily cap applies. A draw needs an explicit
  // "confirm: true" (the Да/Нет card) — a bare request returns the estimate.
  if (url.pathname === "/v1/draw/status" && req.method === "GET") {
    return answered(res, 200, {
      configured: Boolean(readFalKeyFromDataDir(dataDir)),
      estimateUsd: drawEstimateUsd(),
      model: "fal-ai/flux-schnell",
      sizes: ["square", "wide", "tall"],
    });
  }

  if (url.pathname === "/v1/draw" && req.method === "POST") {
    if (!dataDir) return answered(res, 503, { error: "drive_missing" });
    const body = await readJsonOr(res, ctx);
    if (body === null) return true;
    const prompt = validDrawPrompt(body.prompt);
    if (!prompt.ok) return answered(res, 400, { error: prompt.error });
    const size = drawSize(body.size);
    const slot = typeof body.slot === "string" ? String(body.slot) : "bakugan-buddy";

    // Fail closed on the slot BEFORE anything spends money or shows a card.
    if (!isDrawableSlot(slot)) {
      return answered(res, 400, { error: "bad_slot", message: `"${slot}" is not a drawable slot` });
    }

    // The guard's paid gate: drawing always needs your confirmation first.
    const review = await reviewAction(
      {
        kind: "draw_image",
        args: { estimateUsd: drawEstimateUsd(), prompt: prompt.text, slot },
        userRequest: String(body.userRequest || ""),
        origin: "user",
        source: "chat",
      },
      { dataDir, now: () => nowMs, allowPaid },
    );
    if (review.verdict !== "allow" && review.verdict !== "ask") {
      const status = review.verdict === "block" ? 403 : 400;
      return answered(res, status, { error: review.why || "draw_blocked" });
    }
    if (body.confirm !== true) {
      return answered(res, 200, { needsConfirm: true, estimateUsd: drawEstimateUsd(), review });
    }

    const key = readFalKeyFromDataDir(dataDir);
    if (!key) return answered(res, 503, { error: "fal_not_configured" });

    try {
      const { bytes } = await generateImage({ prompt: prompt.text, size, key });
      saveDraw(slot, bytes, { dir: ART_WRITE_DIR });
      appendTaskSpend(dataDir, drawEstimateUsd(), new Date(nowMs));
      return answered(res, 200, { ok: true, slot, size, estimateUsd: drawEstimateUsd() });
    } catch (err) {
      const code = err && err.code ? err.code : "draw_failed";
      const message = err && err.message ? err.message : "drawing failed";
      if (code === "bad_fal_key") return answered(res, 403, { error: "bad_fal_key" });
      return answered(res, 502, { error: code, message });
    }
  }

  // Screen questions (Preyas Helper). The proxy pairing gate already ran:
  // /v1/vision and /v1/vision/ask need X-Preyas-Token. Pictures stay on this
  // Mac unless the chosen route is a cloud vision model, and the JSON says so.
  if ((url.pathname === "/v1/vision" && req.method === "GET") || (url.pathname === "/v1/vision/ask" && req.method === "POST")) {
    let raw = Buffer.from("");
    if (req.method === "POST") {
      try {
        raw = await ctx.readBody(ctx.req, VISION_BODY_LIMIT);
      } catch (err) {
        if (err && typeof err.status === "number") throw err;
        return answered(res, 400, { error: "bad_json", message: "bad json", leavesMac: false });
      }
    }
    const result = await handleVisionHttp({
      method: req.method,
      pathname: url.pathname,
      rawBody: raw,
      runtime: visionRuntime(ctx),
    });
    return answered(res, result.status, result.body);
  }

  return false;
}

function visionRuntime(ctx) {
  if (ctx.visionRuntime) return ctx.visionRuntime;
  return defaultVisionRuntime({ dataDir: ctx.dataDir });
}

/** Reads the persisted coach session and tells whether the current step is Danger. */
function dangerOfCurrentStep(dataDir) {
  if (!dataDir) return false;
  try {
    const saved = JSON.parse(fs.readFileSync(path.join(dataDir, "coach", "session.json"), "utf8"));
    if (!saved || !saved.session || saved.session.mode !== "skill") return false;
    const entry = loadSkills(path.join(dataDir, "coach", "skills")).find(
      (row) => row.ok && row.skill.name === saved.session.skillName,
    );
    if (!entry) return false;
    const step = entry.skill.steps[saved.session.step - 1];
    return Boolean(step && step.danger);
  } catch {
    return false;
  }
}
