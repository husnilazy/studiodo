export interface StudiodoPrinterInfo {
  name: string;
  displayName: string;
  isDefault: boolean;
}

export interface StudiodoPrinterConnection {
  name: string;
  /** "network" covers Wi-Fi and LAN cable: the computer cannot tell them apart. */
  kind: "usb" | "network" | "bluetooth" | "cable" | "virtual" | "unknown";
  port: string;
  host: string | null;
  status: "ready" | "offline" | "unknown";
}

export interface StudiodoPrintPayload {
  dataUrl: string;
  printerName?: string | null;
  copies?: number;
  /** "4r" (default, 10.2x15.2cm — photo strip) or "receipt" (7.2x12cm — cash voucher). */
  pageSize?: "2r" | "3r" | "4r" | "5r" | "6r" | "a4" | "receipt";
  /** "cover" (default) fills the sheet, "contain" keeps the whole image. */
  fit?: "cover" | "contain";
  marginMm?: number;
  /** Two copies side by side on one sheet. */
  twoUp?: boolean;
  /** "landscape" turns the same paper sideways (landscape frames); default "portrait". */
  orientation?: "portrait" | "landscape";
}

export interface StudiodoDigicamBridgeStatus {
  enabled: boolean;
  port: number;
}

export interface StudiodoSystemDiagnostics {
  platform: string;
  arch: string;
  cpuModel: string;
  cpuCount: number;
  freeMemMB: number;
  totalMemMB: number;
  uptimeSeconds: number;
}

export interface StudiodoUpdaterStatus {
  currentVersion: string;
  state: "idle" | "checking" | "available" | "not-available" | "downloading" | "downloaded" | "installing" | "error";
  version: string | null;
  progressPercent: number | null;
  transferredBytes?: number | null;
  totalBytes?: number | null;
  bytesPerSecond?: number | null;
  error: string | null;
  lastCheckedAt: string | null;
  autoUpdateEnabled?: boolean;
}

export interface StudiodoBridgeAPI {
  getVersion: () => Promise<string>;
  getDeviceIdentity?: () => Promise<{ deviceId: string; token: string | null }>;
  setDeviceToken?: (token: string) => Promise<boolean>;
  clearDeviceToken?: () => Promise<boolean>;
  getAdminSession?: () => Promise<string | null>;
  setAdminSession?: (token: string) => Promise<boolean>;
  clearAdminSession?: () => Promise<boolean>;
  getLaunchPrefs?: () => Promise<{ kioskAutostart: boolean }>;
  relaunchKiosk: () => Promise<void>;
  getKioskStatus: () => Promise<{ open: boolean }>;
  closeKiosk: () => Promise<{ open: boolean }>;
  openKiosk: () => Promise<{ open: boolean }>;
  quitApp: () => Promise<{ ok: boolean }>;
  restartApp: () => Promise<{ ok: boolean }>;
  openAdmin: () => Promise<{ ok: boolean }>;
  /** Missing in apps installed before v0.1.46. */
  setCanonBridgeMode?: (mode: "single" | "dual") => Promise<{ ok: boolean; error?: string }>;
  canonBridgeStatus: () => Promise<{
    mode?: "single" | "dual";
    modeLocked?: boolean;
    configured: boolean;
    executable?: string | null;
    running?: boolean;
    lastError?: string | null;
    skippedReason?: string | null;
    lastExit?: { code: number | null; signal: string | null; afterMs: number } | null;
    recentOutput?: string[];
    port?: number;
    /** Semua bridge yang dijalankan (satu per kamera; lebih dari satu bila CANON_BRIDGE_INSTANCES diisi). */
    instances?: { engine: "auto" | "canon" | "sony"; port: number; running: boolean; lastError?: string | null; lastExit?: { code: number | null; signal: string | null; afterMs: number } | null; recentOutput?: string[] }[];
  }>;
  digicamBridgeStatus: () => Promise<StudiodoDigicamBridgeStatus>;
  restartDigicamBridge: () => Promise<{ ok: boolean; error?: string }>;
  listPrinters: () => Promise<{ ok: boolean; printers: StudiodoPrinterInfo[]; error?: string }>;
  // Missing in apps installed before these existed.
  printerConnections?: () => Promise<{ ok: boolean; printers: StudiodoPrinterConnection[]; error?: string }>;
  probePrinterHost?: (host: string) => Promise<{ ok: boolean; reachable?: boolean; openPorts?: number[]; error?: string }>;
  openPrinterSettings?: () => Promise<{ ok: boolean }>;
  readBorderless?: (payload: { printerName: string }) => Promise<{ ok: boolean; error?: string; supportsBorderless?: boolean; borderless?: string | null; paper?: string; paperType?: string; extension?: string | null; has4x6?: boolean; hasExtension?: boolean }>;
  applyBorderless?: (payload: { printerName: string; level?: "0" | "1" | "2" | "3"; dryRun?: boolean }) => Promise<{ ok: boolean; error?: string; applied?: boolean; paper?: string }>;
  waitPrintDone: (payload: { printerName?: string; timeoutMs?: number }) => Promise<{ ok: boolean; unknown?: boolean; timedOut?: boolean; error?: string }>;
  printImage: (payload: StudiodoPrintPayload) => Promise<{ ok: boolean; error?: string }>;
  fetchImage?: (payload: { url: string }) => Promise<{ ok: boolean; dataUrl?: string; error?: string }>;
  downloadAsset: (payload: { url: string; filename: string }) => Promise<{ ok: boolean; path?: string; error?: string }>;
  getSystemDiagnostics: () => Promise<StudiodoSystemDiagnostics>;
  getUpdaterStatus: () => Promise<StudiodoUpdaterStatus>;
  checkForUpdate: () => Promise<StudiodoUpdaterStatus>;
  installUpdateNow: () => Promise<{ ok: boolean; error?: string }>;
  setAutoUpdateEnabled: (enabled: boolean) => void;
  onUpdaterStatus?: (callback: (status: StudiodoUpdaterStatus) => void) => () => void;
  onOperatorConsoleToggle: (callback: () => void) => () => void;
  logRenderer: (level: "log" | "warn" | "error", args: unknown[]) => void;
  platform: string;
}

declare global {
  interface Window {
    studiodo?: StudiodoBridgeAPI;
  }
}
