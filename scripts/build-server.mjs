// Bundles the shared core for the dependency-free sync server.
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

const root = new URL("../", import.meta.url);
await build({
  entryPoints: [fileURLToPath(new URL("src/core/server-entry.ts", root))],
  outfile: fileURLToPath(new URL("server/core.mjs", root)),
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node20",
  banner: { js: "// Generated from src/core by scripts/build-server.mjs. Do not edit." },
});
