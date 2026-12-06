// Phone navigation drawer guard. Serves the freshly built client, opens the
// drawer at phone and landscape viewports (touch emulation, like Android
// WebView) and asserts, by real hit-testing, that the drawer rows are what the
// finger reaches, that the scrim never covers the drawer, and that the drawer
// is not blurred. It also injects an inverted layer order (the failure seen on
// the device) and requires the drawer to stay usable anyway.
// Usage: node scripts/verify-mobile-drawer.mjs
//   DAYMARK_CHROMIUM=/path/to/chromium   optional browser override
import { createServer } from "node:http";
import { mkdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const clientRoot = path.join(root, "dist", "client");
const evidenceDir = path.join(root, "release", "evidence", "mobile-drawer");

const VIEWPORTS = [
  { name: "phone-360x740", width: 360, height: 740, mobile: true },
  { name: "phone-412x915", width: 412, height: 915, mobile: true },
  { name: "phone-320x640", width: 320, height: 640, mobile: true },
  { name: "landscape-915x412", width: 915, height: 412, mobile: true },
];

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

async function serveClient() {
  try {
    await stat(path.join(clientRoot, "index.html"));
  } catch {
    throw new Error(`dist/client/index.html missing: run "npm run build" first (${clientRoot})`);
  }
  const server = createServer(async (req, res) => {
    const urlPath = decodeURIComponent(new URL(req.url, "http://x").pathname);
    let file = path.join(clientRoot, path.normalize(urlPath));
    if (!file.startsWith(clientRoot)) {
      res.writeHead(403).end();
      return;
    }
    try {
      const info = await stat(file);
      if (info.isDirectory()) file = path.join(file, "index.html");
      const body = await readFile(file);
      res.writeHead(200, { "content-type": MIME[path.extname(file)] ?? "application/octet-stream" }).end(body);
    } catch {
      const body = await readFile(path.join(clientRoot, "index.html"));
      res.writeHead(200, { "content-type": MIME[".html"] }).end(body);
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, url: `http://127.0.0.1:${server.address().port}/` };
}

// Injected into every page: samples the drawer's rows and reports what sits on
// top at each row's centre (runs in the browser, exposed as window.__drawerProbe).
const installProbe = () => {
  window.__drawerProbe = () => {
    const sidebar = document.querySelector(".sidebar");
    const scrim = document.querySelector(".sidebar-backdrop");
    if (!sidebar) return { missing: true };
    const rect = sidebar.getBoundingClientRect();
    const rows = [...sidebar.querySelectorAll(".sidebar-row")]
      .map((row) => row.getBoundingClientRect())
      .filter((r) => r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < window.innerHeight)
      .slice(0, 4);
    const hits = rows.map((r) => {
      const x = Math.min(Math.max(r.left + r.width / 2, 1), window.innerWidth - 1);
      const y = Math.min(Math.max(r.top + r.height / 2, 1), window.innerHeight - 1);
      const top = document.elementFromPoint(x, y);
      return top && top.closest(".sidebar") ? "sidebar" : top && top.closest(".sidebar-backdrop") ? "scrim" : top ? `other:${top.className}` : "none";
    });
    const scrimShown = scrim && getComputedStyle(scrim).display !== "none";
    const scrimRect = scrimShown ? scrim.getBoundingClientRect() : null;
    return {
      open: !document.querySelector(".app-shell")?.classList.contains("sidebar-is-collapsed"),
      sidebar: { x: rect.left, right: rect.right, width: rect.width, visible: rect.width > 0 && rect.right > 0 && rect.left < window.innerWidth },
      rowHits: hits,
      scrim: scrimRect ? { left: scrimRect.left, blur: getComputedStyle(scrim).backdropFilter } : null,
      viewport: window.innerWidth,
    };
  };
};

async function openDrawer(page) {
  const closed = await page.evaluate(() => document.querySelector(".app-shell")?.classList.contains("sidebar-is-collapsed"));
  if (closed) {
    await page.click(".topbar__menu");
    await page.waitForFunction(() => !document.querySelector(".app-shell")?.classList.contains("sidebar-is-collapsed"), null, { timeout: 5000 });
  }
  await page.waitForTimeout(350);
}

function checkOpenDrawer(state, label, failures) {
  if (!state || state.missing) return failures.push(`${label}: drawer element missing`);
  if (!state.open) return failures.push(`${label}: drawer did not open`);
  if (!state.sidebar.visible) failures.push(`${label}: drawer not on screen (x=${state.sidebar.right - state.sidebar.width})`);
  if (state.rowHits.length === 0) failures.push(`${label}: no drawer rows to test`);
  for (const [index, hit] of state.rowHits.entries()) {
    if (hit !== "sidebar") failures.push(`${label}: drawer row ${index} is covered by ${hit} (a tap would not reach the row)`);
  }
  if (state.scrim) {  // present only when the phone layout shows the scrim
    if (state.scrim.left < state.sidebar.right - 1) {
      failures.push(`${label}: scrim starts at x=${Math.round(state.scrim.left)} and overlaps the drawer ending at x=${Math.round(state.sidebar.right)}`);
    }
    if (state.scrim.blur && state.scrim.blur !== "none") failures.push(`${label}: scrim is blurred (${state.scrim.blur})`);
  }
}

const probe = (page) => page.evaluate(() => window.__drawerProbe());

async function main() {
  const { server, url } = await serveClient();
  await mkdir(evidenceDir, { recursive: true });
  const failures = [];
  const browser = await chromium.launch({
    executablePath: process.env.DAYMARK_CHROMIUM || undefined,
    args: ["--no-sandbox"],
  });
  try {
    for (const vp of VIEWPORTS) {
      const context = await browser.newContext({
        viewport: { width: vp.width, height: vp.height },
        isMobile: vp.mobile,
        hasTouch: true,
        deviceScaleFactor: 2,
      });
      const page = await context.newPage();
      await page.addInitScript(installProbe);
      await page.goto(url, { waitUntil: "domcontentloaded" });
      await page.waitForSelector(".topbar", { timeout: 30000 });
      await page.waitForTimeout(600);

      await openDrawer(page);
      const state = await probe(page);
      checkOpenDrawer(state, `${vp.name} open`, failures);
      await page.screenshot({ path: path.join(evidenceDir, `${vp.name}-open.png`) });

      // Fault injection: force the failure seen on the device (drawer painted under its scrim).
      await page.addStyleTag({ content: ".sidebar{z-index:auto !important}" });
      await page.waitForTimeout(150);
      const inverted = await probe(page);
      checkOpenDrawer(inverted, `${vp.name} with inverted layer order`, failures);

      // A tap on a drawer row must navigate, and on phone widths close the drawer.
      await page.evaluate(() => document.querySelector(".sidebar-row")?.scrollIntoView?.());
      const row = page.locator(".sidebar .sidebar-row", { hasText: "Inbox" }).first();
      if (await row.count()) {
        try {
          await row.click({ timeout: 3000 });
        } catch (error) {
          const line = String(error?.message ?? error).split("\n").find((text) => text.includes("intercepts pointer events")) ?? "";
          const blocker = line.match(/class="([^"]*)"/)?.[1] ? `.${line.match(/class="([^"]*)"/)[1].split(" ")[0]}` : "an overlay";
          failures.push(`${vp.name}: tapping drawer row "Inbox" is blocked by ${blocker}`);
          await context.close();
          continue;
        }
        await page.waitForTimeout(350);
        const collapsed = await page.evaluate(() => document.querySelector(".app-shell")?.classList.contains("sidebar-is-collapsed"));
        if (vp.width <= 720 && !collapsed) failures.push(`${vp.name}: tapping a drawer row did not close the drawer`);
      } else {
        failures.push(`${vp.name}: Inbox row not found in drawer`);
      }
      await context.close();
      console.log(`${vp.name}: ${JSON.stringify(state && { rowHits: state.rowHits, sidebarRight: Math.round(state.sidebar.right), scrimLeft: state.scrim && Math.round(state.scrim.left) })}`);
    }
  } finally {
    await browser.close();
    server.close();
  }
  if (failures.length) {
    console.error("mobile drawer check FAILED:");
    for (const failure of failures) console.error(`  - ${failure}`);
    process.exitCode = 1;
  } else {
    console.log(`mobile drawer check passed (${VIEWPORTS.length} viewports, inverted-stacking fault injected). Evidence: ${evidenceDir}`);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
