// node scripts/set-version.mjs 1.6.0   writes the version everywhere it is kept and raises the Android build number.
import { readFileSync, writeFileSync } from "node:fs";
const next = process.argv[2];
if (!/^\d+\.\d+\.\d+$/.test(next ?? "")) throw new Error("Give a version such as 1.6.0");
const root = new URL("../", import.meta.url);
const now = JSON.parse(readFileSync(new URL("package.json", root), "utf8")).version;
const escaped = (value) => value.replaceAll(".", "\\.");
const edit = (path, change) => { const file = new URL(path, root); const before = readFileSync(file, "utf8"); const after = change(before); if (after === before) throw new Error(`Nothing to change in ${path}`); writeFileSync(file, after); };
const swap = (text) => text.replaceAll(`"${now}"`, `"${next}"`);
edit("package.json", swap);
edit("package-lock.json", (text) => text.replace(`"version": "${now}"`, `"version": "${next}"`).replace(`"version": "${now}"`, `"version": "${next}"`));
edit("index.html", swap);
edit("server/daymark-local-server.mjs", swap);
edit("android/app/src/main/java/com/michaelunkai/daymark/MainActivity.java", swap);
let code = 0;
edit("android/app/build.gradle", (text) => swap(text).replace(/versionCode (\d+)/, (_, number) => `versionCode ${(code = Number(number) + 1)}`));
edit("src/android-contract.test.mjs", (text) => text.replaceAll(escaped(now), escaped(next)).replace(/versionCode \d+/, `versionCode ${code}`));
console.log(`${now} -> ${next}, Android build ${code}`);
