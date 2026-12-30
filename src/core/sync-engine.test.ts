import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { stateDigest } from "./records";
import { createMemoryRecordStore, type RecordStore } from "./record-store";
import { createEmptyState, createSampleState } from "./sample-data";
import { SyncEngine } from "./sync-engine";
import type { SyncStatus } from "./sync";
import { openWorkspaceStore, type WorkspaceStore } from "./workspace-store";

const root = mkdtempSync(join(tmpdir(), "daymark-engine-"));
let port = 0;
let child: ChildProcess;
let base = "";
let key = "";

// Failures can be repeated: DAYMARK_SEED=<number printed by the failing run>.
const seed = Number(process.env.DAYMARK_SEED ?? Math.floor(Math.random() * 1e9));
let dice = seed;
const random = () => {
  dice = (dice + 0x6d2b79f5) | 0;
  let mixed = Math.imul(dice ^ (dice >>> 15), 1 | dice);
  mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
  return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
};
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check: () => boolean, what: string, limit = 6000) {
  const end = Date.now() + limit;
  while (!check()) {
    if (Date.now() > end) assert.fail(`Not reached in ${limit}ms: ${what}`);
    await pause(10);
  }
}
async function startServer(data = "data") {
  child = spawn(process.execPath, [join(root, "tools", "daymark-local-server.mjs")], {
    env: { ...process.env, DAYMARK_LOCAL_PORT: String(port), DAYMARK_LOCAL_DATA: join(root, data), DAYMARK_NO_CHILDREN: "1", DAYMARK_DISABLE_REMINDER_VOICE: "1", DAYMARK_NO_TASK_GUARD: "1" },
    stdio: "ignore",
  });
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try { if ((await fetch(`${base}/api/health`)).ok) return; } catch { /* starting */ }
    await pause(50);
  }
  throw new Error("The server did not start.");
}
async function stopServer() {
  const exited = new Promise((resolve) => child.once("exit", resolve));
  child.kill();
  await exited;
}
const pair = async () => ((await (await fetch(`${base}/api/pair`, { method: "POST", headers: { "X-Daymark-Pair": "1" } })).json()) as { key: string }).key;
const serverState = async () => ((await (await fetch(`${base}/api/sync/${key}`)).json()) as { state: { tasks: Record<string, { content: string; completedAt: string | null }>; projects: Record<string, unknown> } }).state;

type Network = { online: boolean; stalled: boolean; failRate: number; up: number; down: number };
type Device = { store: WorkspaceStore; engine: SyncEngine; network: Network; records: RecordStore; status: SyncStatus; held: { value: boolean }; stop: () => void };
const devices: Device[] = [];

async function device(records: RecordStore = createMemoryRecordStore(), syncKey = key): Promise<Device> {
  const store = await openWorkspaceStore(null, async () => records);
  const network: Network = { online: true, stalled: false, failRate: 0, up: 0, down: 0 };
  const held = { value: false };
  const made = { store, network, records, held, status: "starting" as SyncStatus } as Device;
  const faulty: typeof fetch = async (input, init) => {
    if (!network.online) throw new TypeError("Failed to fetch");
    if (network.stalled) {
      return new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)));
    }
    network.up += String(init?.body ?? "").length;
    const lostRequest = random() < network.failRate / 2;
    if (lostRequest) throw new TypeError("Failed to fetch");
    const response = await fetch(input, init);
    // The server did its work, but the answer never arrives.
    if (random() < network.failRate / 2) throw new TypeError("Failed to fetch");
    const text = await response.text();
    network.down += text.length;
    return new Response(response.status === 204 ? null : text, { status: response.status, headers: response.headers });
  };
  made.engine = new SyncEngine({ store, key: syncKey, fetch: faulty, origins: () => [base], isHeld: () => held.value, onStatus: (status) => { made.status = status; } });
  made.stop = () => made.engine.stop();
  made.engine.start();
  devices.push(made);
  return made;
}
const add = (from: Device, content: string) => {
  const result = from.store.dispatch({ type: "task.add", input: { content } });
  assert.ok(result.ok);
  return Object.values(from.store.getState().tasks).find((task) => task.content === content)!.id;
};
const task = (from: Device, id: string) => from.store.getState().tasks[id];
const same = (...all: Device[]) => new Set(all.map((entry) => stateDigest(entry.store.getState()))).size === 1 && all.every((entry) => !entry.store.pending());

before(async () => {
  port = await new Promise((resolve) => { const probe = createServer().listen(0, "127.0.0.1", () => { const { port: free } = probe.address() as { port: number }; probe.close(() => resolve(free)); }); });
  base = `http://127.0.0.1:${port}`;
  mkdirSync(join(root, "tools"), { recursive: true });
  cpSync(fileURLToPath(new URL("../../server/", import.meta.url)), join(root, "tools"), { recursive: true });
  mkdirSync(join(root, "dist", "client", "assets"), { recursive: true });
  writeFileSync(join(root, "dist", "client", "index.html"), "<!doctype html>");
  await startServer();
  key = await pair();
});
after(async () => {
  devices.forEach((entry) => entry.stop());
  await stopServer();
  rmSync(root, { recursive: true, force: true });
});

test("an edit on one device appears on the other almost at once, as a small message", async () => {
  const [phone, pc] = [await device(), await device()];
  await until(() => phone.status === "synced" && pc.status === "synced", "both connected");
  pc.network.down = 0;
  phone.network.up = 0;
  const began = performance.now();
  const id = add(phone, "Buy milk");
  await until(() => Boolean(task(pc, id)), "the PC shows the task");
  assert.ok(performance.now() - began < 500, "delivered within half a second");
  await until(() => same(phone, pc), "both equal");
  assert.ok(phone.network.up < 3000 && pc.network.down < 3000, `only the change travels (${phone.network.up} up, ${pc.network.down} down)`);
  pc.store.dispatch({ type: "task.complete", taskId: id });
  await until(() => Boolean(task(phone, id)?.completedAt), "completion reaches the phone");
  phone.store.dispatch({ type: "task.delete", taskId: id });
  await until(() => !task(pc, id), "deletion reaches the PC");
  phone.stop(); pc.stop();
});

test("edits made offline survive an app restart and are sent when the network is back", async () => {
  const records = createMemoryRecordStore();
  const phone = await device(records);
  await until(() => phone.status === "synced", "connected");
  phone.network.online = false;
  phone.engine.resume();
  const id = add(phone, "Written on the plane");
  await until(() => phone.status === "offline", "offline noticed");
  phone.stop();
  const reopened = await device(records);
  assert.ok(task(reopened, id), "still there after a restart");
  await until(() => !reopened.store.pending(), "sent");
  assert.ok((await serverState()).tasks[id]);
  reopened.stop();
});

test("both devices edit offline: different tasks both survive, the later edit of the same task wins", async () => {
  const [phone, pc] = [await device(), await device()];
  const shared = add(phone, "Shared");
  await until(() => Boolean(task(pc, shared)) && same(phone, pc), "shared task everywhere");
  for (const entry of [phone, pc]) { entry.network.online = false; entry.engine.resume(); }
  const a = add(phone, "Only phone");
  const b = add(pc, "Only PC");
  phone.store.dispatch({ type: "task.update", taskId: shared, patch: { content: "Phone version" } });
  await pause(5);
  pc.store.dispatch({ type: "task.update", taskId: shared, patch: { content: "PC version" } });
  phone.network.online = true; phone.engine.resume();
  await until(() => !phone.store.pending(), "phone sent first");
  pc.network.online = true; pc.engine.resume();
  await until(() => same(phone, pc) && Boolean(task(phone, b)) && Boolean(task(pc, a)), "converged");
  assert.equal(task(phone, shared).content, "PC version");
  phone.stop(); pc.stop();
});

test("a task completed on one device stays completed when an older edit arrives later", async () => {
  const [phone, pc] = [await device(), await device()];
  const id = add(phone, "Finish me");
  await until(() => Boolean(task(pc, id)), "shared");
  pc.network.online = false; pc.engine.resume();
  phone.store.dispatch({ type: "task.complete", taskId: id });
  await pause(5);
  pc.store.dispatch({ type: "task.update", taskId: id, patch: { priority: 1 } });
  await until(() => !phone.store.pending(), "completion sent");
  pc.network.online = true; pc.engine.resume();
  await until(() => same(phone, pc), "converged");
  assert.ok(task(pc, id).completedAt && task(phone, id).completedAt);
  phone.stop(); pc.stop();
});

test("a connection that dies silently does not block sync once the network changes", async () => {
  const [phone, pc] = [await device(), await device()];
  await until(() => phone.status === "synced" && pc.status === "synced", "connected");
  phone.network.stalled = true;
  phone.engine.resume();
  const mine = add(phone, "During the switch");
  const theirs = add(pc, "Meanwhile on the PC");
  await pause(2200);
  phone.network.stalled = false;
  const began = performance.now();
  phone.engine.resume();
  await until(() => Boolean(task(phone, theirs)) && Boolean(task(pc, mine)), "both directions recovered", 3000);
  assert.ok(performance.now() - began < 2000);
  phone.stop(); pc.stop();
});

test("while an editor is open remote changes wait, then arrive when it closes", async () => {
  const [phone, pc] = [await device(), await device()];
  await until(() => phone.status === "synced" && pc.status === "synced", "connected");
  phone.held.value = true;
  phone.network.down = 0;
  const id = add(pc, "Arrives later");
  await pause(400);
  assert.equal(task(phone, id), undefined);
  assert.ok(phone.network.down < 20_000, "no request loop while waiting");
  const own = add(phone, "Saved from the editor");
  phone.held.value = false;
  phone.engine.release();
  assert.ok(task(phone, id));
  await until(() => Boolean(task(pc, own)) && same(phone, pc), "converged");
  phone.stop(); pc.stop();
});

test("the sample content of a new install never reaches the real workspace", async () => {
  const before = Object.keys((await serverState()).tasks).length;
  const sample = createSampleState();
  const records = createMemoryRecordStore({ state: sample, origin: "sample", cursor: null, dirty: [] });
  const fresh = await device(records);
  await until(() => fresh.status === "synced", "connected");
  assert.equal(task(fresh, "task-welcome"), undefined);
  assert.equal(Object.keys((await serverState()).tasks).length, before);
  assert.equal(fresh.store.getState().projects["project-personal"], undefined);
  fresh.stop();
});

test("a server restart is invisible, and a server that lost its data is refilled by a device", async () => {
  const [phone, pc] = [await device(), await device()];
  await until(() => phone.status === "synced" && pc.status === "synced", "connected");
  const kept = add(phone, "Survives everything");
  await until(() => same(phone, pc) && Boolean(task(pc, kept)), "shared");
  await stopServer();
  const during = add(phone, "While the PC was off");
  await startServer();
  phone.engine.resume(); pc.engine.resume();
  await until(() => Boolean(task(pc, during)), "sent after the restart");

  await stopServer();
  await startServer("data-new");
  const fresh = await pair();
  assert.notEqual(fresh, key);
  phone.stop(); pc.stop();
  key = fresh;
  const moved = await device(phone.records, fresh);
  await until(() => moved.status === "synced" && !moved.store.pending(), "phone paired with the new PC");
  const state = await serverState();
  assert.ok(state.tasks[kept] && state.tasks[during], "the new PC received everything from the phone");
  assert.deepEqual(Object.keys(state.projects).sort(), Object.keys(moved.store.getState().projects).sort());
  moved.stop();
});

test("three devices with failing requests and random edits always end up identical", async () => {
  const all = [await device(), await device(), await device()];
  await until(() => all.every((entry) => entry.status === "synced"), "connected");
  for (const entry of all) entry.network.failRate = 0.4;
  const end = Date.now() + 4000;
  let count = 0;
  while (Date.now() < end) {
    const entry = all[Math.floor(random() * all.length)];
    const ids = Object.keys(entry.store.getState().tasks);
    const id = ids[Math.floor(random() * ids.length)];
    const choice = random();
    if (choice < 0.35 || !id) add(entry, `Random ${count}`);
    else if (choice < 0.6) entry.store.dispatch({ type: "task.update", taskId: id, patch: { content: `Edited ${count}` } });
    else if (choice < 0.75) entry.store.dispatch({ type: "task.complete", taskId: id });
    else if (choice < 0.85) entry.store.dispatch({ type: "task.uncomplete", taskId: id });
    else if (choice < 0.95) entry.store.dispatch({ type: "task.delete", taskId: id });
    else { entry.network.online = !entry.network.online; if (entry.network.online) entry.engine.resume(); }
    count += 1;
    await pause(6);
  }
  for (const entry of all) { entry.network.failRate = 0; entry.network.online = true; entry.engine.resume(); }
  await until(() => same(...all), "identical", 10_000).catch(async (error) => {
    const truth = (await serverState()).tasks;
    const lines = all.map((entry, index) => {
      const tasks = entry.store.getState().tasks;
      const ids = [...new Set([...Object.keys(tasks), ...Object.keys(truth)])].filter((id) => JSON.stringify([tasks[id]?.updatedAt, tasks[id]?.content, tasks[id]?.completedAt]) !== JSON.stringify([(truth[id] as { updatedAt?: string })?.updatedAt, truth[id]?.content, truth[id]?.completedAt]));
      return `device ${index}: ${entry.status}, cursor ${entry.store.cursor()?.revision}, waiting ${entry.store.pending()?.keys.join(" ") ?? "none"}, differs ${ids.slice(0, 3).map((id) => `${id} mine=${JSON.stringify(tasks[id])} server=${JSON.stringify(truth[id])} tombstone=${JSON.stringify(entry.store.getState().syncTombstones?.[`tasks:${id}`])}`).join(" | ") || "nothing"}`;
    });
    throw new Error(`${(error as Error).message}\nseed ${seed}\n${lines.join("\n")}`);
  });
  const server = await serverState();
  assert.equal(stateDigest(server), stateDigest(all[0].store.getState()));
  const contents = (state: { tasks: Record<string, { content: string; completedAt: string | null }> }) => JSON.stringify(Object.entries(state.tasks).map(([id, entry]) => [id, entry.content, Boolean(entry.completedAt)]).sort());
  for (const entry of all) assert.equal(contents(entry.store.getState()), contents(server));
  all.forEach((entry) => entry.stop());
});

test("an empty workspace is dated 1970 so it can never win a merge", () => {
  const empty = createEmptyState();
  assert.equal(empty.updatedAt, new Date(0).toISOString());
  assert.deepEqual(Object.keys(empty.tasks), []);
});
