// Builds, signs and checks the Android app.
//   node scripts/build-android.mjs            -> release/android/Daymark-Android-<version>.apk
// The JDK, the Android SDK, Gradle and the signing key are found by scripts/local-paths.mjs.
// The key is kept outside the repository. Every build must use the same one, or phones refuse the update.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { find } from "./local-paths.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const { version } = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
const windows = process.platform === "win32";
const { java, sdk, gradle: gradleHome, signing } = find("java", "sdk", "gradle", "signing");
Object.assign(process.env, { JAVA_HOME: java, ANDROID_HOME: sdk, GRADLE_HOME: gradleHome, DAYMARK_SIGNING: signing });

const run = (command, args, options = {}) => execFileSync(command, args, { cwd: root, stdio: "inherit", shell: windows && /\.(cmd|bat)$/.test(command), ...options });
run(windows ? "npm.cmd" : "npm", ["run", "build"]);
writeFileSync(path.join(root, "android", "local.properties"), `sdk.dir=${sdk.replaceAll("\\", "/")}\n`);
const gradle = path.join(gradleHome, "bin", windows ? "gradle.bat" : "gradle");
run(gradle, ["-p", path.join(root, "android"), ":app:assembleRelease", "--console=plain", ...process.argv.slice(2)]);

const built = path.join(root, "android", "app", "build", "outputs", "apk", "release", "app-release.apk");
const tools = path.join(sdk, "build-tools", readdirSync(path.join(sdk, "build-tools")).sort().at(-1));
const certificate = execFileSync(path.join(tools, windows ? "apksigner.bat" : "apksigner"), ["verify", "--print-certs", built], { encoding: "utf8", shell: windows });
const signer = /SHA-256 digest: ([0-9a-f]{64})/.exec(certificate)?.[1];
const expected = readFileSync(path.join(root, "android", "signer.sha256"), "utf8").trim();
if (signer !== expected) throw new Error(`Signed with the wrong key (${signer}). Phones would refuse this update.`);
const output = path.join(root, "release", "android");
mkdirSync(output, { recursive: true });
const target = path.join(output, `Daymark-Android-${version}${process.argv.some((entry) => entry.startsWith("-PtestServer")) ? "-test" : ""}.apk`);
copyFileSync(built, target);
console.log(`Ready: ${target}`);
