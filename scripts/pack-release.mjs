// Builds everything a release needs into release/:
//   Daymark-Windows.zip   the complete app: window, sync server and its runtime
//   Daymark-Android.apk   when scripts/build-android.mjs was run for this version
//   SHA256SUMS.txt
// Run on Windows: npm run release:pack
import { createPackage } from "@electron/asar";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const at = (...parts) => path.join(root, ...parts);
const require = createRequire(import.meta.url);
const { version } = JSON.parse(readFileSync(at("package.json"), "utf8"));
const out = at("release");
const stage = path.join(out, "Daymark");
const run = (command, args, options = {}) => execFileSync(command, args, { cwd: root, stdio: "inherit", windowsHide: true, ...options });

run(process.execPath, [at("scripts", "build-server.mjs")]);
run(process.execPath, [path.join(path.dirname(require.resolve("vite/package.json")), "bin", "vite.js"), "build"]);

rmSync(stage, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });

// The runtime, renamed so Windows shows "Daymark" everywhere, without what the app never uses.
// It comes straight from the Electron project and must match the checksum in its npm package.
const runtimeVersion = require("electron/package.json").version;
const runtimeName = `electron-v${runtimeVersion}-win32-x64.zip`;
const runtimeZip = path.join(out, "cache", runtimeName);
const digest = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");
if (!existsSync(runtimeZip) || digest(runtimeZip) !== require("electron/checksums.json")[runtimeName]) {
  mkdirSync(path.dirname(runtimeZip), { recursive: true });
  run(path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "curl.exe"), ["-fsSL", "--retry", "3", "-o", runtimeZip, `https://github.com/electron/electron/releases/download/v${runtimeVersion}/${runtimeName}`]);
  if (digest(runtimeZip) !== require("electron/checksums.json")[runtimeName]) throw new Error("The downloaded runtime does not match its checksum.");
}
run(path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe"), ["-x", "-f", runtimeZip, "-C", stage]);
renameSync(path.join(stage, "electron.exe"), path.join(stage, "Daymark Runtime.exe"));
for (const name of readdirSync(path.join(stage, "locales"))) if (!["en-US.pak", "he.pak"].includes(name)) rmSync(path.join(stage, "locales", name));
for (const name of ["resources/default_app.asar", "LICENSES.chromium.html", "version", "dxcompiler.dll", "dxil.dll"]) rmSync(path.join(stage, name), { force: true });

const icon = at("desktop", "assets", "daymark.ico");
const windowsVersion = `${version}.0`;
run(path.join(path.dirname(require.resolve("electron-winstaller/package.json")), "vendor", "rcedit.exe"), [
  path.join(stage, "Daymark Runtime.exe"), "--set-icon", icon, "--set-file-version", windowsVersion, "--set-product-version", windowsVersion,
  ...Object.entries({ FileDescription: "Daymark", ProductName: "Daymark", CompanyName: "Michael Fedorovsky", InternalName: "Daymark Runtime", OriginalFilename: "Daymark Runtime.exe" }).flatMap(([name, value]) => ["--set-version-string", name, value]),
]);
run(path.join(process.env.SystemRoot ?? "C:\\Windows", "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe"), ["/nologo", "/target:winexe", "/platform:anycpu", `/win32icon:${icon}`, `/out:${path.join(stage, "Daymark.exe")}`, at("desktop", "windows-launcher.cs")]);

// The window program.
const appFolder = path.join(out, "app");
rmSync(appFolder, { recursive: true, force: true });
mkdirSync(path.join(appFolder, "assets"), { recursive: true });
cpSync(at("desktop", "main.mjs"), path.join(appFolder, "main.mjs"));
cpSync(icon, path.join(appFolder, "assets", "daymark.ico"));
writeFileSync(path.join(appFolder, "package.json"), JSON.stringify({ name: "daymark", productName: "Daymark", version, main: "main.mjs", type: "module" }));
await createPackage(appFolder, path.join(stage, "resources", "app.asar"));
rmSync(appFolder, { recursive: true, force: true });

// The sync server, the screens and the setup scripts.
mkdirSync(path.join(stage, "tools"));
for (const name of readdirSync(at("server"))) if (name.endsWith(".mjs") && !name.endsWith(".test.mjs")) cpSync(at("server", name), path.join(stage, "tools", name));
cpSync(at("desktop", "tools"), path.join(stage, "tools"), { recursive: true });
cpSync(at("dist", "client"), path.join(stage, "dist", "client"), { recursive: true });
for (const name of ["gmark.cmd", "gmark.ps1"]) cpSync(at(name), path.join(stage, name));
writeFileSync(path.join(stage, "version.txt"), `${version}\n`);

const zip = path.join(out, "Daymark-Windows.zip");
rmSync(zip, { force: true });
run(path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe"), ["-a", "-c", "-f", zip, "-C", out, "Daymark"]);

const apk = path.join(out, "android", `Daymark-Android-${version}.apk`);
if (existsSync(apk)) cpSync(apk, path.join(out, "Daymark-Android.apk"));
else console.warn("No Android app for this version yet. Run scripts/build-android.mjs first.");
const sums = ["Daymark-Windows.zip", "Daymark-Android.apk"].filter((name) => existsSync(path.join(out, name)))
  .map((name) => `${digest(path.join(out, name))}  ${name}`);
writeFileSync(path.join(out, "SHA256SUMS.txt"), `${version}\n${sums.join("\n")}\n`);
console.log(`Daymark ${version}: ${Math.round(statSync(zip).size / 1e6)} MB\n${sums.join("\n")}`);
