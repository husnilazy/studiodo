import { db } from "../db/client.js";
import { paymentRecords } from "../db/schema.js";
import { notifyPayment } from "./webPush.js";

// Writing the money book (payment_records). Reading and adding it up is in lib/dailyIncome.ts.
//
// Rules:
//   • one row per movement of money, written in the same transaction as the change it belongs to;
//   • `ref` is the idempotency key: the same gateway invoice reported twice (webhook + status check, or a re-delivery) is one row,
//     while a SECOND invoice paid for the same charge is a new row flagged 'duplicate' — real money that needs a follow-up;
//   • money from a sandbox/test gateway account is recorded but flagged, and never counted as income.

export type Dbx = Pick<typeof db, "insert">;
export type NewPaymentRecord = typeof paymentRecords.$inferInsert;

export async function recordPayment(dbx: Dbx, row: NewPaymentRecord): Promise<boolean> {
  const inserted = await dbx.insert(paymentRecords).values(row)
    .onConflictDoNothing({ target: [paymentRecords.tenantId, paymentRecords.ref] })
    .returning({ id: paymentRecords.id });
  if (inserted.length > 0) notifyPayment(row as Parameters<typeof notifyPayment>[0]); // phone notification, fire-and-forget
  return inserted.length > 0;
}

/** What a gateway told us about one payment. */
export interface GatewayProof {
  provider: "doku" | "xendit";
  /** Our invoice / order number as sent to the gateway (what to search for in its dashboard). */
  invoice: string;
  /** The gateway's own transaction reference, when it gives one. */
  txnId?: string | null;
  confirmedVia: "webhook" | "status_check";
  sandbox: boolean;
  details?: Record<string, string>;
}

export const gatewayRecordRef = (proof: Pick<GatewayProof, "provider" | "invoice" | "txnId">) =>
  // Xendit reuses our session id as the order number across QR codes, so its own payment id is what tells two payments apart.
  proof.provider === "xendit" && proof.txnId ? `xendit:${proof.txnId}` : `${proof.provider}:${proof.invoice}`;

/** Keeps only short, non-personal text fields of a gateway notification (never the whole payload: it can carry customer data). */
export function pickDetails(fields: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(fields)) {
    if ((typeof value === "string" || typeof value === "number") && String(value).trim()) out[key] = String(value).slice(0, 120);
  }
  return out;
}

export function dokuDetails(event: any): Record<string, string> { // eslint-disable-line @typescript-eslint/no-explicit-any
  return pickDetails({
    channel: event?.channel?.id,
    service: event?.service?.id,
    acquirer: event?.acquirer?.id,
    originalRequestId: event?.transaction?.original_request_id,
    transactionDate: event?.transaction?.date,
    approvalCode: event?.emoney_payment?.approval_code ?? event?.qris_payment?.approval_code,
  });
}

export function xenditDetails(event: any): Record<string, string> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const detail = event?.payment_detail ?? event?.data?.payment_detail;
  return pickDetails({
    paymentId: event?.id ?? event?.data?.id,
    receiptId: detail?.receipt_id,
    source: detail?.source,
    qrId: event?.qr_id ?? event?.qr_code?.id ?? event?.data?.qr_id,
    transactionDate: event?.created ?? event?.data?.created,
  });
}
