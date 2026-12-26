CREATE TABLE IF NOT EXISTS "revenue_shares" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE cascade,
	"partner_name" text NOT NULL,
	"kiosk_key_id" uuid REFERENCES "kiosk_keys"("id") ON DELETE set null,
	"booth_scope_all" boolean DEFAULT false NOT NULL,
	"share_percent" numeric(5,2) NOT NULL,
	"cost_percent" numeric(5,2) DEFAULT '0' NOT NULL,
	"basis" text DEFAULT 'gross' NOT NULL,
	"starts_on" text,
	"ends_on" text,
	"note" text,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "revenue_shares_tenant_idx" ON "revenue_shares" ("tenant_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "revenue_share_settlements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE cascade,
	"share_id" uuid NOT NULL REFERENCES "revenue_shares"("id") ON DELETE cascade,
	"from_day" text NOT NULL,
	"to_day" text NOT NULL,
	"amount" numeric(14,2) NOT NULL,
	"paid_at" timestamp DEFAULT now() NOT NULL,
	"note" text
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "revenue_share_settlements_share_idx" ON "revenue_share_settlements" ("share_id","to_day");
