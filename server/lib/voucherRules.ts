// Pure voucher rules (no I/O): when a code may be used, on which session, and what it is worth.
// routes/payment.ts applies them inside one database transaction with the session row locked.

export type VoucherLike = {
  active: boolean;
  startsAt: Date | null;
  expiresAt: Date | null;
  maxUses: number | null;
  usedCount: number;
  voucherType: string;
  discountType: string;
  discountValue: string | number;
  cashAmount: string | number | null;
};

export type Refusal = { error: string; status: number };

/** Both kinds of cash code: the prepaid invoice ('cash') and the reusable crew code ('cash_code'). */
export const isCashVoucher = (voucherType: string) => voucherType === "cash" || voucherType === "cash_code";

export const VOUCHER_CATEGORIES = ["discount", "staff", "cash_code"] as const;

const money = (n: number) => Math.round(n);
export const rupiah = (n: number) => `Rp ${money(n).toLocaleString("id-ID")}`;

/** Switched off, outside its period, or used up. */
export function voucherUnusable(voucher: VoucherLike, now: Date): Refusal | null {
  if (!voucher.active) return { error: "Kode voucher tidak aktif", status: 404 };
  if ((voucher.startsAt && now < voucher.startsAt) || (voucher.expiresAt && now > voucher.expiresAt)) {
    return { error: "Voucher berada di luar periode aktif", status: 410 };
  }
  if (voucher.maxUses !== null && voucher.usedCount >= voucher.maxUses) return { error: "Kuota voucher sudah habis", status: 410 };
  return null;
}

/** A code limited to some booths works only on those. `kioskKeyId` is the AUTHENTICATED booth, never a value the booth sends. */
export function boothRefusesVoucher(boothScope: string, allowedBoothIds: readonly string[], kioskKeyId: string | null | undefined): Refusal | null {
  if (boothScope === "all") return null;
  return kioskKeyId && allowedBoothIds.includes(kioskKeyId) ? null : { error: "Voucher ini tidak berlaku di booth ini.", status: 403 };
}

/**
 * May this voucher start (pay for) this session? A paid session is final: redeeming on it again would rewrite its method, total and
 * status. A session already discounted once only accepts a cash code for the remainder, so discounts cannot be stacked.
 */
export function sessionRefusesVoucher(
  session: { paymentStatus: string; paymentPurpose: string },
  voucher: Pick<VoucherLike, "voucherType">,
  alreadyDiscounted: boolean,
): Refusal | null {
  if (session.paymentStatus === "success" || session.paymentPurpose === "additional_print") {
    return { error: "Sesi ini sudah lunas. Voucher tidak dipakai.", status: 409 };
  }
  if (alreadyDiscounted && !isCashVoucher(voucher.voucherType)) return { error: "Sesi ini sudah memakai satu voucher diskon.", status: 409 };
  return null;
}

/** What a discount voucher takes off `amount`; never more than the amount itself, never negative. */
export function discountFor(voucher: Pick<VoucherLike, "discountType" | "discountValue">, amount: number): { discount: number; payable: number } {
  const value = Math.max(0, Number(voucher.discountValue) || 0);
  const raw = voucher.discountType === "free" ? amount : voucher.discountType === "percent" ? (amount * Math.min(100, value)) / 100 : value;
  const payable = Math.max(0, money(amount - Math.min(amount, raw)));
  return { discount: money(amount) - payable, payable };
}

/** A cash code is money already handed to the crew: it must cover the whole charge. */
export function cashShortfall(voucher: Pick<VoucherLike, "cashAmount">, charge: number, what: string): Refusal | null {
  return Number(voucher.cashAmount ?? 0) >= charge ? null : { error: `Nominal invoice cash kurang. ${what} ${rupiah(charge)}.`, status: 400 };
}
