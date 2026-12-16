ALTER TABLE "artifact_versions" ADD COLUMN "kind" text DEFAULT 'auto' NOT NULL;--> statement-breakpoint
ALTER TABLE "artifact_versions" ADD COLUMN "label" text;--> statement-breakpoint
ALTER TABLE "artifact_versions" ADD COLUMN "session_id" text;--> statement-breakpoint
ALTER TABLE "artifact_versions" ADD COLUMN "summary" text;--> statement-breakpoint
CREATE INDEX "artifact_versions_session" ON "artifact_versions" USING btree ("artifact_id","session_id");