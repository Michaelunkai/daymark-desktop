import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const read = (path) => readFile(new URL(path, import.meta.url), "utf8");
const main = await read("./main.mjs");
const launcher = await read("./windows-launcher.cs");
const packer = await read("../scripts/pack-release.mjs");
const install = await read("./tools/install.ps1");
const system = await read("./tools/register-system.ps1");
const stop = await read("./tools/stop.ps1");
const start = await read("./tools/start-server-hidden.vbs");
const ensure = await read("./tools/ensure-server.vbs");
const gmark = await read("../gmark.ps1");
const batch = await read("../gmark.cmd");

test("the window shows only this PC's own workspace", () => {
  assert.match(main, /DAYMARK_ORIGIN \?\? "http:\/\/127\.0\.0\.1:18780"/);
  assert.match(main, /contextIsolation: true/);
  assert.match(main, /nodeIntegration: false/);
  assert.match(main, /sandbox: true/);
  assert.match(main, /if \(isOwnPage\(url\)\) return;\s*event\.preventDefault\(\)/);
  assert.doesNotMatch(main, /chatgpt\.site/);
});

test("nothing depends on a drive letter, a user name or an installed Node", () => {
  for (const [name, text] of Object.entries({ main, install, system, stop, start, ensure, packer })) {
    assert.doesNotMatch(text, /[A-Z]:[\\/](?:backup|Users|Program Files|study)/i, name);
  }
  assert.match(start, /ELECTRON_RUN_AS_NODE/);
  assert.match(start, /GetParentFolderName/);
});

test("the server starts with Windows and comes back when it stops", () => {
  assert.match(install, /CurrentVersion\\Run/);
  assert.match(system, /RepetitionInterval \(New-TimeSpan -Minutes 10\)/);
  assert.match(main, /startServer\(\)/);
  // Not at the low priority Windows gives to tasks, every minute right after sign-in, and never two restarters.
  assert.match(system, /-Priority 5/);
  assert.match(system, /Settings\.Priority -eq 5/);
  assert.match(system, /RepetitionInterval \(New-TimeSpan -Minutes 1\) -RepetitionDuration \(New-TimeSpan -Minutes 10\)/);
  assert.match(start, /WScript\.Sleep 3000\s*If ServerAnswers\(\) Then Exit Do\s*Loop/);
});

test("nothing at sign-in can show a window", () => {
  assert.match(install, /'"\{0\}" \/\/B \/\/NoLogo "\{1\}"'/);
  assert.match(system, /'\/\/B \/\/NoLogo "\{0\}" now'/);
  for (const script of [start, ensure]) {
    assert.doesNotMatch(script, /MsgBox|WScript\.Echo|\.Popup/i);
    for (const [, style] of script.matchAll(/shell\.Run .*, (\d), (?:True|False)/g)) assert.equal(style, "0");
  }
  for (const name of ["DaymarkGuard", "DaymarkSyncHealth", "DaymarkSyncWatchdog", "DaymarkSnap"]) assert.ok(system.includes(`'${name}'`), name);
});

test("the public address leaves other programs' addresses alone", async () => {
  const folder = mkdtempSync(join(tmpdir(), "daymark-public-"));
  const requests = [];
  const server = createServer((request, response) => { requests.push(request.url); response.writeHead(404).end("{}"); });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const target = `http://127.0.0.1:${server.address().port}`;
  const store = join(folder, "serve.json");
  const put = (config) => writeFileSync(store, JSON.stringify(config));
  const get = () => JSON.parse(readFileSync(store, "utf8"));
  writeFileSync(join(folder, "auth.json"), "{}");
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
  const run = (action) => new Promise((resolve) => execFile(process.execPath, [fileURLToPath(new URL("./tools/daymark.mjs", import.meta.url)), "public", action], { env: { ...process.env, DAYMARK_SERVER: target, DAYMARK_LOCAL_DATA: folder, DAYMARK_TAILSCALE: join(folder, "tailscale.mjs") } }, (error, out, problem) => resolve({ code: error ? 1 : 0, out, problem })));
  try {
    // 443 serves only the user's own devices: opening it would publish that program. 8443 is already public.
    const mine = { TCP: { 443: { HTTPS: true }, 8443: { HTTPS: true } }, Web: { "pc.example.ts.net:443": { Handlers: { "/": { Proxy: "http://127.0.0.1:1" } } }, "pc.example.ts.net:8443": { Handlers: { "/": { Proxy: "http://127.0.0.1:2" } } } }, AllowFunnel: { "pc.example.ts.net:8443": true } };
    put(mine);
    const opened = await run("on");
    assert.equal(opened.code, 0, opened.problem);
    assert.equal(JSON.parse(opened.out).mcp, "https://pc.example.ts.net:8443/daymark/mcp");
    assert.equal(get().AllowFunnel["pc.example.ts.net:443"], undefined);
    assert.equal(get().Web["pc.example.ts.net:8443"].Handlers["/"].Proxy, "http://127.0.0.1:2");
    assert.equal((await run("off")).code, 0);
    assert.deepEqual(get(), mine);
    assert.equal(existsSync(join(folder, "public-address.json")), false);
    // Every port is private: refuse.
    put({ TCP: { 443: {}, 8443: {}, 10000: {} }, Web: {} });
    const refused = await run("on");
    assert.equal(refused.code, 1);
    assert.match(refused.problem, /only your own devices/);
    // A server that would trust the tunnel is never opened.
    server.removeAllListeners("request"); server.on("request", (request, response) => response.writeHead(401).end("{}"));
    put({});
    assert.match((await run("on")).problem, /too old/);
    assert.deepEqual(get(), {});
  } finally { server.close(); rmSync(folder, { recursive: true, force: true }); }
});

test("the phone may reach this PC only from the home network or Tailscale", () => {
  assert.match(system, /-RemoteAddress LocalSubnet, '100\.64\.0\.0\/10', 'fd7a:115c:a1e0::\/48'/);
});

test("stopping Daymark never touches another program", () => {
  assert.match(stop, /StartsWith\("\$root\\"/);
  assert.doesNotMatch(stop, /-Name\s+(?:node|wscript|electron)/i);
});

test("gmark checks the download and never touches tasks, settings or keys", () => {
  assert.match(gmark, /Get-FileHash \$zip -Algorithm SHA256/);
  assert.match(gmark, /foreach \(\$part in 'dist', 'resources', 'locales'\)/);
  assert.doesNotMatch(gmark, /Remove-Item[^\n]*(?:'data'|UserData|signing)/);
  // Mirroring deletes what the source does not have. It may only ever touch the folders that hold nothing but the program.
  const mirrors = gmark.split(/\r?\n/).filter((line) => line.includes("/MIR"));
  assert.equal(mirrors.length, 1);
  assert.match(mirrors[0], /foreach \(\$part in 'dist', 'resources', 'locales'\) .*\(Join-Path \$new \$part\) \(Join-Path \$root \$part\) \/MIR/);
  assert.match(gmark, /data\\before-update/);
  assert.match(batch, /raw\.githubusercontent\.com\/Michaelunkai\/daymark-desktop\/main\/gmark\.ps1/);
  assert.match(batch, /\r\n/, "batch files need Windows line endings");
});

test("scripts for Windows PowerShell 5.1 are plain ASCII", () => {
  for (const [name, text] of Object.entries({ install, system, stop, gmark, batch, start, ensure })) assert.match(text, /^[\x00-\x7F]*$/, name);
});

test("no script overwrites its own options, and setup results are checked, not assumed", () => {
  // PowerShell ignores case: "$check = ..." once failed silently because of the -Check option.
  for (const [name, text] of Object.entries({ install, system, gmark })) {
    for (const [, option] of text.matchAll(/\[switch\]\$(\w+)/g)) {
      const assigned = text.split(/\r?\n/).some((line) => line.trim().toLowerCase().startsWith(`$${option.toLowerCase()} =`));
      assert.equal(assigned, false, `${name}: $${option}`);
    }
  }
  assert.match(system, /TASK NOT REGISTERED/);
  // "irm ... | iex" on a fresh Windows runs under a policy that blocks script files.
  assert.match(gmark, /Set-ExecutionPolicy Bypass -Scope Process -Force/);
  assert.match(install, /Not every Windows setting could be made/);
});

test("the program starts without a console window and keeps its identity", () => {
  assert.match(launcher, /Daymark Runtime\.exe/);
  assert.match(launcher, /DetachedProcess/);
  assert.match(main, /com\.michaelunkai\.daymark\.windows/);
  assert.match(main, /requestSingleInstanceLock/);
});
