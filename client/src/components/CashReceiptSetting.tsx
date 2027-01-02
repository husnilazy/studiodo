import { useState } from "react";
import ReceiptPrinterSelect from "@/components/cashier/ReceiptPrinterSelect";
import { sectionClass } from "@/lib/adminUi";
import { printCashReceipt } from "@/lib/cashReceipt";
import { readCashReceiptEnabled, readReceiptPrinter, saveCashReceiptEnabled } from "@/lib/receiptPrinter";
import { pushToast } from "@/lib/toastStore";

/** Admin → Printer: the optional cash slip this booth prints after a cash code. Remembered on this computer only. */
export default function CashReceiptSetting() {
  const [enabled, setEnabled] = useState(readCashReceiptEnabled);
  const test = async () => {
    if (!readReceiptPrinter()) return pushToast({ type: "info", title: "Pilih printer struk dulu" });
    const result = await printCashReceipt({ brand: "STUDIODO", sessionCode: "CONTOH01", amount: 35000, code: "TES" });
    pushToast(result.ok ? { type: "success", title: "Struk contoh dikirim" } : { type: "error", title: "Gagal mencetak struk", sub: result.error });
  };
  return (
    <section className={sectionClass}>
      <h3 className="font-semibold">Struk pembayaran cash</h3>
      <p className="mt-1 text-sm text-fg/55">Dicetak booth setelah kode cash diterima. Biarkan mati selama belum ada printer struk.</p>
      <label className="mt-3 flex items-center gap-2 text-sm">
        <input type="checkbox" checked={enabled} onChange={(e) => { setEnabled(e.target.checked); saveCashReceiptEnabled(e.target.checked); }} /> Cetak struk cash
      </label>
      {enabled && (
        <div className="mt-3 flex flex-wrap items-center gap-3 text-sm">
          <ReceiptPrinterSelect />
          <button type="button" onClick={() => void test()} className="rounded-xl border border-fg/15 px-3 py-2 text-sm">Cetak contoh</button>
          <p className="basis-full text-xs text-fg/45">Harus memilih printer struk tersendiri; struk tidak dicetak ke kertas foto. Hanya di aplikasi desktop.</p>
        </div>
      )}
    </section>
  );
}
