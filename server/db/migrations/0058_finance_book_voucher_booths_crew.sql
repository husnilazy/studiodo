ALTER TABLE "vouchers" ADD COLUMN IF NOT EXISTS "booth_scope" text DEFAULT 'all' NOT NULL;--> statement-breakpoint
ALTER TABLE "vouchers" ADD COLUMN IF NOT EXISTS "created_by" text;--> statement-breakpoint
ALTER TABLE "voucher_redemptions" ADD COLUMN IF NOT EXISTS "kiosk_key_id" uuid;--> statement-breakpoint
ALTER TABLE "pos_shifts" ADD COLUMN IF NOT EXISTS "kiosk_key_id" uuid;--> statement-breakpoint
ALTER TABLE "pos_shifts" ADD COLUMN IF NOT EXISTS "crew_id" uuid;--> statement-breakpoint
ALTER TABLE "pos_orders" ADD COLUMN IF NOT EXISTS "kiosk_key_id" uuid;--> statement-breakpoint
ALTER TABLE "pos_orders" ADD COLUMN IF NOT EXISTS "crew_id" uuid;--> statement-breakpoint
ALTER TABLE "pos_orders" ADD COLUMN IF NOT EXISTS "cashier_name" text;--> statement-breakpoint
UPDATE "pos_orders" o SET "cashier_name" = s."cashier_name" FROM "pos_shifts" s WHERE o."shift_id" = s."id" AND o."cashier_name" IS NULL;--> statement-breakpoint
-- One open shift per drawer (a booth, or the shared drawer). Older duplicates, if any, are closed with an empty count first.
UPDATE "pos_shifts" s SET "closed_at" = now(), "expected_cash" = s."opening_cash", "note" = coalesce(s."note" || ' · ', '') || 'Ditutup otomatis saat migrasi (shift ganda)'
WHERE s."closed_at" IS NULL AND EXISTS (SELECT 1 FROM "pos_shifts" n WHERE n."tenant_id" = s."tenant_id" AND n."closed_at" IS NULL AND n."opened_at" > s."opened_at");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "pos_shifts_one_open_per_drawer" ON "pos_shifts" ("tenant_id", (coalesce("kiosk_key_id", '00000000-0000-0000-0000-000000000000'::uuid))) WHERE "closed_at" IS NULL;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "voucher_booths" (
	"voucher_id" uuid NOT NULL REFERENCES "vouchers"("id") ON DELETE cascade,
	"kiosk_key_id" uuid NOT NULL REFERENCES "kiosk_keys"("id") ON DELETE cascade,
	CONSTRAINT "voucher_booths_voucher_id_kiosk_key_id_pk" PRIMARY KEY("voucher_id","kiosk_key_id")
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "voucher_booths_key_idx" ON "voucher_booths" ("kiosk_key_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "crew_members" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE cascade,
	"name" text NOT NULL,
	"login" text NOT NULL,
	"password_hash" text NOT NULL,
	"kiosk_key_id" uuid REFERENCES "kiosk_keys"("id") ON DELETE set null,
	"active" boolean DEFAULT true NOT NULL,
	"last_login_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "crew_members_login_unique" UNIQUE("login")
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "crew_members_tenant_idx" ON "crew_members" ("tenant_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "payment_records" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE cascade,
	"ref" text NOT NULL,
	"source" text NOT NULL,
	"method" text NOT NULL,
	"provider" text,
	"amount" numeric(14, 2) NOT NULL,
	"paid_at" timestamp DEFAULT now() NOT NULL,
	"session_id" uuid,
	"pos_order_id" uuid,
	"voucher_id" uuid,
	"kiosk_key_id" uuid,
	"shift_id" uuid,
	"crew_id" uuid,
	"cashier_name" text,
	"gateway_ref" text,
	"gateway_txn_id" text,
	"gateway_details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"confirmed_via" text DEFAULT 'cashier' NOT NULL,
	"flag" text,
	"estimated" boolean DEFAULT false NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "payment_records_tenant_ref_idx" ON "payment_records" ("tenant_id","ref");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "payment_records_tenant_paid_idx" ON "payment_records" ("tenant_id","paid_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "payment_records_session_idx" ON "payment_records" ("session_id");--> statement-breakpoint
-- Backfill. Older data never stored WHEN a payment happened or each payment separately, so these rows are marked estimated.
INSERT INTO "payment_records" ("tenant_id","ref","source","method","amount","paid_at","pos_order_id","shift_id","cashier_name","confirmed_via")
SELECT o."tenant_id", 'pos:' || o."id", 'pos_order', o."payment_method", o."total", o."created_at", o."id", o."shift_id", o."cashier_name", 'backfill'
FROM "pos_orders" o WHERE o."total" > 0
ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "payment_records" ("tenant_id","ref","source","method","amount","paid_at","pos_order_id","shift_id","confirmed_via")
SELECT r."tenant_id", 'refund:' || r."id", 'refund', o."payment_method", -r."amount", r."created_at", r."order_id", r."shift_id", 'backfill'
FROM "pos_refunds" r JOIN "pos_orders" o ON o."id" = r."order_id"
ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "payment_records" ("tenant_id","ref","source","method","amount","paid_at","voucher_id","gateway_ref","confirmed_via","estimated")
SELECT v."tenant_id", 'invoice:' || v."id", 'cash_invoice', 'cash', v."cash_amount", v."created_at", v."id", v."invoice_number", 'backfill', true
FROM "vouchers" v
WHERE v."voucher_type" = 'cash' AND v."cash_amount" > 0
  AND NOT EXISTS (SELECT 1 FROM "pos_orders" o WHERE o."tenant_id" = v."tenant_id" AND o."kiosk_voucher_code" = v."code")
ON CONFLICT DO NOTHING;--> statement-breakpoint
-- Gateway QRIS sessions. The amount is the session total (extra prints included).
INSERT INTO "payment_records" ("tenant_id","ref","source","method","provider","amount","paid_at","session_id","kiosk_key_id","gateway_ref","gateway_txn_id","confirmed_via","estimated")
SELECT s."tenant_id",
  CASE WHEN s."payment_method" = 'doku' AND s."xendit_invoice_id" IS NOT NULL THEN 'doku:' || split_part(s."xendit_invoice_id", '|', 1) ELSE 'backfill:session:' || s."id" END,
  'session', 'qris', CASE WHEN s."payment_method" = 'doku' THEN 'doku' ELSE 'xendit' END, s."total_amount", s."created_at", s."id", s."kiosk_key_id",
  nullif(split_part(coalesce(s."xendit_invoice_id", ''), '|', 1), ''), nullif(split_part(coalesce(s."xendit_invoice_id", ''), '|', 2), ''), 'backfill', true
FROM "sessions" s
WHERE s."payment_status" = 'success' AND s."payment_method" IN ('qris','doku') AND s."total_amount" > 0
ON CONFLICT DO NOTHING;--> statement-breakpoint
-- Money added on top of a voucher / free-event session (extra prints): the way it was paid was never stored.
INSERT INTO "payment_records" ("tenant_id","ref","source","method","amount","paid_at","session_id","kiosk_key_id","confirmed_via","estimated")
SELECT s."tenant_id", 'backfill:session:' || s."id", 'additional_print', 'unknown', s."total_amount", s."created_at", s."id", s."kiosk_key_id", 'backfill', true
FROM "sessions" s
WHERE s."payment_status" = 'success' AND s."payment_method" IN ('voucher','event') AND s."total_amount" > 0 AND s."additional_prints_paid" > 0
ON CONFLICT DO NOTHING;
