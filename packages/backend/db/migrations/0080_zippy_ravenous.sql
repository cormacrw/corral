CREATE SCHEMA "design";
--> statement-breakpoint
CREATE TABLE "design"."catalog_builds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"commit" text NOT NULL,
	"commit_title" text NOT NULL,
	"task_ref" text,
	"runner" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"error" text,
	"log" text,
	"bundle_blob" text,
	"manifest" jsonb,
	CONSTRAINT "catalog_success_bundle" CHECK ("design"."catalog_builds"."status" <> 'succeeded' or ("design"."catalog_builds"."bundle_blob" is not null and "design"."catalog_builds"."manifest" is not null))
);
--> statement-breakpoint
CREATE TABLE "design"."messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"session_id" uuid NOT NULL,
	"turn_id" uuid,
	"role" text NOT NULL,
	"kind" text DEFAULT 'message' NOT NULL,
	"text" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "design"."projects" (
	"key" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"repository" text NOT NULL,
	"default_branch" text NOT NULL,
	"head_commit" text,
	"declaration" jsonb,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "projects_repository_unique" UNIQUE("repository")
);
--> statement-breakpoint
CREATE TABLE "design"."session_leases" (
	"session_id" uuid PRIMARY KEY NOT NULL,
	"epoch" integer DEFAULT 0 NOT NULL,
	"turn_id" uuid,
	"runner" text,
	"expires_at" timestamp with time zone,
	CONSTRAINT "design_lease_holder" CHECK (("design"."session_leases"."turn_id" is null and "design"."session_leases"."runner" is null and "design"."session_leases"."expires_at" is null)
    or ("design"."session_leases"."turn_id" is not null and "design"."session_leases"."runner" is not null and "design"."session_leases"."expires_at" is not null and "design"."session_leases"."epoch" > 0))
);
--> statement-breakpoint
CREATE TABLE "design"."versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"session_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"branch" text NOT NULL,
	"commit" text NOT NULL,
	"note" text NOT NULL,
	"bundle_blob" text NOT NULL,
	"spec_blob" text NOT NULL,
	"covers" jsonb NOT NULL,
	"screenshots" jsonb NOT NULL,
	"plan_session_id" uuid NOT NULL,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "versions_planSessionId_unique" UNIQUE("plan_session_id"),
	CONSTRAINT "versions_sessionId_number_unique" UNIQUE("session_id","number"),
	CONSTRAINT "design_version_number" CHECK ("design"."versions"."number" > 0)
);
--> statement-breakpoint
CREATE TABLE "design"."sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project" text NOT NULL,
	"title" text NOT NULL,
	"branch" text NOT NULL,
	"designer" text NOT NULL,
	"components" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"runner" text,
	"agent_session_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sessions_branch_unique" UNIQUE("branch")
);
--> statement-breakpoint
CREATE TABLE "design"."turns" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"session_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"runner" text,
	"epoch" integer,
	"commit" text,
	"steps" integer DEFAULT 0 NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	"build" jsonb,
	"touched" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"transcript_blob" text,
	"outcome" jsonb,
	"bundle_blob" text,
	"manifest" jsonb,
	CONSTRAINT "turns_sessionId_number_unique" UNIQUE("session_id","number"),
	CONSTRAINT "turns_sessionId_id_unique" UNIQUE("session_id","id"),
	CONSTRAINT "design_turn_number" CHECK ("design"."turns"."number" > 0),
	CONSTRAINT "design_preview_bundle" CHECK ("design"."turns"."status" <> 'built' or ("design"."turns"."bundle_blob" is not null and "design"."turns"."manifest" is not null and "design"."turns"."commit" is not null))
);
--> statement-breakpoint
ALTER TABLE "design"."catalog_builds" ADD CONSTRAINT "catalog_builds_project_projects_key_fk" FOREIGN KEY ("project") REFERENCES "design"."projects"("key") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "design"."messages" ADD CONSTRAINT "messages_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "design"."sessions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "design"."messages" ADD CONSTRAINT "messages_session_id_turn_id_turns_session_id_id_fk" FOREIGN KEY ("session_id","turn_id") REFERENCES "design"."turns"("session_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "design"."session_leases" ADD CONSTRAINT "session_leases_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "design"."sessions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "design"."session_leases" ADD CONSTRAINT "session_leases_session_id_turn_id_turns_session_id_id_fk" FOREIGN KEY ("session_id","turn_id") REFERENCES "design"."turns"("session_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "design"."versions" ADD CONSTRAINT "versions_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "design"."sessions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "design"."sessions" ADD CONSTRAINT "sessions_project_projects_key_fk" FOREIGN KEY ("project") REFERENCES "design"."projects"("key") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "design"."turns" ADD CONSTRAINT "turns_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "design"."sessions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "catalog_builds_project_finished_at_index" ON "design"."catalog_builds" USING btree ("project","finished_at");--> statement-breakpoint
CREATE UNIQUE INDEX "catalog_builds_active" ON "design"."catalog_builds" USING btree ("project","status") WHERE "design"."catalog_builds"."status" in ('queued', 'building');--> statement-breakpoint
CREATE INDEX "messages_session_id_created_at_index" ON "design"."messages" USING btree ("session_id","created_at");--> statement-breakpoint
CREATE INDEX "sessions_project_updated_at_index" ON "design"."sessions" USING btree ("project","updated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "design_active_turn" ON "design"."turns" USING btree ("session_id") WHERE "design"."turns"."status" in ('queued', 'running', 'rebuilding');