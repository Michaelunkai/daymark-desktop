// The Daymark window on Windows. The workspace itself lives in the local sync
// server (tools/daymark-local-server.mjs), which runs whether or not this window
// is open; the window only shows it. Everything is found relative to this
// program, so the folder can be anywhere.
import { app, BrowserWindow, nativeTheme, screen, session, shell } from "electron";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PRODUCT_NAME = "Daymark";
const ORIGIN = process.env.DAYMARK_ORIGIN ?? "http://127.0.0.1:18780";
const SESSION_PARTITION = "persist:daymark";
const APP_USER_MODEL_ID = "com.michaelunkai.daymark.windows";
const LAUNCHER_NAME = "Daymark.exe";
const RUNTIME_NAME = "Daymark Runtime.exe";
const SYNC_PATTERN = /^[A-Za-z0-9_-]{22}$/;
const CLIENT_CHECK_MS = 60_000;

const here = path.dirname(fileURLToPath(import.meta.url));
const programFolder = path.dirname(process.execPath);
const installed = path.basename(process.execPath) === RUNTIME_NAME;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let window = null;
let pendingLink = null;
let loadedClient = null;
let lastClientCheck = 0;

app.setName(PRODUCT_NAME);
app.setAppUserModelId(APP_USER_MODEL_ID);
const wantedData = process.argv.find((value) => value.startsWith("--daymark-user-data-dir="))?.slice("--daymark-user-data-dir=".length)
  ?? process.env.DAYMARK_USER_DATA_DIR
  ?? (installed ? path.join(programFolder, "UserData") : null);
if (wantedData && path.isAbsolute(wantedData)) app.setPath("userData", wantedData);

// One window with one site: no spare or per-site processes are needed.
app.commandLine.appendSwitch("renderer-process-limit", "1");
app.commandLine.appendSwitch("disable-features", "SpareRendererForSitePerProcess,MediaRouter,OptimizationHints,Translate,AutofillServerCommunication");
app.commandLine.appendSwitch("disable-background-networking");
app.commandLine.appendSwitch("disable-component-update");

if (installed) app.setAsDefaultProtocolClient("daymark", path.join(programFolder, LAUNCHER_NAME));
if (!app.requestSingleInstanceLock()) app.quit();

/** daymark://sync/KEY pairs this PC with another workspace. */
function linkToUrl(value) {
  try {
    const url = new URL(value);
    const key = url.protocol === "daymark:" && url.hostname === "sync" ? url.pathname.replace(/^\/+/, "") : "";
    return SYNC_PATTERN.test(key) ? `${ORIGIN}/?sync=${encodeURIComponent(key)}` : null;
  } catch {
    return null;
  }
}
const findLink = (argv) => argv.map(linkToUrl).find(Boolean) ?? null;

function isOwnPage(value) {
  try {
    return new URL(value).origin === ORIGIN;
  } catch {
    return false;
  }
}

async function serverUp() {
  try {
    return (await fetch(`${ORIGIN}/api/health`, { signal: AbortSignal.timeout(1500) })).ok;
  } catch {
    return false;
  }
}

function startServer() {
  const starter = path.join(programFolder, "tools", "ensure-server.vbs");
  if (!existsSync(starter)) return;
  try {
    spawn(path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "wscript.exe"), ["//B", "//NoLogo", starter, "now"], { detached: true, stdio: "ignore", windowsHide: true }).unref();
  } catch {
    // The next attempt follows.
  }
}

/** The key of the workspace on this PC. Only programs on this computer or in the user's Tailscale network get it. */
async function pairedUrl() {
  const response = await fetch(`${ORIGIN}/api/pair`, { method: "POST", headers: { "X-Daymark-Pair": "1" }, signal: AbortSignal.timeout(5000) });
  const { key } = await response.json();
  return SYNC_PATTERN.test(key ?? "") ? `${ORIGIN}/?sync=${encodeURIComponent(key)}` : `${ORIGIN}/`;
}

async function clientId() {
  try {
    const response = await fetch(`${ORIGIN}/api/client`, { signal: AbortSignal.timeout(3000) });
    return response.ok ? (await response.json()).id : null;
  } catch {
    return null;
  }
}

const statePath = () => path.join(app.getPath("userData"), "window.json");
function readWindowState() {
  try {
    const saved = JSON.parse(readFileSync(statePath(), "utf8"));
    const visible = screen.getAllDisplays().some(({ workArea }) => saved.x < workArea.x + workArea.width - 100 && saved.x + saved.width > workArea.x + 100 && saved.y >= workArea.y - 10 && saved.y < workArea.y + workArea.height - 60);
    return visible && saved.width >= 400 && saved.height >= 300 ? saved : {};
  } catch {
    return {};
  }
}
function saveWindowState() {
  if (!window || window.isDestroyed()) return;
  try {
    writeFileSync(statePath(), JSON.stringify({ ...window.getNormalBounds(), maximized: window.isMaximized() }));
  } catch {
    // Only the position is lost.
  }
}

function show() {
  if (!window || window.isDestroyed()) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

const startingPage = `data:text/html;charset=utf-8,${encodeURIComponent('<title>Daymark</title><body style="margin:0;background:#000;color:#b3bdc8;font:16px Segoe UI,sans-serif;display:grid;place-items:center;height:100vh">Starting Daymark…</body>')}`;

async function openWorkspace(link) {
  if (!(await serverUp())) {
    if (window) void window.loadURL(startingPage);
    startServer();
    for (let attempt = 1; !(await serverUp()); attempt += 1) {
      if (!window || window.isDestroyed()) return;
      if (attempt % 30 === 0) startServer();
      await sleep(500);
    }
  }
  const [url, id] = await Promise.all([link ?? pairedUrl().catch(() => `${ORIGIN}/`), clientId()]);
  loadedClient = id;
  lastClientCheck = Date.now();
  if (window && !window.isDestroyed()) await window.loadURL(url).catch(() => {});
}

/** After an update the window picks up the new screens by itself, never while something is being edited. */
async function refreshAfterUpdate() {
  if (!window || window.isDestroyed() || Date.now() - lastClientCheck < CLIENT_CHECK_MS) return;
  lastClientCheck = Date.now();
  const id = await clientId();
  if (!id || !loadedClient || id === loadedClient) return;
  const busy = await window.webContents.executeJavaScript("Boolean(document.querySelector('[role=dialog],[aria-modal=true]')||/^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName))").catch(() => false);
  if (busy) return;
  loadedClient = id;
  window.webContents.reload();
}

async function createWindow() {
  nativeTheme.themeSource = "dark";
  const { maximized, ...bounds } = { width: 1440, height: 960, ...readWindowState() };
  window = new BrowserWindow({
    title: PRODUCT_NAME,
    ...bounds,
    minWidth: 400,
    minHeight: 400,
    backgroundColor: "#000000",
    autoHideMenuBar: true,
    show: false,
    icon: path.join(here, "assets", "daymark.ico"),
    webPreferences: {
      partition: SESSION_PARTITION,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
      devTools: Boolean(process.env.DAYMARK_ORIGIN),
    },
  });
  if (maximized) window.maximize();
  const contents = window.webContents;
  session.fromPartition(SESSION_PARTITION).setPermissionRequestHandler((_contents, permission, answer) => answer(["clipboard-sanitized-write", "notifications", "fullscreen"].includes(permission)));

  contents.setWindowOpenHandler(({ url }) => {
    if (isOwnPage(url)) void window.loadURL(url);
    else if (/^https?:/i.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  contents.on("will-navigate", (event, url) => {
    if (isOwnPage(url)) return;
    event.preventDefault();
    if (/^https?:/i.test(url)) void shell.openExternal(url);
  });
  contents.on("will-attach-webview", (event) => event.preventDefault());
  contents.on("render-process-gone", (_event, { reason }) => {
    if (reason !== "clean-exit" && window && !window.isDestroyed()) contents.reload();
  });
  contents.on("did-fail-load", (_event, code, _text, url, isMainFrame) => {
    if (isMainFrame && code !== -3 && isOwnPage(url)) void openWorkspace();
  });
  window.once("ready-to-show", show);
  window.on("focus", () => void refreshAfterUpdate());
  window.on("close", saveWindowState);
  window.on("closed", () => { window = null; });

  const link = pendingLink ?? findLink(process.argv);
  pendingLink = null;
  await openWorkspace(link);
}

app.on("second-instance", (_event, argv) => {
  const link = findLink(argv);
  if (link && window) void window.loadURL(link);
  else if (link) pendingLink = link;
  if (window) show();
  else if (app.isReady()) void createWindow();
});

app.whenReady().then(createWindow);
app.on("window-all-closed", () => app.quit());
