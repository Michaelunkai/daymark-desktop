import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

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
