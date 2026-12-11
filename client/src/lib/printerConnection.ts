// How a printer is connected, as reported by the app the booth runs in. The Windows app fills this in today
// (electron/printer-connection.cjs); a future tablet app only has to provide the same functions on window.studiodo.

import type { StudiodoPrinterConnection } from "@/types/electron";

export const CONNECTION_LABEL: Record<StudiodoPrinterConnection["kind"], string> = {
  usb: "Kabel USB",
  network: "Wi-Fi / jaringan",
  bluetooth: "Bluetooth",
  cable: "Kabel (port lama)",
  virtual: "Bukan printer fisik",
  unknown: "Jenis sambungan tidak dikenali",
};

export const STATUS_LABEL: Record<StudiodoPrinterConnection["status"], string> = {
  ready: "Siap",
  offline: "Offline",
  unknown: "Status belum bisa dipastikan",
};

/** "app": this app can check. "old-app": a desktop app from before this feature. "browser": no app at all. */
export function connectionSupport(): "app" | "old-app" | "browser" {
  if (window.studiodo?.printerConnections) return "app";
  return window.studiodo ? "old-app" : "browser";
}

/** null when it cannot be checked here, or the check failed. */
export async function loadPrinterConnections(): Promise<StudiodoPrinterConnection[] | null> {
  if (!window.studiodo?.printerConnections) return null;
  try {
    const result = await window.studiodo.printerConnections();
    return result.ok ? result.printers : null;
  } catch {
    return null;
  }
}
