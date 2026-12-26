const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("studiodo", {
  getVersion: () => ipcRenderer.invoke("app:getVersion"),
  // Licence binding: hardware-derived device id + the per-device secret (kept in the main process, never in localStorage).
  getDeviceIdentity: () => ipcRenderer.invoke("device:getIdentity"),
  setDeviceToken: (token) => ipcRenderer.invoke("device:setToken", token),
  clearDeviceToken: () => ipcRenderer.invoke("device:clearToken"),
  // Remembered admin login (kept encrypted in the main process) and what the app opens at start.
  getAdminSession: () => ipcRenderer.invoke("admin:getSession"),
  setAdminSession: (token) => ipcRenderer.invoke("admin:setSession", token),
  clearAdminSession: () => ipcRenderer.invoke("admin:clearSession"),
  getLaunchPrefs: () => ipcRenderer.invoke("launch:getPrefs"),
  relaunchKiosk: () => ipcRenderer.invoke("app:relaunchKiosk"),
  getKioskStatus: () => ipcRenderer.invoke("kiosk:status"),
  closeKiosk: () => ipcRenderer.invoke("kiosk:close"),
  openKiosk: () => ipcRenderer.invoke("kiosk:open"),
  quitApp: () => ipcRenderer.invoke("app:quit"),
  restartApp: () => ipcRenderer.invoke("app:restart"),
  openAdmin: () => ipcRenderer.invoke("admin:open"),
  canonBridgeStatus: () => ipcRenderer.invoke("canon:bridgeStatus"),
  setCanonBridgeMode: (mode) => ipcRenderer.invoke("canon:setBridgeMode", mode),
  digicamBridgeStatus: () => ipcRenderer.invoke("digicam:bridgeStatus"),
  restartDigicamBridge: () => ipcRenderer.invoke("digicam:restartBridge"),
  listPrinters: () => ipcRenderer.invoke("print:listPrinters"),
  printerConnections: () => ipcRenderer.invoke("print:connections"),
  probePrinterHost: (host) => ipcRenderer.invoke("print:probeHost", host),
  openPrinterSettings: () => ipcRenderer.invoke("print:openSystemSettings"),
  readBorderless: (payload) => ipcRenderer.invoke("print:readBorderless", payload),
  applyBorderless: (payload) => ipcRenderer.invoke("print:applyBorderless", payload),
  waitPrintDone: (payload) => ipcRenderer.invoke("print:waitDone", payload),
  printImage: (payload) => ipcRenderer.invoke("print:image", payload),
  fetchImage: (payload) => ipcRenderer.invoke("print:fetchImage", payload),
  downloadAsset: (payload) => ipcRenderer.invoke("download:asset", payload),
  getSystemDiagnostics: () => ipcRenderer.invoke("system:getDiagnostics"),
  getUpdaterStatus: () => ipcRenderer.invoke("updater:getStatus"),
  checkForUpdate: () => ipcRenderer.invoke("updater:checkNow"),
  installUpdateNow: () => ipcRenderer.invoke("updater:installNow"),
  setAutoUpdateEnabled: (enabled) => ipcRenderer.send("updater:setEnabled", enabled),
  onUpdaterStatus: (callback) => {
    const listener = (_event, status) => callback(status);
    ipcRenderer.on("updater:status", listener);
    return () => ipcRenderer.removeListener("updater:status", listener);
  },
  // Renderer console.error/warn used to only exist for the instant they
  // happened — no DevTools console is reachable on an unattended, fullscreen
  // kiosk window. Forwarding them into the same app.log the main process
  // already writes to (see main.cjs's own console tee) means a failure like
  // "combined GIF/video silently didn't upload" can actually be diagnosed
  // after the fact instead of just showing up as "it's blank" with no trace.
  logRenderer: (level, args) => ipcRenderer.send("renderer:log", level, args),
  onOperatorConsoleToggle: (callback) => {
    const listener = () => callback();
    ipcRenderer.on("operator-console:toggle", listener);
    return () => ipcRenderer.removeListener("operator-console:toggle", listener);
  },
  platform: process.platform,
});
