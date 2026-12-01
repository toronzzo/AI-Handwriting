/**
 * LAN front door for llama-server.
 * Adds CORS for Expo web, a discovery health check, and appends room
 * memory onto the external drive. The model itself stays on localhost.
 */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { FACT_EXTRACT_PROMPT } from "../packages/alive/src/longMemory.ts";
import { openMemory, parseExtractedFacts, relevantFacts, rememberFacts } from "./lib/memory.mjs";
import { synthesizeFile, transcribeFile, voicePythonFor, whisperModelFor } from "./lib/speech.mjs";
import { createTrackpad } from "./lib/trackpad.mjs";
import { withSampling } from "./lib/sampling.mjs";
import { mergeHistoryFiles, paidAvailability } from "./lib/history.mjs";
import {
  appendMessage,
  removeMessageAndAfter,
  collapseBriefingsEverywhere,
  createChat,
  deleteChat,
  listChats,
  newestChat,
  readChat,
  renameChat,
  upsertDayMessage,
} from "./lib/chats.mjs";
import { clipTooShort, isWhisperHallucination } from "../packages/alive/src/speech.ts";
import { isCanonicalMood } from "../packages/mood/src/index.ts";
import { notesContext, queryForRetrieval } from "../packages/alive/src/notes.ts";
import { driveMapPrompt, isDriveQuestion, isScanDriveCommand, whereIsQuery } from "../packages/alive/src/driveMap.ts";
import { addNote, deleteNote, loadNotes, searchNotes, updateNote } from "./lib/notes.mjs";
import { maybeConsolidate } from "./lib/consolidate.mjs";
import { recallNotes } from "./lib/noteRecall.mjs";
import { askForNotes, chatLines } from "./lib/notesExtract.mjs";
import { fetchPageText, searchWeb } from "./lib/webSearch.mjs";
import { proxyOfflineArticle, proxyOfflineImage, searchOffline } from "./lib/offlineSearch.mjs";
import { INBOX_PATH, listDocuments, readDocumentText, safeDocumentName } from "./lib/documents.mjs";
import { collectStatus, restartArgs } from "./lib/status.mjs";
import {
  collectProviderHealth,
  healthPayloadHasSecrets,
  providerEnvFromSources,
} from "./lib/providerHealth.mjs";
import { collectUserNotes, ensureObsidianConfig, exportVault, searchVault, saveToVault, VAULT_DIR } from "./lib/vault.mjs";
import { buildDriveMap, loadDriveMap, DRIVE_ROOT } from "./lib/driveMap.mjs";
import {
  buildDeck,
  buildQuiz,
  deleteDeck,
  dueCards,
  dueCount,
  gradeCard,
  listDecks,
  loadDeck,
  recordQuiz,
  saveDeck,
} from "./lib/study.mjs";
import {
  addDevice,
  attemptPair,
  authorizeRequest,
  createPairingState,
  currentCode,
  localTokenPath,
  pairingCodePath,
  parseWebOrigins,
  readDevices,
  removeDevice,
  requestToken as requestTokenFor,
  touchDevice,
  writePairingCode,
  writeLocalToken,
  writeDevices,
} from "./lib/pairing.mjs";
import {
  BRIEFING_CHAT_TITLE,
  briefingPayload,
  briefingText,
  dayKey,
  gatherFacts,
  hasBriefingToday,
  loadSettings,
  readBriefing,
  readLastBriefingDay,
  saveBriefing,
  saveSettings,
  shouldRun,
  topLine,
  writeBriefing,
} from "./lib/briefing.mjs";
import { spawn } from "node:child_process";
import {
  addReminder,
  deleteReminder,
  loadReminders,
  missedOnStartup,
  notify,
  tick,
  updateReminder,
} from "./lib/reminders.mjs";
import { answerFromDocument, keyPointsFrom, summarizeDocument } from "./lib/docSummary.mjs";
import { listTasks, loadTask, newTask, pauseInterrupted, saveTask } from "./lib/tasks.mjs";
import { launchTaskRun, taskRunActive } from "./lib/taskRunner.mjs";
import { createMcpHub, loadMcpConfig } from "./lib/os/mcp.mjs";
import { createCoach } from "./lib/coach/engine.mjs";
import { appendPaidSpend, beginPaidChat, capUsd, paidRoomStatus, spentTodayUsd } from "./lib/coach/spendGate.mjs";
import { createHarnessRunner } from "./lib/harness/runner.mjs";
import { pickAdapter } from "./lib/harness/adapter.mjs";
import {
  CAP_MAX_USD,
  CAP_MIN_USD,
  DEFAULT_CAP_USD,
  checkSpendSaveRequest,
  readSpendSetting,
  writeSpendSetting,
} from "./lib/harness/settings.mjs";
import { handleOsRoute } from "./lib/os/routes.mjs";
import { sharedBrain } from "./lib/os/neurons.mjs";
import { CHAT_PROXY_TIMEOUT_MS, pipeChatCompletion } from "./lib/chatPipe.mjs";
import { handleRawChat } from "./lib/rawChat.mjs";
import { createLlamaRouter } from "./lib/llamaFallback.mjs";
import { ART_WRITE_DIR, MAX_ART_BYTES, findArt, isSlot, saveArt } from "./lib/art.mjs";
import { resolveSafePath } from "./lib/safeFs.mjs";
import { createActivityHub } from "./lib/activity.mjs";
import { createModelSwitch, LLAMA_PORT, llamaServerRamMb, chatGate } from "./lib/modelSwitch.mjs";
import { createCapabilities } from "./lib/capabilities.mjs";
import { createPowerController } from "./lib/power.mjs";
import { createHealer } from "./lib/heal.mjs";
import { createSelfKnowledge, withSelfKnowledge } from "./lib/selfKnowledge.mjs";
import { withEmoji } from "./lib/emoji.mjs";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import os from "node:os";

const llamaUrl = (process.env.LLAMA_URL || `http://127.0.0.1:${LLAMA_PORT}`).replace(/\/$/, "");
/** Optional Windows llama.cpp. With LLAMA_FALLBACK_URL unset this never probes. */
const llamaRouter = createLlamaRouter();
const port = Number(process.env.BRAIN_PORT || 8788);
const host = process.env.BRAIN_HOST || "0.0.0.0";
const dataDir = process.env.BAKUGAN_DATA_DIR || "";
/** Origins the Mac's own browser page uses (see pairing.mjs). */
const webOrigins = parseWebOrigins(process.env.PREYAS_WEB_ORIGINS, process.env.PREYAS_WEB_PORT || "8081");
const gatewayRoot = process.env.AGENT_DRIVE_ROOT || "/Volumes/Agent/agent";
const buddyRoot = "/Volumes/Agent/BakuganBuddy";
/** The repo folder (AI-Handwriting), the second safe root for MCP file tools. */
const repoRoot = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));

/**
 * Preyas' second voice: the same line through the trackpad's haptic motor, when
 * nospeaker is installed (lib/trackpad.mjs). Quiet, optional, never an error.
 */
const trackpad = createTrackpad({ env: process.env, dataDir });

/**
 * One llama-server at a time on :8790, three local tiers, an idle auto-return.
 * Local chat stays on llamaUrl no matter which tier is live — never the gateway.
 */
const modelSwitch = createModelSwitch({
  modelsDir: process.env.PREYAS_MODELS_DIR || path.join(buddyRoot, "models"),
  dataDir: dataDir || undefined,
  template: path.join(path.dirname(fileURLToPath(import.meta.url)), "templates", "qwen3.jinja"),
  onRollback: (note) => {
    // A failed big/huge switch brings the 8B back; say so in the newest chat
    // so it survives a reload, like reminder lines do.
    if (!dataDir) return;
    try {
      const newest = newestChat(dataDir);
      if (newest) {
        appendMessage(dataDir, newest.id, {
          role: "assistant",
          who: "preyas",
          model: "preyas",
          content: note,
        });
      }
    } catch {
      /* the chat note is a nicety */
    }
  },
});

const codeRoot = path.join(repoRoot, "bakugan-buddy");
const changelogPath = path.join(codeRoot, "CHANGELOG_PREYAS.md");

/**
 * Self-knowledge: what is really available on this Mac, and the changelog.
 * Built at startup (and refreshed when About Preyas asks), then injected into
 * the chat system prompt so Preyas answers honestly. The power controller is
 * the app's side of scripts/preyas.sh.
 */
const capabilities = createCapabilities({
  dataDir,
  repoRoot: codeRoot,
  buddyRoot,
  agentRoot: gatewayRoot,
  modelsDir: process.env.PREYAS_MODELS_DIR || path.join(buddyRoot, "models"),
  changelogPath,
  currentModel: () => {
    const state = modelSwitch.state();
    return state.status === "ready" ? state.current : "";
  },
  probeTimeoutMs: 1500,
  brainEnvFile: path.join(path.dirname(fileURLToPath(import.meta.url)), "brain.env"),
});
const selfKnowledge = createSelfKnowledge({ dataDir, changelogPath, capabilities });
const power = createPowerController({
  scriptPath: path.join(repoRoot, "scripts", "preyas.sh"),
  logDir: path.join(gatewayRoot, "logs", "preyas"),
});

/**
 * The brain (slice N2): one event bus for the whole proxy process. Every
 * model call and tool below reports into it; GET /v1/brain/stream fans the
 * events out live and <dataDir>/brain/YYYY-MM.jsonl keeps them.
 */
const brain = sharedBrain(dataDir);

/**
 * One MCP hub for the whole brain process. Created lazily (it only spawns
 * the cheap files/shell servers on first tool use; Playwright stays off
 * until a browser tool is really called). All child servers die with the
 * proxy because their stdio closes.
 */
let mcpHub = null;
function getMcpHub() {
  if (!mcpHub && dataDir) {
    const { config, warnings } = loadMcpConfig(dataDir, { repoRoot });
    for (const line of warnings) console.warn(`mcp: ${line}`);
    mcpHub = createMcpHub({ config, dataDir, log: (line) => console.warn(line) });
  }
  return mcpHub;
}

/** The options every tool-loop task run needs. */
function taskRunOptions() {
  return { llamaUrl, onActivity: activity, hub: getMcpHub(), repoRoot };
}

function syncHistory() {
  if (!dataDir) return;
  mergeHistoryFiles(dataDir, gatewayRoot);
  mergeHistoryFiles(dataDir, buddyRoot);
}
const label = process.env.BRAIN_LABEL || "preyas";
const warn = process.env.BRAIN_WARN === "1";

/**
 * Coach: the local llama judges a pasted result for steps that have a Check
 * but no Expect/Bad patterns. Strict JSON only; anything unparsable is
 * "unsure" and unsure never advances. Under 1500 characters of context.
 */
async function judgeCoachStep(step, snippet) {
  try {
    const res = await fetch(`${llamaUrl}/v1/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        messages: [
          {
            role: "system",
            content:
              'You check whether a pasted result matches one instruction. Reply with one JSON object and nothing else: {"verdict":"ok"} for a match, {"verdict":"bad"} for a clear failure, {"verdict":"unsure"} otherwise.',
          },
          {
            role: "user",
            content:
              `Instruction: ${String(step.do || "").slice(0, 600)}\n` +
              `Check: ${String(step.check || "").slice(0, 400)}\n` +
              `Result: ${String(snippet || "").slice(0, 200)}`,
          },
        ],
        temperature: 0,
        max_tokens: 32,
        stream: false,
        chat_template_kwargs: { enable_thinking: false },
      }),
      signal: AbortSignal.timeout(8_000),
    });
    const data = await res.json();
    const content = String(data?.choices?.[0]?.message?.content || "");
    const match = content.match(/\{\s*"verdict"\s*:\s*"(ok|bad|unsure)"\s*\}/i);
    return match ? match[1].toLowerCase() : "unsure";
  } catch {
    return "unsure";
  }
}

const coach =
  dataDir
    ? createCoach({
        dataDir,
        skillsDir: path.join(dataDir, "coach", "skills"),
        seedDir: fileURLToPath(new URL("./coach-seed", import.meta.url)),
        judge: judgeCoachStep,
      })
    : null;

function coachUnavailable(res) {
  res.writeHead(503, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ error: "drive_missing" }));
}

/** The harness refusal code becomes the HTTP status the app expects. */
function harnessRefusalStatus(code) {
  if (code === "RUN_ACTIVE") return 409;
  if (code === "OVER_CAP" || code === "NO_PRICE") return 402;
  return 400;
}

/**
 * The honest refusal for a paid chat the daily limit will not cover. It names
 * today's numbers and where the limit lives, so "didn't answer" never hides a
 * spent-limit stop.
 */
function paidLimitMessage(gate) {
  const usd = (value) => {
    const number = Number(value);
    return `$${(Number.isFinite(number) && number > 0 ? number : 0).toFixed(2)}`;
  };
  if (gate && gate.reason === "no_ledger") {
    return "The Agent drive is missing, so the daily limit cannot be counted. That paid request was not sent.";
  }
  return `Daily limit reached: today ${usd(gate && gate.spentTodayUsd)} of ${usd(gate && gate.capUsd)}. That paid request was not sent. Raise the limit in Settings, in Daily limit.`;
}

/** GET and POST /v1/settings/spend share one body. */
function spendSettingsBody() {
  const setting = readSpendSetting(dataDir);
  return {
    capUsd: setting.dailyCapUsd,
    spentTodayUsd: setting.spentTodayUsd,
    min: CAP_MIN_USD,
    max: CAP_MAX_USD,
    default: DEFAULT_CAP_USD,
  };
}

function cors(res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-Preyas-Token, X-Preyas-Run");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,PATCH,PUT,DELETE,OPTIONS");
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function readBody(req, limit = 64_000) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        if (!tooLarge) {
          tooLarge = true;
          reject(new HttpError(413, "body too large"));
        }
        return;
      }
      if (!tooLarge) chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function readJson(req, limit = 64_000) {
  const body = await readBody(req, limit);
  try {
    return JSON.parse(body.toString("utf8") || "{}");
  } catch {
    throw new HttpError(400, "bad json");
  }
}

/**
 * Live Activity (slice 12): one hub for the whole process. The app polls
 * GET /v1/activity; every tool route below emits a step into it. Exact key
 * values the proxy knows about are hidden from every line.
 */
const activity = createActivityHub({
  dataDir,
  secrets: [
    process.env.DEEPSEEK_API_KEY,
    process.env.OPENAI_API_KEY,
    process.env.LITELLM_MASTER_KEY,
    process.env.PREYAS_PAIR_CODE,
  ].filter(Boolean),
});

/**
 * Harness (slice 13): the one runner for this process. Its adapter is the real
 * CLI when STEP 0 found one (docs/HARNESS_CLI.md), Fake with HARNESS_ADAPTER=fake,
 * and the fail-closed NotImplementedAdapter otherwise. A run still needs the
 * prices from brain.env and the user's Да, so this choice spends nothing.
 */
const harness = dataDir
  ? createHarnessRunner({ dataDir, adapter: pickAdapter(process.env), hub: activity, now: () => Date.now() })
  : null;

/** The run a request belongs to: its x-preyas-run header, else "adhoc". */
function activityRun(req) {
  const header = String(req.headers?.["x-preyas-run"] || "").trim();
  return /^[A-Za-z0-9_.-]{1,80}$/.test(header) ? header : "adhoc";
}

/** Where a picture in flight is parked until saveArt takes it. One folder
 *  next to art/, so the only new place the app ever writes is
 *  /Volumes/Agent/agent/art/incoming (and art/old for the backups). */
const ART_INCOMING_DIR = path.join(ART_WRITE_DIR, "incoming");

/**
 * Read a raw picture off the wire into a temp file, stopping the moment the
 * body passes the 8 MB cap, then hand it to saveArt.
 *
 * Answering 413 early means not trusting the read: nothing more is kept, so a
 * client that keeps sending cannot pile up bytes in memory.
 */
async function receiveArt(req, slot) {
  fs.mkdirSync(ART_INCOMING_DIR, { recursive: true });
  const stem = resolveSafePath(path.join("incoming", `${slot}.${randomUUID()}`), ART_WRITE_DIR);
  const out = fs.openSync(stem, "w");
  let size = 0;
  try {
    await new Promise((resolve, reject) => {
      let settled = false;
      // On a refusal nobody waits for the rest of the body any more: the small
      // remainder is discarded and the socket is closed rather than left open.
      const stopReading = () => {
        req.removeAllListeners("data");
        req.on("error", () => {});
        req.resume();
        const socket = req.socket;
        if (socket) setTimeout(() => socket.destroy(), 1000).unref();
      };
      const fail = (error) => {
        if (settled) return;
        settled = true;
        stopReading();
        reject(error);
      };
      req.on("data", (chunk) => {
        if (settled) return;
        size += chunk.length;
        if (size > MAX_ART_BYTES) {
          fail(new HttpError(413, "picture too large"));
          return;
        }
        try {
          fs.writeSync(out, chunk);
        } catch (error) {
          fail(error);
        }
      });
      req.on("end", () => {
        if (settled) return;
        settled = true;
        resolve();
      });
      req.on("error", fail);
      req.on("aborted", () => fail(new HttpError(400, "upload interrupted")));
    });
    if (size === 0) throw new HttpError(400, "picture is empty");
    const bytes = fs.readFileSync(stem);
    try {
      return saveArt(slot, bytes);
    } catch (error) {
      if (error instanceof TypeError && /not a jpeg|picture bytes/.test(error.message)) {
        throw new HttpError(400, "bad picture type");
      }
      if (error instanceof RangeError) throw new HttpError(400, error.message);
      throw error;
    }
  } finally {
    try {
      fs.closeSync(out);
    } catch {
      /* already closed */
    }
    try {
      fs.unlinkSync(stem);
    } catch {
      /* the rename in saveArt may have taken it, or the upload failed early */
    }
  }
}

function sendJson(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}


let memoryBook = null;
function book() {
  if (!dataDir) return null;
  if (!memoryBook) memoryBook = openMemory(path.join(dataDir, "memory", "facts.sqlite"));
  return memoryBook;
}

/**
 * The last canonical mood the app reported with a moment (POST /v1/facts).
 * Desktop Preyas reads it back through GET /v1/mood; null means "no mood yet".
 */
let lastMood = null;
let lastMoodSeenAt = 0;

function extractLater(payload) {
  const events = Array.isArray(payload.events) ? payload.events : [];
  let moment = `mood=${payload.mood || ""}\nline=${payload.line || ""}\n`;
  for (let i = 0; i < events.length && i < 8; i++) {
    const event = events[i] || {};
    moment += `${event.name || ""} ${event.detail || ""}\n`;
  }
  void fetch(`${llamaUrl}/v1/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    signal: AbortSignal.timeout(30_000),
    body: JSON.stringify({
      model: "preyas",
      stream: false,
      temperature: 0,
      max_tokens: 120,
      cache_prompt: true,
      id_slot: 1,
      messages: [
        { role: "system", content: FACT_EXTRACT_PROMPT },
        { role: "user", content: moment },
      ],
    }),
  })
    .then(async (res) => {
      if (!res.ok) return;
      const json = await res.json();
      const content = json.choices?.[0]?.message?.content || "";
      const facts = parseExtractedFacts(content);
      const store = book();
      if (store && facts.length) rememberFacts(store, facts);
    })
    .catch(() => {});
}

/**
 * Put the five most relevant notes in front of the local model. Recall is the
 * embedding index fused with word matching (lib/noteRecall.mjs), and it falls
 * back to word matching alone when the embedder is asleep. The paid route
 * keeps the deployment's stable prefix, so notes are never injected there.
 */
async function withNotes(raw) {
  if (!dataDir) return raw;
  let json;
  try {
    json = JSON.parse(raw.toString("utf8"));
  } catch {
    return raw;
  }
  if (!json || !Array.isArray(json.messages)) return raw;
  const lastUser = [...json.messages].reverse().find((message) => message && message.role === "user");
  const content = typeof lastUser?.content === "string" ? lastUser.content : "";
  let hits;
  try {
    hits = await recallNotes(dataDir, queryForRetrieval(content), 5);
  } catch {
    hits = searchNotes(dataDir, queryForRetrieval(content), 5);
  }
  if (!hits.length) return raw;
  const messages = [...json.messages];
  const firstSystem = messages.findIndex((message) => message && message.role === "system");
  messages.splice(firstSystem >= 0 ? firstSystem + 1 : 0, 0, { role: "system", content: notesContext(hits) });
  json.messages = messages;
  return Buffer.from(JSON.stringify(json));
}

/**
 * Put the drive map in front of the local model when the partner asks about
 * the drive, files, folders, models or datasets. "scan my drive" re-scans
 * first; "where is X" is answered with the matching names listed first.
 */
function withDriveMap(raw) {
  if (!dataDir) return raw;
  let json;
  try {
    json = JSON.parse(raw.toString("utf8"));
  } catch {
    return raw;
  }
  if (!json || !Array.isArray(json.messages)) return raw;
  const lastUser = [...json.messages].reverse().find((message) => message && message.role === "user");
  const content = typeof lastUser?.content === "string" ? lastUser.content : "";
  if (!isDriveQuestion(content)) return raw;
  if (isScanDriveCommand(content)) {
    try {
      rescanDrive();
    } catch {
      /* a failed scan still answers from the last map */
    }
  }
  const map = currentDriveMap();
  if (!map) return raw;
  const prompt = driveMapPrompt(map, whereIsQuery(content) || undefined);
  const messages = [...json.messages];
  const firstSystem = messages.findIndex((message) => message && message.role === "system");
  messages.splice(firstSystem >= 0 ? firstSystem + 1 : 0, 0, { role: "system", content: prompt });
  json.messages = messages;
  return Buffer.from(JSON.stringify(json));
}

/** Best-effort note extraction after a reply; never awaited by a request. */
async function extractNotesForChat(chatId) {
  if (!dataDir) return;
  try {
    const book = readChat(dataDir, chatId, 6);
    if (!book || !book.messages.length) return;
    const items = await askForNotes(llamaUrl, chatLines(book.messages));
    for (const item of items) {
      addNote(dataDir, { text: item.text, kind: item.kind, sourceChatId: chatId });
    }
  } catch {
    /* notes are a bonus, not part of the reply */
  }
}

/** Create a tool-loop task, save it, then run it in the background. */
async function startTask(title, chatId) {
  const task = newTask(dataDir, { title, chatId, steps: [], toolLoop: true });
  const run = launchTaskRun(dataDir, task, taskRunOptions());
  if (run) void run.catch(() => {});
  return task;
}

/** Summaries in flight, so the UI can poll progress. */
const docJobs = new Map();

function docJobKey(name) {
  return String(name).toLowerCase();
}

const pairing = createPairingState();

/** The Mac's Wi-Fi address, for the iPhone URL. */
function lanAddress() {
  for (const name of ["en0", "en1"]) {
    const found = Object.values(os.networkInterfaces()[name] || []).find(
      (row) => row && row.family === "IPv4" && !row.internal,
    );
    if (found) return found.address;
  }
  return "";
}

/** Summaries the document route already produced, for the vault. */
function documentSummaries() {
  const out = [];
  try {
    const dir = path.join(dataDir, "memory", "docs");
    if (!fs.existsSync(dir)) return out;
    for (const name of fs.readdirSync(dir)) {
      if (!name.endsWith(".json")) continue;
      try {
        const row = JSON.parse(fs.readFileSync(path.join(dir, name), "utf8"));
        if (row && row.name && row.summary) out.push({ name: row.name, summary: row.summary, at: Number(row.at) || Date.now() });
      } catch {
        /* skip a broken summary */
      }
    }
  } catch {
    /* no summaries yet */
  }
  return out;
}

/** Files the user edited that we have already imported, by path -> fingerprint. */
const vaultKnown = new Map();
let vaultState = { lastSync: 0, notes: 0, imported: 0 };

/** The drive map lives in memory after the first load or scan. */
let driveMapCache = null;
const DAY_MS = 24 * 60 * 60 * 1000;

function currentDriveMap() {
  if (driveMapCache) return driveMapCache;
  driveMapCache = loadDriveMap(dataDir);
  return driveMapCache;
}

function rescanDrive() {
  driveMapCache = buildDriveMap(DRIVE_ROOT, dataDir);
  return driveMapCache;
}

/** Re-scan the drive once a day, riding the reminder tick. */
function maybeScanDrive() {
  if (!dataDir) return;
  try {
    const map = currentDriveMap();
    if (!map || Date.now() - (map.scanned || 0) > DAY_MS) rescanDrive();
  } catch {
    /* the map is a convenience, never critical */
  }
}

/** Chat highlights for a day, from that day's chat files. */
function highlightsFor(day) {
  const lines = [];
  try {
    const dir = path.join(dataDir, "history", "chats");
    if (!fs.existsSync(dir)) return lines;
    for (const name of fs.readdirSync(dir)) {
      if (!name.endsWith(".jsonl")) continue;
      for (const raw of fs.readFileSync(path.join(dir, name), "utf8").split("\n")) {
        if (!raw.trim()) continue;
        try {
          const row = JSON.parse(raw);
          if (dayKey(new Date(row.t || 0)) !== day) continue;
          const who = row.who === "user" ? "You" : "Preyas";
          const text = String(row.content || "").replace(/\s+/g, " ").trim();
          if (text) lines.push(`${who}: ${text.slice(0, 120)}`);
        } catch {
          /* skip a torn line */
        }
      }
    }
  } catch {
    /* highlights are a bonus */
  }
  return lines.slice(-12);
}

/** Write the vault, then read back anything the user changed. */
function syncVault() {
  if (!dataDir) return vaultState;
  try {
    ensureObsidianConfig(VAULT_DIR);
    const briefings = [];
    const dir = path.join(dataDir, "memory", "briefings");
    if (fs.existsSync(dir)) {
      for (const name of fs.readdirSync(dir)) {
        if (!name.endsWith(".md")) continue;
        const day = name.slice(0, -3);
        const text = fs.readFileSync(path.join(dir, name), "utf8").replace(/^#[^\n]*\n/, "").trim();
        briefings.push({ day, text });
      }
    }
    const decks = listDecks(dataDir).map((deck) => ({
      id: deck.id,
      title: deck.title,
      language: deck.language,
      createdAt: deck.createdAt,
      cards: deck.cards.map((card) => ({ question: card.question, answer: card.answer })),
    }));
    const documents = documentSummaries();
    const highlights = {};
    for (const briefing of briefings) highlights[briefing.day] = highlightsFor(briefing.day);
    exportVault(
      {
        notes: loadNotes(dataDir).map((note) => ({
          id: note.id,
          text: note.text,
          kind: note.kind,
          created: note.created,
          updated: note.updated,
        })),
        reminders: loadReminders(dataDir),
        decks,
        documents,
        briefings,
        highlights,
      },
      { root: VAULT_DIR },
    );
    const imported = collectUserNotes({ root: VAULT_DIR, known: Object.fromEntries(vaultKnown) });
    for (const note of imported) {
      vaultKnown.set(note.path, note.fingerprint);
      if (note.text.length >= 4) {
        addNote(dataDir, { text: note.text.slice(0, 240), kind: "fact", sourceChatId: "obsidian" });
      }
      for (const task of note.tasks) addNote(dataDir, { text: task.slice(0, 240), kind: "todo", sourceChatId: "obsidian" });
    }
    vaultState = {
      lastSync: Date.now(),
      notes: listDecks(dataDir).length + loadNotes(dataDir).length,
      imported: imported.length,
    };
  } catch {
    /* the vault is a mirror, never critical */
  }
  return vaultState;
}

/** One long-lived "Daily briefing" chat, reused every day. */
function briefingChatId() {
  const existing = listChats(dataDir).find((chat) => chat.title === BRIEFING_CHAT_TITLE);
  if (existing) return existing.id;
  return createChat(dataDir, BRIEFING_CHAT_TITLE).id;
}

/** Build, save and deliver one briefing. Returns the structured briefing. */
async function runBriefing(options = {}) {
  const now = options.now || new Date();
  const day = dayKey(now);
  const facts = gatherFacts(dataDir, {
    now,
    buddyRoot: buddyRoot,
    lastBriefingDay: readLastBriefingDay(dataDir),
  });
  const written = await writeBriefing(facts, { llamaUrl, fetchImpl: options.fetchImpl });
  const briefing = { day: written.day, opening: written.opening, items: written.items, empty: written.empty };
  saveBriefing(dataDir, briefing);
  if (options.deliver !== false) {
    void notify("Preyas: your day", topLine(briefing));
    try {
      // One message per day: asking again replaces today's, never appends.
      upsertDayMessage(dataDir, briefingChatId(), day, {
        t: now.getTime(),
        role: "assistant",
        who: "preyas",
        model: "preyas",
        content: briefingText(briefing),
      });
    } catch {
      /* the chat is a convenience; the file is the record */
    }
  }
  return { ...briefingPayload(briefing), model: written.model };
}

/**
 * One time only: keep the newest briefing per day in every saved chat, with a
 * backup of each file it rewrites. Safe to leave behind a marker: once the
 * sweep has run, later starts do nothing at all.
 */
function tidyBriefingChat() {
  if (!dataDir) return;
  const marker = path.join(dataDir, "memory", "briefing-cleanup.json");
  try {
    if (fs.existsSync(marker)) return;
    const result = collapseBriefingsEverywhere(dataDir);
    fs.mkdirSync(path.dirname(marker), { recursive: true });
    fs.writeFileSync(
      marker,
      `${JSON.stringify({ at: Date.now(), removed: result.removed, backups: result.backups.length })}\n`,
    );
    if (result.removed > 0) process.stdout.write(`briefing tidy: removed ${result.removed} repeat(s), ${result.backups.length} backup(s)\n`);
  } catch {
    /* tidying is a convenience */
  }
}

/**
 * The watchdog: at most every five minutes, ask the controller which services
 * are dead and let the healer bring back the ones it can (the model and the
 * offline library). It runs on the reminder tick, so there is one clock.
 */
const HEAL_INTERVAL_MS = 5 * 60_000;
let lastHealAt = 0;
const healer = createHealer({
  power,
  log: (line) => process.stdout.write(line + "\n"),
});
function maybeHeal() {
  const current = Date.now();
  if (current - lastHealAt < HEAL_INTERVAL_MS) return;
  lastHealAt = current;
  void healer.tick().catch(() => {
    /* a dead service must not stop the reminder loop */
  });
}

/** Called from the reminder tick: no separate timer. */
function maybeBriefing() {
  try {
    const settings = loadSettings(dataDir);
    if (!shouldRun(new Date(), settings, hasBriefingToday(dataDir))) return;
    void runBriefing({}).catch(() => {});
  } catch {
    /* a missed briefing is not fatal */
  }
}

const server = http.createServer(async (req, res) => {
  cors(res);
  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }
  const url = new URL(req.url || "/", `http://${host}`);

  // An <img> tag cannot send our header, so the offline proxy GETs may carry
  // the token in the query; every other route must use the header.
  const requestToken = requestTokenFor({
    path: url.pathname,
    method: req.method,
    headerToken: req.headers["x-preyas-token"] || "",
    queryToken: url.searchParams.get("token") || "",
  });

  // All API clients, including local callers, must pair once.
  const gate = authorizeRequest({
    path: url.pathname,
    method: req.method,
    remoteAddress: req.socket?.remoteAddress || "",
    origin: req.headers.origin || "",
    webOrigins,
    token: requestToken,
    book: dataDir ? readDevices(dataDir) : { devices: [] },
    pairing,
  });
  if (!gate.allow) {
    res.writeHead(gate.status, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: gate.error, pair: gate.status === 401 }));
    return;
  }
  if (gate.device && dataDir) {
    try {
      touchDevice(readDevices(dataDir), requestToken);
    } catch {
      /* last-seen is a nicety */
    }
  }

  try {
    if (await handleOsRoute({ req, res, url, dataDir, readJson, readBody, now: () => Date.now(), capabilities, selfKnowledge, power })) return;

    // Harness (slice 13) and the ONE daily limit. Only this POST can write the
    // cap, and only with confirm "save"; no model-callable path reaches it.
    if (url.pathname.startsWith("/v1/harness/") || url.pathname === "/v1/settings/spend") {
      if (!harness || !dataDir) return coachUnavailable(res);
      if (req.method === "POST" && url.pathname === "/v1/harness/draft") {
        const body = await readJson(req);
        const goal = String(body.goal || "").trim();
        if (!goal) return sendJson(res, 400, { error: "Type what Harness should build." });
        return sendJson(res, 200, await harness.draft(goal, String(body.chatId || "")));
      }
      if (req.method === "POST" && url.pathname === "/v1/harness/approve") {
        const body = await readJson(req);
        const result = await harness.approve(String(body.draftId || ""), String(body.answer || ""));
        if (!result.ok) {
          return sendJson(res, harnessRefusalStatus(result.code), { error: result.reason, code: result.code });
        }
        return sendJson(res, 200, result);
      }
      if (req.method === "GET" && url.pathname === "/v1/harness/status") {
        return sendJson(res, 200, harness.status());
      }
      if (req.method === "POST" && url.pathname === "/v1/harness/stop") {
        return sendJson(res, 200, await harness.stop());
      }
      if (req.method === "GET" && url.pathname === "/v1/settings/spend") {
        return sendJson(res, 200, spendSettingsBody());
      }
      if (req.method === "POST" && url.pathname === "/v1/settings/spend") {
        const body = await readJson(req);
        const checked = checkSpendSaveRequest(body);
        if (!checked.ok) return sendJson(res, 400, { error: checked.error });
        const written = writeSpendSetting(dataDir, checked.value);
        if (!written.ok) return sendJson(res, 400, { error: written.error });
        return sendJson(res, 200, spendSettingsBody());
      }
      return sendJson(res, 404, { error: "not_found" });
    }
    if (req.method === "GET" && url.pathname === "/v1/health") {
      let llama = false;
      const healthController = new AbortController();
      const healthTimer = setTimeout(() => healthController.abort(), 3_500);
      try {
        const probe = await fetch(`${llamaUrl}/health`, { signal: AbortSignal.timeout(2_000) });
        llama = probe.ok;
      } catch {
        llama = false;
      }

      // Additive providers block for the Brain view. Secrets stay off the wire:
      // only configured/available/reason flags, never keys or raw provider text.
      const brainEnvText = (() => {
        try {
          return fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "brain.env"), "utf8");
        } catch {
          return "";
        }
      })();
      const secretTexts = [];
      const secretDirs = [dataDir, gatewayRoot].filter(Boolean);
      for (let i = 0; i < secretDirs.length; i++) {
        try {
          secretTexts.push(fs.readFileSync(path.join(secretDirs[i], "secrets", ".env"), "utf8"));
        } catch {
          /* that secrets file is optional */
        }
      }
      const envText = secretTexts.join("\n");
      const providerEnv = providerEnvFromSources({ processEnv: process.env, texts: [brainEnvText, ...secretTexts] });
      let providers = [];
      try {
        providers = await collectProviderHealth({
          localOnline: llama,
          env: providerEnv,
          envText,
          fetchImpl: fetch,
          signal: healthController.signal,
        });
      } catch {
        // A cancelled or failed provider probe must not break the classic health
        // shape: older clients only need ok/service/model/warn/llama.
        providers = [];
      } finally {
        clearTimeout(healthTimer);
      }

      const body = {
        ok: llama,
        service: "bakugan-brain",
        model: label,
        warn,
        llama: llamaUrl,
        ...(providers.length ? { providers } : {}),
      };
      if (healthPayloadHasSecrets(body, [providerEnv.GROQ_API_KEY, providerEnv.PREYAS_FREE_CLOUD_KEY, providerEnv.DEEPSEEK_API_KEY])) {
        delete body.providers;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
      return;
    }

    if (req.method === "GET" && url.pathname === "/v1/model") {
      const model = await modelSwitch.refresh();
      return sendJson(res, 200, model);
    }

    if (req.method === "POST" && url.pathname === "/v1/model/switch") {
      const body = await readJson(req);
      const target = String((body && body.model) || "").trim();
      if (target !== "small" && target !== "big" && target !== "huge") {
        return sendJson(res, 400, { error: `unknown model: ${target || "(none)"}` });
      }
      const result = await modelSwitch.request(target, { confirmed: Boolean(body && body.confirm) });
      if (result.needsConfirm) return sendJson(res, 200, result);
      if (!result.ok) {
        return sendJson(res, result.error === "another switch is already running" ? 409 : 400, result);
      }
      return sendJson(res, 200, result);
    }

    if (req.method === "POST" && url.pathname === "/v1/model/restart") {
      const result = await modelSwitch.restart();
      if (!result.ok) return sendJson(res, 409, result);
      return sendJson(res, 200, result);
    }

    if (req.method === "GET" && url.pathname === "/v1/speech") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          stt: Boolean(whisperModelFor()),
          tts: Boolean(voicePythonFor()),
          voices: { en: "am_puck", ru: "ru_RU-dmitri-medium" },
        }),
      );
      return;
    }

    // Preyas through the trackpad's haptic motor (lib/trackpad.mjs). The phone
    // and the Mac share one switch, saved on the drive as memory/trackpad.json.
    if (url.pathname === "/v1/trackpad") {
      if (req.method === "GET") return sendJson(res, 200, trackpad.state());
      if (req.method === "POST") {
        const body = await readJson(req);
        trackpad.setEnabled(Boolean(body && body.enabled));
        return sendJson(res, 200, trackpad.state());
      }
      return sendJson(res, 405, { error: "method_not_allowed" });
    }

    if (req.method === "POST" && url.pathname === "/v1/trackpad/say") {
      const body = await readJson(req);
      if (!trackpad.state().available) return sendJson(res, 503, { error: "trackpad_unavailable" });
      const spoke = trackpad.say(body && body.text);
      return sendJson(res, 200, { ...trackpad.state(), spoke });
    }

    if (req.method === "POST" && url.pathname === "/v1/trackpad/stop") {
      trackpad.stop();
      return sendJson(res, 200, trackpad.state());
    }

    if (req.method === "POST" && url.pathname === "/v1/stt") {
      const wav = await readBody(req, 4_000_000);
      if (clipTooShort(wav)) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ text: "", language: "en" }));
        return;
      }
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "preyas-hear-"));
      const file = path.join(dir, "in.wav");
      fs.writeFileSync(file, wav);
      try {
        brain.emit({ neuron: "ears", state: "thinking" });
        const heard = await transcribeFile(file);
        if (!heard) {
          brain.emit({ neuron: "ears", state: "error", detail: "stt_unavailable" });
          res.writeHead(503, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "stt_unavailable" }));
          return;
        }
        if (isWhisperHallucination(heard.text)) heard.text = "";
        brain.emit({ neuron: "ears", state: "done", detail: String(heard.language || "") || null });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(heard));
      } catch (error) {
        brain.emit({ neuron: "ears", state: "error", detail: error instanceof Error ? error.message : String(error) });
        throw error;
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
      return;
    }

    if (req.method === "POST" && url.pathname === "/v1/tts") {
      const payload = await readJson(req);
      brain.emit({ neuron: "voice", state: "thinking", detail: String((payload && payload.voice) || "") || null });
      const wav = await synthesizeFile(payload);
      if (!wav) {
        brain.emit({ neuron: "voice", state: "error", detail: "tts_unavailable" });
        res.writeHead(503, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "tts_unavailable" }));
        return;
      }
      brain.emit({ neuron: "voice", state: "done" });
      // The same line also leaves through the trackpad when nospeaker is installed.
      trackpad.say(payload && payload.text);
      res.writeHead(200, { "Content-Type": "audio/wav" });
      res.end(wav);
      return;
    }

    if (req.method === "GET" && url.pathname === "/v1/facts") {
      const store = book();
      const facts = store ? relevantFacts(store, url.searchParams.get("q") || "", 4) : [];
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ facts }));
      return;
    }

    if (req.method === "POST" && url.pathname === "/v1/facts") {
      const payload = await readJson(req);
      if (isCanonicalMood(payload.mood)) {
        lastMood = payload.mood;
        lastMoodSeenAt = Date.now();
      }
      res.writeHead(202, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      extractLater(payload);
      return;
    }

    if (req.method === "GET" && url.pathname === "/v1/mood") {
      // Read-only: the mood the app last reported, or neutral before the
      // first report. Desktop Preyas polls this; it never writes.
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          mood: lastMood ?? "neutral",
          seenAt: lastMoodSeenAt ? new Date(lastMoodSeenAt).toISOString() : null,
        }),
      );
      return;
    }

    if (req.method === "POST" && url.pathname === "/v1/memory") {
      if (!dataDir) {
        res.writeHead(503);
        res.end();
        return;
      }
      const body = await readBody(req);
      const dir = path.join(dataDir, "memory");
      fs.mkdirSync(dir, { recursive: true });
      fs.appendFileSync(path.join(dir, "room.jsonl"), body.toString("utf8").trim() + "\n");
      res.writeHead(204);
      res.end();
      return;
    }

    if (url.pathname === "/v1/pair" && req.method === "POST") {
      const body = JSON.parse((await readBody(req)).toString("utf8") || "{}");
      const result = attemptPair({
        code: String(body.code || ""),
        pairing,
        name: String(body.name || "iPhone"),
      });
      if (!result.ok) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: result.error }));
        return;
      }
      if (dataDir) {
        writeDevices(dataDir, addDevice(readDevices(dataDir), result.token, result.name));
        writeLocalToken(dataDir, result.token);
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, token: result.token, name: result.name }));
      return;
    }

    if (url.pathname === "/v1/phone" && req.method === "GET") {
      const ip = lanAddress();
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          lanIp: ip,
          phoneUrl: ip ? `http://${ip}:8081` : "",
          brainUrl: ip ? `http://${ip}:8788` : "",
          pairingCode: currentCode(pairing),
          devices: dataDir ? readDevices(dataDir).devices.length : 0,
        }),
      );
      return;
    }

    if (url.pathname === "/v1/briefing/today" && req.method === "GET") {
      if (!dataDir) {
        res.writeHead(503, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "drive missing" }));
        return;
      }
      const day = dayKey(new Date());
      const briefing = readBriefing(dataDir, day);
      const body = briefing ? { ...briefingPayload(briefing), settings: loadSettings(dataDir) } : { day, opening: "", items: [], empty: true, text: "", settings: loadSettings(dataDir) };
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
      return;
    }

    if (url.pathname === "/v1/briefing/run" && req.method === "POST") {
      if (!dataDir) {
        res.writeHead(503, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "drive missing" }));
        return;
      }
      try {
        const result = await runBriefing({});
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, ...result }));
      } catch (error) {
        res.writeHead(502, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) }));
      }
      return;
    }

    if (url.pathname === "/v1/briefing/settings") {
      if (!dataDir) {
        res.writeHead(503, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "drive missing" }));
        return;
      }
      if (req.method === "GET") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(loadSettings(dataDir)));
        return;
      }
      if (req.method === "PATCH" || req.method === "PUT") {
        const body = JSON.parse((await readBody(req)).toString("utf8") || "{}");
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(saveSettings(dataDir, body)));
        return;
      }
    }

    if (req.method === "GET" && url.pathname === "/v1/status") {
      const status = await collectStatus({ drive: "/Volumes/Agent", buddy: buddyRoot });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(status));
      return;
    }

    if (req.method === "GET" && url.pathname === "/v1/drive-map/status") {
      const map = currentDriveMap();
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify(
          map
            ? { ok: true, scanned: map.scanned, files: map.totalFiles, folders: map.folders.length, models: map.models.length, size: map.totalSize }
            : { ok: false, scanned: 0, files: 0 },
        ),
      );
      return;
    }

    if (req.method === "POST" && url.pathname === "/v1/restart") {
      const launcher = path.join(process.cwd(), "..", "launcher");
      try {
        const child = spawn("/bin/bash", restartArgs(launcher), { detached: true, stdio: "ignore" });
        child.unref();
        res.writeHead(202, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, restarting: true }));
      } catch (error) {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) }));
      }
      return;
    }

    if (url.pathname === "/v1/vault/sync" && req.method === "POST") {
      const state = syncVault();
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, ...state }));
      return;
    }

    if (url.pathname === "/v1/vault/status" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          path: VAULT_DIR,
          obsidianUrl: "obsidian://open?vault=vault",
          ...vaultState,
        }),
      );
      return;
    }

    if (url.pathname === "/v1/vault/search" && req.method === "GET") {
      const query = (url.searchParams.get("q") || "").trim();
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ query, results: searchVault(query, { root: VAULT_DIR }) }));
      return;
    }

    if (url.pathname === "/v1/vault/save" && req.method === "POST") {
      const body = JSON.parse((await readBody(req)).toString("utf8") || "{}");
      const title = String(body.title || "Chat note").slice(0, 80);
      const text = String(body.text || "").slice(0, 20000);
      if (!text.trim()) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "nothing to save" }));
        return;
      }
      const saveStep = activity.begin(activityRun(req), "vault_save", title);
      let saved;
      try {
        saved = saveToVault(title, text, { root: VAULT_DIR });
      } catch (error) {
        saveStep.fail(title);
        throw error;
      }
      saveStep.done(title);
      res.writeHead(201, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, ...saved }));
      return;
    }

    if (url.pathname === "/v1/study/decks") {
      if (!dataDir) {
        res.writeHead(503, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "drive missing" }));
        return;
      }
      if (req.method === "GET") {
        const now = Date.now();
        const decks = listDecks(dataDir).map((deck) => ({
          id: deck.id,
          title: deck.title,
          language: deck.language,
          cards: deck.cards.length,
          due: dueCount(deck, now),
          quizzes: deck.quizzes.length,
          updatedAt: deck.updatedAt,
        }));
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ decks }));
        return;
      }
      if (req.method === "POST") {
        const body = JSON.parse((await readBody(req)).toString("utf8") || "{}");
        const name = String(body.document || "").trim();
        if (!name) {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "document is required" }));
          return;
        }
        try {
          const book = await readDocumentText(name);
          const deck = await buildDeck(dataDir, {
            title: name.replace(/\.[a-z0-9]+$/i, ""),
            name,
            text: book.text,
            language: String(body.language || "en"),
            llamaUrl,
          });
          res.writeHead(201, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true, deck: { id: deck.id, title: deck.title, cards: deck.cards.length } }));
        } catch (error) {
          res.writeHead(502, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) }));
        }
        return;
      }
    }

    const deckRoute = url.pathname.match(/^\/v1\/study\/decks\/([^/]+)(?:\/(review|quiz|due))?$/);
    if (deckRoute) {
      if (!dataDir) {
        res.writeHead(503, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "drive missing" }));
        return;
      }
      const id = decodeURIComponent(deckRoute[1]);
      const action = deckRoute[2];
      try {
        const deck = loadDeck(dataDir, id);
        if (!deck) {
          res.writeHead(404, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "deck not found" }));
          return;
        }
        if (!action && req.method === "GET") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ deck, due: dueCards(deck).length }));
          return;
        }
        if (!action && req.method === "DELETE") {
          const ok = deleteDeck(dataDir, id);
          res.writeHead(ok ? 200 : 404, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok }));
          return;
        }
        if (action === "due" && req.method === "GET") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ cards: dueCards(deck), total: deck.cards.length }));
          return;
        }
        if (action === "review" && req.method === "POST") {
          const body = JSON.parse((await readBody(req)).toString("utf8") || "{}");
          const graded = gradeCard(dataDir, id, String(body.cardId || ""), String(body.grade || ""));
          if (!graded) {
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "unknown card or grade" }));
            return;
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true, card: graded.card, due: dueCount(graded.deck) }));
          return;
        }
        if (action === "quiz" && req.method === "POST") {
          const body = JSON.parse((await readBody(req)).toString("utf8") || "{}");
          if (body.result) {
            const updated = recordQuiz(dataDir, id, body.result);
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: true, saved: true, quizzes: updated ? updated.quizzes.length : 0 }));
            return;
          }
          const source = deck.cards.map((card) => `${card.question} ${card.answer}`).join("\n");
          const questions = await buildQuiz(llamaUrl, source, {
            language: deck.language,
            question: String(body.topic || ""),
          });
          if (!questions.length) {
            res.writeHead(502, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: false, error: "the model did not return a usable quiz" }));
            return;
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true, questions }));
          return;
        }
      } catch (error) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
        return;
      }
    }

    if (url.pathname === "/v1/reminders") {
      if (!dataDir) {
        res.writeHead(503, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "drive missing" }));
        return;
      }
      if (req.method === "GET") {
        const rows = loadReminders(dataDir).sort(
          (left, right) => new Date(left.dueAt).getTime() - new Date(right.dueAt).getTime(),
        );
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ reminders: rows }));
        return;
      }
      if (req.method === "POST") {
        const body = JSON.parse((await readBody(req)).toString("utf8") || "{}");
        const when = new Date(String(body.dueAt || ""));
        if (Number.isNaN(when.getTime())) {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "dueAt must be a date" }));
          return;
        }
        const reminder = addReminder(dataDir, {
          text: body.text,
          dueAt: when.toISOString(),
          repeat: body.repeat,
          chatId: body.chatId,
        });
        res.writeHead(201, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ reminder }));
        return;
      }
    }

    const reminderRoute = url.pathname.match(/^\/v1\/reminders\/([^/]+)$/);
    if (reminderRoute) {
      if (!dataDir) {
        res.writeHead(503, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "drive missing" }));
        return;
      }
      const id = decodeURIComponent(reminderRoute[1]);
      try {
        if (req.method === "PATCH" || req.method === "PUT") {
          const body = JSON.parse((await readBody(req)).toString("utf8") || "{}");
          const reminder = updateReminder(dataDir, id, body);
          res.writeHead(reminder ? 200 : 404, { "Content-Type": "application/json" });
          res.end(JSON.stringify(reminder ? { reminder } : { error: "reminder not found" }));
          return;
        }
        if (req.method === "DELETE") {
          const ok = deleteReminder(dataDir, id);
          res.writeHead(ok ? 200 : 404, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok }));
          return;
        }
      } catch (error) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
        return;
      }
    }

    if (req.method === "GET" && url.pathname === "/v1/documents") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          inbox: INBOX_PATH,
          documents: listDocuments(INBOX_PATH),
          jobs: [...docJobs.values()].map((job) => ({ name: job.name, done: job.done, total: job.total, status: job.status })),
        }),
      );
      return;
    }

    const docRoute = url.pathname.match(/^\/v1\/documents\/([^/]+)\/(text|summarize|ask|notes|summary)$/);
    if (docRoute) {
      let name;
      try {
        name = safeDocumentName(decodeURIComponent(docRoute[1]));
      } catch (error) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
        return;
      }
      const action = docRoute[2];

      if (action === "text" && req.method === "GET") {
        try {
          const book = await readDocumentText(name);
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ name, preview: book.text.slice(0, 6000), length: book.text.length, cached: book.cached }));
        } catch (error) {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
        }
        return;
      }

      if (action === "summary" && req.method === "GET") {
        const job = docJobs.get(docJobKey(name));
        if (!job) {
          res.writeHead(404, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: "no summary for this document yet" }));
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            ok: job.status === "done",
            name,
            status: job.status,
            done: job.done,
            total: job.total,
            summary: job.summary,
            points: job.points,
            error: job.error,
          }),
        );
        return;
      }

      if (action === "ask" && req.method === "POST") {
        const body = JSON.parse((await readBody(req)).toString("utf8") || "{}");
        const question = String(body.question || "").trim();
        if (!question) {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "question is required" }));
          return;
        }
        try {
          const book = await readDocumentText(name);
          const answer = await answerFromDocument(book.text, question, { llamaUrl });
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true, name, question, answer }));
        } catch (error) {
          res.writeHead(502, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) }));
        }
        return;
      }

      if (action === "summarize" && req.method === "POST") {
        const key = docJobKey(name);
        const running = docJobs.get(key);
        if (running && running.status === "running") {
          res.writeHead(202, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true, running: true, ...running }));
          return;
        }
        const job = { name, done: 0, total: 0, status: "running", started: Date.now() };
        docJobs.set(key, job);
        void (async () => {
          try {
            const book = await readDocumentText(name);
            const summary = await summarizeDocument(book.text, {
              llamaUrl,
              onProgress: (done, total) => {
                job.done = done;
                job.total = total;
              },
            });
            job.status = "done";
            job.summary = summary;
            job.points = keyPointsFrom(summary);
            // Keep it for the vault, which mirrors summaries as Markdown.
            try {
              const dir = path.join(dataDir, "memory", "docs");
              fs.mkdirSync(dir, { recursive: true });
              fs.writeFileSync(
                path.join(dir, `${name}.json`),
                JSON.stringify({ name, summary, at: Date.now() }),
              );
            } catch {
              /* the vault copy is a bonus */
            }
          } catch (error) {
            job.status = "error";
            job.error = error instanceof Error ? error.message : String(error);
          }
        })();
        res.writeHead(202, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, running: true, name, done: 0, total: 0, status: "running" }));
        return;
      }

      if (action === "notes" && req.method === "POST") {
        const body = JSON.parse((await readBody(req)).toString("utf8") || "{}");
        const points = Array.isArray(body.points) ? body.points : [];
        if (!dataDir) {
          res.writeHead(503, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "drive missing" }));
          return;
        }
        let saved = 0;
        for (const point of points.slice(0, 10)) {
          const added = addNote(dataDir, {
            text: String(point?.text || ""),
            kind: String(point?.kind || "fact"),
            sourceChatId: String(body.chatId || ""),
          });
          if (added.note && !added.duplicate) saved += 1;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, saved }));
        return;
      }
    }

    if (req.method === "GET" && url.pathname === "/v1/offline/search") {
      const query = (url.searchParams.get("q") || "").trim();
      if (!query) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "q is required", ok: false, results: [] }));
        return;
      }
      const step = activity.begin(activityRun(req), "search_offline", query);
      const result = await searchOffline(query);
      if (result.ok) step.done(query);
      else step.fail(query);
      res.writeHead(result.ok ? 200 : 503, { "Content-Type": "application/json" });
      res.end(JSON.stringify(result));
      return;
    }

    if (req.method === "GET" && url.pathname === "/v1/offline/image") {
      const pathValue = (url.searchParams.get("path") || "").trim();
      const image = await proxyOfflineImage(pathValue);
      if (!image.ok) {
        res.writeHead(image.status || 404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "offline image unavailable" }));
        return;
      }
      res.writeHead(200, { "Content-Type": image.type, "Cache-Control": "private, max-age=86400" });
      res.end(image.buffer);
      return;
    }

    if (req.method === "GET" && url.pathname === "/v1/offline/article") {
      const article = await proxyOfflineArticle((url.searchParams.get("path") || "").trim());
      if (!article.ok) {
        res.writeHead(article.status || 404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Offline article unavailable");
        return;
      }
      res.writeHead(200, {
        "Content-Type": article.type,
        "Cache-Control": "private, max-age=3600",
        // The proxied HTML is untrusted pack content: the sandbox gives it an
        // opaque origin and blocks scripts, so it can never reach the pairing
        // token or call the brain's own API from this page.
        "Content-Security-Policy": "sandbox; script-src 'none'",
        "X-Content-Type-Options": "nosniff",
      });
      res.end(article.buffer);
      return;
    }

    if (req.method === "GET" && url.pathname === "/v1/search") {
      const query = (url.searchParams.get("q") || "").trim();
      if (!query) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "q is required" }));
        return;
      }
      const step = activity.begin(activityRun(req), "search_web", query);
      let result;
      try {
        result = await searchWeb(query, { root: dataDir || undefined });
      } catch (error) {
        // A failed search is a step that says so; the response body is unchanged.
        step.fail(query);
        throw error;
      }
      if (result.ok) step.done(query);
      else step.fail(query);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          ok: result.ok,
          query,
          cached: Boolean(result.cached),
          results: result.results,
          error: result.ok ? undefined : result.error,
        }),
      );
      return;
    }

    if (req.method === "GET" && url.pathname === "/v1/search/page") {
      const target = (url.searchParams.get("url") || "").trim();
      const page = await fetchPageText(target);
      res.writeHead(page.ok ? 200 : 400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: page.ok, url: target, text: page.text, error: page.error }));
      return;
    }

    if (url.pathname === "/v1/tasks") {
      if (!dataDir) {
        res.writeHead(503, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "drive missing" }));
        return;
      }
      if (req.method === "GET") {
        const active = url.searchParams.get("active") === "1";
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ tasks: listTasks(dataDir, { active }) }));
        return;
      }
      if (req.method === "POST") {
        const body = await readJson(req);
        const title = String(body.title || "").trim().slice(0, 300);
        if (!title) {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "task title is empty" }));
          return;
        }
        try {
          const task = await startTask(title, String(body.chatId || ""));
          res.writeHead(201, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ task }));
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          res.writeHead(502, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: `could not start the task: ${message}` }));
        }
        return;
      }
    }

    const taskRoute = url.pathname.match(/^\/v1\/tasks\/([^/]+)(\/resume)?$/);
    if (taskRoute) {
      if (!dataDir) {
        res.writeHead(503, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "drive missing" }));
        return;
      }
      const id = decodeURIComponent(taskRoute[1]);
      const resuming = Boolean(taskRoute[2]);
      try {
        const task = loadTask(dataDir, id);
        if (!task) {
          res.writeHead(404, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "task not found" }));
          return;
        }
        if (resuming && req.method === "POST") {
          if (task.status !== "done") {
            if (taskRunActive(task.id)) {
              sendJson(res, 409, { error: "task is already running", task });
              return;
            }
            for (const step of task.steps) {
              if (step.status === "running" || step.status === "error") step.status = "pending";
            }
            task.status = "planned";
            task.updated = Date.now();
            saveTask(dataDir, task);
            const run = launchTaskRun(dataDir, task, taskRunOptions());
            if (!run) {
              sendJson(res, 409, { error: "task is already running", task: loadTask(dataDir, task.id) || task });
              return;
            }
            void run.catch(() => {});
          }
          sendJson(res, 200, { task: loadTask(dataDir, task.id) || task });
          return;
        }
        if (!resuming && req.method === "GET") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ task }));
          return;
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: message }));
        return;
      }
    }

    if (url.pathname === "/v1/notes") {
      if (!dataDir) {
        res.writeHead(503, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "drive missing" }));
        return;
      }
      if (req.method === "GET") {
        const query = (url.searchParams.get("q") || "").trim();
        const asked = Number(url.searchParams.get("limit") || 0);
        const limit = Number.isFinite(asked) && asked > 0 ? Math.min(asked, 100) : 50;
        const notes = query
          ? searchNotes(dataDir, query, limit)
          : [...loadNotes(dataDir)].sort((left, right) => right.updated - left.updated).slice(0, limit);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ notes }));
        return;
      }
      if (req.method === "POST") {
        const body = await readJson(req);
        const saved = addNote(dataDir, body);
        if (!saved.note) {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "note text is too short" }));
          return;
        }
        res.writeHead(201, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ note: saved.note, duplicate: saved.duplicate }));
        return;
      }
    }

    const noteRoute = url.pathname.match(/^\/v1\/notes\/([^/]+)$/);
    if (noteRoute) {
      if (!dataDir) {
        res.writeHead(503, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "drive missing" }));
        return;
      }
      const id = decodeURIComponent(noteRoute[1]);
      try {
        if (req.method === "PATCH" || req.method === "PUT") {
          const body = await readJson(req);
          const note = updateNote(dataDir, id, body);
          res.writeHead(note ? 200 : 404, { "Content-Type": "application/json" });
          res.end(JSON.stringify(note ? { note } : { error: "note not found" }));
          return;
        }
        if (req.method === "DELETE") {
          const ok = deleteNote(dataDir, id);
          res.writeHead(ok ? 200 : 404, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok }));
          return;
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: message }));
        return;
      }
    }

    if (url.pathname === "/v1/chats") {
      if (!dataDir) {
        res.writeHead(503, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "drive missing" }));
        return;
      }
      if (req.method === "GET") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ chats: listChats(dataDir) }));
        return;
      }
      if (req.method === "POST") {
        const body = await readJson(req);
        const chat = createChat(dataDir, typeof body.title === "string" ? body.title : undefined);
        res.writeHead(201, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ chat }));
        return;
      }
    }

    const chatRoute = url.pathname.match(/^\/v1\/chats\/([^/]+)(\/messages)?$/);
    if (chatRoute) {
      if (!dataDir) {
        res.writeHead(503, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "drive missing" }));
        return;
      }
      const id = decodeURIComponent(chatRoute[1]);
      const onMessages = Boolean(chatRoute[2]);
      try {
        if (onMessages && req.method === "DELETE") {
          const body = await readJson(req);
          const saved = removeMessageAndAfter(dataDir, id, body?.messageT);
          res.writeHead(saved ? 200 : 404, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: Boolean(saved), removed: saved?.removed || 0 }));
          return;
        }
        if (onMessages && req.method === "POST") {
          const body = await readJson(req);
          const saved = appendMessage(dataDir, id, body);
          if (!saved) {
            res.writeHead(404, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "chat not found" }));
            return;
          }
          if (body && (body.role === "assistant" || body.who === "preyas" || body.who === "paid")) {
            void extractNotesForChat(id);
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true, chat: saved.chat, summary: saved.summary }));
          return;
        }
        if (!onMessages && req.method === "GET") {
          const asked = Number(url.searchParams.get("limit") || 40);
          const limit = Number.isFinite(asked) && asked > 0 ? Math.min(asked, 200) : 40;
          const book = readChat(dataDir, id, limit);
          if (!book) {
            res.writeHead(404, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "chat not found" }));
            return;
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(book));
          return;
        }
        if (!onMessages && (req.method === "PATCH" || req.method === "PUT")) {
          const body = await readJson(req);
          const chat = renameChat(dataDir, id, body.title);
          if (!chat) {
            res.writeHead(404, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "chat not found" }));
            return;
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ chat }));
          return;
        }
        if (!onMessages && req.method === "DELETE") {
          const ok = deleteChat(dataDir, id);
          res.writeHead(ok ? 200 : 404, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok }));
          return;
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: message }));
        return;
      }
    }

    if (req.method === "GET" && url.pathname === "/v1/history") {
      syncHistory();
      if (!dataDir) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ summary: "", messages: [] }));
        return;
      }
      const newest = newestChat(dataDir);
      const book = newest ? readChat(dataDir, newest.id, 40) : { summary: "", messages: [], partner: undefined };
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ summary: book.summary, messages: book.messages, partner: book.partner }));
      return;
    }

    if (req.method === "POST" && url.pathname === "/v1/history") {
      if (!dataDir) {
        res.writeHead(503, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "drive missing" }));
        return;
      }
      const entry = await readJson(req);
      const chat = newestChat(dataDir) || createChat(dataDir);
      const saved = appendMessage(dataDir, chat.id, entry);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, summary: saved ? saved.summary : "" }));
      return;
    }

    if (req.method === "GET" && url.pathname === "/v1/paid") {
      let envText = "";
      const secretDirs = [gatewayRoot, dataDir].filter(Boolean);
      for (let i = 0; i < secretDirs.length && !envText; i++) {
        try {
          envText = fs.readFileSync(path.join(secretDirs[i], "secrets", ".env"), "utf8");
        } catch {
          envText = "";
        }
      }
      const status = paidAvailability(envText);
      let gateway = false;
      try {
        const probe = await fetch("http://127.0.0.1:4000/v1/models", { signal: AbortSignal.timeout(2_000) });
        gateway = probe.ok;
      } catch {
        gateway = false;
      }
      // Money first: the app must not offer a paid route the daily limit will
      // refuse one tap later. The numbers travel with the reason so the chip
      // and the Settings row cannot disagree.
      const room = paidRoomStatus(dataDir);
      status.spentTodayUsd = room.spentTodayUsd;
      status.capUsd = room.capUsd;
      if (status.available && !room.allowed) {
        status.available = false;
        status.reason = `Daily limit reached: today $${Number(room.spentTodayUsd).toFixed(2)} of $${Number(room.capUsd).toFixed(2)}`;
      } else if (status.available && !gateway) {
        status.available = false;
        status.reason = "DeepSeek key is set, but the gateway on port 4000 is not running";
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(status));
      return;
    }

    if (url.pathname === "/v1/coach/turn" && req.method === "POST") {
      if (!coach) return coachUnavailable(res);
      const body = JSON.parse((await readBody(req)).toString("utf8") || "{}");
      const result = await coach.turn(String(body.text || ""));
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(result));
      return;
    }

    if (url.pathname === "/v1/coach/state" && req.method === "GET") {
      if (!coach) return coachUnavailable(res);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(coach.state()));
      return;
    }

    if (url.pathname === "/v1/coach/skills" && req.method === "GET") {
      if (!coach) return coachUnavailable(res);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ skills: coach.skills() }));
      return;
    }

    if (url.pathname === "/v1/coach/escalate" && req.method === "POST") {
      if (!coach) return coachUnavailable(res);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(coach.escalate()));
      return;
    }

    if (url.pathname === "/v1/spend" && req.method === "GET") {
      if (!dataDir) return coachUnavailable(res);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ spentTodayUsd: spentTodayUsd(dataDir), capUsd: capUsd(dataDir) }));
      return;
    }

    if (req.method === "GET" && url.pathname.startsWith("/v1/art/")) {
      // The user's own pictures (slice 10). Read only: the slot name is
      // checked against a fixed whitelist before the disk is touched, the file
      // must really sit on the Agent drive, and nothing is cached so dropping a
      // picture in shows up on the next load.
      const slot = decodeURIComponent(url.pathname.slice("/v1/art/".length));
      if (!isSlot(slot)) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "bad slot" }));
        return;
      }
      let found = null;
      try {
        found = findArt(slot);
      } catch {
        found = null;
      }
      if (!found) {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "no image" }));
        return;
      }
      res.writeHead(200, { "Content-Type": found.type, "Cache-Control": "no-cache" });
      res.end(fs.readFileSync(found.path));
      return;
    }

    if (req.method === "POST" && url.pathname.startsWith("/v1/art/")) {
      // Changing a picture from inside the app (slice 10b). The body is the raw
      // image bytes; the type is judged by the first bytes, never by a header
      // or a file name. An older picture is moved to art/old/, never deleted.
      // The stop-on-413 rule mirrors readBody, but the picture is kept in a
      // file on the drive so 8 MB never sits twice in memory.
      const slot = decodeURIComponent(url.pathname.slice("/v1/art/".length));
      if (!isSlot(slot)) {
        // Refused before a single byte is read from the network.
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "bad slot" }));
        return;
      }
      const saved = await receiveArt(req, slot);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, type: saved.type, size: saved.size }));
      return;
    }

    // Raw Qwen: a plain llama passthrough for the Raw Qwen screen. It has the
    // same pairing gate as every /v1 route and never touches Memory.
    if (req.method === "POST" && url.pathname === "/v1/raw/chat") {
      await handleRawChat(req, res, { llamaUrl, dataDir, pairing, webOrigins });
      return;
    }

    if (req.method === "POST" && url.pathname === "/v1/chat/completions") {
      const raw = await readBody(req);
      let model = "";
      try {
        model = JSON.parse(raw.toString("utf8")).model || "";
      } catch {
        model = "";
      }
      // While a model switch is loading the local server is being replaced:
      // refuse local chat with a clear message (paid traffic is unaffected).
      const gate = chatGate(model, modelSwitch.state());
      if (!gate.ok) return sendJson(res, gate.status, { error: gate.error });
      const sampled = withSampling(raw);
      const body = model === "paid" ? sampled : withDriveMap(await withNotes(sampled));
      const bodyWithEmoji = withEmoji(body, { mood: lastMood, dataDir });
      const bodyWithKnowledge = await withSelfKnowledge(bodyWithEmoji, selfKnowledge);
      // Every paid chat turn passes the same daily limit as the Harness, task
      // and Coach routes (docs/HARNESS_CLI.md: one cap for all paid work), and
      // it passes it BEFORE the request leaves this Mac. The decision reads the
      // brain's own ledger (spend/paidChat.jsonl), never the cost the app
      // reports about itself, so a client that under-reports cannot spend.
      const paid = model === "paid";
      // beginPaidChat both decides and RESERVES the worst case, so two paid
      // turns running at once cannot each spend the same last few cents.
      const paidTurn = paid ? beginPaidChat(dataDir, bodyWithKnowledge.length, new Date()) : null;
      if (paidTurn && !paidTurn.ok) {
        brain.emit({ neuron: "hands", state: "error", detail: "daily limit reached" });
        return sendJson(res, 402, {
          error: paidLimitMessage(paidTurn.gate),
          code: "OVER_CAP",
          spentTodayUsd: paidTurn.gate.spentTodayUsd,
          capUsd: paidTurn.gate.capUsd,
        });
      }
      let news = "";
      try {
        const asked = JSON.parse(bodyWithKnowledge.toString("utf8"));
        if (Array.isArray(asked?.messages) && asked.messages.some((message) => message && message.role === "user")) {
          news = selfKnowledge.beginNews();
        }
      } catch {
        news = "";
      }
      let newsDelivered = false;
      // A local route never reaches the gateway: small, big and huge all go
      // straight to llama. Only a real local-model reply resets the idle
      // auto-return window — paid replies and unanswered calls never do.
      // The brain sees the chat neuron that serves this call: the live tier
      // for local routes, hands (the paid gateway) for paid ones.
      const neuron = paid ? "hands" : `chat-${modelSwitch.state().current || "small"}`;
      brain.emit({
        neuron,
        state: "thinking",
        detail: paid ? "DeepSeek Flash via gateway" : null,
      });
      const ramPromise = paid ? null : llamaServerRamMb().catch(() => null);
      const chatEvents = {
        neuron,
        paid,
        local: !paid,
        ramPromise,
        introPrefix: news,
        onIntroDelivered: () => {
          newsDelivered = true;
          selfKnowledge.commitNews();
        },
        onAnswered: () => modelSwitch.touchLocal(model),
      };
      try {
        if (paid) {
          // What the gateway really charged is written by the brain, not by
          // the app (see lib/chatPipe.mjs), so today's spend survives a phone
          // that never reports back.
          // "chat-est" marks a settlement that had to fall back to the reserved
          // estimate (no usage in the reply), so an over- or under-count is
          // visible in the ledger instead of silent.
          chatEvents.onPaidCost = (usd, exact) => appendPaidSpend(dataDir, usd, exact ? "chat" : "chat-est", new Date());
          chatEvents.paidEstimateUsd = paidTurn ? paidTurn.gate.estimateUsd : 0;
          await pipeChatCompletion(
            brain,
            req,
            res,
            "http://127.0.0.1:4000/v1/chat/completions",
            bodyWithKnowledge,
            "paid gateway is down",
            CHAT_PROXY_TIMEOUT_MS,
            chatEvents,
          );
        } else {
          // Local llama, then at most one try on LLAMA_FALLBACK_URL. Unset
          // means the router never probes and this is the old single call.
          const outcome = await llamaRouter.run(async (url, source) => {
            const fallback = Boolean(String(process.env.LLAMA_FALLBACK_URL || "").trim());
            return pipeChatCompletion(
              brain,
              req,
              res,
              `${url}/v1/chat/completions`,
              bodyWithKnowledge,
              "llama is down",
              modelSwitch.chatTimeoutMs(),
              {
                ...chatEvents,
                local: source !== "backup",
                ramPromise: source === "backup" ? null : ramPromise,
                brainSource: source,
                deferError: fallback && source !== "backup",
                onAnswered: () => {
                  if (source !== "backup") modelSwitch.touchLocal(model);
                },
              },
            );
          });
          if (
            outcome &&
            !outcome.ok &&
            !outcome.wrote &&
            !outcome.clientClosed &&
            !res.headersSent &&
            !res.writableEnded
          ) {
            sendJson(res, outcome.timedOut ? 504 : 503, {
              error: outcome.timedOut ? "model timed out" : "llama is down",
            });
          }
        }
      } finally {
        // Every exit path frees the room: a gateway failure, a timeout, or a
        // phone that closed the stream mid-reply.
        if (paidTurn) paidTurn.release();
        if (news && !newsDelivered) selfKnowledge.cancelNews();
      }
      return;
    }

    if (req.method === "GET" && url.pathname === "/v1/activity") {
      // Polling with a cursor: the app asks for everything newer than `after`.
      const after = Number(url.searchParams.get("after") || 0);
      const run = (url.searchParams.get("run") || "").trim().slice(0, 80);
      const asked = Number(url.searchParams.get("limit") || 200);
      const limit = Number.isFinite(asked) && asked > 0 ? Math.min(asked, 200) : 200;
      const page = activity.since(Number.isFinite(after) ? after : 0, { runId: run, limit });
      sendJson(res, 200, page);
      return;
    }

    const frameRoute = url.pathname.match(/^\/v1\/activity\/frame\/([^/]+)$/);
    if (req.method === "GET" && frameRoute) {
      // The preview card's picture. Nothing writes frames yet: a future screen
      // or browser skill drops <dataDir>/activity/frames/<id>.png and emits a
      // `frame` event. Only a plain id, only inside that folder, at most 2 MB.
      const id = decodeURIComponent(frameRoute[1]);
      if (!/^[A-Za-z0-9_-]+$/.test(id) || !dataDir) {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "no frame" }));
        return;
      }
      const types = { png: "image/png", jpg: "image/jpeg" };
      let found = null;
      for (const ext of Object.keys(types)) {
        let file;
        try {
          file = resolveSafePath(path.join("activity", "frames", `${id}.${ext}`), dataDir);
        } catch {
          continue;
        }
        if (fs.existsSync(file) && fs.statSync(file).isFile() && fs.statSync(file).size <= 2 * 1024 * 1024) {
          found = { file, type: types[ext] };
          break;
        }
      }
      if (!found) {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "no frame" }));
        return;
      }
      res.writeHead(200, { "Content-Type": found.type, "Cache-Control": "no-cache" });
      res.end(fs.readFileSync(found.file));
      return;
    }

    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "not_found" }));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const status = error instanceof HttpError ? error.status : 500;
    if (!res.headersSent) res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: message }));
  }
});

if (dataDir) {
  try {
    pauseInterrupted(dataDir);
  } catch {
    /* tasks are resumable, not critical */
  }
}

let reminderTimer = null;

/** Every 30 s: fire due reminders, notify, and post them into their chat. */
function startReminderLoop() {
  if (!dataDir || reminderTimer) return;
  reminderTimer = setInterval(() => {
    try {
      const result = tick(dataDir, {
        notifyImpl: (title, body) => {
          void notify(title, body);
        },
      });
      for (const reminder of result.fired) {
        if (reminder.chatId) {
          appendMessage(dataDir, reminder.chatId, {
            role: "assistant",
            who: "preyas",
            model: "preyas",
            content: `⏰ Reminder: ${reminder.text}`,
          });
        }
      }
      maybeBriefing();
      try {
        maybeConsolidate(dataDir);
      } catch {
        /* a bad night must not stop the reminder loop */
      }
      maybeHeal();
      syncVault();
      maybeScanDrive();
    } catch {
      /* a bad reminder must not stop the loop */
    }
  }, 30_000);
  if (typeof reminderTimer.unref === "function") reminderTimer.unref();
}

function missedAtStartup() {
  if (!dataDir) return;
  try {
    const message = missedOnStartup(loadReminders(dataDir));
    if (!message) return;
    void notify("Preyas", message);
    const newest = newestChat(dataDir);
    if (newest) {
      appendMessage(dataDir, newest.id, {
        role: "assistant",
        who: "preyas",
        model: "preyas",
        content: `${message}\nPreyas is back.`,
      });
    }
  } catch {
    /* missing reminders are not fatal */
  }
}

server.listen(port, host, () => {
  process.stdout.write(`brain proxy ${host}:${port} -> ${llamaUrl}\n`);
  if (dataDir) {
    writePairingCode(dataDir, currentCode(pairing));
    process.stdout.write(`local pairing code: ${pairingCodePath(dataDir)}\n`);
    process.stdout.write(`local pairing token: ${localTokenPath(dataDir)} (created after pairing)\n`);
    process.stdout.write(`local web origins: ${webOrigins.join(", ")}\n`);
  } else {
    process.stdout.write(`pairing code (local setup): ${currentCode(pairing)}\n`);
  }
  startReminderLoop();
  tidyBriefingChat();
  missedAtStartup();
  void capabilities.refresh();
  void modelSwitch.detect();
  if (dataDir) {
    try {
      rescanDrive();
    } catch {
      /* the map will be built on the next tick */
    }
  }
});
