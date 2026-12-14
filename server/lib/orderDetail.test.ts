import { describe, expect, it } from "vitest";
import { posOrderSummary, sessionOrderSummary } from "./orderDetail.js";

describe("order summary", () => {
  it("says which package and which prints a session bought", () => {
    expect(sessionOrderSummary("Paket A", [{ id: "print-qty", name: "Tambah print ×2", qty: 2 }, { id: "e1", name: "Keychain" }], 1, 0))
      .toEqual({ orderLabel: "Paket A + Keychain", printLabel: "+2 print saat pesan · +1 print di layar hasil" });
    expect(sessionOrderSummary("Paket A", [], 0, 0)).toEqual({ orderLabel: "Paket A", printLabel: "Tanpa print tambahan" });
  });

  it("separates the prints of a cashier sale", () => {
    expect(posOrderSummary([{ type: "package", name: "Paket A", qty: 1 }, { type: "print", name: "Tambah print", qty: 3 }]))
      .toEqual({ orderLabel: "Paket A", printLabel: "3× Tambah print" });
    expect(posOrderSummary([{ type: "credit", name: "Invoice cash", qty: 1 }])).toEqual({ orderLabel: "Invoice cash", printLabel: null });
  });
});
