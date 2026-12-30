// One HTTPS address for agents that run in the cloud, through Tailscale Funnel.
// Only the agent part answers there, behind the connection password (see isAgentRoute in the server).
//   daymark public on | off | status
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const target = process.env.DAYMARK_SERVER ?? "http://127.0.0.1:18780";
const dataFolder = process.env.DAYMARK_LOCAL_DATA ?? path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "data");
const file = path.join(dataFolder, "public-address.json");
const tailscale = process.env.DAYMARK_TAILSCALE ?? path.join(process.env.ProgramFiles ?? "C:\\Program Files", "Tailscale", "tailscale.exe");
// The ports Tailscale can open to the internet.
const PORTS = [443, 8443, 10000];
// Agents look for the login description at the root of the host, so those two names lead here as well.
const ROUTES = [
  ["/daymark", target],
  ["/.well-known/oauth-protected-resource/daymark", `${target}/.well-known/oauth-protected-resource`],
  ["/.well-known/oauth-authorization-server/daymark", `${target}/.well-known/oauth-authorization-server`],
];

function run(...args) {
  return new Promise((resolve, reject) => {
    const [program, first] = tailscale.endsWith(".mjs") ? [process.execPath, [tailscale]] : [tailscale, []];
    // When Funnel is not allowed yet, Tailscale prints a link and waits; do not wait with it.
    execFile(program, [...first, ...args], { windowsHide: true, timeout: 25_000 }, (error, out, problem) => {
      if (error) reject(new Error(`Tailscale: ${`${problem}\n${out}`.trim() || error.message}`));
      else resolve(out);
    });
  });
}

async function current() {
  if (!existsSync(tailscale)) throw new Error("The public address needs Tailscale on this PC: https://tailscale.com/download");
  return JSON.parse((await run("serve", "status", "--json")) || "{}");
}

const saved = () => { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return null; } };

/** Every address and what it leads to, except Daymark's own, to prove that nothing else changed. */
function others(config) {
  const list = Object.entries(config.Web ?? {}).flatMap(([host, { Handlers = {} }]) => Object.entries(Handlers)
    .filter(([route]) => !ROUTES.some(([own]) => own === route)).map(([route, handler]) => `${host}${route} ${JSON.stringify(handler)}`));
  return JSON.stringify(list.sort());
}

function choose(config) {
  const about = PORTS.map((port) => {
    const [host, site] = Object.entries(config.Web ?? {}).find(([name]) => name.endsWith(`:${port}`)) ?? [];
    const handler = site?.Handlers?.["/daymark"];
    return { port, mine: handler?.Proxy === target, taken: Boolean(handler) && handler.Proxy !== target, open: Boolean(host && config.AllowFunnel?.[host]), unused: !config.TCP?.[port] };
  });
  // Never open a port that so far only the user's own Tailscale devices could reach: that would publish other programs.
  const port = (about.find((entry) => entry.mine && entry.open) ?? about.find((entry) => !entry.taken && (entry.open || entry.unused)))?.port;
  if (!port) throw new Error("Tailscale's three public ports (443, 8443, 10000) are used by programs that only your own devices may reach. Free one, then try again.");
  return port;
}

/** Asks the real public address for what a stranger must not get. The answer decides whether it stays open. */
async function prove(url) {
  const place = process.env.DAYMARK_PUBLIC_PROBE ?? new URL(url).origin;
  const ask = (route, options) => fetch(place + route, { ...options, redirect: "manual", signal: AbortSignal.timeout(8000) });
  let problem = "";
  for (let attempt = 0; attempt < 8; attempt += 1) {
    if (attempt) await new Promise((done) => setTimeout(done, 2000));
    try {
      const pair = await ask("/daymark/api/pair", { method: "POST", headers: { "X-Daymark-Pair": "1" } });
      if (pair.ok) return "it would have given a stranger full access";
      const mcp = await ask("/daymark/mcp", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      const login = await ask("/.well-known/oauth-authorization-server/daymark").then((response) => response.json());
      if (pair.status === 404 && mcp.status === 401 && login.issuer === url) return null;
      problem = `unexpected answers (${pair.status}, ${mcp.status}, ${login.issuer})`;
    } catch (error) {
      problem = `it does not answer (${error.message})`;
    }
  }
  return problem;
}

async function on() {
  const health = await fetch(`${target}/api/connection`, { headers: { "X-Forwarded-For": "203.0.113.1" } }).catch(() => null);
  if (health?.status !== 404) throw new Error("The running Daymark server is too old to be opened to the internet, or it does not run. Run gmark first.");
  if (!existsSync(path.join(dataFolder, "auth.json"))) throw new Error("Set a connection password first: Settings, Connect AI agents.");
  const before = await current();
  const port = choose(before);
  for (const [route, address] of ROUTES) await run("funnel", "--bg", "--yes", `--https=${port}`, `--set-path=${route}`, address);
  const after = await current();
  const host = Object.keys(after.Web ?? {}).find((name) => name.endsWith(`:${port}`) && after.Web[name].Handlers?.["/daymark"]?.Proxy === target);
  if (!host || !after.AllowFunnel?.[host]) throw new Error("Tailscale did not open the public address.");
  if (others(before) !== others(after)) throw new Error("Tailscale changed another program's address. Check: tailscale serve status");
  const url = `https://${port === 443 ? host.replace(/:443$/, "") : host}/daymark`;
  mkdirSync(dataFolder, { recursive: true });
  writeFileSync(file, JSON.stringify({ url, port }, null, 2));
  const problem = await prove(url);
  if (problem) {
    await off();
    throw new Error(`The public address was closed again: ${problem}.`);
  }
  return { url, mcp: `${url}/mcp` };
}

async function off() {
  const port = saved()?.port;
  rmSync(file, { force: true });
  if (!port) return { url: null };
  const config = await current();
  const site = Object.entries(config.Web ?? {}).find(([name]) => name.endsWith(`:${port}`))?.[1];
  for (const [route, address] of ROUTES) if (site?.Handlers?.[route]?.Proxy === address) await run("funnel", `--https=${port}`, `--set-path=${route}`, "off");
  return { url: null };
}

async function status() {
  const url = saved()?.url ?? null;
  if (!url) return { url };
  const answer = await fetch(url, { signal: AbortSignal.timeout(10_000) }).then((response) => response.json()).catch(() => null);
  return { url, mcp: `${url}/mcp`, answers: answer?.name === "Daymark" };
}

/** After an installation or a move to another PC: open the address again if it was open before. */
const keep = async () => (saved() ? on() : { url: null });

export async function publicAddress(action = "status") {
  const actions = { on, off, status, keep };
  if (!actions[action]) throw new Error("Use: daymark public on, off or status");
  return actions[action]();
}
