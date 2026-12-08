ALTER TABLE "bots" ADD COLUMN "memory_maintenance_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "bots" ADD COLUMN "memory_maintenance_cron" text DEFAULT '0 3 * * *' NOT NULL;--> statement-breakpoint
ALTER TABLE "bots" ADD COLUMN "memory_maintenance_tz" text DEFAULT 'Asia/Shanghai' NOT NULL;--> statement-breakpoint
ALTER TABLE "bots" ADD COLUMN "memory_last_maintained_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "bots" ADD COLUMN "inactivity_days" integer DEFAULT 5 NOT NULL;--> statement-breakpoint
ALTER TABLE "group_bots" ADD COLUMN "memory_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "thread_sessions" ADD COLUMN "memory_at" timestamp with time zone;--> statement-breakpoint
CREATE TABLE "bot_memories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"bot_id" uuid NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"tags" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"pinned" boolean DEFAULT false NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_by_user_id" uuid,
	"updated_by_bot_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone
);--> statement-breakpoint
CREATE TABLE "bot_memory_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"entry_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"tags" jsonb NOT NULL,
	"action" text NOT NULL,
	"by_user_id" uuid,
	"by_bot_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bot_memory_versions_entry_id_version_unique" UNIQUE("entry_id","version")
);--> statement-breakpoint
ALTER TABLE "bot_memories" ADD CONSTRAINT "bot_memories_bot_id_bots_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_memories" ADD CONSTRAINT "bot_memories_updated_by_user_id_users_id_fk" FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_memories" ADD CONSTRAINT "bot_memories_updated_by_bot_id_bots_id_fk" FOREIGN KEY ("updated_by_bot_id") REFERENCES "public"."bots"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_memory_versions" ADD CONSTRAINT "bot_memory_versions_entry_id_bot_memories_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."bot_memories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_memory_versions" ADD CONSTRAINT "bot_memory_versions_by_user_id_users_id_fk" FOREIGN KEY ("by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_memory_versions" ADD CONSTRAINT "bot_memory_versions_by_bot_id_bots_id_fk" FOREIGN KEY ("by_bot_id") REFERENCES "public"."bots"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "bot_memories_bot" ON "bot_memories" USING btree ("bot_id","updated_at");--> statement-breakpoint
ALTER TABLE "mcp_servers" ADD COLUMN "bot_id" uuid;--> statement-breakpoint
ALTER TABLE "mcp_servers" ADD CONSTRAINT "mcp_servers_bot_id_bots_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_servers" DROP CONSTRAINT "mcp_servers_scope_team_id_group_id_name_unique";--> statement-breakpoint
ALTER TABLE "mcp_servers" ADD CONSTRAINT "mcp_servers_scope_team_id_group_id_bot_id_name_unique" UNIQUE NULLS NOT DISTINCT("scope","team_id","group_id","bot_id","name");--> statement-breakpoint
ALTER TABLE "secrets" ADD COLUMN "bot_id" uuid;--> statement-breakpoint
ALTER TABLE "secrets" ADD CONSTRAINT "secrets_bot_id_bots_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "secrets" DROP CONSTRAINT "secrets_scope_team_id_group_id_name_unique";--> statement-breakpoint
ALTER TABLE "secrets" ADD CONSTRAINT "secrets_scope_team_id_group_id_bot_id_name_unique" UNIQUE NULLS NOT DISTINCT("scope","team_id","group_id","bot_id","name");
