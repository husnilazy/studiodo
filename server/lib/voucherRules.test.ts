import { describe, expect, it } from "vitest";
import { boothRefusesVoucher, cashShortfall, discountFor, sessionRefusesVoucher, voucherUnusable, type VoucherLike } from "./voucherRules.js";

const voucher: VoucherLike = { active: true, startsAt: null, expiresAt: null, maxUses: 1, usedCount: 0, voucherType: "discount", discountType: "percent", discountValue: "10", cashAmount: null };
const now = new Date("2026-03-01T05:00:00Z");

describe("voucher rules", () => {
  it("refuses switched-off, out-of-period and used-up codes", () => {
    expect(voucherUnusable(voucher, now)).toBeNull();
    expect(voucherUnusable({ ...voucher, active: false }, now)?.status).toBe(404);
    expect(voucherUnusable({ ...voucher, startsAt: new Date("2026-03-02") }, now)?.status).toBe(410);
    expect(voucherUnusable({ ...voucher, expiresAt: new Date("2026-02-28") }, now)?.status).toBe(410);
    expect(voucherUnusable({ ...voucher, usedCount: 1 }, now)?.status).toBe(410);
    expect(voucherUnusable({ ...voucher, maxUses: null, usedCount: 999 }, now)).toBeNull();
  });

  it("limits a code to its booths and fails closed", () => {
    expect(boothRefusesVoucher("all", [], "b")).toBeNull();
    expect(boothRefusesVoucher("selected", ["a"], "a")).toBeNull();
    expect(boothRefusesVoucher("selected", ["a"], "b")?.status).toBe(403);
    expect(boothRefusesVoucher("selected", [], "a")?.status).toBe(403); // its only booth was removed
    expect(boothRefusesVoucher("selected", ["a"], undefined)?.status).toBe(403);
    expect(boothRefusesVoucher("something-else", [], "a")?.status).toBe(403);
  });

  it("keeps a paid session final and refuses a second discount", () => {
    const open = { paymentStatus: "pending", paymentPurpose: "session" };
    expect(sessionRefusesVoucher(open, voucher, false)).toBeNull();
    expect(sessionRefusesVoucher({ ...open, paymentStatus: "expired" }, voucher, false)).toBeNull(); // the customer is still at the screen
    expect(sessionRefusesVoucher({ ...open, paymentStatus: "success" }, voucher, false)?.status).toBe(409);
    expect(sessionRefusesVoucher({ ...open, paymentPurpose: "additional_print" }, voucher, false)?.status).toBe(409);
    expect(sessionRefusesVoucher(open, voucher, true)?.status).toBe(409);
    expect(sessionRefusesVoucher(open, { voucherType: "cash" }, true)).toBeNull();
  });

  it("computes discounts without ever going below zero or above the price", () => {
    expect(discountFor({ discountType: "free", discountValue: 0 }, 30000)).toEqual({ discount: 30000, payable: 0 });
    expect(discountFor({ discountType: "percent", discountValue: "33" }, 10000)).toEqual({ discount: 3300, payable: 6700 });
    expect(discountFor({ discountType: "percent", discountValue: 250 }, 10000)).toEqual({ discount: 10000, payable: 0 });
    expect(discountFor({ discountType: "fixed", discountValue: 50000 }, 30000)).toEqual({ discount: 30000, payable: 0 });
    expect(discountFor({ discountType: "fixed", discountValue: -5 }, 30000)).toEqual({ discount: 0, payable: 30000 });
  });

  it("needs a cash code to cover the whole charge", () => {
    expect(cashShortfall({ cashAmount: "30000" }, 30000, "Total sesi")).toBeNull();
    expect(cashShortfall({ cashAmount: "29999" }, 30000, "Total sesi")?.status).toBe(400);
  });
});
