// One command for a complete update: tests, builds, publishes, and updates this PC and the phone.
//   npm run ship -- "What changed"               next small version
//   npm run ship -- 1.6.0 "What changed"         this version
//   npm run ship -- --check                      tests and builds only, publishes nothing
// Keys and tools are found by scripts/local-paths.mjs. GitHub access comes from "gh auth login".
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { find, installed } from "./local-paths.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const repository = "Michaelunkai/daymark-desktop";
const words = process.argv.slice(2).filter((word) => !word.startsWith("--"));
const check = process.argv.includes("--check");
const asked = /^\d+\.\d+\.\d+$/.test(words[0] ?? "") ? words.shift() : undefined;
const summary = words.join(" ").trim();
if (!check && !summary) throw new Error('Say what changed: npm run ship -- "What changed"');

const say = (text) => console.log(`\n[ship] ${text}`);
const read = (command, args, options = {}) => execFileSync(command, args, { cwd: root, encoding: "utf8", windowsHide: true, maxBuffer: 1e8, ...options }).trim();
const run = (command, args) => execFileSync(command, args, { cwd: root, stdio: "inherit", windowsHide: true });
const npm = (script) => new Promise((resolve) => {
  const job = spawn(`npm run -s ${script}`, { cwd: root, shell: true, windowsHide: true });
  let text = "";
  job.stdout.on("data", (part) => { text += part; });
  job.stderr.on("data", (part) => { text += part; });
  job.on("close", (code) => resolve({ script, code, text }));
});
const currentVersion = () => JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).version;

/** Stops if a key of this installation is about to become public. */
function refuseSecrets() {
  const secrets = [];
  const state = path.join(installed() ?? "", "data", "sync-state.json");
  if (existsSync(state)) { const saved = JSON.parse(readFileSync(state, "utf8")); secrets.push(saved.__syncKey, ...(saved.__replacedKeys ?? []), ...(saved.__knownKeys ?? [])); }
  for (const line of readFileSync(find("signing").signing, "utf8").split(/\r?\n/)) if (/password/i.test(line.split("=")[0])) secrets.push(line.slice(line.indexOf("=") + 1).trim());
  const files = read("git", ["ls-files", "-co", "--exclude-standard"]).split("\n").filter((file) => existsSync(path.join(root, file)));
  const leaks = files.filter((file) => { const text = readFileSync(path.join(root, file), "latin1"); return secrets.some((secret) => secret?.length >= 6 && text.includes(secret)); });
  if (leaks.length) throw new Error(`A private key is in: ${leaks.join(", ")}. Remove it before publishing.`);
}

find("java", "sdk", "gradle", "signing");
if (!check) {
  read("gh", ["auth", "status"]);
  if (read("git", ["branch", "--show-current"]) !== "main") throw new Error('Work on the branch "main".');
  run("git", ["fetch", "--quiet", "origin", "main"]);
  if (read("git", ["rev-list", "--count", "HEAD..origin/main"]) !== "0") throw new Error("GitHub has newer changes. Run: git pull --rebase");
  const before = currentVersion();
  const [major, minor, patch] = before.split(".").map(Number);
  // A version that was set but never published (for example after a failed test) is used again.
  const published = JSON.parse(read("gh", ["release", "list", "--repo", repository, "--limit", "100", "--json", "tagName"])).some(({ tagName }) => tagName === `v${before}`);
  const next = asked ?? (published ? `${major}.${minor}.${patch + 1}` : before);
  if (next !== before) run(process.execPath, ["scripts/set-version.mjs", next]);
}
const version = currentVersion();
refuseSecrets();

say(`Testing Daymark ${version}`);
await npm("build:server");
const results = await Promise.all(["test:core", "test:server", "test:features", "test:shell", "test:contracts", "desktop:test"].map(npm));
for (const { script, code } of results) console.log(`  ${code === 0 ? "passed" : "FAILED"}  ${script}`);
const failed = results.filter(({ code }) => code !== 0);
if (failed.length) { console.error(failed.map(({ text }) => text.slice(-3000)).join("\n")); throw new Error("Tests failed. Nothing was published."); }

say("Building the phone app and the Windows package");
run(process.execPath, ["scripts/build-android.mjs"]);
run(process.execPath, ["scripts/pack-release.mjs"]);
if (check) { say("Everything builds. Nothing was published."); process.exit(0); }

say("Publishing");
run("git", ["add", "--all"]);
run("git", ["commit", "--quiet", "-m", `Daymark ${version}: ${summary}`]);
run("git", ["push", "--quiet", "origin", "main"]);
const notes = path.join(root, "release", "notes.md");
writeFileSync(notes, `${summary}\n\nInstall or update on Windows 10 or 11:\n\n\`\`\`powershell\nirm https://raw.githubusercontent.com/${repository}/main/gmark.ps1 | iex\n\`\`\`\n\nPhone: install \`Daymark-Android.apk\` over the current app.\n`);
run("gh", ["release", "create", `v${version}`, ...["Daymark-Windows.zip", "Daymark-Android.apk", "SHA256SUMS.txt"].map((name) => path.join("release", name)), "gmark.cmd", "--repo", repository, "--target", "main", "--title", `Daymark ${version}`, "--notes-file", notes, "--latest"]);
for (const { tagName } of JSON.parse(read("gh", ["release", "list", "--repo", repository, "--limit", "100", "--json", "tagName"]))) if (tagName !== `v${version}`) run("gh", ["release", "delete", tagName, "--repo", repository, "--cleanup-tag", "--yes"]);

say("Updating this PC from GitHub, the same way as any other PC");
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
for (let attempt = 0; attempt < 60; attempt++) {
  const text = await fetch(`https://github.com/${repository}/releases/latest/download/SHA256SUMS.txt`).then((answer) => answer.text()).catch(() => "");
  if (text.startsWith(version)) break;
  await wait(5000);
}
run("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path.join(root, "gmark.ps1")]);
const health = await fetch("http://127.0.0.1:18780/api/health").then((answer) => answer.json());
if (health.version !== version) throw new Error(`This PC runs ${health.version}, not ${version}.`);

let phone = "not connected now; it takes the new screens from this PC by itself";
try {
  const { adb } = find("adb");
  const devices = read(adb, ["devices"], { timeout: 20_000 }).split("\n").slice(1).map((line) => line.split("\t")).filter(([, state]) => state?.trim() === "device").map(([serial]) => serial);
  for (const serial of devices) {
    if (!read(adb, ["-s", serial, "shell", "pm", "path", "com.michaelunkai.daymark"], { timeout: 20_000 }).startsWith("package:")) continue;
    read(adb, ["-s", serial, "install", "-r", path.join(root, "release", "Daymark-Android.apk")], { timeout: 180_000 });
    phone = `updated to ${/versionName=(\S+)/.exec(read(adb, ["-s", serial, "shell", "dumpsys", "package", "com.michaelunkai.daymark"], { timeout: 20_000 }))?.[1]}`;
    break;
  }
} catch (error) { phone = `not updated (${error.message.split("\n")[0]}); it takes the new screens from this PC by itself`; }
say(`Done. Daymark ${version} is on GitHub and on this PC. Phone: ${phone}.`);
