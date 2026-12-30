ALTER TABLE "booth_settings" ADD COLUMN IF NOT EXISTS "design" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN IF NOT EXISTS "entry_price" integer;
