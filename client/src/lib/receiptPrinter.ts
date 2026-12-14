// Which printer gets the slips, remembered on this computer. A booth often has a separate small printer for receipts; empty
// means the same printer as the photos.
const KEY = "studiodo-receipt-printer";

export function readReceiptPrinter(): string {
  try { return localStorage.getItem(KEY) ?? ""; } catch { return ""; }
}

export function saveReceiptPrinter(name: string) {
  try { localStorage.setItem(KEY, name); } catch { /* remembered next time only */ }
}
