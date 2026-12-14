ALTER TABLE "artifacts" ADD COLUMN "archived_by" uuid;--> statement-breakpoint
ALTER TABLE "artifacts" ADD CONSTRAINT "artifacts_archived_by_users_id_fk" FOREIGN KEY ("archived_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE TABLE "work_member_permissions" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"role" text DEFAULT 'collaborator' NOT NULL,
	"allowed_types" jsonb DEFAULT '["prototype","slides","site","whiteboard","motion","other"]'::jsonb NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
ALTER TABLE "work_member_permissions" ADD CONSTRAINT "work_member_permissions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_member_permissions" ADD CONSTRAINT "work_member_permissions_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
