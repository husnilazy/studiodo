// STUDIODO — Electron main process
// Dual window: kiosk (fullscreen, customer-facing) + dashboard (admin, windowed)
// This is a thin client: all business logic lives in the cloud API the
// renderer talks to directly over HTTP(S) (see client/src/lib/apiConfig.ts).
// Electron here only owns the native shell: fullscreen kiosk window, camera
// bridges, and printing — it no longer spawns a local server or local DB.
require("dotenv").config();
const { app, BrowserWindow, ipcMain, globalShortcut, screen, shell, safeStorage, session } = require("electron");
const { autoUpdater } = require("electron-updater");
const { startCanonBridge, stopCanonBridge, getCanonBridgeStatus, setBridgeMode } = require("./canon-bridge.cjs");
const { startDigicamBridge, stopDigicamBridge } = require("./digicam-bridge.cjs");
const { listPrinters, printImage, waitForPrintQueue } = require("./print.cjs");
const { readBorderless, applyBorderless } = require("./printer-borderless.cjs");
const { readPrinterConnections, probeHost } = require("./printer-connection.cjs");
const device = require("./device.cjs");
const path = require("path");
const fs = require("fs");
const os = require("os");

const isDev = process.env.NODE_ENV === "development";
const CLIENT_DEV_URL = "http://localhost:5173";
const gotSingleInstanceLock = app.requestSingleInstanceLock();

if (!gotSingleInstanceLock) {
  app.quit();
}

const APP_ICON = path.join(__dirname, "icon.png");
// Same id as build.appId: Windows groups the taskbar button / pinned shortcut by it and takes the icon from the app.
if (process.platform === "win32") app.setAppUserModelId("com.framelesscreative.studiodo");

let kioskWin = null;
let adminWin = null;

// ─── File logging ───────────────────────────────────────────────────────────
// These kiosks run unattended with no console anyone can see — every
// console.log/warn/error anywhere in the app (this file, canon-bridge.cjs,
// digicam-bridge.cjs, print.cjs) is tee'd into a file so a failure can
// actually be diagnosed after the fact, instead of only existing for the
// instant it happened.
const MAX_LOG_BYTES = 5 * 1024 * 1024;

function logFilePath() {
  return path.join(app.getPath("userData"), "app.log");
}

function rotateLogIfNeeded() {
  try {
    const target = logFilePath();
    const stat = fs.statSync(target);
    if (stat.size > MAX_LOG_BYTES) fs.renameSync(target, `${target}.old`);
  } catch {
    // No existing log file yet, or rotation failed — not fatal either way.
  }
}

function appendLog(level, args) {
  try {
    const rendered = args
      .map((value) => {
        if (value instanceof Error) return value.stack || value.message;
        if (typeof value === "string") return value;
        try { return JSON.stringify(value); } catch { return String(value); }
      })
      .join(" ");
    fs.appendFileSync(logFilePath(), `${new Date().toISOString()} [${level}] ${rendered}\n`);
  } catch {
    // Logging must never be the reason the kiosk goes down.
  }
}

const originalConsole = { log: console.log.bind(console), warn: console.warn.bind(console), error: console.error.bind(console) };
for (const level of ["log", "warn", "error"]) {
  console[level] = (...args) => {
    originalConsole[level](...args);
    appendLog(level.toUpperCase(), args);
  };
}

// A main-process error that would otherwise silently kill the app (or print
// to a stderr nobody's watching) — log it and keep the kiosk running rather
// than dropping an unattended booth to a dead black screen over a single
// unexpected error.
process.on("uncaughtException", (error) => {
  console.error("[main] uncaughtException", error);
});
process.on("unhandledRejection", (reason) => {
  console.error("[main] unhandledRejection", reason);
});

function loadRoute(win, route) {
  if (isDev) {
    win.loadURL(`${CLIENT_DEV_URL}#${route}`);
    return;
  }
  // Production: the client bundle is loaded straight off disk — there's no
  // local server to serve it anymore. The renderer talks to the configured
  // cloud API (client/src/lib/apiConfig.ts) purely over fetch().
  const indexHtml = path.join(app.getAppPath(), "dist-client", "index.html");
  win.loadFile(indexHtml, { hash: route });
}

// ─── Crash/fail-load recovery ───────────────────────────────────────────────
// An unattended kiosk PC has no one to press F5 when the renderer crashes or
// the bundle fails to load — without this it just shows a dead window until
// staff physically intervene. Retries are capped so a genuinely broken build
// (e.g. a missing dist-client) doesn't hammer forever.
let kioskFailStreak = 0;
const MAX_AUTO_RECOVER_ATTEMPTS = 5;

function attachRecovery(win, route, { isKiosk } = {}) {
  win.webContents.on("did-fail-load", (_event, errorCode, errorDescription, validatedURL) => {
    if (errorCode === -3) return; // ERR_ABORTED — usually a benign navigation cancel, not a real failure
    console.error(`[window] did-fail-load route=${route} code=${errorCode} desc=${errorDescription} url=${validatedURL}`);
    scheduleRecovery(win, route, isKiosk);
  });
  win.webContents.on("render-process-gone", (_event, details) => {
    console.error(`[window] render-process-gone route=${route} reason=${details?.reason}`);
    scheduleRecovery(win, route, isKiosk);
  });
  win.webContents.on("did-finish-load", () => {
    if (isKiosk) kioskFailStreak = 0;
  });
}

function scheduleRecovery(win, route, isKiosk) {
  if (isKiosk) {
    kioskFailStreak += 1;
    if (kioskFailStreak > MAX_AUTO_RECOVER_ATTEMPTS) {
      console.error(`[window] ${kioskFailStreak} kegagalan kiosk berturut-turut, berhenti mencoba otomatis`);
      return;
    }
  }
  setTimeout(() => {
    if (!win || win.isDestroyed()) return;
    console.log(`[window] mencoba pemulihan otomatis route=${route}`);
    loadRoute(win, route);
  }, 2000);
}

// The renderer's `<a target="_blank">` links (Admin's "Buka galeri"/"Lihat
// di Google Drive"/WhatsApp share buttons) go through window.open(), which
// since Electron 15 is denied by default unless a window-open handler
// explicitly allows it — with no handler at all, clicking those links did
// nothing but leave a blank stub window (no page ever loads into it). These
// links point outside the app anyway (customer gallery, Google Drive,
// wa.me), so instead of opening a second Chromium window inside the kiosk
// app, hand them to the OS's own default browser.
function openExternalLinksIn(win) {
  win.webContents.setWindowOpenHandler(({ url }) => {
    console.log(`[external-link] window-open url=${url}`);
    if (/^https?:\/\//i.test(url)) {
      shell.openExternal(url).catch((error) => console.error("[external-link] openExternal gagal", error));
    }
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (event, url) => {
    if (url !== win.webContents.getURL()) {
      console.log(`[external-link] will-navigate url=${url}`);
      event.preventDefault();
      if (/^https?:\/\//i.test(url)) {
        shell.openExternal(url).catch((error) => console.error("[external-link] openExternal gagal", error));
      }
    }
  });
}

// digiCamControl's live view window pops up in front of everything when the
// bridge turns live view on — pull the (fullscreen) kiosk back on top.
function bringKioskToFront() {
  if (!kioskWin || kioskWin.isDestroyed()) return;
  kioskWin.show();
  kioskWin.focus();
  kioskWin.moveTop();
}

function createKioskWindow() {
  const { width, height } = screen.getPrimaryDisplay().bounds;
  kioskWin = new BrowserWindow({
    width,
    height,
    fullscreen: !isDev,
    kiosk: !isDev,
    icon: APP_ICON,
    backgroundColor: "#0b0b10", // matches the splash in client/index.html — no white flash before it paints
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true, // the page's process gets no Node access at all; the preload only uses contextBridge + ipcRenderer
      webviewTag: false,
      allowRunningInsecureContent: false,
    },
  });
  openExternalLinksIn(kioskWin);
  attachRecovery(kioskWin, "/", { isKiosk: true });
  loadRoute(kioskWin, "/");
  kioskWin.on("closed", () => (kioskWin = null));
}

function createAdminWindow() {
  if (adminWin && !adminWin.isDestroyed()) {
    adminWin.show();
    adminWin.focus();
    return;
  }
  adminWin = new BrowserWindow({
    width: 1280,
    height: 800,
    icon: APP_ICON,
    backgroundColor: "#0b0b10", // matches the splash in client/index.html — no white flash before it paints
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true, // the page's process gets no Node access at all; the preload only uses contextBridge + ipcRenderer
      webviewTag: false,
      allowRunningInsecureContent: false,
    },
  });
  openExternalLinksIn(adminWin);
  attachRecovery(adminWin, "/admin", { isKiosk: false });
  loadRoute(adminWin, "/admin");
  adminWin.on("closed", () => (adminWin = null));
}

// ─── Launch preferences (what the app opens at start) ───────────────────────────────────────────────────
function launchPrefsFile() { return path.join(app.getPath("userData"), "launch-prefs.json"); }
function launchPrefs() {
  try { return { kioskAutostart: Boolean(JSON.parse(fs.readFileSync(launchPrefsFile(), "utf8")).kioskAutostart) }; } catch { return { kioskAutostart: false }; }
}
function setKioskAutostart(on) {
  try { fs.writeFileSync(launchPrefsFile(), JSON.stringify({ kioskAutostart: Boolean(on) })); } catch (error) { console.error("[launch-prefs] gagal menyimpan", error); }
}

function openAdminWindow() {
  createAdminWindow();
}

// ─── Auto-update ─────────────────────────────────────────────────────────────
// Every kiosk is a separate physical install with no one to walk over and
// reinstall it — this is what makes a bug/security fix actually reach the
// fleet. Checks against GitHub Releases (see package.json build.publish);
// downloads silently in the background and installs on the next natural
// app quit/relaunch, never interrupting a customer mid-session.
const UPDATE_CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000; // 4 hours

// This whole mechanism used to be entirely invisible — it worked (checks,
// downloads, installs on restart), but nothing anywhere showed an admin
// whether it had ever run, found anything, or failed, so from the outside it
// looked like no update feature existed at all. This state is what the
// admin dashboard's "Cek update" card (see AdminDashboard.tsx) reads via
// updater:getStatus, and what a manual click re-triggers via updater:checkNow.
const updaterStatus = {
  currentVersion: app.getVersion(),
  state: "idle", // idle | checking | available | not-available | downloading | downloaded | error
  version: null,
  progressPercent: null,
  transferredBytes: null,
  totalBytes: null,
  bytesPerSecond: null,
  error: null,
  lastCheckedAt: null,
  // Mirrors the per-kiosk "auto-update" switch so the screen can decide whether it may restart the app by itself.
  autoUpdateEnabled: true,
};

// Defaults to enabled — matches the pre-toggle behavior for every kiosk that
// hasn't reported in yet, and for one that's simply offline (an unreachable
// heartbeat must never silently disable updates just because it can't say
// otherwise). Only ever flipped false by an explicit heartbeat response
// (client/src/lib/kioskHeartbeat.ts) reflecting a real per-kiosk toggle an
// admin set in Admin → Kiosk. This only gates the BACKGROUND periodic/
// startup checks below — a manual "Cek update sekarang" click
// (updater:checkNow) always bypasses it, same as most OS update UIs
// separate "auto-update" from "check now".
// Every state change is pushed to all open windows so the screens can show a real progress notice instead of a version
// number that silently changes. (Polling getStatus still works as a fallback.)
function broadcastUpdaterStatus() {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send("updater:status", updaterStatus);
  }
}

let autoUpdateEnabled = true;
ipcMain.on("updater:setEnabled", (_event, enabled) => {
  autoUpdateEnabled = Boolean(enabled);
  updaterStatus.autoUpdateEnabled = autoUpdateEnabled;
});

// GitHub (and the venue's network) fail now and then: a 5xx, a timeout, no connection. Those are not the kiosk's fault and
// pass by themselves, so they are shown as one short sentence and retried quietly. The raw error text used to be dumped on
// the admin screen (response headers, cookies and all).
function describeUpdaterError(error) {
  const raw = error instanceof Error ? error.message : String(error);
  const status = /\b(5\d\d)\b/.exec(raw)?.[1];
  const networkLike = /ETIMEDOUT|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ENETUNREACH|ERR_INTERNET_DISCONNECTED|ERR_NETWORK|ERR_CONNECTION|net::|socket hang up|timed? ?out/i.test(raw);
  if (status || networkLike) {
    return { transient: true, message: status ? `GitHub sedang tidak merespons (kode ${status}). Dicoba lagi otomatis.` : "Tidak bisa terhubung ke server update. Dicoba lagi otomatis." };
  }
  if (/\b404\b/.test(raw)) return { transient: false, message: "File update belum ditemukan di GitHub Releases." };
  if (/\b(401|403|429)\b/.test(raw)) return { transient: true, message: "GitHub menolak permintaan sementara. Dicoba lagi otomatis." };
  const firstLine = raw.split(/\r?\n/)[0].replace(/\s+/g, " ").trim();
  return { transient: false, message: firstLine.length > 140 ? `${firstLine.slice(0, 137)}…` : firstLine || "Gagal cek update." };
}

const UPDATE_RETRY_DELAYS_MS = [2 * 60_000, 5 * 60_000, 15 * 60_000];
let updateRetryCount = 0;
let updateRetryTimer = null;
function scheduleUpdateRetry() {
  if (updateRetryTimer || updateRetryCount >= UPDATE_RETRY_DELAYS_MS.length) return; // after three tries the regular schedule takes over
  const delay = UPDATE_RETRY_DELAYS_MS[updateRetryCount];
  updateRetryCount += 1;
  console.log(`[updater] retry ${updateRetryCount}/${UPDATE_RETRY_DELAYS_MS.length} in ${Math.round(delay / 1000)}s`);
  updateRetryTimer = setTimeout(() => {
    updateRetryTimer = null;
    if (!autoUpdateEnabled) return;
    autoUpdater.checkForUpdates().catch(() => undefined); // a failure is reported by the "error" listener, which schedules the next retry
  }, delay);
}

function setupAutoUpdater() {
  if (isDev) return; // no packaged build to replace, and no point hitting the feed from a dev checkout
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;

  autoUpdater.on("checking-for-update", () => {
    // A background re-check must not knock a finished download or a running install back to "checking".
    if (updaterStatus.state === "downloaded" || updaterStatus.state === "downloading" || updaterStatus.state === "installing") return;
    updaterStatus.state = "checking";
    updaterStatus.error = null;
    console.log("[updater] checking for update");
    broadcastUpdaterStatus();
  });
  autoUpdater.on("update-available", (info) => {
    updateRetryCount = 0;
    updaterStatus.state = "available";
    updaterStatus.version = info.version;
    updaterStatus.progressPercent = 0;
    updaterStatus.lastCheckedAt = new Date().toISOString();
    console.log(`[updater] update available: ${info.version}`);
    broadcastUpdaterStatus();
  });
  autoUpdater.on("update-not-available", () => {
    updateRetryCount = 0;
    if (updaterStatus.state === "downloaded" || updaterStatus.state === "installing") return;
    updaterStatus.state = "not-available";
    updaterStatus.lastCheckedAt = new Date().toISOString();
    console.log("[updater] no update available");
    broadcastUpdaterStatus();
  });
  autoUpdater.on("download-progress", (progress) => {
    updaterStatus.state = "downloading";
    updaterStatus.progressPercent = Math.round(progress.percent);
    updaterStatus.transferredBytes = progress.transferred;
    updaterStatus.totalBytes = progress.total;
    updaterStatus.bytesPerSecond = progress.bytesPerSecond;
    console.log(`[updater] downloading update: ${updaterStatus.progressPercent}%`);
    broadcastUpdaterStatus();
  });
  autoUpdater.on("update-downloaded", (info) => {
    updaterStatus.state = "downloaded";
    updaterStatus.version = info.version;
    updaterStatus.progressPercent = 100;
    console.log(`[updater] update ${info.version} downloaded, will install on next restart`);
    broadcastUpdaterStatus();
  });
  autoUpdater.on("error", (error) => {
    if (updaterStatus.state === "installing") return;
    const { message, transient } = describeUpdaterError(error);
    updaterStatus.state = "error";
    updaterStatus.error = message;
    updaterStatus.lastCheckedAt = new Date().toISOString();
    console.error("[updater] error", error); // the full error (headers, cookies, body) stays in the log, never on screen
    broadcastUpdaterStatus();
    if (transient) scheduleUpdateRetry();
  });

  const check = () => {
    if (!autoUpdateEnabled) {
      console.log("[updater] skip — auto-update dimatikan untuk kiosk ini");
      return;
    }
    autoUpdater.checkForUpdates().catch((error) => console.error("[updater] checkForUpdates gagal", error));
  };
  check();
  setInterval(check, UPDATE_CHECK_INTERVAL_MS);
}

ipcMain.handle("updater:getStatus", () => updaterStatus);

// Installing only on app quit (autoInstallOnAppQuit) never happens on a kiosk: the app is locked fullscreen and nobody
// quits it, so a downloaded update would wait forever. This restarts into the new version on demand — from the admin
// button, or from the idle screen once nobody has touched the kiosk for a while (see client/src/lib/autoInstallUpdate.ts).
// Silent install, then the app relaunches itself.
ipcMain.handle("updater:installNow", () => {
  if (isDev || updaterStatus.state !== "downloaded") return { ok: false, error: "Belum ada update yang siap dipasang" };
  console.log("[updater] installing update now (quitAndInstall)");
  // Tell every screen first so the tenant sees "Memasang update..." instead of a window that simply vanishes.
  updaterStatus.state = "installing";
  broadcastUpdaterStatus();
  // Let the IPC reply go out first; quitAndInstall closes every window. The pause gives the notice time to be read.
  setTimeout(() => {
    try {
      stopDigicamBridge();
      autoUpdater.quitAndInstall(true, true);
    } catch (error) {
      console.error("[updater] quitAndInstall gagal", error);
      updaterStatus.state = "error";
      updaterStatus.error = "Gagal memasang update. Coba lagi atau restart aplikasi.";
      broadcastUpdaterStatus();
    }
  }, 2500);
  return { ok: true };
});
ipcMain.handle("updater:checkNow", async () => {
  if (isDev) return { ...updaterStatus, error: "Update check dimatikan di mode development" };
  try {
    await autoUpdater.checkForUpdates();
  } catch (error) {
    // Already recorded onto updaterStatus by the "error" listener above —
    // this catch just stops an unhandled rejection from reaching the caller.
  }
  return updaterStatus;
});

app.whenReady().then(() => {
  if (!gotSingleInstanceLock) return;
  // The UI is local and trusted, but still: ask for nothing it does not need. Camera (and microphone for video capture) and
  // fullscreen are allowed; everything else (location, notifications, USB, midi, ...) is refused.
  const ALLOWED_PERMISSIONS = new Set(["media", "fullscreen", "clipboard-sanitized-write"]);
  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => callback(ALLOWED_PERMISSIONS.has(permission)));
  session.defaultSession.setPermissionCheckHandler((_webContents, permission) => ALLOWED_PERMISSIONS.has(permission));

  rotateLogIfNeeded();
  console.log(`[startup] app ready isDev=${isDev} version=${app.getVersion()}`);
  startCanonBridge();
  if (process.env.DIGICAM_BRIDGE_ENABLED !== "false") {
    startDigicamBridge({ onLiveViewShown: bringKioskToFront });
  }
  void hardwareId(); // warm up: reading the hardware id takes about a second
  // A first-time install opens the (windowed) Admin so the tenant can sign in, activate and press "Luncurkan Kiosk" — nobody has
  // to know Ctrl+Shift+A. Once the kiosk has been launched from there, every later start goes straight to the kiosk so an
  // unattended booth that reboots comes back by itself. (Dev always opens the kiosk, as before.)
  if (isDev || launchPrefs().kioskAutostart) createKioskWindow();
  else createAdminWindow();
  setupAutoUpdater();

  // Secret combo to open/reveal admin dashboard on top of the kiosk
  globalShortcut.register("Control+Shift+A", openAdminWindow);
  globalShortcut.register("Control+Alt+A", openAdminWindow);

  // Secret combo for on-site staff: toggles the Operator Console overlay
  // *inside* the kiosk window itself (not a separate window — the kiosk
  // window is fullscreen/kiosk-locked, so a second window can't be alt-tabbed to).
  globalShortcut.register("Control+Shift+O", () => {
    if (kioskWin && !kioskWin.isDestroyed()) kioskWin.webContents.send("operator-console:toggle");
  });

  // Escape kiosk mode for setup/debugging — dev-only. In production this used
  // to quit the whole app with nothing to bring it back (no watchdog/service
  // wrapper restarts it), so an accidental or malicious press could kill an
  // unattended booth outright.
  if (isDev) {
    globalShortcut.register("Control+Shift+Q", () => {
      app.quit();
    });
  }

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createKioskWindow();
  });
});

// No <webview> tags and no popups to unknown places, whatever a page tries.
app.on("web-contents-created", (_event, contents) => {
  contents.on("will-attach-webview", (event) => event.preventDefault());
});

app.on("second-instance", () => {
  if (kioskWin && !kioskWin.isDestroyed()) {
    kioskWin.show();
    kioskWin.focus();
  }
  if (adminWin && !adminWin.isDestroyed()) {
    adminWin.show();
    adminWin.focus();
  }
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("will-quit", () => {
  globalShortcut.unregisterAll();
  stopCanonBridge();
  stopDigicamBridge();
});

// One-way (send, not invoke) — logging must never block or wait on a reply
// from the renderer. args come through as whatever JSON-safe values the
// renderer's console call had; appendLog already knows how to render them.
ipcMain.on("renderer:log", (_event, level, args) => {
  appendLog(`RENDERER-${String(level ?? "LOG").toUpperCase()}`, Array.isArray(args) ? args : [args]);
});

// Device identity for licence binding (see electron/device.cjs): a hardware-derived id plus the per-device secret the server
// issues at activation. Kept in the main process / OS keystore, never in the page's localStorage.
let deviceIdPromise = null;
const hardwareId = () => (deviceIdPromise = deviceIdPromise || device.getDeviceId(app.getPath("userData")));
ipcMain.handle("device:getIdentity", async () => ({ deviceId: await hardwareId(), token: device.readToken(app.getPath("userData"), safeStorage) }));
ipcMain.handle("device:setToken", (_event, token) => {
  if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token)) return false;
  device.writeToken(app.getPath("userData"), safeStorage, token);
  return true;
});
ipcMain.handle("device:clearToken", () => {
  device.clearToken(app.getPath("userData"));
  return true;
});

// The remembered admin login (30-day session). Same OS-keystore storage as the device secret; only admin windows ask for it.
const ADMIN_SESSION_FILE = "admin-session.bin";
ipcMain.handle("admin:getSession", () => device.readToken(app.getPath("userData"), safeStorage, ADMIN_SESSION_FILE));
ipcMain.handle("admin:setSession", (_event, token) => {
  if (typeof token !== "string" || token.length < 20 || token.length > 4000) return false;
  device.writeToken(app.getPath("userData"), safeStorage, token, ADMIN_SESSION_FILE);
  return true;
});
ipcMain.handle("admin:clearSession", () => {
  device.clearToken(app.getPath("userData"), ADMIN_SESSION_FILE);
  return true;
});
ipcMain.handle("launch:getPrefs", () => launchPrefs());

ipcMain.handle("app:getVersion", () => app.getVersion());
// Lets the kiosk UI (hidden corner tap / Operator Console button) open the admin window without Ctrl+Shift+A.
ipcMain.handle("admin:open", () => {
  openAdminWindow();
  return { ok: true };
});
ipcMain.handle("app:relaunchKiosk", () => {
  if (kioskWin) kioskWin.close();
  createKioskWindow();
});
// Admin-window "Tutup / Restart aplikasi" buttons. Quit stops the camera bridges too (see the will-quit handler); relaunch spawns a fresh process first, so a stuck camera/bridge gets a clean start.
// Close/reopen only the customer-facing kiosk window from the admin window; the admin window and app keep running.
ipcMain.handle("kiosk:status", () => ({ open: Boolean(kioskWin && !kioskWin.isDestroyed()) }));
ipcMain.handle("kiosk:close", () => {
  if (kioskWin && !kioskWin.isDestroyed()) kioskWin.close();
  return { open: false };
});
ipcMain.handle("kiosk:open", () => {
  setKioskAutostart(true); // launched on purpose once: from now on this PC boots straight into the kiosk
  if (kioskWin && !kioskWin.isDestroyed()) {
    kioskWin.show();
    kioskWin.focus();
  } else {
    createKioskWindow();
  }
  return { open: true };
});
ipcMain.handle("app:quit", () => {
  setTimeout(() => app.quit(), 150);
  return { ok: true };
});
ipcMain.handle("app:restart", () => {
  setTimeout(() => {
    app.relaunch();
    app.exit(0);
  }, 150);
  return { ok: true };
});
ipcMain.handle("canon:bridgeStatus", () => getCanonBridgeStatus());
ipcMain.handle("canon:setBridgeMode", (_event, mode) => setBridgeMode(mode));
ipcMain.handle("digicam:bridgeStatus", () => ({
  enabled: process.env.DIGICAM_BRIDGE_ENABLED !== "false",
  port: Number(process.env.DIGICAM_BRIDGE_PORT || 5510),
}));
ipcMain.handle("digicam:restartBridge", () => {
  try {
    stopDigicamBridge();
    startDigicamBridge({ onLiveViewShown: bringKioskToFront });
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Gagal restart bridge kamera" };
  }
});
ipcMain.handle("system:getDiagnostics", () => {
  const cpus = os.cpus();
  return {
    platform: process.platform,
    arch: process.arch,
    cpuModel: cpus[0]?.model ?? "-",
    cpuCount: cpus.length,
    freeMemMB: Math.round(os.freemem() / 1024 / 1024),
    totalMemMB: Math.round(os.totalmem() / 1024 / 1024),
    uptimeSeconds: Math.round(os.uptime()),
  };
});
ipcMain.handle("print:listPrinters", async () => {
  try {
    return { ok: true, printers: await listPrinters() };
  } catch (error) {
    return { ok: false, printers: [], error: error instanceof Error ? error.message : "Gagal membaca daftar printer" };
  }
});
// Cable or Wi-Fi/network, and whether the printer is there (electron/printer-connection.cjs).
ipcMain.handle("print:connections", async () => {
  try {
    return { ok: true, printers: await readPrinterConnections() };
  } catch (error) {
    console.error("[print] gagal membaca sambungan printer", error);
    return { ok: false, printers: [], error: "Sambungan printer tidak bisa dibaca dari Windows" };
  }
});
ipcMain.handle("print:probeHost", async (_event, host) => probeHost(typeof host === "string" ? host.slice(0, 64) : ""));
// A fixed Windows settings page; nothing from the page is passed along.
ipcMain.handle("print:openSystemSettings", async () => {
  if (process.platform !== "win32") return { ok: false };
  await shell.openExternal("ms-settings:printers");
  return { ok: true };
});
// Driver defaults that cause white edges (paper, Borderless, paper type, Amount of Extension) — electron/printer-borderless.cjs.
ipcMain.handle("print:readBorderless", async (_event, payload) => readBorderless({ printerName: payload?.printerName }));
ipcMain.handle("print:applyBorderless", async (_event, payload) => applyBorderless({ printerName: payload?.printerName, level: payload?.level, dryRun: Boolean(payload?.dryRun) }));
ipcMain.handle("print:waitDone", async (_event, payload) => {
  try {
    return await waitForPrintQueue(payload ?? {});
  } catch (error) {
    return { ok: true, unknown: true, error: error instanceof Error ? error.message : undefined };
  }
});
ipcMain.handle("print:image", async (_event, payload) => {
  try {
    await printImage(payload);
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Print gagal" };
  }
});
const DOWNLOAD_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) STUDIODO-Kiosk";
const DOWNLOAD_ATTEMPTS = 3;
const DOWNLOAD_TIMEOUT_MS = 90 * 1000;

// A saved strip/photo for reprinting. Fetched here because the page can't read Google Drive files (no CORS headers).
ipcMain.handle("print:fetchImage", async (_event, payload) => {
  try {
    const url = String(payload?.url ?? "");
    if (!/^(https?:\/\/|data:image\/)/i.test(url)) throw new Error("Alamat gambar tidak valid");
    const response = await fetch(normalizeDownloadUrl(url), { headers: { "User-Agent": DOWNLOAD_UA }, redirect: "follow", signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
    if (!response.ok) throw new Error(`Gambar tidak bisa diambil (HTTP ${response.status})`);
    const buffer = Buffer.from(await response.arrayBuffer());
    // Judged by the first bytes: some storage hosts label a real picture as a generic download.
    const type = buffer[0] === 0xff && buffer[1] === 0xd8 ? "image/jpeg"
      : buffer.subarray(1, 4).toString() === "PNG" ? "image/png"
      : buffer.subarray(8, 12).toString() === "WEBP" ? "image/webp" : null;
    if (!type) throw new Error("File yang diterima bukan gambar (file dihapus/akses privat?)");
    return { ok: true, dataUrl: `data:${type};base64,${buffer.toString("base64")}` };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Gambar tidak bisa diambil" };
  }
});

// Any Drive link (uc?export=download, /file/d/<id>/view, thumbnail?id=) is rewritten to Drive's direct-download host with
// confirm=t. The old uc?export=download endpoint answers bigger files with an HTML "can't scan for viruses" page, which
// was the main reason downloads failed; this host serves the real bytes straight away. Thumbnail links are also upgraded
// to the full original so a download never silently saves the 800px preview.
function normalizeDownloadUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    if (u.hostname === "drive.google.com" || u.hostname === "drive.usercontent.google.com") {
      const id = u.searchParams.get("id") || (u.pathname.match(/\/file\/d\/([^/]+)/) || [])[1];
      if (id) return `https://drive.usercontent.google.com/download?id=${encodeURIComponent(id)}&export=download&confirm=t`;
    }
  } catch {
    // not a parseable URL — let fetch report it
  }
  return rawUrl;
}

async function downloadOnce(url, filePath) {
  const controller = new AbortController();
  // Idle timeout, not total: a big video on slow wifi may legitimately take minutes as long as bytes keep arriving.
  let timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS);
  const partPath = `${filePath}.part`;
  try {
    const response = await fetch(url, { headers: { "User-Agent": DOWNLOAD_UA }, signal: controller.signal, redirect: "follow" });
    if (!response.ok || !response.body) {
      const error = new Error(`Gagal mengunduh (HTTP ${response.status})`);
      error.retryable = response.status >= 500 || response.status === 429 || response.status === 408;
      throw error;
    }
    if ((response.headers.get("content-type") ?? "").includes("text/html")) {
      const error = new Error("Server mengembalikan halaman web, bukan file asli (file dihapus/akses privat?)");
      error.retryable = false;
      throw error;
    }
    // Streamed straight to disk — the old arrayBuffer() path held the whole file in memory before writing anything.
    const out = fs.createWriteStream(partPath);
    const reader = response.body.getReader();
    await new Promise((resolve, reject) => {
      out.on("error", reject);
      out.on("finish", resolve);
      (async () => {
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            clearTimeout(timer);
            timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS);
            if (!out.write(value)) await new Promise((r) => out.once("drain", r));
          }
          out.end();
        } catch (error) {
          out.destroy();
          reject(error);
        }
      })();
    });
    await fs.promises.rename(partPath, filePath);
  } catch (error) {
    await fs.promises.rm(partPath, { force: true }).catch(() => undefined);
    if (error?.name === "AbortError") {
      const timeout = new Error("Koneksi terputus / terlalu lama tidak ada respon");
      timeout.retryable = true;
      throw timeout;
    }
    // Network-level failures (DNS blip, reset) have no retryable flag set: worth another try.
    if (error.retryable === undefined) error.retryable = true;
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function downloadWithRetry(url, filePath) {
  let lastError;
  for (let attempt = 1; attempt <= DOWNLOAD_ATTEMPTS; attempt++) {
    try {
      await downloadOnce(url, filePath);
      return;
    } catch (error) {
      lastError = error;
      if (!error.retryable || attempt === DOWNLOAD_ATTEMPTS) break;
      await new Promise((r) => setTimeout(r, 800 * attempt));
    }
  }
  throw lastError;
}

// Downloads straight to disk from the main process instead of the renderer's
// fetch()-into-blob-then-<a download> dance — that path was the slow,
// "sangat mengganggu" one: every click held the whole file in renderer memory
// as a blob, then handed it to Chromium's download plumbing, which inside
// Electron doesn't reliably show the same fast native save flow a normal
// browser tab gets. Saving directly to a fixed folder here is both faster
// (single network hop, no blob URL/anchor overhead) and skips a save dialog
// per photo, which matters when an admin is downloading a whole session at once.
ipcMain.handle("download:asset", async (_event, payload) => {
  try {
    const { url, filename } = payload ?? {};
    if (!url || !filename) throw new Error("URL atau nama file tidak ada");
    const dir = path.join(app.getPath("downloads"), "STUDIODO");
    await fs.promises.mkdir(dir, { recursive: true });
    const filePath = path.join(dir, String(filename).replace(/[\\/:*?"<>|]/g, "_"));
    await downloadWithRetry(normalizeDownloadUrl(url), filePath);
    return { ok: true, path: filePath };
  } catch (error) {
    console.error("[download:asset] gagal", payload?.url, error);
    return { ok: false, error: error instanceof Error ? error.message : "Download gagal" };
  }
});
