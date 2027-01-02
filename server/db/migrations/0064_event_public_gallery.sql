ALTER TABLE "events" ADD COLUMN IF NOT EXISTS "public_gallery_token" text;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "events_public_gallery_token_idx" ON "events" USING btree ("public_gallery_token");
