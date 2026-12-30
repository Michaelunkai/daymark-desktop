import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { createServer } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const PASSWORD = `test-${randomBytes(6).toString("hex")}`;
const root = mkdtempSync(join(tmpdir(), "daymark-server-"));
let base;
let key;
let child;

const freePort = () => new Promise((resolve) => { const probe = createServer().listen(0, "127.0.0.1", () => { const { port } = probe.address(); probe.close(() => resolve(port)); }); });
async function start(port) {
  // A copy, so the server's own folder logic never touches the repository.
  mkdirSync(join(root, "tools"), { recursive: true });
  cpSync(fileURLToPath(new URL("./", import.meta.url)), join(root, "tools"), { recursive: true });
  mkdirSync(join(root, "dist", "client", "assets"), { recursive: true });
  writeFileSync(join(root, "dist", "client", "index.html"), "<!doctype html><title>Daymark</title>");
  child = spawn(process.execPath, [join(root, "tools", "daymark-local-server.mjs")], { env: { ...process.env, DAYMARK_LOCAL_PORT: String(port), DAYMARK_LOCAL_DATA: join(root, "data"), DAYMARK_CLIENT_DIR: "", DAYMARK_DISABLE_REMINDER_VOICE: "1", DAYMARK_NO_TASK_GUARD: "1" }, stdio: "ignore" });
  base = `http://127.0.0.1:${port}`;
  for (let attempt = 0; attempt < 100; attempt += 1) { try { if ((await fetch(`${base}/api/health`)).ok) return; } catch {} await new Promise((resolve) => setTimeout(resolve, 50)); }
  throw new Error("The server did not start.");
}
const call = async (path, { method = "GET", body, headers = {}, auth } = {}) => {
  const response = await fetch(base + path, { method, redirect: "manual", headers: { ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...(auth ? { Authorization: `Bearer ${auth}` } : {}), ...headers }, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) });
  const text = await response.text();
  let data = text; try { data = JSON.parse(text); } catch {}
  return { status: response.status, data, headers: response.headers };
};
const tool = (name, args, auth = key) => call(`/api/agent/v1/tools/${name}`, { method: "POST", body: args ?? {}, auth });
const rpc = (method, params, { headers = {}, auth = PASSWORD, id = 1 } = {}) => call("/mcp", { method: "POST", auth, headers: { Accept: "application/json, text/event-stream", ...headers }, body: { jsonrpc: "2.0", id, method, params } });
const pull = async (after) => (await call(`/api/sync/${key}/changes?after=${after}&delta=1&wait=0`)).data;

before(async () => {
  await start(await freePort());
  key = (await call("/api/pair", { method: "POST", headers: { "X-Daymark-Pair": "1" } })).data.key;
});
after(async () => { child.kill(); await new Promise((resolve) => child.once("exit", resolve)); rmSync(root, { recursive: true, force: true }); });

test("a new installation has its own key and an empty Inbox that real data overrides", async () => {
  assert.match(key, /^[\w-]{22}$/);
  const { data } = await call(`/api/sync/${key}`);
  assert.deepEqual(Object.keys(data.state.projects), ["project-inbox"]);
  assert.equal(data.state.projects["project-inbox"].updatedAt, new Date(0).toISOString());
  assert.equal(Object.keys(data.state.tasks).length, 0);
  assert.ok(!JSON.stringify(data).includes(key), "the key must never be echoed");
});

test("strangers get nothing: unknown keys, missing headers and rebound host names are refused", async () => {
  const stranger = "A".repeat(22);
  assert.equal((await call(`/api/sync/${stranger}`)).status, 404);
  assert.equal((await call(`/api/sync/${stranger}/changes?after=0&wait=0`)).status, 404);
  assert.equal((await tool("get_overview", {}, stranger)).status, 401);
  assert.equal((await call("/api/pair", { method: "POST" })).status, 403);
  const rebound = await new Promise((resolve) => http.get(`${base}/`, { headers: { Host: "evil.example.com" } }, (response) => resolve(response.resume())));
  assert.equal(rebound.statusCode, 421);
});

test("the password is stored only as a hash and opens the API; a wrong one does not", async () => {
  assert.equal((await call("/api/password", { method: "PUT", body: { password: PASSWORD } })).status, 401);
  assert.equal((await call("/api/password", { method: "PUT", body: { password: "short" }, auth: key })).status, 422);
  assert.equal((await call("/api/password", { method: "PUT", body: { password: PASSWORD }, auth: key })).status, 200);
  assert.ok(!readFileSync(join(root, "data", "auth.json"), "utf8").includes(PASSWORD));
  assert.equal((await tool("get_overview", {}, PASSWORD)).status, 200);
  assert.equal((await tool("get_overview", {}, `${PASSWORD}x`)).status, 401);
  const basic = await call("/api/agent/v1/tools", { headers: { Authorization: `Basic ${Buffer.from(`any:${PASSWORD}`).toString("base64")}` } });
  assert.equal(basic.status, 200);
});

test("a change is delivered as only the records it touched, and at once", async () => {
  const start = (await call(`/api/sync/${key}`)).data.revision;
  const waiting = call(`/api/sync/${key}/changes?after=${start}&delta=1&wait=20`);
  const began = Date.now();
  const { data } = await tool("add_task", { title: "Water the plants" });
  const news = (await waiting).data;
  assert.ok(Date.now() - began < 1000, "waiting clients are woken by the change itself");
  assert.equal(news.delta, true);
  assert.deepEqual(Object.keys(news.state.tasks), [data.task.id]);
  assert.equal(news.state.projects, undefined);
});

test("a client waiting for news is not answered until there is some", async () => {
  const { revision } = (await call(`/api/sync/${key}`)).data;
  const began = Date.now();
  const quiet = await call(`/api/sync/${key}/changes?after=${revision}&delta=1&wait=1`);
  assert.equal(quiet.status, 204);
  assert.ok(Date.now() - began >= 950, "the wait must really be held open");
  assert.match(quiet.headers.get("x-daymark-digest"), /^\d+\.[0-9a-f]+$/);
});

test("a device that pushes while behind receives everything it missed", async () => {
  const behind = (await call(`/api/sync/${key}`)).data.revision;
  const missed = (await tool("add_task", { title: "Added by the PC meanwhile" })).data.task.id;
  const now = new Date().toISOString();
  const mine = { id: "task-phone", content: "Added on the phone", description: "", projectId: "project-inbox", sectionId: null, parentId: null, priority: 4, due: null, completedAt: null, completionContext: null, order: 1, createdAt: now, updatedAt: now };
  const { data } = await call(`/api/sync/${key}`, { method: "PUT", body: { expectedRevision: behind, delta: true, state: { updatedAt: now, tasks: { [mine.id]: mine } } } });
  assert.equal(data.delta, true);
  assert.ok(data.state.tasks[missed], "the answer must contain the change made in between");
  assert.equal(data.state.tasks[mine.id], undefined, "what was just sent is not sent back");
  assert.ok((await call(`/api/sync/${key}`)).data.state.tasks[mine.id]);
});

test("a stale copy never overwrites a newer edit, and a deleted task stays deleted", async () => {
  const id = (await tool("add_task", { title: "Original" })).data.task.id;
  const old = (await call(`/api/sync/${key}`)).data;
  await tool("update_task", { id, title: "Newer" });
  const stale = await call(`/api/sync/${key}`, { method: "PUT", body: { expectedRevision: old.revision, delta: true, state: { updatedAt: old.state.updatedAt, tasks: { [id]: old.state.tasks[id] } } } });
  assert.equal(stale.data.state.tasks[id].content, "Newer");
  await tool("delete_item", { kind: "task", id });
  await call(`/api/sync/${key}`, { method: "PUT", body: { expectedRevision: old.revision, delta: true, state: { updatedAt: old.state.updatedAt, tasks: { [id]: old.state.tasks[id] } } } });
  assert.equal((await call(`/api/sync/${key}`)).data.state.tasks[id], undefined);
});

test("damaged records are repaired so every app can open and complete them", async () => {
  const { revision } = (await call(`/api/sync/${key}`)).data;
  const now = new Date().toISOString();
  await call(`/api/sync/${key}`, { method: "PUT", body: { expectedRevision: revision, delta: true, state: { updatedAt: now, tasks: { "task-odd": { content: "No id, no project", projectId: "gone", due: { date: "2027-02-01" }, updatedAt: now } } } } });
  const { task } = (await tool("get_item", { kind: "task", id: "task-odd" })).data;
  assert.equal(task.project, "Inbox");
  assert.equal(task.due_date, "2027-02-01");
  assert.equal((await tool("set_completed", { kind: "task", id: "task-odd" })).data.task.status, "completed");
});

test("older full-document clients keep working", async () => {
  const { data } = await call(`/api/sync/${key}`);
  const push = await call(`/api/sync/${key}`, { method: "PUT", body: { expectedRevision: data.revision, state: data.state } });
  assert.equal(push.status, 200);
  assert.equal(push.data.revision, data.revision + 1);
  const news = (await call(`/api/sync/${key}/changes?after=${data.revision}`)).data;
  assert.ok(news.state.projects["project-inbox"]);
});

test("a client that saw a newer revision than the server gets a complete answer", async () => {
  const { revision } = (await call(`/api/sync/${key}`)).data;
  const news = await pull(revision + 500);
  assert.equal(news.delta, undefined);
  assert.equal(news.revision, revision + 501);
  assert.ok(news.state.projects["project-inbox"]);
});

test("every tool works end to end and every change can be undone", async () => {
  const project = (await tool("save_project", { name: "Garden", color: "teal" })).data.project;
  const section = (await tool("save_section", { project: "garden", name: "Spring" })).data.section;
  const added = (await tool("add_task", { title: "Plant tomatoes", project: "Garden", section: "spring", due_date: "tomorrow", due_time: "9:30", priority: 2 })).data;
  assert.equal(added.task.section, "Spring");
  assert.equal(added.task.due_time, "09:30");
  assert.equal((await tool("list_tasks", { project: "Garden", due: "upcoming" })).data.total, 1);
  assert.equal((await tool("update_task", { id: added.task.id, due_date: "" })).data.task.due_date, undefined);
  const done = (await tool("set_completed", { kind: "task", id: added.task.id })).data;
  assert.equal(done.task.status, "completed");
  assert.equal((await tool("undo", { undo_id: done.undo_id })).status, 200);
  assert.equal((await tool("get_item", { kind: "task", id: added.task.id })).data.task.status, "open");
  const gone = (await tool("delete_item", { kind: "task", id: added.task.id })).data;
  assert.equal((await tool("get_item", { kind: "task", id: added.task.id })).status, 422);
  await tool("undo", { undo_id: gone.undo_id });
  assert.equal((await tool("get_item", { kind: "task", id: added.task.id })).data.task.title, "Plant tomatoes");
  await tool("delete_item", { kind: "section", id: section.id });
  assert.equal((await tool("get_item", { kind: "task", id: added.task.id })).data.task.section_id, undefined);

  const note = (await tool("save_note", { title: "Ideas", body: "One" })).data.note;
  assert.equal((await tool("save_note", { id: note.id, body: "Two", append: true })).data.note.body, "One\nTwo");
  const order = (await tool("save_order_item", { title: "Call the bank" })).data.order_item;
  assert.equal((await tool("save_order_item", { id: order.id, lane: "later" })).data.order_item.lane_name, "Later");
  assert.equal((await tool("set_completed", { kind: "order_item", id: order.id })).data.completed, true);
  assert.equal((await tool("list_tasks", { status: "completed", text: "Call the bank" })).data.total, 1);
  await tool("write_diary", { body: "A good day", mood: "calm" });
  assert.equal((await tool("read_diary")).data.entries[0].mood, "calm");
  const reminder = (await tool("add_reminder", { title: "Dentist", date: "tomorrow", time: "10:00", minutes_before: [30, 0] })).data.reminder;
  assert.equal(reminder.alerts.length, 2);
  assert.equal((await tool("list_reminders")).data.total, 1);
  assert.ok((await tool("search", { query: "tomatoes" })).data.items.some((entry) => entry.kind === "task"));
  await tool("delete_item", { kind: "project", id: project.id });
  assert.equal((await tool("get_item", { kind: "project", id: project.id })).status, 422);
});

test("tools explain mistakes instead of storing bad data", async () => {
  for (const [name, args, pattern] of [
    ["add_task", {}, /"title" is required/],
    ["add_task", { title: "x", project: "Nowhere" }, /No project matches/],
    ["add_task", { title: "x", due_date: "2026-02-30" }, /not a real date/],
    ["add_task", { title: "x", priority: 9 }, /at most 4/],
    ["add_task", { title: "x", colour: "red" }, /Unknown argument/],
    ["delete_item", { kind: "project", id: "project-inbox" }, /Inbox cannot be deleted/],
  ]) {
    const { status, data } = await tool(name, args);
    assert.equal(status, 422, name);
    assert.match(data.message, pattern);
  }
});

test("the older REST routes keep their contract", async () => {
  const created = await call("/api/agent/v1/tasks", { method: "POST", auth: key, body: { title: "Legacy", due: { date: "2027-01-01" } } });
  assert.equal(created.status, 201);
  const { id } = created.data.task;
  assert.equal(created.data.task.content, "Legacy");
  assert.equal(created.data.task.projectId, "project-inbox");
  const patched = await call(`/api/agent/v1/tasks/${id}`, { method: "PATCH", auth: key, body: { title: "Renamed" } });
  assert.equal(patched.data.task.content, "Renamed");
  const removed = await call(`/api/agent/v1/tasks/${id}/delete`, { method: "POST", auth: key, body: { confirm: "delete" } });
  assert.equal(removed.data.deleted, true);
  assert.equal((await call(`/api/agent/v1/undo/${removed.data.undo.id}`, { method: "POST", auth: key })).status, 200);
  assert.equal((await call(`/api/agent/v1/tasks/${id}`, { auth: key })).data.task.content, "Renamed");
});

test("MCP answers clients of both protocol generations", async () => {
  const hello = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
  assert.equal(hello.data.result.protocolVersion, "2025-06-18");
  assert.equal((await call("/mcp", { method: "POST", auth: PASSWORD, body: { jsonrpc: "2.0", method: "notifications/initialized" } })).status, 202);
  const { tools } = (await rpc("tools/list", {})).data.result;
  assert.ok(tools.length >= 15);
  for (const entry of tools) assert.equal(entry.inputSchema.type, "object");
  const result = (await rpc("tools/call", { name: "add_task", arguments: { title: "From an agent" } })).data.result;
  assert.equal(result.isError, false);
  assert.equal(result.structuredContent.task.title, "From an agent");
  assert.equal((await rpc("tools/call", { name: "add_task", arguments: {} })).data.result.isError, true);
  assert.equal((await rpc("tools/call", { name: "nope" })).data.error.code, -32602);

  const meta = { _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} } };
  const headers = { "MCP-Protocol-Version": "2026-07-28" };
  const discover = (await rpc("server/discover", meta, { headers })).data.result;
  assert.equal(discover.resultType, "complete");
  assert.deepEqual(discover.supportedVersions, ["2026-07-28"]);
  assert.ok((await rpc("tools/list", meta, { headers })).data.result.ttlMs > 0);
  assert.equal((await rpc("tools/call", { name: "get_overview", arguments: {}, ...meta }, { headers })).data.result.isError, false);
  assert.equal((await rpc("ping", meta, { headers })).status, 404);
  const future = await rpc("tools/list", { _meta: { "io.modelcontextprotocol/protocolVersion": "2099-01-01" } }, { headers: { "MCP-Protocol-Version": "2099-01-01" } });
  assert.equal(future.status, 400);
  assert.equal(future.data.error.code, -32022);
  assert.equal((await call("/mcp", { auth: PASSWORD })).status, 405);
  assert.equal((await rpc("tools/list", {}, { headers: { Origin: "https://evil.example" } })).status, 403);
});

test("an agent with only the address logs in through the password page", async () => {
  const refused = await rpc("tools/list", {}, { auth: null });
  assert.equal(refused.status, 401);
  const place = /resource_metadata="([^"]+)"/.exec(refused.headers.get("www-authenticate"))[1];
  const resource = (await call(new URL(place).pathname)).data;
  assert.equal(resource.resource, `${base}/mcp`);
  const metadata = (await call("/.well-known/oauth-authorization-server")).data;
  const redirect = "http://127.0.0.1:5555/callback";
  assert.equal((await call("/oauth/register", { method: "POST", body: { redirect_uris: ["http://evil.example/cb"] } })).status, 400);
  const client = (await call(new URL(metadata.registration_endpoint).pathname, { method: "POST", body: { client_name: "Agent <b>", redirect_uris: [redirect] } })).data;
  const verifier = randomBytes(32).toString("base64url");
  const query = new URLSearchParams({ response_type: "code", client_id: client.client_id, redirect_uri: "http://127.0.0.1:6666/callback", state: "s1", code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256" });
  const form = await call(`/oauth/authorize?${query}`);
  assert.equal(form.status, 200);
  assert.ok(form.data.includes("Connection password") && !form.data.includes("<b>"));
  const submit = (password) => call("/oauth/authorize", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: `${query}&password=${encodeURIComponent(password)}` });
  assert.equal((await submit("wrong password")).status, 401);
  const accepted = await submit(PASSWORD);
  assert.equal(accepted.status, 302);
  const target = new URL(accepted.headers.get("location"));
  assert.equal(target.searchParams.get("state"), "s1");
  const exchange = (fields) => call("/oauth/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: String(new URLSearchParams(fields)) });
  const grant = { grant_type: "authorization_code", code: target.searchParams.get("code"), client_id: client.client_id, redirect_uri: "http://127.0.0.1:6666/callback", code_verifier: verifier };
  const issued = await exchange(grant);
  assert.equal(issued.status, 200);
  assert.equal((await exchange(grant)).status, 400, "a code works once");
  assert.equal((await rpc("tools/list", {}, { auth: issued.data.access_token })).status, 200);
  const renewed = await exchange({ grant_type: "refresh_token", refresh_token: issued.data.refresh_token, client_id: client.client_id });
  assert.equal(renewed.status, 200);
  assert.equal((await rpc("tools/list", {}, { auth: issued.data.access_token })).status, 401);
  assert.equal((await rpc("tools/list", {}, { auth: renewed.data.access_token })).status, 200);
  const stored = readFileSync(join(root, "data", "agent-logins.json"), "utf8");
  assert.ok(!stored.includes(renewed.data.access_token));
});

test("an agent without MCP, browser or password connects through a link the user opens", async () => {
  const headers = outside("203.0.113.44");
  const refused = await call("/api/agent/v1/tools/get_overview", { method: "POST", body: {}, headers });
  assert.equal(refused.status, 401);
  assert.match(refused.data.message, /Authorization: Bearer/);
  const guide = (await call(new URL(refused.data.help).pathname, { headers })).data;
  assert.equal(guide.name, "Daymark");
  assert.ok(guide.without_password.length && guide.without_mcp.length && !JSON.stringify(guide).includes(key));
  const text = await call("/llms.txt", { headers });
  assert.ok(text.status === 200 && text.data.includes("/oauth/device") && text.headers.get("content-type").startsWith("text/plain"));
  assert.equal((await call("/api/agent/v1")).data.mcp, `${base}/mcp`, "on this PC too");

  const asked = (await call("/oauth/device", { method: "POST", headers, body: { client_name: "Chat <b>agent" } })).data;
  assert.match(asked.user_code, /^[A-Z]{4}-[A-Z]{4}$/);
  const link = new URL(asked.verification_uri_complete);
  const poll = () => call("/oauth/token", { method: "POST", headers, body: { grant_type: "device_code", device_code: asked.device_code } });
  assert.equal((await poll()).data.error, "authorization_pending");
  const page = await call(link.pathname + link.search, { headers });
  assert.ok(page.status === 200 && page.data.includes(asked.user_code) && page.data.includes("Connection password") && !page.data.includes("<b>"));
  assert.equal((await call("/oauth/connect?code=BBBB-BBBB", { headers })).status, 404);
  const type = (password, code = asked.user_code) => call("/oauth/connect", { method: "POST", headers: { ...headers, "Content-Type": "application/x-www-form-urlencoded" }, body: String(new URLSearchParams({ code, password })) });
  assert.equal((await type("wrong password")).status, 401);
  assert.equal((await poll()).data.error, "authorization_pending", "a wrong password connects nothing");
  assert.equal((await type(PASSWORD, "BBBB-BBBB")).status, 404);
  const done = await type(PASSWORD);
  assert.ok(done.status === 200 && done.data.includes("Connected"));
  const issued = await poll();
  assert.ok(issued.status === 200 && issued.data.access_token.startsWith("dma_"));
  assert.ok(issued.data.expires_in > 10 * 365 * 24 * 3600, "it does not have to be renewed");
  assert.equal((await poll()).status, 400, "a request works once");
  const token = issued.data.access_token;
  assert.equal((await call("/api/agent/v1/tools/get_overview", { method: "POST", body: {}, auth: token, headers })).status, 200);
  assert.equal((await call("/api/agent/v1/tools", { auth: token, headers })).data.tools.length > 10, true);
  assert.equal((await rpc("tools/list", {}, { auth: token, headers })).status, 200);
  // The form of the standard works as well, and the token never opens what a stranger must not reach.
  const again = (await call("/oauth/device", { method: "POST", headers: { ...headers, "Content-Type": "application/x-www-form-urlencoded" }, body: "client_name=Second" })).data;
  assert.equal((await call("/oauth/token", { method: "POST", headers: { ...headers, "Content-Type": "application/x-www-form-urlencoded" }, body: String(new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:device_code", device_code: again.device_code })) })).data.error, "authorization_pending");
  assert.equal((await call("/api/agent/v1/keys", { auth: token, headers })).status, 404);
  assert.equal((await call("/api/pair", { method: "POST", auth: token, headers: { ...headers, "X-Daymark-Pair": "1" } })).status, 404);
  // The user sees the agent and can end it.
  const listed = (await call("/api/connection", { auth: key })).data.agents.find((agent) => agent.id === asked.client_id);
  assert.equal(listed.name, "Chat <b>agent");
  assert.ok(!readFileSync(join(root, "data", "agent-logins.json"), "utf8").includes(token));
  assert.equal((await call(`/api/connection/agents/${asked.client_id}`, { method: "DELETE", auth: key })).status, 204);
  assert.equal((await call("/api/agent/v1/tools/get_overview", { method: "POST", body: {}, auth: token, headers })).status, 401);
});

// What Tailscale Funnel and other tunnels do: connect from this computer and say who really asked.
const outside = (from = "203.0.113.7") => ({ "X-Forwarded-For": from, "X-Forwarded-Proto": "https", "Tailscale-Funnel-Request": "?1" });

test("through a tunnel only the agent part answers, and never without a login", async () => {
  const headers = outside();
  assert.equal((await call("/api/pair", { method: "POST", headers: { ...headers, "X-Daymark-Pair": "1" } })).status, 404);
  assert.equal((await call("/api/pair", { method: "POST", auth: PASSWORD, headers: { ...headers, "X-Daymark-Pair": "1" } })).status, 404);
  for (const path of [`/api/sync/${key}`, `/api/sync/${key}/changes?after=0&wait=0`, `/api/sync/${key}/reminder-feed?rev=0`, "/api/connection", "/api/client", "/index.html", "/assets/x.js", "/api/agent/v1/keys", "/settings"]) {
    assert.equal((await call(path, { auth: key, headers })).status, 404, path);
  }
  for (const [path, method] of [["/api/key", "POST"], ["/api/password", "PUT"], ["/api/sync/pair-canonical", "POST"], ["/api/agent/v1/keys", "POST"]]) {
    assert.equal((await call(path, { method, auth: key, headers, body: { password: "another-password" } })).status, 404, path);
  }
  // Each header alone is enough to count as a stranger.
  for (const name of ["X-Forwarded-For", "Forwarded", "X-Real-IP", "CF-Connecting-IP", "Tailscale-Funnel-Request", "X-Forwarded-Host", "Via"]) {
    assert.equal((await call("/api/pair", { method: "POST", headers: { [name]: "127.0.0.1", "X-Daymark-Pair": "1" } })).status, 404, name);
  }
  // Claiming to be this computer or a Tailscale device does not help.
  for (const from of ["127.0.0.1", "100.68.3.62", "::1", "fd7a:115c:a1e0::1", ""]) {
    assert.equal((await rpc("tools/list", {}, { auth: null, headers: outside(from) })).status, 401, from);
    assert.equal((await call("/api/pair", { method: "POST", headers: { ...outside(from), "X-Daymark-Pair": "1" } })).status, 404, from);
  }
  const index = await call("/", { headers });
  assert.equal(index.data.name, "Daymark");
  assert.ok(!index.headers.get("set-cookie"));
  assert.equal((await tool("get_overview", {}, PASSWORD)).status, 200);
  assert.equal((await call("/api/agent/v1/tools/get_overview", { method: "POST", body: {}, auth: PASSWORD, headers })).status, 200);
  assert.equal((await rpc("tools/list", {}, { headers })).status, 200);
  assert.equal((await rpc("tools/list", {}, { headers: { ...headers, Origin: "https://agent.example" } })).headers.get("access-control-allow-origin"), "*");
  assert.equal((await call("/", { method: "POST", auth: PASSWORD, headers, body: { jsonrpc: "2.0", id: 1, method: "tools/list" } })).status, 200, "the address without /mcp works too");
});

test("the login works under the public address, including its folder", async () => {
  const host = new URL(base).host;
  const file = join(root, "data", "public-address.json");
  writeFileSync(file, JSON.stringify({ url: `https://${host}/daymark` }));
  try {
    const headers = outside();
    const refused = await rpc("tools/list", {}, { auth: null, headers });
    assert.match(refused.headers.get("www-authenticate"), new RegExp(`resource_metadata="https://${host}/daymark/\\.well-known/oauth-protected-resource/mcp"`));
    assert.equal((await call("/.well-known/oauth-protected-resource/mcp", { headers })).data.resource, `https://${host}/daymark/mcp`);
    const metadata = (await call("/.well-known/oauth-authorization-server", { headers })).data;
    assert.equal(metadata.issuer, `https://${host}/daymark`);
    assert.equal(metadata.token_endpoint, `https://${host}/daymark/oauth/token`);
    const client = (await call("/oauth/register", { method: "POST", headers, body: { client_name: "Cloud", redirect_uris: ["https://agent.example/cb"] } })).data;
    const query = new URLSearchParams({ response_type: "code", client_id: client.client_id, redirect_uri: "https://agent.example/cb", code_challenge: "a".repeat(43), code_challenge_method: "S256" });
    assert.ok((await call(`/oauth/authorize?${query}`, { headers })).data.includes(`action="https://${host}/daymark/oauth/authorize"`));
    assert.equal((await call("/api/connection", { auth: key })).data.publicUrl, `https://${host}/daymark`);
    // Without a tunnel nothing changes.
    assert.equal((await call("/.well-known/oauth-authorization-server")).data.issuer, base);
  } finally { rmSync(file); }
});

test("daymark public on opens only its own routes, proves they are safe, and closes them if they are not", async () => {
  const folder = mkdtempSync(join(tmpdir(), "daymark-public-"));
  const store = join(folder, "serve.json");
  const put = (config) => writeFileSync(store, JSON.stringify(config));
  const get = () => JSON.parse(readFileSync(store, "utf8"));
  const saved = join(root, "data", "public-address.json");
  // Stands in for tailscale.exe and keeps its settings in a file.
  writeFileSync(join(folder, "tailscale.mjs"), `import { readFileSync, writeFileSync } from "node:fs";
const store = ${JSON.stringify(store)}; const config = JSON.parse(readFileSync(store, "utf8")); const words = process.argv.slice(2);
if (words[0] === "serve") console.log(JSON.stringify(config));
else {
  const value = (name) => words.find((word) => word.startsWith(name + "="))?.slice(name.length + 1);
  const port = value("--https"); const host = "pc.example.ts.net:" + port;
  config.TCP ??= {}; config.Web ??= {}; config.AllowFunnel ??= {};
  const site = (config.Web[host] ??= { Handlers: {} });
  if (words.at(-1) === "off") delete site.Handlers[value("--set-path")];
  else { config.TCP[port] = { HTTPS: true }; config.AllowFunnel[host] = true; site.Handlers[value("--set-path")] = { Proxy: words.at(-1) }; }
  writeFileSync(store, JSON.stringify(config));
}`);
  // Stands in for the tunnel: longest matching route, route removed from the path, the sender named in headers.
  let marks = true;
  const tunnel = http.createServer((request, response) => {
    const routes = get().Web["pc.example.ts.net:8443"].Handlers;
    const route = Object.keys(routes).filter((name) => request.url === name || request.url.startsWith(name.replace(/\/?$/, "/"))).sort((a, b) => b.length - a.length)[0];
    const to = new URL(routes[route].Proxy);
    const path = (to.pathname === "/" ? "" : to.pathname) + (request.url.slice(route.length) || (to.pathname === "/" ? "/" : ""));
    const headers = { ...request.headers, host: marks ? "pc.example.ts.net:8443" : request.headers.host, ...(marks ? { "x-forwarded-host": "pc.example.ts.net:8443", "x-forwarded-proto": "https", "x-forwarded-for": "203.0.113.9", "tailscale-funnel-request": "?1" } : {}) };
    request.pipe(http.request({ host: to.hostname, port: to.port, path, method: request.method, headers }, (answer) => { response.writeHead(answer.statusCode, answer.headers); answer.pipe(response); }));
  });
  const probe = await freePort();
  await new Promise((resolve) => tunnel.listen(probe, "127.0.0.1", resolve));
  const run = (action, target = base) => new Promise((resolve) => execFile(process.execPath, [fileURLToPath(new URL("../desktop/tools/daymark.mjs", import.meta.url)), "public", action], { env: { ...process.env, DAYMARK_SERVER: target, DAYMARK_LOCAL_DATA: join(root, "data"), DAYMARK_TAILSCALE: join(folder, "tailscale.mjs"), DAYMARK_PUBLIC_PROBE: `http://127.0.0.1:${probe}` } }, (error, out, problem) => resolve({ code: error ? 1 : 0, out, problem })));
  try {
    // 443 serves only the user's own devices: opening it would publish that program. 8443 is already public.
    const mine = { TCP: { 443: { HTTPS: true }, 8443: { HTTPS: true } }, Web: { "pc.example.ts.net:443": { Handlers: { "/": { Proxy: "http://127.0.0.1:1" } } }, "pc.example.ts.net:8443": { Handlers: { "/": { Proxy: "http://127.0.0.1:2" } } } }, AllowFunnel: { "pc.example.ts.net:8443": true } };
    put(mine);
    const opened = await run("on");
    assert.equal(opened.code, 0, opened.problem);
    assert.equal(JSON.parse(opened.out).mcp, "https://pc.example.ts.net:8443/daymark/mcp");
    assert.equal(get().AllowFunnel["pc.example.ts.net:443"], undefined);
    assert.equal(get().Web["pc.example.ts.net:8443"].Handlers["/"].Proxy, "http://127.0.0.1:2");
    const outsideCall = await fetch(`http://127.0.0.1:${probe}/daymark/mcp`, { method: "POST", headers: { Authorization: `Bearer ${PASSWORD}`, "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
    assert.ok((await outsideCall.json()).result.tools.length > 10);
    assert.equal((await run("off")).code, 0);
    assert.deepEqual(get(), mine);
    assert.equal(existsSync(saved), false);
    // A tunnel that hides that the sender is a stranger: closed again at once.
    marks = false;
    const unsafe = await run("on");
    assert.equal(unsafe.code, 1);
    assert.match(unsafe.problem, /closed again: it would have given a stranger full access/);
    assert.deepEqual(get(), mine);
    assert.equal(existsSync(saved), false);
    // Every port is private: refuse.
    put({ TCP: { 443: {}, 8443: {}, 10000: {} }, Web: {} });
    assert.match((await run("on")).problem, /only your own devices/);
    // A server that would trust the tunnel is never opened.
    const old = http.createServer((request, response) => response.writeHead(401).end("{}"));
    const oldPort = await freePort();
    await new Promise((resolve) => old.listen(oldPort, "127.0.0.1", resolve));
    put({});
    const refused = await run("on", `http://127.0.0.1:${oldPort}`);
    old.close();
    assert.match(refused.problem, /too old/);
    assert.deepEqual(get(), {});
  } finally { tunnel.close(); tunnel.closeAllConnections(); rmSync(saved, { force: true }); rmSync(folder, { recursive: true, force: true }); }
});

test("a replaced key is refused from the network but still serves this computer", async () => {
  const old = key;
  assert.equal((await call("/api/key", { method: "POST", auth: PASSWORD })).status, 401, "the password alone may not replace the key");
  assert.equal((await call("/api/key", { method: "POST", auth: old })).status, 200);
  key = (await call("/api/pair", { method: "POST", headers: { "X-Daymark-Pair": "1" } })).data.key;
  assert.notEqual(key, old);
  assert.equal((await tool("get_overview", {}, old)).status, 200);
  const lan = Object.values(networkInterfaces()).flat().find((entry) => entry.family === "IPv4" && !entry.internal);
  if (lan) {
    const remote = `http://${lan.address}:${new URL(base).port}`;
    assert.equal((await fetch(`${remote}/api/sync/${old}`)).status, 404);
    assert.equal((await fetch(`${remote}/api/sync/${key}`)).status, 200);
    assert.equal((await fetch(`${remote}/api/agent/v1/capabilities`, { headers: { Authorization: `Bearer ${old}` } })).status, 401);
  }
});

test("the daymark command needs no key on this PC, and the password keeps working beside it", async () => {
  const command = fileURLToPath(new URL("../desktop/tools/daymark.mjs", import.meta.url));
  const run = (args, input = "") => new Promise((resolve) => {
    const program = spawn(process.execPath, [command, ...args], { env: { ...process.env, DAYMARK_SERVER: base } });
    let out = ""; let problem = "";
    program.stdout.on("data", (part) => { out += part; });
    program.stderr.on("data", (part) => { problem += part; });
    program.on("close", (code) => resolve({ code, out, problem }));
    program.stdin.end(input);
  });
  const { task } = JSON.parse((await run(["call", "add_task", "title=From the command: a & b", "priority=2", "due_date=tomorrow"])).out);
  assert.equal(task.title, "From the command: a & b");
  assert.equal(task.priority, 2);
  assert.equal(JSON.parse((await run(["call", "set_completed", "-"], JSON.stringify({ kind: "task", id: task.id, completed: true }))).out).task.status, "completed");
  const wrong = await run(["call", "no_such_tool"]);
  assert.equal(wrong.code, 1);
  assert.match(wrong.problem, /no tool named/);

  const lines = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 2, method: "tools/list" },
    { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "get_item", arguments: { kind: "task", id: task.id } } },
  ];
  const answers = (await run(["mcp"], lines.map((line) => JSON.stringify(line)).join("\n"))).out.trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(answers.map((answer) => answer.id).sort(), [1, 2, 3]);
  assert.ok(answers.find((answer) => answer.id === 2).result.tools.length >= 18);
  assert.equal(answers.find((answer) => answer.id === 3).result.structuredContent.task.id, task.id);

  // An agent that asks for a password still uses the one that was set.
  assert.equal((await call("/api/password", { method: "PUT", body: { password: PASSWORD }, auth: key })).status, 200);
  assert.equal((await rpc("tools/list", {}, { auth: PASSWORD })).status, 200);
  assert.equal((await rpc("tools/list", {}, { auth: "not-the-password" })).status, 401);
  assert.equal((await call("/mcp", { method: "POST", body: { jsonrpc: "2.0", id: 1, method: "tools/list" } })).status, 401);
});

test("guessing the password is stopped", async () => {
  let last;
  for (let attempt = 0; attempt < 12; attempt += 1) last = await rpc("tools/list", {}, { auth: `guess-${attempt}` });
  assert.equal(last.status, 429);
  assert.equal((await rpc("tools/list", {}, { auth: PASSWORD })).status, 200, "the right password, already in use, keeps working");
});

test("guessing the password from the internet is stopped, from one address and from many", async () => {
  const guess = (from, password) => rpc("tools/list", {}, { auth: password, headers: outside(from) }).then((answer) => answer.status);
  assert.equal(await guess("198.51.100.200", PASSWORD), 200);
  for (let index = 0; index < 10; index += 1) assert.equal(await guess("198.51.100.1", `wrong-${index}`), index === 9 ? 429 : 401);
  assert.equal(await guess("198.51.100.1", PASSWORD), 429, "a blocked address does not learn that a guess was right");
  assert.equal(await guess("2001:db8:1:2:aaaa::1", "wrong"), 401);
  for (let index = 0; index < 60; index += 1) await guess(`198.51.101.${index}`, `wrong-${index}`);
  assert.equal(await guess("198.51.102.1", PASSWORD), 429, "after many wrong guesses no new stranger gets in");
  assert.equal(await guess("198.51.100.200", PASSWORD), 200, "an address that logged in before is not locked out");
  assert.equal((await tool("get_overview", {}, key)).status, 200);
});
