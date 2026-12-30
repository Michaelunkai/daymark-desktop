// The "daymark" command: use Daymark from a terminal or an AI agent on this PC.
// Needs no key and no password: the running server gives access to programs on its own PC.
//   daymark mcp                       MCP server over stdio, for any agent
//   daymark tools                     every tool with its arguments
//   daymark call <tool> name=value    run one tool; name=value works in every shell without quoting trouble
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { publicAddress } from "./public-address.mjs";

const server = process.env.DAYMARK_SERVER ?? "http://127.0.0.1:18780";
const starter = path.join(path.dirname(fileURLToPath(import.meta.url)), "ensure-server.vbs");
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
let key;

async function access() {
  if (key) return key;
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetch(`${server}/api/pair`, { method: "POST", headers: { "X-Daymark-Pair": "1" } });
      if (!response.ok) throw new Error(`Daymark refused access (${response.status}).`);
      return (key = (await response.json()).key);
    } catch (error) {
      if (!(error instanceof TypeError)) throw error;
      if (attempt === 0 && process.platform === "win32" && existsSync(starter)) spawn("wscript.exe", ["//B", "//NoLogo", starter, "now"], { detached: true, stdio: "ignore" }).unref();
      if (attempt >= 40) throw new Error(`The Daymark server does not answer at ${server}. Run gmark to repair it.`);
      await wait(500);
    }
  }
}

/** Sends one request with this PC's access. A replaced key is picked up by itself. */
async function send(route, body, headers = {}, method = "POST") {
  for (let attempt = 0; ; attempt++) {
    const authorization = `Bearer ${await access()}`;
    try {
      const response = await fetch(server + route, { method, headers: { Accept: "application/json, text/event-stream", "Content-Type": "application/json", ...headers, Authorization: authorization }, body: body && JSON.stringify(body) });
      if (response.status !== 401 || attempt) return response;
    } catch (error) {
      if (attempt) throw error;
    }
    key = undefined;
  }
}

async function call(tool, input = {}) {
  const response = await send(`/api/agent/v1/tools/${encodeURIComponent(tool)}`, input);
  const answer = await response.json();
  if (!response.ok) throw new Error(answer.message ?? answer.error ?? `Error ${response.status}`);
  return answer;
}

async function mcp() {
  let version;
  const answer = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
  const relay = async (line) => {
    let message;
    try { message = JSON.parse(line); } catch { return answer({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "This is not JSON." } }); }
    const asked = message.params?._meta?.["io.modelcontextprotocol/protocolVersion"] ?? version;
    try {
      const response = await send("/mcp", message, asked && message.method !== "initialize" ? { "MCP-Protocol-Version": asked } : {});
      if (response.status === 202) return;
      const reply = await response.json();
      if (message.method === "initialize") version = reply.result?.protocolVersion;
      if (message.id !== undefined) answer(reply);
    } catch (error) {
      if (message.id !== undefined) answer({ jsonrpc: "2.0", id: message.id, error: { code: -32000, message: error.message } });
    }
  };
  const open = new Set();
  for await (const line of createInterface({ input: process.stdin })) {
    if (!line.trim()) continue;
    const job = relay(line).finally(() => open.delete(job));
    open.add(job);
    // The first exchange settles the protocol version for everything after it.
    if (!version) await job;
  }
  await Promise.all(open);
}

async function standardInput() {
  let text = "";
  for await (const part of process.stdin) text += part;
  return text;
}

const listTools = async () => (await (await send("/api/agent/v1/tools", undefined, {}, "GET")).json()).tools;

/** name=value pairs, typed by the tool's own description. JSON is accepted too. */
async function readArguments(tool, words) {
  if (words[0] === "-") return JSON.parse((await standardInput()) || "{}");
  if (words[0]?.startsWith("{")) return JSON.parse(words[0]);
  const known = (await listTools()).find((entry) => entry.name === tool)?.inputSchema?.properties ?? {};
  return Object.fromEntries(words.map((word) => {
    const at = word.indexOf("=");
    if (at < 1) throw new Error(`Write arguments as name=value, not "${word}".`);
    const [name, value] = [word.slice(0, at), word.slice(at + 1)];
    const types = [known[name]?.type ?? "string"].flat();
    if (value === "null" && types.includes("null")) return [name, null];
    return [name, types.includes("string") ? value : types.includes("array") && !value.startsWith("[") ? value.split(",").map((part) => part.trim()).filter(Boolean) : JSON.parse(value)];
  }));
}

const show = (value) => console.log(typeof value === "string" ? value : JSON.stringify(value, null, 2));
const help = `daymark status                 is it running, which version
daymark today                  projects, today's work and the Order lanes
daymark list [text]            open tasks, or a search
daymark add "title" [project]  new task
daymark done <id>              complete a task
daymark delete <id>            delete a task (prints how to undo)
daymark tools                  every tool with its arguments
daymark call <tool> name=value ...   run any tool, for example:
                               daymark call add_task title="Buy milk" due_date=tomorrow priority=2
                               ("-" instead reads the arguments as JSON from standard input)
daymark mcp                    MCP server over stdio, for AI agents on this PC
daymark public on|off|status   an address on the internet, for agents that run in the cloud`;

const [command = "help", ...rest] = process.argv.slice(2);
const commands = {
  help: async () => show(help),
  mcp,
  status: async () => { await access(); show(await (await fetch(`${server}/api/health`)).json()); },
  today: async () => show(await call("get_overview")),
  list: async () => show(rest.length ? await call("search", { query: rest.join(" ") }) : await call("list_tasks")),
  add: async () => show(await call("add_task", { title: rest[0], ...(rest[1] ? { project: rest[1] } : {}) })),
  done: async () => show(await call("set_completed", { kind: "task", id: rest[0], completed: true })),
  delete: async () => show(await call("delete_item", { kind: "task", id: rest[0] })),
  tools: async () => show(await listTools()),
  public: async () => show(await publicAddress(rest[0])),
  call: async () => show(await call(rest[0], await readArguments(rest[0], rest.slice(1)))),
};
try {
  await (commands[command] ?? commands.help)();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
