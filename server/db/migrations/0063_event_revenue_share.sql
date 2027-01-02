ALTER TABLE "events" ADD COLUMN IF NOT EXISTS "revenue_share" jsonb;--> statement-breakpoint
ALTER TABLE "revenue_shares" ADD COLUMN IF NOT EXISTS "fixed_amount" integer;
