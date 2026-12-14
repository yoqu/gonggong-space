ALTER TABLE "group_design_systems" ADD COLUMN "team_id" uuid;--> statement-breakpoint
ALTER TABLE "group_design_systems" ADD COLUMN "description" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "group_design_systems" ADD COLUMN "tokens_css" text;--> statement-breakpoint
ALTER TABLE "group_design_systems" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "group_design_systems" ALTER COLUMN "group_id" DROP NOT NULL;--> statement-breakpoint
UPDATE "group_design_systems" SET "team_id" = "groups"."team_id" FROM "groups" WHERE "group_design_systems"."group_id" = "groups"."id" AND "group_design_systems"."team_id" IS NULL;--> statement-breakpoint
ALTER TABLE "group_design_systems" ADD CONSTRAINT "group_design_systems_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "group_design_systems_team" ON "group_design_systems" USING btree ("team_id","created_at");
