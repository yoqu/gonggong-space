CREATE TABLE "workspace_instances" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"machine_id" uuid NOT NULL,
	"group_id" uuid NOT NULL,
	"bot_id" uuid NOT NULL,
	"repo_key" text,
	"source_kind" text NOT NULL,
	"source_path" text,
	"path" text,
	"base_ref" text NOT NULL,
	"target_commit" text,
	"branch" text NOT NULL,
	"new_branch" boolean DEFAULT true NOT NULL,
	"backing" text,
	"state" text DEFAULT 'preparing' NOT NULL,
	"request_id" text NOT NULL,
	"attempt" integer DEFAULT 1 NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	"allow_network" boolean DEFAULT true NOT NULL,
	"auto_switch" boolean DEFAULT false NOT NULL,
	"auto_switch_binding_version" integer,
	"verified_top" integer DEFAULT 0 NOT NULL,
	"total_top" integer DEFAULT 0 NOT NULL,
	"failures" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"git_status" jsonb,
	"error" text,
	"error_code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "group_bots" ADD COLUMN "active_workspace_id" uuid;--> statement-breakpoint
ALTER TABLE "group_bots" ADD COLUMN "binding_version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "workspace_instance_id" uuid;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "binding_version" integer;--> statement-breakpoint
ALTER TABLE "workspace_instances" ADD CONSTRAINT "workspace_instances_machine_id_machines_id_fk" FOREIGN KEY ("machine_id") REFERENCES "public"."machines"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_instances" ADD CONSTRAINT "workspace_instances_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_instances" ADD CONSTRAINT "workspace_instances_bot_id_bots_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."bots"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_instances_req" ON "workspace_instances" USING btree ("machine_id","group_id","bot_id","request_id");--> statement-breakpoint
CREATE INDEX "workspace_instances_group_bot" ON "workspace_instances" USING btree ("group_id","bot_id");--> statement-breakpoint
ALTER TABLE "group_bots" ADD CONSTRAINT "group_bots_active_workspace_id_workspace_instances_id_fk" FOREIGN KEY ("active_workspace_id") REFERENCES "public"."workspace_instances"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_workspace_instance_id_workspace_instances_id_fk" FOREIGN KEY ("workspace_instance_id") REFERENCES "public"."workspace_instances"("id") ON DELETE no action ON UPDATE no action;
