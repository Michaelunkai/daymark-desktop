// Daymark local sync server — drop-in replacement for the cloud worker's
// /api/sync + /api/agent/v1 API surface so the PC app, the Android companion,
// and the CLI keep working with zero platform dependency (no Codex, no ChatGPT
// account, ever). State persists to disk; every write is journaled; history is
// bounded. Serves the exact routes both apps call.
import http from "node:http";
import { createHash, randomUUID, randomInt } from "node:crypto";
import { gzip, gzipSync } from "node:zlib";
import { networkInterfaces } from "node:os";
import { callerAddress, createAuth, credentialOf, isOwnHost, isRelayed, isTrustedAddress } from "./auth.mjs";
import { SYNC_COLLECTIONS, cloneJson, createEmptyState, reduce, repairState } from "./core.mjs";
import { createSyncIndex } from "./sync-index.mjs";
import { createTools, ToolError } from "./tools.mjs";
import { createMcp } from "./mcp.mjs";
import { createOAuth } from "./oauth.mjs";
import { openApi } from "./openapi.mjs";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, mkdirSync, readdirSync, statSync, unlinkSync, appendFileSync, renameSync, copyFileSync, openSync, fsyncSync, closeSync, writeSync } from "node:fs";
import { join, dirname, extname, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.DAYMARK_LOCAL_DATA ?? join(__dirname, "..", "data");
const STATE_FILE = join(DATA_DIR, "sync-state.json");
const HISTORY_DIR = join(DATA_DIR, "history");
const ATTACH_DIR = join(DATA_DIR, "attachments");
const KEYS_FILE = join(DATA_DIR, "agent-keys.json");
const RECEIPTS_FILE = join(DATA_DIR, "receipts.json");
const PORT = Number(process.env.DAYMARK_LOCAL_PORT ?? 18780);
const VERSION = "1.5.7";
const HISTORY_KEEP = 5;
// Full-state sync PUTs carry the whole workspace (2.7MB on 2026-12-14 and growing).
// The old 2.5MB cap silently destroyed the phone's pushes once its state outgrew it.
const MAX_BODY = 64_000_000;
// Attachments arrive as base64 JSON (5 MB file -> ~6.7 MB body).
const MAX_ATTACH_BODY = 8_000_000;
// Live sessions feed written by the Claude bridge (scripts/daymark-claude-bridge.mjs).
const CLAUDE_LIVE_FILE = process.env.DAYMARK_CLAUDE_LIVE ?? join(__dirname, "..", "bridges", "claude", "live.json");

for (const dir of [DATA_DIR, HISTORY_DIR, ATTACH_DIR]) mkdirSync(dir, { recursive: true });

// Started by the installed app there is no console, so messages go to logs/server.log (about 500 KB at most).
if (process.env.ELECTRON_RUN_AS_NODE) {
  const logFile = join(DATA_DIR, "..", "logs", "server.log");
  mkdirSync(dirname(logFile), { recursive: true });
  try { if (existsSync(logFile) && statSync(logFile).size > 500_000) renameSync(logFile, logFile + ".old"); } catch {}
  for (const level of ["log", "error"]) console[level] = (...parts) => {
    try { appendFileSync(logFile, `${new Date().toISOString()} ${parts.map((part) => part instanceof Error ? part.stack : String(part)).join(" ")}\n`); } catch {}
  };
}

// ---------- storage ----------
// Hardened load: never crash on a corrupt/truncated state file. Try main, then
// rolling good copies (newest first); quarantine the bad file; last resort = salvage truncated tail.
const GOOD_DIR = join(DATA_DIR, "good"); mkdirSync(GOOD_DIR, { recursive: true });
function tryParse(f) { try { const o = JSON.parse(readFileSync(f, "utf8")); return o && typeof o === "object" && o.projects && o.tasks ? o : null; } catch { return null; } }
function salvage(f) {
  try {
    const s = readFileSync(f, "utf8"); let t = s;
    for (let n = 0; n < 40; n++) { const i = t.lastIndexOf("},\""); if (i < 0) return null; t = t.slice(0, i + 1);
      for (const c of ["}", "}}", "}}}"]) { try { const o = JSON.parse(t + c); if (o && o.projects && o.tasks) return o; } catch {} } }
  } catch {} return null;
}
function loadStateSafe() {
  if (!existsSync(STATE_FILE)) return null;
  let o = tryParse(STATE_FILE); if (o) return o;
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  try { copyFileSync(STATE_FILE, join(DATA_DIR, "sync-state.CORRUPT-" + stamp + ".json")); } catch {}
  console.error("[daymark] sync-state.json corrupt; recovering");
  o = salvage(STATE_FILE); if (o) { console.error("[daymark] salvaged truncated state rev " + o.revision); return o; }
  const goods = readdirSync(GOOD_DIR).filter(f => f.endsWith(".json")).sort().reverse();
  for (const g of goods) { o = tryParse(join(GOOD_DIR, g)); if (o) { console.error("[daymark] restored from good/" + g); return o; } }
  console.error("[daymark] no recovery source; starting empty (clients will re-push)"); return null;
}
let state = loadStateSafe();
let revision = state?.revision ?? 0;
const keys = existsSync(KEYS_FILE) ? JSON.parse(readFileSync(KEYS_FILE, "utf8")) : [];
const receipts = existsSync(RECEIPTS_FILE) ? JSON.parse(readFileSync(RECEIPTS_FILE, "utf8")) : {};

// A new installation starts with an empty workspace dated 1970, so whatever a
// paired device already holds always wins over it.
const newKey = () => Array.from({ length: 22 }, () => "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-"[randomInt(64)]).join("");
const auth = createAuth(join(DATA_DIR, "auth.json"));
const syncIndex = createSyncIndex();
const OAUTH_FILE = join(DATA_DIR, "agent-logins.json");
const oauth = createOAuth({ auth, store: (() => {
  let data = {};
  try { if (existsSync(OAUTH_FILE)) data = JSON.parse(readFileSync(OAUTH_FILE, "utf8")); } catch {}
  return { read: () => data, update(change) { change(data); writeFileSync(OAUTH_FILE, JSON.stringify(data, null, 2)); } };
})() });
// Everyone waiting for news sleeps here and is woken by the commit itself.
const waiters = new Set();
function waitForCommit(isNews, timeoutMs, res) {
  if (isNews()) return Promise.resolve();
  return new Promise((resolve) => {
    const finish = () => { clearTimeout(timer); waiters.delete(check); resolve(); };
    const check = () => { if (isNews()) finish(); };
    const timer = setTimeout(finish, timeoutMs);
    waiters.add(check);
    // The response closes when the client goes away; the request itself closes as soon as it was read.
    res.on("close", finish);
  });
}

let lastGoodSnapshot = 0;
function persistState(options) {
  // ralp d6bf: in-place writeFileSync left sync-state.json all NUL bytes when the process was
  // killed mid-write (2026-11-12 and 2026-11-19: server restarted EMPTY, clients lost their sync).
  // Write a temp file, fsync, then rename over the real one (atomic replace), and keep rolling
  // good/ snapshots so loadStateSafe always has a recovery source.
  const json = syncIndex.commit(state, revision, options);
  const tmp = STATE_FILE + ".tmp";
  const fd = openSync(tmp, "w");
  try { writeSync(fd, json); fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(tmp, STATE_FILE);
  if (Date.now() - lastGoodSnapshot > 10 * 60_000) {
    lastGoodSnapshot = Date.now();
    try {
      writeFileSync(join(GOOD_DIR, new Date().toISOString().replace(/[:.]/g, "-") + ".json"), json);
      readdirSync(GOOD_DIR).filter(f => f.endsWith(".json")).sort().slice(0, -6).forEach(f => { try { unlinkSync(join(GOOD_DIR, f)); } catch {} });
    } catch {}
  }
  // bounded history
  const files = readdirSync(HISTORY_DIR).map(f => ({ f, rev: Number(f.split(".")[0]) })).sort((a, b) => b.rev - a.rev);
  files.slice(HISTORY_KEEP).forEach(e => { try { unlinkSync(join(HISTORY_DIR, e.f)); } catch {} });
}
function archiveState() {
  if (!state || Object.keys(state.tasks ?? {}).length > 400) return; // large workspaces rely on the good/ snapshots
  const json = JSON.stringify(state);
  if (json.length > 200_000) return; // never archive oversized docs
  writeFileSync(join(HISTORY_DIR, `${revision}.json`), json);
}
function seedFromCloudExport() {
  // If a one-time seed file exists (last good cloud doc), adopt it.
  const seedPath = join(DATA_DIR, "seed-state.json");
  if (!existsSync(seedPath)) return null;
  const seeded = JSON.parse(readFileSync(seedPath, "utf8"));
  revision = Number(seeded.revision ?? 1);
  state = seeded.state ?? seeded;
  state.revision = revision;
  persistState();
  try { unlinkSync(seedPath); } catch {}
  return state;
}
if (!state) seedFromCloudExport();
if (!state) {
  state = { ...createEmptyState("daymark-server"), revision: 1, __syncKey: newKey() };
  revision = 1;
}
if (!state.__syncKey) state.__syncKey = newKey();

// ---------- merge (same semantics as the cloud worker) ----------
function compareMutationTimestamp(a, b) {
  const av = typeof a === "string" ? Date.parse(a) : NaN;
  const bv = typeof b === "string" ? Date.parse(b) : NaN;
  if (Number.isNaN(av) && Number.isNaN(bv)) return 0;
  if (Number.isNaN(av)) return -1;
  if (Number.isNaN(bv)) return 1;
  return av - bv;
}
function newerRecord(left, right) {
  const merged = { ...right };
  for (const [id, value] of Object.entries(left ?? {})) {
    const other = right?.[id];
    if (!other || compareMutationTimestamp(value?.updatedAt, other?.updatedAt) >= 0) merged[id] = value;
  }
  return merged;
}
// Sticky completion (user law 2026-10-27): a completed task must never be
// resurrected by a stale device's record winning on updatedAt — the classic
// path is another device's boot-time rollover re-dating a task (fresh
// updatedAt, completedAt=null) after this side completed it. A completion is
// only undone by an explicit reopen, which stamps reopenedAt newer than every
// completion. Applied on the authoritative merged record.
function latestTs(a, b) {
  if (!a && !b) return null;
  if (!a) return b;
  if (!b) return a;
  return compareMutationTimestamp(a, b) >= 0 ? a : b;
}
function mergeTasksSticky(left, right) {
  const merged = newerRecord(left, right);
  for (const [id, record] of Object.entries(merged)) {
    const a = left?.[id];
    const b = right?.[id];
    const lastCompletedAt = latestTs(a?.completedAt, b?.completedAt);
    const lastReopenedAt = latestTs(a?.reopenedAt, b?.reopenedAt);
    if (!lastCompletedAt && !lastReopenedAt) continue;
    const sticky = Boolean(lastCompletedAt)
      && (!lastReopenedAt || compareMutationTimestamp(lastCompletedAt, lastReopenedAt) > 0);
    if (sticky) {
      if (record.completedAt !== lastCompletedAt) {
        const source = compareMutationTimestamp(a?.completedAt ?? "", b?.completedAt ?? "") >= 0 ? a : b;
        merged[id] = { ...record, completedAt: lastCompletedAt, completionContext: source?.completionContext ?? record.completionContext ?? null };
      }
    } else if (record.completedAt) {
      merged[id] = { ...record, completedAt: null, completionContext: null };
    }
    // Whichever copy won, the latest reopening must stay known (same rule as in the apps).
    if (lastReopenedAt && merged[id].reopenedAt !== lastReopenedAt) merged[id] = { ...merged[id], reopenedAt: lastReopenedAt };
  }
  return merged;
}

// Deletion tombstones are authoritative across sync (round-3 law): a record
// deleted on either side stays deleted unless a LIVE record on the other side
// is newer than the tombstone (an explicit re-create). Without this, completing
// an Order item (which deletes it locally) got resurrected by the other side's
// stale live copy — the user saw the Complete button "do nothing".
function newestTombstones(...sets) {
  const out = {};
  for (const set of sets) {
    for (const [key, tomb] of Object.entries(set ?? {})) {
      const cur = out[key];
      if (!cur || String(tomb?.deletedAt ?? "") >= String(cur?.deletedAt ?? "")) out[key] = tomb;
    }
  }
  return out;
}
function enforceDeletionTombstones(merged, local, remote) {
  const tombs = newestTombstones(local?.syncTombstones, remote?.syncTombstones);
  const keys = Object.keys(tombs);
  merged.syncTombstones = newestTombstones(merged?.syncTombstones, tombs);
  if (!keys.length) return merged;
  for (const key of keys) {
    const sep = key.indexOf(":");
    const collection = key.slice(0, sep);
    const id = key.slice(sep + 1);
    const live = merged?.[collection]?.[id];
    if (!live) continue;
    const tombAt = String(tombs[key]?.updatedAt ?? tombs[key]?.deletedAt ?? "");
    if (tombAt && String(live.updatedAt ?? "") <= tombAt) {
      delete merged[collection][id];
    }
  }
  return merged;
}
function reminderDigest() {
  return createHash("sha1").update(reminderSchedules(state).map((entry) => `${entry.id}|${entry.alertAt}|${entry.sound}`).join("\n")).digest("hex").slice(0, 16);
}
function mergeSyncStates(local, remote) {
  const authoritative = compareMutationTimestamp(local?.updatedAt, remote?.updatedAt) >= 0 ? local : remote;
  const merged = {
    ...remote,
    schemaVersion: Math.max(Number(local?.schemaVersion ?? 0), Number(remote?.schemaVersion ?? 0), 6),
    revision: Math.max(Number(local?.revision ?? 0), Number(remote?.revision ?? 0)),
    updatedAt: authoritative?.updatedAt,
    clientId: local?.clientId ?? remote?.clientId,
    projects: newerRecord(local?.projects, remote?.projects),
    sections: newerRecord(local?.sections, remote?.sections),
    labels: newerRecord(local?.labels, remote?.labels),
    filters: newerRecord(local?.filters, remote?.filters),
    tasks: mergeTasksSticky(local?.tasks, remote?.tasks),
    orderItems: newerRecord(local?.orderItems, remote?.orderItems),
    notes: newerRecord(local?.notes, remote?.notes),
    reminders: newerRecord(local?.reminders, remote?.reminders),
    diaryEntries: newerRecord(local?.diaryEntries, remote?.diaryEntries),
    preferences: authoritative?.preferences ?? {},
    usage: compareMutationTimestamp(local?.usage?.updatedAt, remote?.usage?.updatedAt) >= 0 ? (local?.usage ?? null) : (remote?.usage ?? null),
    undoStack: (authoritative?.undoStack ?? []).slice(-20),
    syncTombstones: (() => {
      const merged = { ...(remote?.syncTombstones ?? {}) };
      for (const [k, v] of Object.entries(local?.syncTombstones ?? {})) {
        const other = merged[k];
        if (!other || compareMutationTimestamp(v?.deletedAt, other?.deletedAt) >= 0) merged[k] = v;
      }
      const entries = Object.entries(merged).sort((a, b) => String(b[1]?.deletedAt ?? "").localeCompare(String(a[1]?.deletedAt ?? "")));
      // USER LAW (2026-10-27): deletions must be permanent. A 400-entry cap let
      // a busy workspace evict tombstones while stale clients still held the
      // records — the next push resurrected them. Tombstones are ~80 bytes;
      // 20000 of them cost ~1.6MB, far beyond any stale-client window.
      return Object.fromEntries(entries.slice(0, 20_000));
    })(),
  };
  // apply tombstones
  const collections = ["projects", "sections", "labels", "filters", "tasks", "orderItems", "notes", "reminders", "diaryEntries"];
  for (const [key, tombstone] of Object.entries(merged.syncTombstones ?? {})) {
    const sep = key.indexOf(":"); if (sep < 1) continue;
    const [coll, id] = [key.slice(0, sep), key.slice(sep + 1)];
    const record = merged[collections.find(c => c === coll)]?.[id];
    if (record && compareMutationTimestamp(record.updatedAt, tombstone.deletedAt) <= 0) delete merged[coll][id];
  }
  return enforceDeletionTombstones(merged, local, remote);;
}

// sanitize journal bloat server-side (same policy as the worker fix)
function sanitizeSyncState(s) {
  // Intentionally a NO-OP for task descriptions and undo history: the user's
  // journals must NEVER be deleted. The unbounded-growth problem was the
  // history table, bounded separately (HISTORY_KEEP + archive max size).
  return s;
}
// Internal `__`-prefixed fields (__syncKey, __knownKeys) must NEVER reach
// clients: they leak into client state, make the client's syncStatesMatch
// comparison permanently unequal, and turn every client into a 6/second
// full-document push storm that starves all other sync traffic.
function publicState() {
  if (!state) return state;
  const clone = { ...state };
  for (const key of Object.keys(clone)) if (key.startsWith("__")) delete clone[key];
  return clone;
}

// ---------- helpers ----------
const REQUEST_LOG = join(DATA_DIR, "requests.log");
let requestLogSize = existsSync(REQUEST_LOG) ? statSync(REQUEST_LOG).size : 0;
/** One line per API request, so sync problems can be diagnosed. Never grows past about 1 MB. */
function logRequest(line) {
  try {
    if (requestLogSize > 1_000_000) {
      const tail = readFileSync(REQUEST_LOG, "utf8").slice(-300_000);
      writeFileSync(REQUEST_LOG, tail.slice(tail.indexOf("\n") + 1));
      requestLogSize = 300_000;
    }
    appendFileSync(REQUEST_LOG, `${line}\n`);
    requestLogSize += line.length + 1;
  } catch {}
}
const SYNC_KEY_RE = /^[A-Za-z0-9_-]{22}$/;
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Expose-Headers": "X-Daymark-Digest" };
function json(res, body, status = 200, headers = CORS) {
  const payload = JSON.stringify(body);
  const head = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers };
  const send = (bytes) => { if (!res.destroyed) { res.writeHead(status, { ...head, "Content-Length": bytes.length }); res.end(bytes); } };
  // Local connections skip compression: it would only cost time there.
  if (payload.length < 1400 || !/\bgzip\b/.test(String(res.req?.headers["accept-encoding"] ?? "")) || isLoopback(res.req)) return send(Buffer.from(payload));
  gzip(payload, { level: 4 }, (error, bytes) => {
    if (error) return send(Buffer.from(payload));
    head["Content-Encoding"] = "gzip";
    head.Vary = "Accept-Encoding";
    send(bytes);
  });
}
/** A program on this computer itself; not something a proxy or tunnel on it passes on. */
function isLoopback(req) { return /^(::1|(::ffff:)?127\.)/.test(callerAddress(req)); }

// ---------- the public address (optional, `daymark public on`) ----------
// A tunnel can make the agent part reachable from the internet, for agents that
// run in the cloud. It carries MCP, its login and the agent API, always behind
// the password. Pairing, sync, the screens and key management stay unreachable.
const PUBLIC_FILE = join(DATA_DIR, "public-address.json");
let publicCache = { mtimeMs: -1, url: null };
function publicUrl() {
  const mtimeMs = existsSync(PUBLIC_FILE) ? statSync(PUBLIC_FILE).mtimeMs : 0;
  if (publicCache.mtimeMs !== mtimeMs) {
    let url = null;
    try { if (mtimeMs) url = new URL(JSON.parse(readFileSync(PUBLIC_FILE, "utf8")).url).href.replace(/\/$/, ""); } catch {}
    publicCache = { mtimeMs, url };
  }
  return publicCache.url;
}
function isAgentRoute(pathname) {
  return ["/", "/mcp", "/mcp/", "/api/openapi.json", "/api/agent/v1", "/llms.txt"].includes(pathname) || pathname.startsWith("/oauth/") || pathname.startsWith("/.well-known/oauth-")
    || (pathname.startsWith("/api/agent/v1/") && !pathname.startsWith("/api/agent/v1/keys"));
}
/** The address this request was made to, as the caller knows it. */
function baseUrl(req) {
  const secure = req.headers["x-forwarded-proto"] === "https";
  const known = isRelayed(req) ? publicUrl() : null;
  if (known && new URL(known).host === String(req.headers.host).toLowerCase()) return known;
  return `${secure ? "https" : "http"}://${req.headers.host}`;
}
/** Addresses a phone can reach this computer on, best first: Tailscale works everywhere, LAN only at home. */
function serverAddresses() {
  const found = Object.entries(networkInterfaces()).flatMap(([name, list]) => (list ?? [])
    .filter((entry) => entry.family === "IPv4" && !entry.internal && !entry.address.startsWith("169.254."))
    .map((entry) => ({ name, address: entry.address })));
  const tail = found.filter((entry) => isTrustedAddress(entry.address));
  const lan = found.filter((entry) => !tail.includes(entry) && !/vEthernet|WSL|Hyper-V|Docker|VirtualBox|VMware|WARP/i.test(entry.name));
  return [...tail, ...lan].map((entry) => `http://${entry.address}:${PORT}`);
}
function readBody(req, limit = MAX_BODY) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    // Oversize bodies are rejected with a logged error response (never a silent socket kill).
    req.on("data", c => { size += c.length; if (size > limit) { chunks.length = 0; reject(new Error("payload_too_large")); } else chunks.push(c); });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}
function bearer(req) { return credentialOf(req); }
function hashToken(t) { return createHash("sha256").update(t).digest("hex"); }
function keyForToken(token, req) {
  if (SYNC_KEY_RE.test(token) && isKnownSyncKey(token, req)) return { id: "sync-key", sync_key: token, scopes: ["*"] };
  const h = hashToken(token);
  return keys.find(k => k.tokenHash === h) ?? null;
}
/** The identity behind a request: paired device, issued key, or the connection password. */
async function identify(req) {
  const secret = credentialOf(req);
  if (!secret) return null;
  const key = keyForToken(secret, req);
  if (key) return key;
  const login = oauth.identify(secret);
  if (login) return login;
  return (await auth.check(secret, callerAddress(req))) ? { id: "password", scopes: ["*"] } : null;
}
function hasScope(key, scope) { return key.scopes.includes("*") || key.scopes.includes(scope); }
function nowIso() { return new Date().toISOString(); }
/** A replaced key keeps working for programs on this computer, and only for them. */
function isKnownSyncKey(k, req) {
  if (!k) return false;
  if (k === state?.__syncKey || (state?.__knownKeys ?? []).includes(k)) return true;
  return isLoopback(req) && (state?.__replacedKeys ?? []).includes(k);
}

// ---------- attachments (files saved as ATTACH_DIR/<id>.json) ----------
const ATTACH_ID_RE = /^[A-Za-z0-9_-]{3,80}$/;
function readAttachment(id) {
  if (!ATTACH_ID_RE.test(id)) return null;
  const file = join(ATTACH_DIR, id + ".json");
  if (!existsSync(file)) return null;
  try { return JSON.parse(readFileSync(file, "utf8")); } catch { return null; }
}

// ---------- Claude live sessions feed ----------
function readClaudeLive() {
  try {
    if (!existsSync(CLAUDE_LIVE_FILE)) return null;
    return JSON.parse(readFileSync(CLAUDE_LIVE_FILE, "utf8"));
  } catch { return null; }
}
async function handleClaudeLive(req, res, url) {
  const since = Number(url.searchParams.get("since") ?? -1);
  const deadline = Date.now() + Math.min(Math.max(Number(url.searchParams.get("wait") ?? 20), 0), 25) * 1000;
  let live = readClaudeLive();
  let closed = false;
  req.on("close", () => { closed = true; });
  while (since >= 0 && live && Number(live.seq) === since && Date.now() < deadline && !closed) {
    await new Promise(r => setTimeout(r, 700));
    live = readClaudeLive();
  }
  if (closed) return;
  if (!live) return json(res, { v: 1, seq: 0, bridge: null, providers: [], catalog: [], sessions: [], offline: true });
  if (since >= 0 && Number(live.seq) === since) { res.writeHead(204, { "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" }); return res.end(); }
  const ageMs = Date.now() - Date.parse(live.updatedAt ?? 0);
  return json(res, { ...live, stale: !(ageMs < 30_000) });
}

function ensureCollections(s) {
  for (const c of ["projects", "sections", "labels", "filters", "tasks", "orderItems", "notes", "reminders", "diaryEntries"]) {
    if (!s[c] || typeof s[c] !== "object") s[c] = {};
  }
  if (!Array.isArray(s.undoStack)) s.undoStack = [];
  if (!s.syncTombstones || typeof s.syncTombstones !== "object") s.syncTombstones = {};
  if (!s.preferences || typeof s.preferences !== "object") s.preferences = {};
  return s;
}
ensureCollections(state);
syncIndex.commit(state, revision);
const found = repairState(state, new Date().toISOString());
if (found.repaired.length) {
  copyFileSync(STATE_FILE, join(DATA_DIR, `before-repair-${Date.now()}.json`));
  state = { ...found.state, revision: revision + 1, updatedAt: new Date().toISOString() };
  revision += 1;
  persistState();
  console.log(`[daymark-local] repaired ${found.repaired.length} damaged records`);
}
if (!existsSync(STATE_FILE)) persistState();

// Receipts memo grows with every mutation; cap it (idempotency only needs
// recent entries) so a long-lived server cannot spiral.
function capReceipts() {
  const keys = Object.keys(receipts);
  if (keys.length > 4000) {
    for (const k of keys.slice(0, keys.length - 2000)) delete receipts[k];
  }
}
function commitState(nextRevision, options) {
  revision = nextRevision;
  state.revision = revision;
  state.updatedAt = nowIso();
  sanitizeSyncState(state);
  ensureCollections(state);
  archiveState();
  persistState(options);
  capReceipts();
  for (const check of [...waiters]) check();
}

// Every agent write runs through the reducer the apps use.
function applyAction(action, now = nowIso()) {
  let next = state;
  if (action.type === "undo" && action.undoId) {
    const stack = state.undoStack ?? [];
    const entry = stack.find((item) => item.id === action.undoId);
    if (!entry) return { ok: false, message: "That change can no longer be undone." };
    next = { ...state, undoStack: [...stack.filter((item) => item !== entry), entry] };
    action = { type: "undo" };
  }
  const before = new Set((next.undoStack ?? []).map((entry) => entry.id));
  const restore = {
    "task.delete": () => ({ type: "task.restore", task: next.tasks[action.taskId] }),
    "section.remove": () => ({ type: "section.restore", section: next.sections[action.sectionId] }),
    "order.remove": () => ({ type: "order.add", input: next.orderItems[action.itemId] }),
    "diary.remove": () => ({ type: "diary.restore", entry: next.diaryEntries[action.date] }),
  }[action.type]?.();
  const inverse = restore && cloneJson(restore);
  const result = reduce(next, action, now);
  if (!result.ok) return { ok: false, message: result.message };
  if (inverse) result.state.undoStack.push({ id: `undo-${randomUUID().slice(0, 13)}`, label: inverse.type, inverse, createdAt: now });
  state = result.state;
  commitState(revision + 1);
  return { ok: true, undoId: state.undoStack.findLast((entry) => !before.has(entry.id))?.id };
}
const tools = createTools({ getState: () => state, apply: applyAction });
const mcp = createMcp(tools, VERSION);

function tombstoneKey(collection, id) { return `${collection}:${id}`; }
function markTombstone(s, collection, id, ts) { s.syncTombstones[tombstoneKey(collection, id)] = { deletedAt: ts }; }

// ---------- routes ----------
// Revision-regression self-heal (2026-12-14). A client that saw revision N
// long-polls /changes?after=N (and the native feed ?rev=N). If the server's
// revision ever falls below N (data dir wiped, reseeded or restored from an
// older backup), every client waits for "revision > N" forever and sync stops
// silently in both directions. When a client proves it saw a newer revision,
// lift the server past it so the poll delivers at once; the client then merges
// and pushes whatever the server is missing.
function healRevisionRegression(clientRevision, route) {
  if (!Number.isInteger(clientRevision) || clientRevision <= revision) return;
  if (clientRevision - revision > 1_000_000_000) return;
  console.error(`[daymark-local] revision regression: client saw ${clientRevision} via ${route}, server at ${revision}; lifting to ${clientRevision + 1}`);
  logRequest(`${nowIso()} REVISION-HEAL ${route} client=${clientRevision} server=${revision} -> ${clientRevision + 1}`);
  // Keep the regressed state's own updatedAt: stamping "now" would make the
  // stale server copy the authoritative side for preferences/undo in merges.
  const keptUpdatedAt = state.updatedAt;
  // The history behind this revision is gone, so the next answers must be complete.
  commitState(clientRevision + 1, { reset: true });
  state.updatedAt = keptUpdatedAt;
  persistState();
}

async function handleSync(req, res, syncKey, pathname, url) {
  if (!state) return json(res, { error: "workspace_not_initialized" }, 409);
  if (pathname.endsWith("/changes")) healRevisionRegression(Number(url.searchParams.get("after") ?? -1), "changes");
  else if (pathname.endsWith("/reminder-feed")) healRevisionRegression(Number(url.searchParams.get("rev") ?? -1), "reminder-feed");
  // Compact reminder feed for the phone's native sync service (USER LAW
  // 2026-10-27: a reminder created on ANY device must reach BOTH devices
  // always — the phone app can be closed, so its foreground service polls
  // this tiny endpoint instead of the full 1MB+ sync document). The schema
  // matches the web client's toNativeReminderSchedules output so the native
  // ReminderScheduler.replace() consumes it unchanged. Long-polls up to 20s
  // when the client's revision is current.
  if (pathname.endsWith("/reminder-feed")) {
    // Newer phones pass the fingerprint of the schedules they hold and sleep here
    // until a reminder really changes; older ones wake on every revision.
    const after = Number(url.searchParams.get("rev") ?? -1);
    const known = url.searchParams.get("digest");
    const waitMs = Math.min(Math.max(Number(url.searchParams.get("hold") ?? 20) || 0, 0), 600) * 1000;
    const news = known === null ? () => revision > after : () => reminderDigest() !== known;
    await waitForCommit(news, waitMs, res);
    if (res.destroyed) return;
    if (!news()) {
      res.writeHead(204, { "Cache-Control": "no-store", ...CORS });
      return res.end();
    }
    if (known !== null) res.setHeader("X-Daymark-Digest", reminderDigest());
    const now = Date.now();
    const schedules = reminderSchedules(state)
      .filter((schedule) => schedule.alertAt > now - 24 * 60 * 60_000)
      .map((schedule, index) => {
        const alertAt = schedule.alertAt;
        const minutes = schedule.minutes ?? 0;
        const direction = schedule.direction ?? "before";
        return {
          id: schedule.id,
          version: String(schedule.version ?? ""),
          reminderId: schedule.reminderId ?? schedule.id,
          title: schedule.title,
          details: schedule.details,
          eventAt: schedule.eventAt,
          alertAt,
          minutes,
          direction,
          ordinal: schedule.ordinal ?? index + 1,
          total: schedule.total ?? 1,
          sound: schedule.sound ?? "alert",
        };
      });
    return json(res, { revision, updatedAt: state.updatedAt, schedules, hosts: serverAddresses() });
  }
  if (pathname.endsWith("/changes")) {
    const after = Number(url.searchParams.get("after") ?? -1);
    if (!Number.isInteger(after) || after < 0) return json(res, { error: "invalid_revision" }, 400);
    const waitMs = Math.min(Math.max(Number(url.searchParams.get("wait") ?? 24), 0), 60) * 1000;
    if (waitMs) await waitForCommit(() => revision > after, waitMs, res);
    if (res.destroyed) return;
    if (revision <= after) {
      res.writeHead(204, { "Cache-Control": "no-store", "X-Daymark-Digest": syncIndex.digest(), ...CORS });
      return res.end();
    }
    if (url.searchParams.get("delta") === "1" && syncIndex.covers(after)) {
      return json(res, { revision, delta: true, digest: syncIndex.digest(), state: syncIndex.since(state, after) });
    }
    return json(res, { revision, state: publicState(), updatedAt: state.updatedAt, digest: syncIndex.digest() });
  }
  if (req.method === "GET") return json(res, { revision, state: publicState(), updatedAt: state.updatedAt, digest: syncIndex.digest() });
  if (req.method !== "PUT") return json(res, { error: "method_not_allowed" }, 405);
  let payload;
  try { payload = JSON.parse(await readBody(req)); } catch { return json(res, { error: "invalid_json" }, 400); }
  const incoming = payload?.state;
  const expected = Number(payload?.expectedRevision);
  if (!incoming || typeof incoming !== "object" || !Number.isInteger(expected)) return json(res, { error: "invalid_payload" }, 400);
  // Always merge, even when `expected` is stale: the merge is per-record with
  // updatedAt authority, so a concurrent writer can never be clobbered, and
  // rejecting pushes over a moving revision only starves slower clients
  // (measured: the phone lost every race against the desktop's write loop and
  // its edits never landed). A stale push now merges cleanly instead of 409ing.
  // The response echoes the client's own merged-in state so its post-push
  // equality check converges immediately; the long-poll delivers the true
  // authoritative merge right after.
  if (payload.delta === true) {
    // Only the records the client changed. Everything absent is simply untouched.
    const before = revision;
    const filled = { ...incoming, preferences: incoming.preferences ?? state.preferences, undoStack: incoming.undoStack ?? state.undoStack };
    state = mergeSyncStates(filled, state);
    const received = SYNC_COLLECTIONS.flatMap((name) => Object.keys(incoming[name] ?? {}).map((id) => `${name}:${id}`));
    state = repairState(state, nowIso(), received).state;
    commitState(revision + 1);
    const answer = expected <= before && syncIndex.covers(expected)
      ? { revision, delta: true, digest: syncIndex.digest(), state: syncIndex.since(state, expected, incoming) }
      : { revision, digest: syncIndex.digest(), state: publicState() };
    return json(res, answer);
  }
  state = mergeSyncStates(incoming, state);
  commitState(Math.max(revision + 1, Number(incoming.revision ?? 0), 1));
  return json(res, { revision, state: { ...incoming, revision, updatedAt: state.updatedAt }, updatedAt: state.updatedAt });
}

const RESOURCE_MAP = {
  projects: { singular: "project", collection: "projects" },
  sections: { singular: "section", collection: "sections" },
  labels: { singular: "label", collection: "labels" },
  filters: { singular: "filter", collection: "filters" },
  tasks: { singular: "task", collection: "tasks" },
  notes: { singular: "note", collection: "notes" },
  "order-items": { singular: "order-item", collection: "orderItems" },
};

// Storage key for a record. Normally key === id, but some older records were
// merged in under a different key; fall back to matching the record's id.
function findKey(collection, id) {
  const coll = state?.[collection];
  if (!coll) return null;
  if (coll[id]) return id;
  for (const [k, r] of Object.entries(coll)) if (r && r.id === id) return k;
  return null;
}

async function handleAgent(req, res, pathname, url = new URL("http://local/")) {
  if (pathname === "/health") return json(res, { status: "ok", apiVersion: "2.0.0", persistence: "local" });
  if (pathname === "/ready") return json(res, { status: "ready", apiVersion: "2.0.0", persistence: "local" });
  if (pathname === "/capabilities") {
    const key = await identify(req);
    if (!key) return json(res, { error: "unauthorized" }, 401);
    return json(res, { apiVersion: "2.0.0", key: { id: key.id, scopes: key.scopes }, discovery: "/.well-known/daymark-ai.json" });
  }
  if (pathname === "/keys" && req.method === "POST") {
    if (!(await identify(req))) return json(res, { error: "unauthorized" }, 401);
    let body; try { body = JSON.parse(await readBody(req) || "{}"); } catch { body = {}; }
    // The app makes the token itself and sends only its hash; other callers get one made here.
    const own = /^[0-9a-f]{64}$/.test(String(body.tokenHash ?? "")) ? body.tokenHash : null;
    const token = own ? undefined : "dmk_local_" + randomUUID().replace(/-/g, "");
    const record = { id: "agent-key-" + randomUUID(), name: String(body.name ?? "local key").slice(0, 80), tokenHash: own ?? hashToken(token), scopes: ["*"], createdAt: nowIso(), lastUsedAt: null, revokedAt: null };
    keys.push(record); writeFileSync(KEYS_FILE, JSON.stringify(keys, null, 2));
    const { tokenHash, ...shown } = record;
    return json(res, { key: { ...shown, token } }, 201);
  }
  const keyMatch = pathname.match(/^\/keys\/([A-Za-z0-9_-]{3,80})$/);
  if (keyMatch && req.method === "DELETE") {
    if (!(await identify(req))) return json(res, { error: "unauthorized" }, 401);
    const index = keys.findIndex((entry) => entry.id === keyMatch[1]);
    if (index < 0) return json(res, { error: "not_found" }, 404);
    keys.splice(index, 1); writeFileSync(KEYS_FILE, JSON.stringify(keys, null, 2));
    res.writeHead(204, CORS); return res.end();
  }
  if (pathname === "/keys" && req.method === "GET") {
    if (!(await identify(req))) return json(res, { error: "unauthorized" }, 401);
    return json(res, { keys: keys.map(({ tokenHash, ...rest }) => rest) });
  }

  if (!state) return json(res, { error: "workspace_not_initialized" }, 409);
  const key = await identify(req);
  if (!key) return refuseAgent(req, res);

  if (pathname === "/tools" && req.method === "GET") return json(res, { tools: tools.list() });
  const toolMatch = pathname.match(/^\/tools\/([a-z_]{2,40})$/);
  if (toolMatch && req.method === "POST") {
    let args; try { args = JSON.parse(await readBody(req) || "{}"); } catch { return json(res, { error: "invalid_json" }, 400); }
    try { return json(res, tools.call(toolMatch[1], args)); }
    catch (error) {
      if (!(error instanceof ToolError)) throw error;
      return json(res, { error: "invalid_request", message: error.message }, tools.has(toolMatch[1]) ? 422 : 404);
    }
  }
  const undoMatch = pathname.match(/^\/undo\/([A-Za-z0-9_-]{3,80})$/);
  if (undoMatch && req.method === "POST") {
    const result = applyAction({ type: "undo", undoId: undoMatch[1] });
    return result.ok ? json(res, { undone: true, revision }) : json(res, { error: "not_found", message: result.message }, 404);
  }

  // Attachment upload: body {name, mimeType, dataBase64}. Stores the bytes on
  // disk and appends {id,name,mimeType,size,createdAt} to task.attachments.
  const attachUp = pathname.match(/^\/tasks\/([A-Za-z0-9_-]{3,160})\/attachments$/);
  if (attachUp && req.method === "POST") {
    const taskKey = findKey("tasks", attachUp[1]);
    const task = taskKey ? state.tasks[taskKey] : null;
    if (!task) return json(res, { error: "not_found" }, 404);
    let body;
    try { body = JSON.parse(await readBody(req, MAX_ATTACH_BODY) || "{}"); }
    catch (error) { return json(res, { error: String(error?.message ?? "invalid_json") }, error?.message === "payload_too_large" ? 413 : 400); }
    const dataBase64 = String(body.dataBase64 ?? "").replace(/\s+/g, "");
    if (!dataBase64) return json(res, { error: "dataBase64_required" }, 400);
    const size = Buffer.from(dataBase64, "base64").length;
    if (size > 5_500_000) return json(res, { error: "payload_too_large" }, 413);
    const meta = {
      id: "att-" + randomUUID().replace(/-/g, "").slice(0, 20),
      name: String(body.name ?? "file").slice(0, 200) || "file",
      mimeType: String(body.mimeType ?? "application/octet-stream").slice(0, 120),
      size,
      createdAt: nowIso(),
    };
    writeFileSync(join(ATTACH_DIR, meta.id + ".json"), JSON.stringify({ ...meta, taskId: task.id, dataBase64 }));
    task.attachments = [...(Array.isArray(task.attachments) ? task.attachments : []), meta];
    task.updatedAt = nowIso();
    commitState(revision + 1);
    return json(res, { attachment: meta, revision }, 201);
  }
  const attachGet = pathname.match(/^\/attachments\/([A-Za-z0-9_-]{3,80})$/);
  if (attachGet && req.method === "GET") {
    const record = readAttachment(attachGet[1]);
    if (!record) return json(res, { error: "not_found" }, 404);
    return json(res, { attachment: record, ...record });
  }

  // tasks list with pagination (CLI enumerates pages)
  const listMatch = pathname.match(/^\/(projects|sections|labels|filters|tasks|notes|order-items)$/);
  if (listMatch && req.method === "GET") {
    const coll = RESOURCE_MAP[listMatch[1]].collection;
    const items = Object.values(state[coll] ?? {});
    // The CLI paginates with ?cursor=<offset> (its listAll loop); honor both.
    const cursorParam = url.searchParams.get("cursor");
    const offset = Number(cursorParam ?? url.searchParams.get("offset") ?? 0) || 0;
    const limit = Math.min(Number(url.searchParams.get("limit") ?? 100), 250);
    // Optional server-side filters matching the cloud contract: ?status= and
    // ?projectId= on task lists.
    let filtered = items;
    if (listMatch[1] === "tasks") {
      const status = url.searchParams.get("status");
      if (status === "open") filtered = filtered.filter((t) => !t.completedAt);
      else if (status === "completed") filtered = filtered.filter((t) => t.completedAt);
      const projectId = url.searchParams.get("projectId");
      if (projectId) filtered = filtered.filter((t) => t.projectId === projectId);
    }
    const page = filtered.slice(offset, offset + limit);
    // The CLI keys the envelope by the RESOURCE path name (e.g. "order-items"),
    // not the internal collection name ("orderItems"). Task lists additionally
    // carry revision/nextOffset/total for the CLI's strict complete-pagination
    // loop (cli/client.mjs listAllTasks).
    const envelope = { [listMatch[1]]: page };
    if (offset + limit < items.length) envelope.nextCursor = String(offset + limit);
    if (listMatch[1] === "tasks") {
      envelope.revision = revision;
      envelope.total = filtered.length;
      envelope.nextOffset = offset + limit < filtered.length ? offset + limit : null;
    }
    return json(res, envelope);
  }
  const itemMatch = pathname.match(/^\/(projects|sections|labels|filters|tasks|notes|order-items)\/([A-Za-z0-9_-]{3,160})$/);
  if (itemMatch) {
    const [, resource, id] = itemMatch;
    const { singular, collection } = RESOURCE_MAP[resource];
    const recKey = findKey(collection, id);
    if (req.method === "GET") {
      const record = recKey ? state[collection][recKey] : null;
      if (!record) return json(res, { error: "not_found" }, 404);
      return json(res, resource === "tasks" ? { task: record } : { [singular]: record });
    }
    if (req.method === "PATCH" || req.method === "POST") {
      const receipt = receipts[req.headers["idempotency-key"]];
      if (receipt) return json(res, receipt.body, receipt.status);
      let body; try { body = JSON.parse(await readBody(req) || "{}"); } catch { return json(res, { error: "invalid_json" }, 400); }
      const record = recKey ? state[collection][recKey] : null;
      if (!record) return json(res, { error: "not_found" }, 404);
      if (body.confirm === "delete") {
        const undo = removeRecord(resource, recKey, id);
        if (undo.error) return json(res, undo, 422);
        const resp = { deleted: true, undo };
        receipts[req.headers["idempotency-key"]] = { status: 200, body: resp };
        return json(res, resp);
      }
      if (resource === "order-items" && body.status === "done") {
        const result = applyAction({ type: "order.complete", itemId: recKey });
        return result.ok ? json(res, { [singular]: { ...record, status: "done" } }) : json(res, { error: "invalid_payload", message: result.message }, 422);
      }
      if (resource === "tasks") {
        if (typeof body.title === "string" && body.content === undefined) body.content = body.title;
        delete body.title;
        if (body.due) body.due = fullDue(body.due);
      }
      delete body.id;
      // A fresh object, so clients and the change index see a new version of the record.
      Object.assign(record, body, { updatedAt: nowIso() });
      if (resource === "tasks" && body.completedAt === null) {
        record.completedAt = null;
        record.completionContext = null;
        // Explicit reopen — outranks earlier completions in the sticky merge.
        record.reopenedAt = record.updatedAt;
      }
      commitState(revision + 1);
      const respBody = resource === "tasks" ? { task: record } : { [singular]: record };
      if (req.headers["idempotency-key"]) receipts[req.headers["idempotency-key"]] = { status: 200, body: respBody };
      return json(res, respBody);
    }
  }
  const completeMatch = pathname.match(/^\/tasks\/([A-Za-z0-9_-]{3,160})\/(complete|reopen)$/);
  if (completeMatch && req.method === "POST") {
    const [, id, action] = completeMatch;
    const doneKey = findKey("tasks", id);
    const record = doneKey ? state.tasks[doneKey] : null;
    if (!record) return json(res, { error: "not_found" }, 404);
    if (action === "complete" && !record.completedAt) {
      record.completedAt = nowIso();
      record.completionContext = { projectId: record.projectId, sectionId: record.sectionId ?? null, order: record.order };
    } else if (action === "reopen" && record.completedAt) {
      record.completedAt = null; record.completionContext = null;
      // Explicit reopen — outranks earlier completions in the sticky merge.
      record.reopenedAt = record.updatedAt = nowIso();
    }
    record.updatedAt = nowIso();
    commitState(revision + 1);
    return json(res, { task: record, revision });
  }
  // Reversible delete — same contract as the cloud worker: {confirm:"delete"}
  // marks a tombstone (newest deletedAt wins merges) and returns an undo token.
  const deleteMatch = pathname.match(/^\/(tasks|notes|projects|sections|labels|filters|order-items)\/([A-Za-z0-9_-]{3,160})\/delete$/);
  if (deleteMatch && req.method === "POST") {
    const receipt = receipts[req.headers["idempotency-key"]];
    if (receipt) return json(res, receipt.body, receipt.status);
    let body; try { body = JSON.parse(await readBody(req) || "{}"); } catch { return json(res, { error: "invalid_json" }, 400); }
    if (body.confirm !== "delete") return json(res, { error: "invalid_payload", message: "confirm=delete required." }, 422);
    const collection = RESOURCE_MAP[deleteMatch[1]].collection;
    const id = deleteMatch[2];
    const delKey = findKey(collection, id);
    const record = delKey ? state[collection][delKey] : null;
    if (!record) return json(res, { error: "not_found" }, 404);
    const undo = removeRecord(deleteMatch[1], delKey, id);
    if (undo.error) return json(res, undo, 422);
    const respBody = { deleted: true, undo };
    if (req.headers["idempotency-key"]) receipts[req.headers["idempotency-key"]] = { status: 200, body: respBody };
    return json(res, respBody);
  }
  const createMatch = pathname.match(/^\/(tasks|notes|projects|sections|labels|filters|order-items)$/);
  if (createMatch && req.method === "POST") {
    const receipt = receipts[req.headers["idempotency-key"]];
    if (receipt) return json(res, receipt.body, receipt.status);
    let body; try { body = JSON.parse(await readBody(req) || "{}"); } catch { return json(res, { error: "invalid_json" }, 400); }
    const { singular, collection } = RESOURCE_MAP[createMatch[1]];
    const id = `${singular.replace(/-/g, "_")}-${randomUUID().slice(0, 24)}`;
    const input = { ...body, id };
    if (createMatch[1] === "tasks") { input.content = String(body.title ?? body.content ?? "Untitled"); if (body.due) input.due = fullDue(body.due); }
    const action = { tasks: "task.add", notes: "note.add", projects: "project.add", sections: "section.add", filters: "filter.add", "order-items": "order.add" }[createMatch[1]];
    if (!action) return json(res, { error: "not_supported", message: "Labels are no longer part of Daymark." }, 410);
    const result = applyAction({ type: action, input });
    if (!result.ok) return json(res, { error: "invalid_payload", message: result.message }, 422);
    const record = state[collection][id];
    const respBody = resource2(createMatch[1], record);
    if (req.headers["idempotency-key"]) receipts[req.headers["idempotency-key"]] = { status: 201, body: respBody };
    return json(res, respBody, 201);
  }
  return json(res, { error: "not_found" }, 404);
}
function fullDue(due) {
  if (typeof due === "string") return { date: due, time: null, timezone: null, recurrence: null };
  return { date: due.date, time: due.time ?? null, timezone: due.timezone ?? null, recurrence: due.recurrence ?? null };
}
function removeRecord(resource, storedKey, id) {
  const action = {
    tasks: { type: "task.delete", taskId: storedKey }, notes: { type: "note.delete", noteId: storedKey },
    projects: { type: "project.delete", projectId: storedKey }, sections: { type: "section.remove", sectionId: storedKey },
    "order-items": { type: "order.remove", itemId: storedKey },
  }[resource];
  if (!action) {
    const { collection } = RESOURCE_MAP[resource];
    delete state[collection][storedKey];
    markTombstone(state, collection, id, nowIso());
    commitState(revision + 1);
    return { id: null };
  }
  const result = applyAction(action);
  if (!result.ok) return { error: "invalid_payload", message: result.message };
  if (storedKey !== id) { markTombstone(state, RESOURCE_MAP[resource].collection, id, nowIso()); commitState(revision + 1); }
  return { id: result.undoId, expiresAt: new Date(Date.now() + 30 * 60_000).toISOString() };
}
function resource2(resource, record) {
  if (resource === "tasks") return { task: record };
  const { singular } = RESOURCE_MAP[resource];
  return { [singular]: record };
}
function stateKey() {
  // The local server trusts the canonical key from the seed; else any 22-char key is accepted on first PUT.
  return state?.__syncKey ?? null;
}

const CLIENT_DIR = (process.env.DAYMARK_CLIENT_DIR || null)
  ?? join(__dirname, "..", "dist", "client");
// Self-heal (root cause 2026-11-23: project dist/ and node_modules/ were deleted by an unidentified
// non-git process, so GET / returned {"error":"not_found"} and the Windows app showed it).
// Two durable mirrors live outside the project (and on another drive); every 60s the server restores
// the project client from a mirror if it is gone, and refreshes the mirrors from the project when it is newer.
import { cpSync } from "node:fs";
const CLIENT_MIRRORS = [join(__dirname, "..", "data", "client-mirror")]; // 2026-12-15: in-folder only
function clientHealthy(dir) {
  try { return existsSync(join(dir, "index.html")) && existsSync(join(dir, "assets")); } catch { return false; }
}
function clientStamp(dir) {
  try { return statSync(join(dir, "index.html")).mtimeMs; } catch { return 0; }
}
function healClient() {
  try {
    const mirrorOk = CLIENT_MIRRORS.filter(clientHealthy);
    if (clientHealthy(CLIENT_DIR)) {
      const ts = clientStamp(CLIENT_DIR);
      for (const m of CLIENT_MIRRORS) {
        if (!clientHealthy(m) || clientStamp(m) < ts) {
          mkdirSync(m, { recursive: true });
          cpSync(CLIENT_DIR, m, { recursive: true, force: true });
          console.log(`[daymark-local] client mirror refreshed: ${m}`);
        }
      }
    } else if (mirrorOk.length) {
      mkdirSync(CLIENT_DIR, { recursive: true });
      cpSync(mirrorOk[0], CLIENT_DIR, { recursive: true, force: true });
      console.log(`[daymark-local] client dir was missing; restored from ${mirrorOk[0]}`);
    }
  } catch (e) { console.error("[daymark-local] healClient failed:", e?.message ?? e); }
}
healClient(); healClient(); // 2nd pass: after a restore, also seed the other mirrors
setInterval(healClient, 60_000).unref();
const CLIENT_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ico": "image/x-icon",
};
function serveClientFile(pathname) {
  let relative = decodeURIComponent(pathname).replace(/^\/+/, "").replace(/\\/g, "/");
  if (relative.includes("\0") || relative.split("/").includes("..")) return null;
  if (relative === "" || !extname(relative)) relative = "index.html";
  // Permanent self-heal: if the project dist/client is ever deleted, fall back to the durable backup copy.
  const clientRoot = CLIENT_DIR;
  const filePath = normalize(join(clientRoot, relative));
  if (!filePath.startsWith(normalize(clientRoot))) return null;
  if (!existsSync(filePath)) return null;
  const info = statSync(filePath);
  if (!info.isFile()) return null;
  let cached = clientFiles.get(filePath);
  if (!cached || cached.mtimeMs !== info.mtimeMs || cached.size !== info.size) {
    const body = readFileSync(filePath);
    const type = CLIENT_TYPES[extname(filePath).toLowerCase()] ?? "application/octet-stream";
    cached = { mtimeMs: info.mtimeMs, size: info.size, body, type, gzip: /^text|json|svg/.test(type) && body.length > 1400 ? gzipSync(body, { level: 9 }) : null };
    clientFiles.set(filePath, cached);
    if (clientFiles.size > 60) clientFiles.delete(clientFiles.keys().next().value);
  }
  return { body: cached.body, gzip: cached.gzip, type: cached.type, immutable: relative.startsWith("assets/") };
}
const clientFiles = new Map();
let manifestCache = { stamp: "", value: null };
/** What the current screens consist of, so the phone app can fetch a newer version by itself. */
function clientManifest() {
  const stamp = String(clientStamp(CLIENT_DIR));
  if (manifestCache.stamp === stamp && manifestCache.value) return manifestCache.value;
  const hash = (path) => createHash("sha256").update(readFileSync(join(CLIENT_DIR, path))).digest("hex");
  const paths = ["index.html", ...readdirSync(join(CLIENT_DIR, "assets")).filter((name) => /\.(js|css|woff2?)$/.test(name)).map((name) => `assets/${name}`)];
  const value = { id: hash("index.html"), files: paths.map((path) => ({ path, sha256: hash(path), size: statSync(join(CLIENT_DIR, path)).size })) };
  manifestCache = { stamp, value };
  return value;
}

// ---------- AI agents: MCP, its login, and the API description ----------
/** Everything an agent needs to start, readable without a login. It holds no data and no secret. */
function agentGuide(origin) {
  return {
    name: "Daymark",
    version: VERSION,
    about: "The user's own task manager: projects, tasks, notes, the Order lanes, diary and reminders. This address is the only one; no bot filter sits in front of it.",
    mcp: `${origin}/mcp`,
    transport: "Streamable HTTP",
    login: "OAuth in the browser, or the header Authorization: Bearer <connection password or token>",
    api: `${origin}/api/agent/v1/tools/<tool>`,
    openapi: `${origin}/api/openapi.json`,
    without_mcp: [
      `Every tool is POST ${origin}/api/agent/v1/tools/<tool> with a JSON body and the header Authorization: Bearer <token>.`,
      `GET ${origin}/api/agent/v1/tools lists the tools with their arguments. Call get_overview first.`,
      "Every change answers with an undo_id; POST the tool undo with it to take the change back.",
    ],
    without_password: [
      `POST ${origin}/oauth/device with the JSON body {"client_name":"<your name>"}.`,
      "Give the user the link in verification_uri_complete. They open it on any device and type their connection password.",
      `POST ${origin}/oauth/token with the JSON body {"grant_type":"device_code","device_code":"<device_code>"} every 5 seconds until it holds access_token.`,
      "Keep access_token and send it as the Bearer token. It does not have to be renewed; the user can end it in Settings, Connect AI agents.",
    ],
    answers: { 401: "No token, or a wrong one", 404: "The address is incomplete or the tool does not exist", 422: "The request cannot be carried out; message says why", 429: "Too many wrong attempts from your address; wait 15 minutes" },
  };
}
function agentGuideText(origin) {
  const guide = agentGuide(origin);
  return [`# Daymark ${guide.version}`, "", guide.about, "", "## With MCP", `Address: ${guide.mcp} (${guide.transport}). Login: ${guide.login}.`, "", "## Without MCP", ...guide.without_mcp.map((line) => `- ${line}`),
    `- Description for importing: ${guide.openapi}`, "", "## Without the password", ...guide.without_password.map((line, index) => `${index + 1}. ${line}`), "",
    "## Answers", ...Object.entries(guide.answers).map(([status, meaning]) => `- ${status}: ${meaning}`), ""].join("\n");
}
/** Form fields, also when the agent sent them as JSON. */
function fields(text, req) {
  if (!String(req.headers["content-type"] ?? "").includes("json")) return new URLSearchParams(text);
  let body = {}; try { body = JSON.parse(text || "{}"); } catch {}
  return new URLSearchParams(Object.entries(body ?? {}).filter(([, value]) => ["string", "number"].includes(typeof value)).map(([name, value]) => [name, String(value)]));
}
/** The answer to a request without a valid login: says what to send and where an agent can get it. */
function refuseAgent(req, res) {
  const blocked = auth.blocked(callerAddress(req));
  const origin = baseUrl(req);
  return json(res, { error: blocked ? "too_many_attempts" : "unauthorized", message: blocked ? "Too many wrong attempts from your address. Wait 15 minutes."
    : `Send the header Authorization: Bearer <connection password or token>. An agent without one starts with POST ${origin}/oauth/device; the steps are at ${origin}/api/agent/v1`, help: `${origin}/api/agent/v1` },
  blocked ? 429 : 401, { ...CORS, "WWW-Authenticate": 'Bearer realm="Daymark"' });
}
async function handleAgentEntry(req, res, pathname, url) {
  const origin = baseUrl(req);
  const relayed = isRelayed(req);
  const open = { ...CORS, "Access-Control-Allow-Headers": "*" };
  // From outside, agents may also be web pages: every request has to carry its own secret, so no page can borrow a login.
  const reply = relayed ? { ...CORS, "Access-Control-Expose-Headers": "WWW-Authenticate" } : {};
  if ((relayed && pathname === "/" && req.method !== "POST") || pathname === "/api/agent/v1") return json(res, agentGuide(origin), 200, open);
  if (pathname === "/llms.txt") { res.writeHead(200, { ...open, "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" }); return res.end(agentGuideText(origin)); }
  if (pathname === "/api/openapi.json") return json(res, openApi(tools.list(), origin, VERSION), 200, open);
  if (pathname.startsWith("/.well-known/oauth-protected-resource")) return json(res, oauth.resource(origin), 200, open);
  if (pathname.startsWith("/.well-known/oauth-authorization-server")) return json(res, oauth.metadata(origin), 200, open);
  if (pathname === "/oauth/register" && req.method === "POST") {
    let body; try { body = JSON.parse(await readBody(req, 20_000)); } catch { return json(res, { error: "invalid_client_metadata" }, 400, open); }
    const answer = oauth.register(body, relayed ? callerAddress(req) : null);
    return json(res, answer.body, answer.status, open);
  }
  if (pathname === "/oauth/token" && req.method === "POST") {
    const answer = oauth.token(fields(await readBody(req, 20_000), req));
    return json(res, answer.body, answer.status, open);
  }
  const pageHeaders = { "Cache-Control": "no-store", "X-Frame-Options": "DENY", "Referrer-Policy": "no-referrer", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'" };
  // An agent without a browser asks for a link; the user opens it and types the password there.
  if (pathname === "/oauth/device" && req.method === "POST") {
    const asked = fields(await readBody(req, 20_000), req);
    const answer = oauth.device(Object.fromEntries(asked), origin, relayed ? callerAddress(req) : null);
    return json(res, answer.body, answer.status, open);
  }
  if (pathname === "/oauth/connect" && (req.method === "GET" || req.method === "POST")) {
    const params = req.method === "GET" ? url.searchParams : new URLSearchParams(await readBody(req, 20_000));
    const answer = await oauth.connect(params, req.method === "POST" ? params.get("password") ?? "" : null, origin, callerAddress(req));
    res.writeHead(answer.status, { ...pageHeaders, "Content-Type": "text/html; charset=utf-8" });
    return res.end(answer.html);
  }
  if (pathname === "/oauth/authorize" && (req.method === "GET" || req.method === "POST")) {
    const params = req.method === "GET" ? url.searchParams : new URLSearchParams(await readBody(req, 20_000));
    const password = req.method === "POST" ? params.get("password") ?? "" : null;
    const answer = await oauth.authorize(params, password, origin, callerAddress(req));
    const headers = pageHeaders;
    if (answer.location) { res.writeHead(302, { ...headers, Location: answer.location }); return res.end(); }
    res.writeHead(answer.status, { ...headers, "Content-Type": "text/html; charset=utf-8" });
    return res.end(answer.html);
  }
  if (!["/mcp", "/mcp/"].includes(pathname) && !(relayed && pathname === "/")) return json(res, { error: "not_found" }, 404, {});
  // A browser page may only call the MCP endpoint from this server's own origin.
  if (!relayed && req.headers.origin && req.headers.origin !== origin) return json(res, { jsonrpc: "2.0", id: null, error: { code: -32000, message: "Origin not allowed." } }, 403, {});
  if (!(await identify(req))) {
    const blocked = auth.blocked(callerAddress(req));
    return json(res, { error: blocked ? "too_many_attempts" : "unauthorized", message: "Log in, or send the connection password as a Bearer token." }, blocked ? 429 : 401,
      { ...reply, "WWW-Authenticate": `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp", scope="daymark"` });
  }
  if (req.method !== "POST") { res.writeHead(405, { ...reply, Allow: "POST" }); return res.end(); }
  let message; try { message = JSON.parse(await readBody(req, MAX_ATTACH_BODY)); } catch { return json(res, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "The body is not valid JSON." } }, 400, reply); }
  const answer = mcp.handle(message, req.headers["mcp-protocol-version"]);
  if (!answer.body) { res.writeHead(answer.status, reply); return res.end(); }
  return json(res, answer.body, answer.status, reply);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  const pathname = url.pathname;
  // Request journal: makes every client's sync traffic observable on disk so
  // sync failures can be diagnosed from evidence instead of guesswork.
  if ((pathname.startsWith("/api/") && !pathname.endsWith("/claude-live")) || isRelayed(req)) {
    const started = Date.now();
    const isChanges = pathname.endsWith("/changes");
    const reqLog = `${new Date().toISOString()} ${callerAddress(req)} ${req.method} ${pathname.replace(/\/sync\/[A-Za-z0-9_-]{22}(?=\/|$)/, "/sync/<key>")} ua="${String(req.headers["user-agent"] ?? "").slice(0, 40)}" len=${req.headers["content-length"] ?? 0}`;
    // Long-poll /changes: journal only deliveries (200) and aborts, never the 204 idle cycles.
    res.on("close", () => {
      if (isChanges && !res.writableFinished) logRequest(`${reqLog} -> ABORTED (${Date.now() - started}ms)`);
    });
    res.on("finish", () => {
      if (isChanges && res.statusCode === 204) return;
      logRequest(`${reqLog} -> ${res.statusCode} (${Date.now() - started}ms)`);
    });
  }
  try {
    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET,PUT,POST,PATCH,DELETE,OPTIONS",
        "Access-Control-Allow-Headers": "Authorization, Content-Type, Idempotency-Key, X-Daymark-Sync-Key, MCP-Protocol-Version, Mcp-Method, Mcp-Name" + (isRelayed(req) ? ", X-Daymark-Password, X-API-Key, Mcp-Session-Id, Last-Event-ID" : ""),
        "Access-Control-Max-Age": "7200",
      });
      return res.end();
    }
    if (pathname === "/api/health") return json(res, { service: "daymark-local", status: "ready", protocolVersion: 4, version: VERSION, serverTime: nowIso() });
    if (!isOwnHost(req.headers.host)) return json(res, { error: "unknown_host" }, 421, {});
    if (isRelayed(req) && !isAgentRoute(pathname)) return json(res, { error: "not_found" }, 404, {});
    if (pathname === "/api/client") return json(res, clientManifest());
    if ((isRelayed(req) && pathname === "/") || pathname === "/mcp" || pathname === "/mcp/" || pathname.startsWith("/oauth/") || pathname.startsWith("/.well-known/oauth-") || pathname === "/api/openapi.json" || pathname === "/api/agent/v1" || pathname === "/llms.txt") return handleAgentEntry(req, res, pathname, url);
    // Pairing a device: the user's own computer or Tailscale devices need nothing
    // more; any other address needs the connection password. The custom header
    // keeps web pages out, because browsers may not send it across origins.
    if (pathname === "/api/pair" && req.method === "POST") {
      if (!req.headers["x-daymark-pair"]) return json(res, { error: "forbidden" }, 403, {});
      const allowed = isTrustedAddress(callerAddress(req)) || Boolean(await identify(req));
      if (!allowed) return json(res, { error: auth.blocked(callerAddress(req)) ? "too_many_attempts" : "password_required" }, 401, {});
      return json(res, { key: state.__syncKey, hosts: serverAddresses() }, 200, {});
    }
    if (pathname === "/api/connection" && req.method === "GET") {
      if (keyForToken(credentialOf(req), req)?.id !== "sync-key") return json(res, { error: "unauthorized" }, 401);
      return json(res, { hosts: serverAddresses(), publicUrl: publicUrl(), passwordSet: auth.hasPassword(), agents: oauth.agents(), version: VERSION });
    }
    const agentLogin = pathname.match(/^\/api\/connection\/agents\/([A-Za-z0-9_-]{8,60})$/);
    if (agentLogin && req.method === "DELETE") {
      if (keyForToken(credentialOf(req), req)?.id !== "sync-key") return json(res, { error: "unauthorized" }, 401);
      oauth.revoke(agentLogin[1]);
      res.writeHead(204, CORS); return res.end();
    }
    // A new key for the workspace, when the old one may have been seen by others. Phones pair again.
    if (pathname === "/api/key" && req.method === "POST") {
      if (!isLoopback(req) || keyForToken(credentialOf(req), req)?.id !== "sync-key") return json(res, { error: "unauthorized" }, 401);
      state.__replacedKeys = [...new Set([state.__syncKey, ...(state.__knownKeys ?? []), ...(state.__replacedKeys ?? [])])].slice(0, 5);
      state.__knownKeys = [];
      state.__syncKey = newKey();
      persistState();
      return json(res, { replaced: true });
    }
    if (pathname === "/api/password" && req.method === "PUT") {
      const known = keyForToken(credentialOf(req), req);
      if (!known || known.id !== "sync-key") return json(res, { error: "unauthorized" }, 401);
      let body; try { body = JSON.parse(await readBody(req, 10_000) || "{}"); } catch { return json(res, { error: "invalid_json" }, 400); }
      try { auth.setPassword(body.password); } catch (error) { return json(res, { error: "invalid_password", message: error.message }, 422); }
      oauth.revokeAll();
      return json(res, { saved: true }, 200);
    }
    if (pathname === "/api/sync/pair-canonical" && req.method === "POST") {
      if (!isTrustedAddress(callerAddress(req))) return json(res, { error: "password_required" }, 401);
      if (!state) return json(res, { error: "workspace_not_initialized" }, 409);
      const key = state.__syncKey;
      res.setHeader("Set-Cookie", `daymark.sync-key=${key}; Path=/; Max-Age=315360000; SameSite=Strict`);
      return json(res, { paired: true });
    }
    // Live Claude sessions feed (read-only; long-polls with ?since=<seq>).
    const syncLive = pathname.match(/^\/api\/sync\/([A-Za-z0-9_-]{22})\/claude-live$/);
    if (syncLive && req.method === "GET") {
      if (!isKnownSyncKey(syncLive[1], req)) return json(res, { error: "not_found" }, 404);
      return handleClaudeLive(req, res, url);
    }
    // Attachment bytes: legacy path (key in URL) and contract path (key in header).
    const syncAttach = pathname.match(/^\/api\/sync\/([A-Za-z0-9_-]{22})\/attachments\/([A-Za-z0-9_-]{3,80})$/);
    const contractAttach = pathname.match(/^\/api\/sync\/attachment\/([A-Za-z0-9_-]{3,80})$/);
    if ((syncAttach || contractAttach) && req.method === "GET") {
      const k = syncAttach ? syncAttach[1] : (bearer(req) || String(req.headers["x-daymark-sync-key"] ?? ""));
      if (!isKnownSyncKey(k, req)) return json(res, { error: "not_found" }, 404);
      const record = readAttachment(syncAttach ? syncAttach[2] : contractAttach[1]);
      if (!record) return json(res, { error: "not_found" }, 404);
      if (contractAttach) return json(res, { attachment: record, ...record });
      const bytes = Buffer.from(record.dataBase64 ?? "", "base64");
      res.writeHead(200, {
        "Content-Type": record.mimeType || "application/octet-stream",
        "Content-Length": bytes.length,
        "Content-Disposition": `inline; filename="${String(record.name ?? "file").replace(/[^\w.\- ]/g, "_")}"`,
        "Cache-Control": "private, max-age=86400",
        "Access-Control-Allow-Origin": "*",
      });
      return res.end(bytes);
    }
    const syncMatch = pathname.match(/^\/api\/sync\/([A-Za-z0-9_-]{22})$/);
    const syncChanges = pathname.match(/^\/api\/sync\/([A-Za-z0-9_-]{22})\/changes$/);
    const syncFeed = pathname.match(/^\/api\/sync\/([A-Za-z0-9_-]{22})\/reminder-feed$/);
    if ((syncFeed || syncChanges) && !isKnownSyncKey((syncFeed ?? syncChanges)[1], req)) return json(res, { error: "not_found" }, 404);
    if (syncFeed) return handleSync(req, res, syncFeed[1], pathname, url);
    if (syncChanges) return handleSync(req, res, syncChanges[1], pathname + "/changes", url);
    if (syncMatch) {
      // A key is only ever handed out by pairing, never made up by a client.
      if (!isKnownSyncKey(syncMatch[1], req)) return json(res, { error: "not_found" }, 404);
      return handleSync(req, res, syncMatch[1], pathname, url);
    }
    if (pathname.startsWith("/api/agent/v1/")) return handleAgent(req, res, pathname.slice("/api/agent/v1".length), url);
    if (pathname === "/.well-known/daymark-ai.json") return json(res, { daymark: true, api: "/api/agent/v1", local: true });
    // Static web client (same contract as the cloud worker's ASSETS binding):
    // serve dist/client with index.html fallback for HTML routes. HTML responses
    // carry the canonical pairing cookie exactly like the cloud worker's
    // withPairingCookie — the client reads it to find the sync key.
    if (req.method === "GET" || req.method === "HEAD") {
      const file = serveClientFile(pathname);
      if (file) {
        const headers = {
          "Content-Type": file.type,
          "Cache-Control": file.immutable ? "public, max-age=31536000, immutable" : "no-store",
          "Access-Control-Allow-Origin": "*",
        };
        if (file.type.startsWith("text/html") && state?.__syncKey && isTrustedAddress(callerAddress(req))) {
          headers["Set-Cookie"] = `daymark.sync-key=${state.__syncKey}; Path=/; Max-Age=315360000; SameSite=Strict`;
        }
        if (file.gzip && /\bgzip\b/.test(String(req.headers["accept-encoding"] ?? "")) && !isLoopback(req)) {
          headers["Content-Encoding"] = "gzip";
          headers.Vary = "Accept-Encoding";
          file.body = file.gzip;
        }
        headers["Content-Length"] = file.body.length;
        res.writeHead(200, headers);
        return req.method === "HEAD" ? res.end() : res.end(file.body);
      }
    }
    return json(res, { error: "not_found" }, 404);
  } catch (error) {
    return json(res, { error: "internal", message: String(error?.message ?? error) }, 500);
  }
});

// accept the first arg as the seed file if provided
const seedArg = process.argv[2];
if (seedArg && existsSync(seedArg)) {
  const seeded = JSON.parse(readFileSync(seedArg, "utf8"));
  revision = Number(seeded.revision ?? 1);
  state = seeded.state ?? seeded;
  state.revision = revision;
  ensureCollections(state);
  sanitizeSyncState(state);
  persistState();
  console.log(`[daymark-local] seeded from ${seedArg} at revision ${revision}`);
}

// ---------- reminder voice scheduler (user law 2026-10-27) ----------
// Reminders must fire at their exact alert time with a VOICE notification on
// this PC, with zero dependency on the Electron app running: this server is
// the one always-on entry, so it owns the timers. Schedule ids mirror the
// web client's toNativeReminderSchemes so a reminder edited on any device
// gets a fresh id (and re-arms) everywhere.
const REMINDER_VOICE_LEDGER = join(DATA_DIR, "reminder-voice-delivered.json");
const REMINDER_VOICE_LOG = join(DATA_DIR, "reminder-voice.log");
const REMINDER_SWEEP_MS = 20_000;
const REMINDER_MAX_OVERDUE_MS = 24 * 60 * 60_000; // never shout a day-late reminder
const VOICE_DISABLED = process.env.DAYMARK_DISABLE_REMINDER_VOICE === "1";
let reminderTimers = new Map();
let reminderDelivered = {};
try { reminderDelivered = JSON.parse(readFileSync(REMINDER_VOICE_LEDGER, "utf8")); } catch {}

function reminderLog(message) {
  const line = `${new Date().toISOString()} ${message}`;
  try { appendFileSync(REMINDER_VOICE_LOG, line + "\n"); } catch {}
  console.log(`[daymark-reminder] ${message}`);
}

function reminderSchedules(s) {
  const out = [];
  for (const reminder of Object.values(s?.reminders ?? {})) {
    const eventAt = Date.parse(reminder?.eventAt);
    if (!Number.isFinite(eventAt)) continue;
    const offsets = Array.isArray(reminder?.offsets) ? reminder.offsets : [];
    offsets.forEach((offset, index) => {
      const minutes = Number(offset?.minutes);
      if (!Number.isInteger(minutes) || minutes < 0) return;
      if (offset?.direction !== "before" && offset?.direction !== "after") return;
      const sound = ["soft", "alert", "alarm"].includes(offset?.sound) ? offset.sound : "alert";
      const alertAt = eventAt + (offset.direction === "before" ? -1 : 1) * minutes * 60_000;
      out.push({
        id: `${reminder.id}:v${reminder.updatedAt}:${offset.id}:${index}:${eventAt}`,
        version: reminder.updatedAt,
        reminderId: reminder.id,
        title: String(reminder.title ?? "Reminder"),
        details: String(reminder.details ?? ""),
        eventAt,
        alertAt,
        minutes,
        direction: offset.direction,
        ordinal: index + 1,
        total: offsets.length,
        sound,
      });
    });
  }
  return out;
}

function speakOnWindows(text) {
  const safe = String(text)
    .replace(/[“”„]/g, '"')
    .replace(/['’‘]/g, "''") // escape for a PS single-quoted string
    .replace(/["<>]/g, "")
    .slice(0, 400);
  const script = `Add-Type -AssemblyName System.Speech; (New-Object System.Speech.Synthesis.SpeechSynthesizer).Speak('${safe}')`;
  try {
    const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", script], {
      windowsHide: true,
      detached: true,
      stdio: "ignore",
    });
    child.unref();
  } catch (error) {
    reminderLog(`voice spawn failed: ${String(error?.message ?? error)}`);
  }
}

function deliverReminderVoice(schedule) {
  if (reminderDelivered[schedule.id]) return;
  reminderDelivered[schedule.id] = new Date().toISOString();
  const ids = Object.keys(reminderDelivered);
  if (ids.length > 500) for (const id of ids.slice(0, ids.length - 400)) delete reminderDelivered[id];
  try { writeFileSync(REMINDER_VOICE_LEDGER, JSON.stringify(reminderDelivered)); } catch {}
  const lateMs = Date.now() - schedule.alertAt;
  reminderLog(`VOICE "${schedule.title}" scheduled=${new Date(schedule.alertAt).toISOString()} fired=${new Date().toISOString()} lateMs=${lateMs}`);
  if (VOICE_DISABLED) {
    reminderLog("voice muted (DAYMARK_DISABLE_REMINDER_VOICE=1)");
    return;
  }
  speakOnWindows(`Daymark reminder. ${schedule.title}.${schedule.details ? ` ${schedule.details}.` : ""}`);
}

function armReminderTimers() {
  const now = Date.now();
  const wanted = new Map();
  for (const schedule of reminderSchedules(state)) {
    if (reminderDelivered[schedule.id]) continue;
    const delay = schedule.alertAt - now;
    if (delay > 0) {
      const timer = setTimeout(() => {
        reminderTimers.delete(schedule.id);
        deliverReminderVoice(schedule);
      }, delay);
      wanted.set(schedule.id, timer);
    } else if (now - schedule.alertAt <= REMINDER_MAX_OVERDUE_MS) {
      // Catch-up: the machine slept through the moment — speak on wake, but
      // only within the same day (a month-old reminder shouting at boot is
      // worse than silence).
      deliverReminderVoice(schedule);
    }
  }
  for (const [id, timer] of reminderTimers) if (!wanted.has(id)) clearTimeout(timer);
  reminderTimers = wanted;
}

server.listen(PORT, "0.0.0.0", () => {
  console.log(`[daymark-local] listening on http://127.0.0.1:${PORT} (LAN: port reachable via host IP)`);
  console.log(`[daymark-local] data dir: ${DATA_DIR}`);
  console.log(`[daymark-local] revision: ${revision}, state ${state ? JSON.stringify(state).length : 0} bytes`);
  armReminderTimers();
});

// Keep reminder timers aligned with the live state: every committed revision
// (any device's sync push) re-arms, and the sweep repairs sleep drift.
setInterval(armReminderTimers, REMINDER_SWEEP_MS);
const _commitState = commitState;
commitState = function (nextRevision, options) {
  _commitState(nextRevision, options);
  armReminderTimers();
};
process.on("uncaughtException", e => { console.error("[daymark] uncaught", e); if (e && (e.code === "EACCES" || e.code === "EADDRINUSE")) process.exit(1); }); process.on("unhandledRejection", e => console.error("[daymark] unhandled", e));

// Start-up managers sometimes disable the scheduled task that starts this server.
// Turn it on again, without a window. The Run entry starts the server at sign-in anyway.
function guardOwnTask() {
  if (process.platform !== "win32" || process.env.DAYMARK_NO_TASK_GUARD === "1") return;
  const q = spawn("schtasks.exe", ["/Query", "/TN", "DaymarkLocalSyncServer", "/FO", "CSV", "/NH"], { windowsHide: true });
  let out = "";
  q.stdout.on("data", d => { out += d; });
  q.on("error", () => {});
  q.on("close", () => {
    if (!/"Disabled"/i.test(out)) return;
    const c = spawn("schtasks.exe", ["/Change", "/TN", "DaymarkLocalSyncServer", "/ENABLE"], { windowsHide: true });
    c.on("error", () => {});
    c.on("close", code => console.error(`[daymark-local] ${nowIso()} task DaymarkLocalSyncServer was disabled; re-enable exit ${code}`));
  });
}
setTimeout(guardOwnTask, 10_000);
setInterval(guardOwnTask, 60 * 60_000);
