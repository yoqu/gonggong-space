ALTER TABLE "runs" ADD COLUMN "agent_kind" text;
--> statement-breakpoint
UPDATE "runs" SET "agent_kind" = "bots"."agent_kind" FROM "bots" WHERE "runs"."bot_id" = "bots"."id" AND "runs"."agent_kind" IS NULL;
