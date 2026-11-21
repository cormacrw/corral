-- One Corral database, a Postgres schema per app (D35). Everything that was in
-- public moves to its app's schema; Stable's machines arrive in their own.
CREATE SCHEMA IF NOT EXISTS "corral";--> statement-breakpoint
CREATE SCHEMA IF NOT EXISTS "factory";--> statement-breakpoint
CREATE SCHEMA IF NOT EXISTS "plan";--> statement-breakpoint
CREATE SCHEMA IF NOT EXISTS "stable";--> statement-breakpoint
ALTER TYPE "public"."agent_role" SET SCHEMA "factory";--> statement-breakpoint
ALTER TYPE "public"."deployment_notes_status" SET SCHEMA "factory";--> statement-breakpoint
ALTER TYPE "public"."design_version_status" SET SCHEMA "factory";--> statement-breakpoint
ALTER TYPE "public"."epic_review_mode" SET SCHEMA "factory";--> statement-breakpoint
ALTER TYPE "public"."epic_review_state" SET SCHEMA "factory";--> statement-breakpoint
ALTER TYPE "public"."evidence_kind" SET SCHEMA "factory";--> statement-breakpoint
ALTER TYPE "public"."merge_method" SET SCHEMA "factory";--> statement-breakpoint
ALTER TYPE "public"."plan_change" SET SCHEMA "factory";--> statement-breakpoint
ALTER TYPE "public"."plan_status" SET SCHEMA "factory";--> statement-breakpoint
ALTER TYPE "public"."review_verdict" SET SCHEMA "factory";--> statement-breakpoint
ALTER TYPE "public"."run_outcome" SET SCHEMA "factory";--> statement-breakpoint
ALTER TYPE "public"."run_state" SET SCHEMA "factory";--> statement-breakpoint
ALTER TYPE "public"."task_kind" SET SCHEMA "factory";--> statement-breakpoint
ALTER TYPE "public"."task_priority" SET SCHEMA "factory";--> statement-breakpoint
ALTER TYPE "public"."task_status" SET SCHEMA "factory";--> statement-breakpoint
ALTER TYPE "public"."task_type" SET SCHEMA "factory";--> statement-breakpoint
ALTER TABLE "public"."attachments" SET SCHEMA "factory";--> statement-breakpoint
ALTER TABLE "public"."deployments" SET SCHEMA "factory";--> statement-breakpoint
ALTER TABLE "public"."design_versions" SET SCHEMA "factory";--> statement-breakpoint
ALTER TABLE "public"."task_design_pins" SET SCHEMA "factory";--> statement-breakpoint
ALTER TABLE "public"."epic_dependencies" SET SCHEMA "factory";--> statement-breakpoint
ALTER TABLE "public"."epics" SET SCHEMA "factory";--> statement-breakpoint
ALTER TABLE "public"."plan_epics" SET SCHEMA "factory";--> statement-breakpoint
ALTER TABLE "public"."plan_messages" SET SCHEMA "plan";--> statement-breakpoint
ALTER TABLE "public"."plan_sessions" SET SCHEMA "plan";--> statement-breakpoint
ALTER TABLE "public"."plan_tasks" SET SCHEMA "factory";--> statement-breakpoint
ALTER TABLE "public"."plans" SET SCHEMA "factory";--> statement-breakpoint
ALTER TABLE "public"."projects" SET SCHEMA "factory";--> statement-breakpoint
ALTER TABLE "public"."epic_review_rounds" SET SCHEMA "factory";--> statement-breakpoint
ALTER TABLE "public"."evidence" SET SCHEMA "factory";--> statement-breakpoint
ALTER TABLE "public"."reviews" SET SCHEMA "factory";--> statement-breakpoint
ALTER TABLE "public"."agents" SET SCHEMA "factory";--> statement-breakpoint
ALTER TABLE "public"."runs" SET SCHEMA "factory";--> statement-breakpoint
ALTER TABLE "public"."audit_log" SET SCHEMA "factory";--> statement-breakpoint
ALTER TABLE "public"."settings" SET SCHEMA "factory";--> statement-breakpoint
ALTER TABLE "public"."acceptance_criteria" SET SCHEMA "factory";--> statement-breakpoint
ALTER TABLE "public"."comments" SET SCHEMA "factory";--> statement-breakpoint
ALTER TABLE "public"."task_dependencies" SET SCHEMA "factory";--> statement-breakpoint
ALTER TABLE "public"."tasks" SET SCHEMA "factory";--> statement-breakpoint
ALTER TABLE "public"."users" SET SCHEMA "corral";--> statement-breakpoint
ALTER TABLE "public"."inbox_messages" SET SCHEMA "factory";--> statement-breakpoint
ALTER TABLE "public"."inbox_reads" SET SCHEMA "factory";--> statement-breakpoint
ALTER TABLE "public"."task_integration_operations" SET SCHEMA "factory";--> statement-breakpoint
ALTER TABLE "public"."task_submissions" SET SCHEMA "factory";--> statement-breakpoint
ALTER TABLE "public"."perf_samples" SET SCHEMA "factory";--> statement-breakpoint
ALTER TABLE "public"."pull_request_guides" SET SCHEMA "factory";--> statement-breakpoint
-- The triggers from 0060 name tables unqualified; they find them whatever a session's search path
ALTER FUNCTION "public"."plans_session_same_project"() SET search_path = factory, plan, corral, public;--> statement-breakpoint
ALTER FUNCTION "public"."plan_sessions_keep_plans_project"() SET search_path = factory, plan, corral, public;--> statement-breakpoint
CREATE TABLE "stable"."join_tokens" (
	"hash" text PRIMARY KEY NOT NULL,
	"name" text,
	"expires_at" timestamp with time zone NOT NULL
);--> statement-breakpoint
CREATE TABLE "stable"."machines" (
	"runner_id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"credential_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "machines_credentialHash_unique" UNIQUE("credential_hash")
);--> statement-breakpoint
CREATE INDEX "join_tokens_expires_at_index" ON "stable"."join_tokens" USING btree ("expires_at");
