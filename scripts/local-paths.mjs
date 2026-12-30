// Finds what a release needs on this computer, so nobody has to look for it:
// the installed Daymark folder, the signing key, the JDK, the Android SDK, Gradle and adb.
// Order: environment variable, then "daymark.local.json" beside package.json (never committed), then the usual places.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const local = existsSync(path.join(root, "daymark.local.json")) ? JSON.parse(readFileSync(path.join(root, "daymark.local.json"), "utf8")) : {};
const drives = "CDEFGHIJKLMNOPQRSTUVWXYZ".split("").map((letter) => `${letter}:\\`).filter((drive) => existsSync(drive));
const profile = process.env.USERPROFILE ?? process.env.HOME ?? "";
const first = (places) => places.find((place) => place && existsSync(place));
const children = (folder) => { try { return readdirSync(folder).map((name) => path.join(folder, name)); } catch { return []; } };

function registeredFolder() {
  try {
    const answer = execFileSync("reg.exe", ["query", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Daymark", "/v", "InstallLocation"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    return /InstallLocation\s+REG_SZ\s+(.+?)\s*$/m.exec(answer)?.[1];
  } catch { return undefined; }
}

/** The folder Daymark runs from on this PC. */
export const installed = () => first([process.env.DAYMARK_FOLDER, local.folder, registeredFolder(), ...drives.map((drive) => path.join(drive, "backup", "windowsapps", "installed", "daymark")), path.join(process.env.LOCALAPPDATA ?? "", "Daymark")]);

const finders = {
  signing: () => first([process.env.DAYMARK_SIGNING, local.signing, path.join(installed() ?? "", "signing", "signing.properties"), path.join(profile, ".daymark", "signing", "signing.properties")]),
  java: () => first([process.env.JAVA_HOME, local.java, ...drives.map((drive) => path.join(drive, "AndroidStack", "jdk")), ...children("C:\\Program Files\\Android\\Android Studio").filter((name) => name.endsWith("jbr"))].map((place) => place && existsSync(path.join(place, "bin", "java.exe")) ? place : undefined)),
  sdk: () => first([process.env.ANDROID_HOME, local.sdk, process.env.ANDROID_SDK_ROOT, ...drives.map((drive) => path.join(drive, "AndroidStack", "sdk")), path.join(process.env.LOCALAPPDATA ?? "", "Android", "Sdk")].map((place) => place && existsSync(path.join(place, "build-tools", "36.0.0")) && existsSync(path.join(place, "platforms", "android-36")) ? place : undefined)),
  // The version the Android plugin of this project was tested with.
  gradle: () => first([process.env.GRADLE_HOME, local.gradle, ...drives.flatMap((drive) => children(path.join(drive, "AndroidStack", "gradle", "wrapper", "dists", "gradle-9.1.0-bin")).map((folder) => path.join(folder, "gradle-9.1.0")))]),
  adb: () => first([process.env.ADB, local.adb, path.join(process.env.LOCALAPPDATA ?? "", "Android", "platform-tools", "adb.exe"), path.join(finders.sdk() ?? "", "platform-tools", "adb.exe")]),
};
const names = { signing: "the signing key (signing.properties)", java: "a JDK 17 or newer", sdk: "the Android SDK with platform 36 and build-tools 36.0.0", gradle: "Gradle 9.1.0", adb: "adb" };

/** Returns the wanted places, or stops with one message that names everything missing. */
export function find(...wanted) {
  const found = Object.fromEntries(wanted.map((name) => [name, finders[name]()]));
  const missing = wanted.filter((name) => !found[name]);
  if (missing.length) throw new Error(`Not found on this computer: ${missing.map((name) => names[name]).join(", ")}. Put the path in daymark.local.json, for example {"${missing[0]}": "D:\\\\path"}.`);
  return found;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  console.log(`installed  ${installed() ?? "not found"}`);
  for (const name of Object.keys(finders)) console.log(`${name.padEnd(10)} ${finders[name]() ?? "not found"}`);
}
