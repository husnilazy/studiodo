// Which printer gets the slips, remembered on this computer. A booth often has a separate small printer for receipts; empty
// means the same printer as the photos.
const KEY = "studiodo-receipt-printer";

export function readReceiptPrinter(): string {
  try { return localStorage.getItem(KEY) ?? ""; } catch { return ""; }
}

export function saveReceiptPrinter(name: string) {
  try { localStorage.setItem(KEY, name); } catch { /* remembered next time only */ }
}

// Cash slip printed by the BOOTH after a cash code is accepted. Off by default, and it only prints when a receipt printer has
// been chosen: falling back to the photo printer would spend a sheet of photo paper on every cash payment.
const CASH_KEY = "studiodo-cash-receipt";

export function readCashReceiptEnabled(): boolean {
  try { return localStorage.getItem(CASH_KEY) === "1"; } catch { return false; }
}

export function saveCashReceiptEnabled(enabled: boolean) {
  try { localStorage.setItem(CASH_KEY, enabled ? "1" : "0"); } catch { /* remembered next time only */ }
}
