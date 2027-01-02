import { getAdminToken } from "@/lib/api";
import { getApiBaseUrl } from "@/lib/apiConfig";
import { tracked } from "@/lib/netActivity";

// Cashier + Finance API. A client is bound to ONE identity: the owner (the admin session) or a cashier (their own token, kept
// only for this window). It does not go through lib/api's request(), so an expired cashier login can never sign the owner out
// or touch the owner's remembered session.

export interface Totals { qrisGateway: number; qrisManual: number; cash: number; transfer: number; other: number; refunds: number; net: number; count: number }
export interface BoothOption { id: string; label: string | null; revoked?: boolean }

export interface IncomeSummary {
  from: string; to: string; boothId: string | null; boothOptions: BoothOption[];
  totals: Totals;
  days: (Totals & { date: string })[];
  booths: (Totals & { boothId: string | null; label: string })[];
  cashiers: (Totals & { name: string })[];
  review: Record<"duplicate" | "underpaid" | "sandbox" | "estimated", { count: number; amount: number }>;
  activity: { offlinePending: { count: number; amount: number }; paidSessions: number; cashCodeSessions: number; freeVoucherSessions: number; eventSessions: number; voucherRedemptions: number; discountGiven: number };
}

export interface TransactionItem {
  key: string; type: "session" | "order" | "voucher"; id: string; at: string; kind: "money" | "refund" | "free" | "unpaid" | "offline";
  source: string; method: string; provider: string | null; amount: number; boothId: string | null; boothLabel: string | null; cashier: string | null;
  reference: string | null; gatewayTxnId: string | null; voucherCode: string | null; flag: string | null; estimated: boolean; orderLabel: string | null; printLabel: string | null;
}
export interface TransactionList { from: string; to: string; page: number; pageSize: number; total: number; sum: number; boothOptions: BoothOption[]; items: TransactionItem[] }

export interface PosItem { type: "package" | "print" | "product" | "custom" | "frame" | "credit"; refId?: string | null; name: string; qty: number; unitPrice: number }
export interface PaymentRecordRow {
  id: string; paidAt: string; source: string; method: string; provider: string | null; amount: number; reference: string | null; gatewayTxnId: string | null;
  details: Record<string, string>; confirmedVia: string; flag: string | null; estimated: boolean; cashier: string | null; booth: string | null;
}
export interface TransactionDetail {
  session: null | {
    id: string; createdAt: string; completedAt: string | null; paidLateAt: string | null; status: string; method: string; total: number; booth: string | null;
    packageName: string | null; packagePrice: number | null; extras: { id: string; name: string; price: number; qty?: number }[]; additionalPrintsPaid: number; additionalPrintsPending: number;
    voucherCode: string | null; customerWhatsapp: string | null; customerEmail: string | null; gatewayInvoices: { invoice: string; txnId: string | null }[];
  };
  order: null | {
    id: string; orderNumber: string; createdAt: string; items: PosItem[]; subtotal: number; discount: number; total: number; method: string; cashReceived: number | null; change: number | null;
    status: string; refundedAmount: number; cashier: string | null; booth: string | null; customerName: string | null; customerWhatsapp: string | null;
  };
  voucher: null | { id: string; code: string; type: string; invoiceNumber: string | null; cashAmount: number | null; customerName: string | null; createdBy: string | null; createdAt: string; usedCount: number; active: boolean; boothScope: string };
  redemptions: { id: string; code: string; purpose: string; original: number; discount: number; final: number; at: string; booth: string | null; sessionId: string | null }[];
  records: PaymentRecordRow[];
  refunds: { id: string; amount: number; reason: string; at: string }[];
}
export interface DokuStatus { environment: string; results: { invoice: string; txnId: string | null; paid: boolean | null; recorded: boolean }[] }

export interface PosOrder {
  id: string; orderNumber: string; items: PosItem[]; subtotal: number; discount: number; total: number; paymentMethod: string; cashReceived: number | null; changeGiven: number | null;
  status: string; refundedAmount: number; customerName: string | null; customerWhatsapp: string | null; kioskVoucherCode: string | null; createdAt: string; boothId: string | null; cashierName: string | null;
}
export interface PosShift {
  id: string; boothId: string | null; cashierName: string; openedAt: string; closedAt: string | null; openingCash: number; orderCount: number;
  salesByMethod: Record<string, number>; salesTotal: number; refundTotal: number; cashRefunds: number; offlineCash?: number; expectedCash: number; countedCash: number | null; difference: number | null;
}
export interface PosCatalog {
  me: { role: "owner" | "crew"; name: string; boothId: string | null };
  boothId: string | null;
  extraPrint: { key: string; name: string; price: number } | null;
  packages: { id: string; name: string; price: number; photoCount: number; thumbnailUrl: string | null; prints: { key: string; name: string; price: number }[] }[];
  products: { id: string; name: string; price: number }[];
  /** Frames made for one customer, sold together with a package; the booth code opens that frame. */
  customFrames: { id: string; name: string; customerName: string | null; price: number; imageUrl: string | null; orientation: string }[];
  booths: BoothOption[];
  settings: { receiptHeader: string; receiptFooter: string; queuePrefix: string; hasPin: boolean };
}
export interface PosTicket {
  id: string; label: string; seq: number; customerName: string | null; customerWhatsapp: string | null; partySize: number;
  status: "waiting" | "called" | "serving" | "done" | "skipped"; kioskKeyId: string | null; orderId: string | null; createdAt: string;
}
export interface CrewAccount { id: string; name: string; login: string; kioskKeyId: string | null; active: boolean; lastLoginAt: string | null; createdAt: string }

export interface RevenueShare {
  id: string; partnerName: string; boothId: string | null; allBooths: boolean; boothMissing: boolean; sharePercent: number; fixedAmount: number | null; costPercent: number;
  basis: "gross" | "net"; startsOn: string | null; endsOn: string | null; note: string | null; active: boolean;
}
export interface RevenueShareSettlement { id: string; from: string; to: string; amount: number; paidAt: string; note: string | null }
export interface RevenueShareReport {
  from: string; to: string; booths: { id: string; label: string }[];
  items: { share: RevenueShare; from: string; to: string; count: number; gross: number; refunds: number; cost: number; base: number; partner: number; owner: number; paid: number; outstanding: number; settlements: RevenueShareSettlement[] }[];
  totals: { gross: number; partner: number; paid: number; outstanding: number };
}
export type RevenueShareInput = { partnerName: string; boothId: string | null; sharePercent: number; fixedAmount: number | null; costPercent: number; basis: "gross" | "net"; startsOn: string | null; endsOn: string | null; note: string | null; active?: boolean };

export class FinanceError extends Error {
  constructor(public status: number, message: string, public code?: string) { super(message); }
}

type Query = Record<string, string | number | null | undefined>;
const qs = (q: Query) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== null && v !== "") p.set(k, String(v));
  return p.size ? `?${p}` : "";
};

async function send<T>(path: string, token: string | null, init?: RequestInit): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25_000);
  let res: Response;
  try {
    res = await tracked(() => fetch(`${getApiBaseUrl()}${path}`, {
      ...init, cache: "no-store", signal: controller.signal,
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    }));
  } catch {
    throw new FinanceError(0, "Server tidak dapat dijangkau. Periksa koneksi internet.");
  } finally {
    clearTimeout(timer);
  }
  const body = res.status === 204 ? undefined : await res.json().catch(() => undefined);
  if (!res.ok) throw new FinanceError(res.status, body?.error ?? (res.status === 404 ? "Server belum diperbarui untuk fitur ini." : `Gagal (${res.status})`), body?.code);
  return body as T;
}

export function createFinanceApi(getToken: () => string | null, onSignedOut: () => void) {
  async function call<T>(path: string, method = "GET", body?: unknown): Promise<T> {
    try {
      return await send<T>(path, getToken(), { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    } catch (error) {
      if (error instanceof FinanceError && error.status === 401 && error.code === "admin_auth_required") onSignedOut();
      throw error;
    }
  }
  return {
    summary: (q: Query) => call<IncomeSummary>(`/finance/summary${qs(q)}`),
    transactions: (q: Query) => call<TransactionList>(`/finance/transactions${qs(q)}`),
    detail: (type: string, id: string) => call<TransactionDetail>(`/finance/detail/${type}/${id}`),
    dokuStatus: (sessionId: string) => call<DokuStatus>(`/finance/detail/session/${sessionId}/doku-status`, "POST", {}),
    catalog: (boothId: string | null) => call<PosCatalog>(`/pos/catalog${qs({ boothId })}`),
    currentShift: (boothId: string | null) => call<PosShift | null>(`/pos/shifts/current${qs({ boothId })}`),
    shifts: () => call<PosShift[]>("/pos/shifts"),
    openShift: (body: { boothId: string | null; cashierName?: string; openingCash: number }) => call<PosShift>("/pos/shifts/open", "POST", body),
    closeShift: (body: { boothId: string | null; countedCash: number; note?: string }) => call<PosShift>("/pos/shifts/close", "POST", body),
    createOrder: (body: Record<string, unknown>) => call<PosOrder>("/pos/orders", "POST", body),
    orders: (q: Query) => call<PosOrder[]>(`/pos/orders${qs(q)}`),
    order: (id: string) => call<PosOrder & { refunds: { id: string; amount: number; reason: string; createdAt: string }[] }>(`/pos/orders/${id}`),
    refund: (id: string, body: { items: { index: number; qty: number }[]; reason: string; pin?: string }) => call<{ order: PosOrder; amount: number; voucher: "none" | "deactivated" | "already_used" }>(`/pos/orders/${id}/refund`, "POST", body),
    queue: () => call<PosTicket[]>("/pos/queue"),
    addTicket: (body: { customerName?: string; customerWhatsapp?: string; partySize?: number }) => call<PosTicket>("/pos/queue", "POST", body),
    callNext: (kioskKeyId: string | null) => call<PosTicket>("/pos/queue/next", "POST", { kioskKeyId }),
    updateTicket: (id: string, body: { status: PosTicket["status"]; kioskKeyId?: string }) => call<PosTicket>(`/pos/queue/${id}`, "PATCH", body),
    confirmOfflineCash: (sessionId: string) => call<{ ok: boolean; amount: number; inShift: boolean }>(`/finance/offline/${sessionId}/confirm`, "POST", { received: true }),
    saveSettings: (body: Record<string, unknown>) => call<{ hasPin: boolean }>("/pos/settings", "PUT", body),
    crew: () => call<CrewAccount[]>("/crew"),
    createCrew: (body: { name: string; login: string; password: string; kioskKeyId: string }) => call<CrewAccount>("/crew", "POST", body),
    updateCrew: (id: string, body: Record<string, unknown>) => call<CrewAccount>(`/crew/${id}`, "PATCH", body),
    deleteCrew: (id: string) => call<void>(`/crew/${id}`, "DELETE"),
    shareReport: (q: Query) => call<RevenueShareReport>(`/revenue-shares/report${qs(q)}`),
    createShare: (body: RevenueShareInput) => call<RevenueShare>("/revenue-shares", "POST", body),
    updateShare: (id: string, body: Partial<RevenueShareInput>) => call<RevenueShare>(`/revenue-shares/${id}`, "PATCH", body),
    deleteShare: (id: string) => call<void>(`/revenue-shares/${id}`, "DELETE"),
    settleShare: (id: string, body: { from: string; to: string; amount?: number; note?: string }) => call<RevenueShareSettlement>(`/revenue-shares/${id}/settlements`, "POST", body),
    deleteSettlement: (id: string) => call<void>(`/revenue-shares/settlements/${id}`, "DELETE"),
  };
}
export type FinanceApi = ReturnType<typeof createFinanceApi>;

/** The signed-in owner (admin window). A rejected session sends the admin gate back to its login screen, as elsewhere. */
export const ownerApi: FinanceApi = createFinanceApi(getAdminToken, () => window.dispatchEvent(new Event("studiodo-admin-unauthorized")));

export const crewLogin = (login: string, password: string) =>
  send<{ token: string; name: string }>("/crew-auth/login", null, { method: "POST", body: JSON.stringify({ login, password }) });
