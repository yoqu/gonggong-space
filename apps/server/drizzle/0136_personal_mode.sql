CREATE TABLE "personal_projects" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "team_id" uuid NOT NULL REFERENCES "teams"("id") ON DELETE CASCADE,
  "owner_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "name" text NOT NULL,
  "default_bot_id" uuid REFERENCES "bots"("id") ON DELETE SET NULL,
  "default_model" text,
  "workspace_config" jsonb DEFAULT '{"kind":"none"}'::jsonb NOT NULL,
  "sort_order" integer DEFAULT 0 NOT NULL,
  "archived_at" timestamptz,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX "personal_projects_owner_idx"
  ON "personal_projects" ("owner_id", "team_id", "archived_at", "sort_order");--> statement-breakpoint

CREATE TABLE "personal_tasks" (
  "group_id" uuid PRIMARY KEY REFERENCES "groups"("id") ON DELETE CASCADE,
  "team_id" uuid NOT NULL REFERENCES "teams"("id") ON DELETE CASCADE,
  "owner_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "project_id" uuid REFERENCES "personal_projects"("id") ON DELETE SET NULL,
  "primary_bot_id" uuid REFERENCES "bots"("id") ON DELETE SET NULL,
  "status" text DEFAULT 'idle' NOT NULL,
  "title_locked" boolean DEFAULT false NOT NULL,
  "workspace_mode" text DEFAULT 'none' NOT NULL,
  "archived_at" timestamptz,
  "last_shared_at" timestamptz,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX "personal_tasks_owner_recent_idx"
  ON "personal_tasks" ("owner_id", "team_id", "archived_at", "updated_at" DESC);--> statement-breakpoint
CREATE INDEX "personal_tasks_project_idx"
  ON "personal_tasks" ("project_id", "archived_at", "updated_at" DESC);
