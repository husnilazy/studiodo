const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");

// Bridge native (Canon EDSDK + Sony) — kontrak HTTP sama dengan digicam-bridge.cjs
// tapi port berbeda supaya keduanya bisa jalan berdampingan; pilih mana yang dipakai
// lewat "URL bridge kamera" di Admin > Kamera (http://127.0.0.1:5514 untuk yang native).
const NATIVE_BRIDGE_PORT = Number(process.env.CANON_BRIDGE_PORT || 5514);
const ENGINES = new Set(["auto", "canon", "sony"]);

// Satu bridge = satu kamera. Default: satu bridge "auto" (kamera pertama yang ditemukan) di CANON_BRIDGE_PORT.
// Untuk beberapa kamera berbeda merek, isi CANON_BRIDGE_INSTANCES="canon:5514,sony:5515" (mesin:port, dipisah koma);
// tiap kamera lalu diarahkan ke URL bridge-nya di Admin > Kamera (kamera utama + kamera tambahan).
function parseInstanceSpec(spec) {
  const text = String(spec || "").trim();
  if (!text) return [{ engine: "auto", port: NATIVE_BRIDGE_PORT }];
  const seen = new Set();
  const out = [];
  for (const part of text.split(",")) {
    const [engineRaw, portRaw] = part.trim().split(":");
    const engine = String(engineRaw || "").trim().toLowerCase();
    const port = Number(portRaw);
    if (!ENGINES.has(engine) || !Number.isInteger(port) || port < 1024 || port > 65535 || seen.has(port)) {
      console.error(`[canon-bridge] CANON_BRIDGE_INSTANCES: "${part.trim()}" dilewati (format mesin:port, mesin = auto|canon|sony, port unik 1024-65535)`);
      continue;
    }
    seen.add(port);
    out.push({ engine, port });
  }
  return out.length ? out : [{ engine: "auto", port: NATIVE_BRIDGE_PORT }];
}

const DUAL_SPEC = "canon:5514,sony:5515";

// Pilihan admin ("dual" = satu bridge Canon + satu bridge Sony) disimpan di userData supaya bertahan antar restart.
// CANON_BRIDGE_INSTANCES (env) tetap menang bila diisi.
function modeFilePath() {
  try {
    return path.join(require("electron").app.getPath("userData"), "canon-bridge-mode.json");
  } catch {
    return null;
  }
}
function readSavedMode() {
  const file = modeFilePath();
  try {
    return file && JSON.parse(fs.readFileSync(file, "utf8")).mode === "dual" ? "dual" : "single";
  } catch {
    return "single";
  }
}
function activeSpec() {
  if (process.env.CANON_BRIDGE_INSTANCES) return process.env.CANON_BRIDGE_INSTANCES;
  return readSavedMode() === "dual" ? DUAL_SPEC : "";
}

const makeInstances = (spec) => parseInstanceSpec(spec).map((spec) => ({
  ...spec,
  process: null,
  lastSpawnError: null,
  // Why the native bridge is (not) running. Its output used to be thrown away (stdio "ignore"), so a bridge that died the moment it
  // started — typically a missing .NET runtime or DLL on a fresh PC — looked exactly like "no camera detected" with no clue anywhere.
  lastExit: null, // { code, signal, afterMs }
  startedAt: 0,
  recentOutput: [],
}));
let instances = makeInstances(activeSpec());
let skippedReason = null;

const rememberOutput = (inst, chunk) => {
  const tag = instances.length > 1 ? `[canon-bridge:${inst.engine}:${inst.port}]` : "[canon-bridge]";
  for (const line of String(chunk).split(/\r?\n/)) {
    const text = line.trim();
    if (!text) continue;
    inst.recentOutput.push(text.slice(0, 300));
    if (inst.recentOutput.length > 25) inst.recentOutput.shift();
    console.log(`${tag} ${text.slice(0, 300)}`);
  }
};

function getBridgePath() {
  if (process.env.STUDIODO_CANON_BRIDGE) return process.env.STUDIODO_CANON_BRIDGE;
  const packaged = process.resourcesPath && path.join(process.resourcesPath, "canon-bridge", "canon-bridge.exe");
  if (packaged && fs.existsSync(packaged)) return packaged;
  // Mode dev: hasil build di native/canon-bridge.
  const dev = path.join(__dirname, "..", "native", "canon-bridge", "canon-bridge.exe");
  return fs.existsSync(dev) ? dev : packaged || null;
}

// Sesi EDSDK/Sony memegang kamera secara eksklusif. Bridge native sekarang jalan otomatis
// (supaya kamera terdeteksi tanpa setup), kecuali dimatikan lewat CANON_BRIDGE_ENABLED=false
// atau digiCamControl sedang berjalan di PC ini (ia sudah memegang kamera).
function isProcessRunning(imageName) {
  try {
    const out = require("child_process").execFileSync("tasklist", ["/FI", `IMAGENAME eq ${imageName}`, "/NH"], { encoding: "utf8", windowsHide: true, timeout: 4000 });
    return out.toLowerCase().includes(imageName.toLowerCase());
  } catch {
    return false;
  }
}

const isRunning = (inst) => Boolean(inst.process && !inst.process.killed);

function spawnInstance(inst, executable) {
  inst.lastSpawnError = null;
  inst.lastExit = null;
  inst.startedAt = Date.now();
  const args = ["--port", String(inst.port)];
  // "auto" tidak mengirim --engine supaya perilaku lama (dan bridge lama yang belum mengenal --engine) tetap sama.
  if (inst.engine !== "auto") args.push("--engine", inst.engine);
  inst.process = spawn(executable, args, {
    cwd: path.dirname(executable),
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const child = inst.process;
  child.stdout?.on("data", (c) => rememberOutput(inst, c));
  child.stderr?.on("data", (c) => rememberOutput(inst, c));
  child.once("exit", (code, signal) => {
    inst.lastExit = { code, signal, afterMs: Date.now() - inst.startedAt };
    console.error(`[canon-bridge:${inst.engine}:${inst.port}] berhenti: kode=${code} sinyal=${signal} setelah ${inst.lastExit.afterMs} ms`);
    if (inst.process === child) inst.process = null;
  });
  // Without this, a spawn failure (missing DLL dependency, permission
  // denied, etc.) surfaces as an unhandled "error" event on the child
  // process — logged here instead so canon:bridgeStatus can report it.
  child.once("error", (error) => {
    inst.lastSpawnError = error instanceof Error ? error.message : String(error);
    console.error(`[canon-bridge:${inst.engine}:${inst.port}] Gagal menjalankan canon-bridge.exe`, error);
    if (inst.process === child) inst.process = null;
  });
}

function startCanonBridge() {
  skippedReason = null;
  if (process.env.CANON_BRIDGE_ENABLED === "false") {
    skippedReason = "Bridge native dimatikan (CANON_BRIDGE_ENABLED=false)";
    return { available: false, reason: skippedReason };
  }
  if (process.platform === "win32" && process.env.CANON_BRIDGE_ENABLED !== "true" && isProcessRunning("CameraControl.exe")) {
    skippedReason = "digiCamControl sedang berjalan dan memegang kamera";
    return { available: false, reason: skippedReason };
  }
  const executable = getBridgePath();
  if (!executable || !fs.existsSync(executable)) {
    skippedReason = "Canon bridge executable belum dipasang";
    return { available: false, reason: skippedReason };
  }
  let started = 0;
  for (const inst of instances) {
    if (isRunning(inst)) continue;
    spawnInstance(inst, executable);
    started += 1;
  }
  return started === 0 ? { available: true, executable, alreadyRunning: true } : { available: true, executable, instances: instances.length };
}

// Ganti mode lalu mulai ulang bridge. Dipanggil dari Admin > Kamera.
async function setBridgeMode(mode) {
  const next = mode === "dual" ? "dual" : "single";
  if (process.env.CANON_BRIDGE_INSTANCES) return { ok: false, error: "CANON_BRIDGE_INSTANCES diatur lewat environment, jadi mode tidak bisa diubah dari aplikasi." };
  const file = modeFilePath();
  if (!file) return { ok: false, error: "Folder data aplikasi tidak tersedia." };
  try {
    fs.writeFileSync(file, JSON.stringify({ mode: next }));
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
  const old = instances;
  stopCanonBridge();
  // Beri waktu proses lama melepas kamera & port sebelum yang baru dimulai.
  await new Promise((resolve) => setTimeout(resolve, 1200));
  instances = makeInstances(activeSpec());
  const result = startCanonBridge();
  return { ok: true, mode: next, previousInstances: old.length, result };
}

function stopCanonBridge() {
  for (const inst of instances) {
    if (isRunning(inst)) inst.process.kill();
    inst.process = null;
  }
}

// Ground truth for the UI/IPC — reflects whether the executable actually
// exists on disk right now, not just whether the app is packaged. Previously
// the IPC handler in main.cjs reported "configured: true" merely because the
// app was packaged, even when canon-bridge.exe was never installed.
// Field top-level = bridge pertama (kompatibel dengan UI lama); `instances` memuat semuanya.
function getCanonBridgeStatus() {
  const executable = getBridgePath();
  const configured = Boolean(executable && fs.existsSync(executable));
  const primary = instances[0];
  return {
    mode: instances.length > 1 ? "dual" : "single",
    modeLocked: Boolean(process.env.CANON_BRIDGE_INSTANCES),
    configured,
    executable: executable ?? null,
    running: isRunning(primary),
    lastError: primary.lastSpawnError,
    skippedReason,
    lastExit: primary.lastExit,
    recentOutput: primary.recentOutput.slice(-8),
    port: primary.port,
    instances: instances.map((inst) => ({
      engine: inst.engine,
      port: inst.port,
      running: isRunning(inst),
      lastError: inst.lastSpawnError,
      lastExit: inst.lastExit,
      recentOutput: inst.recentOutput.slice(-8),
    })),
  };
}

module.exports = { startCanonBridge, stopCanonBridge, getCanonBridgeStatus, setBridgeMode, parseInstanceSpec };
