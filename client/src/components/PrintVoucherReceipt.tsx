import { useEffect, useMemo, useState } from "react";
import { useBoothConfig } from "@/lib/boothConfigStore";
import { buildReceipt, drawReceipt, type ReceiptOrder, type ReceiptShop } from "@/lib/voucherReceipt";

// Which printer gets the slips, remembered on this computer. A booth often has a separate small printer for receipts; empty
// means the same printer as the photos (what the cash-voucher invoice has always used).
const SAVED_PRINTER = "studiodo-receipt-printer";

const readSaved = () => { try { return localStorage.getItem(SAVED_PRINTER) ?? ""; } catch { return ""; } };

/** Preview of the customer's slip with a print button, shown with the voucher code. */
export default function PrintVoucherReceipt({ order, shop }: { order: ReceiptOrder; shop: Omit<ReceiptShop, "brandName"> }) {
  const { config } = useBoothConfig();
  const [printers, setPrinters] = useState<{ name: string; displayName: string }[]>([]);
  const [printer, setPrinter] = useState(readSaved);
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle");
  const [error, setError] = useState<string | null>(null);
  const desktop = Boolean(window.studiodo?.printImage);

  const image = useMemo(() => {
    try {
      return drawReceipt(buildReceipt(order, { ...shop, brandName: config.brandName }));
    } catch {
      return null;
    }
  }, [order, shop.cashierName, shop.footer, shop.frameName, shop.header, config.brandName]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    window.studiodo?.listPrinters?.()
      .then((result) => {
        setPrinters(result.printers);
        // A remembered printer that is gone must not silently swallow the slip.
        setPrinter((current) => (current && !result.printers.some((item) => item.name === current) ? "" : current));
      })
      .catch(() => undefined);
  }, []);

  const choose = (name: string) => {
    setPrinter(name);
    setState("idle");
    try { localStorage.setItem(SAVED_PRINTER, name); } catch { /* remembered next time only */ }
  };

  const print = async () => {
    if (!image || state === "sending") return;
    setState("sending");
    setError(null);
    try {
      if (window.studiodo?.printImage) {
        const result = await window.studiodo.printImage({ dataUrl: image, printerName: printer || config.printerName, copies: 1, pageSize: "receipt", fit: "contain" });
        if (!result.ok) throw new Error(result.error ?? "Print gagal");
      } else {
        // A phone or a browser Admin: the system print dialog, with only the slip on the page.
        const page = window.open("", "studiodo-struk", "width=420,height=700");
        if (!page) throw new Error("Jendela cetak diblokir browser");
        const picture = page.document.createElement("img");
        picture.style.width = "72mm";
        picture.onload = () => { page.focus(); page.print(); };
        picture.src = image;
        page.document.body.style.margin = "0";
        page.document.body.appendChild(picture);
      }
      setState("sent");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Print gagal");
      setState("idle");
    }
  };

  if (!image) return <p role="alert" className="mt-4 text-sm text-red-500">Struk tidak bisa dibuat. Salin kodenya secara manual.</p>;

  return (
    <div className="mt-4 rounded-2xl border border-fg/10 p-3 text-left">
      <div className="flex gap-3">
        <img src={image} alt="Pratinjau struk" className="max-h-40 w-24 shrink-0 self-start rounded-md border border-fg/10 bg-white object-contain" />
        <div className="min-w-0 flex-1">
          {desktop && (
            <label className="block text-xs font-medium text-fg/60">Printer struk
              <select value={printer} onChange={(event) => choose(event.target.value)} className="mt-1 w-full rounded-lg border border-fg/15 bg-surface px-2 py-2 text-xs text-fg outline-none focus:border-accent">
                <option value="">Sama dengan printer foto{config.printerName ? ` (${config.printerName})` : ""}</option>
                {printers.map((item) => <option key={item.name} value={item.name}>{item.displayName || item.name}</option>)}
              </select>
            </label>
          )}
          <button type="button" onClick={() => void print()} disabled={state === "sending"} className="mt-2 w-full rounded-xl bg-accent px-3 py-2.5 text-sm font-semibold text-white disabled:opacity-60">
            {state === "sending" ? "Mengirim…" : state === "sent" ? "Cetak lagi" : "Cetak struk"}
          </button>
          {state === "sent" && <p role="status" className="mt-1.5 text-xs text-emerald-600">{desktop ? "Struk dikirim ke printer." : "Dialog cetak dibuka."}</p>}
          {error && <p role="alert" className="mt-1.5 text-xs text-red-500">{error}</p>}
          {desktop && !printer && <p className="mt-1.5 text-[11px] leading-snug text-fg/45">Struk akan keluar di kertas printer foto. Pilih printer lain kalau punya printer struk.</p>}
        </div>
      </div>
    </div>
  );
}
