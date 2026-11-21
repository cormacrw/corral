-- Reins runs its own agent turns (D36, docs/reins.md steps 4 and 5): Plan's
-- tables become Reins' conversations and messages, with its turns and its
-- agent. Factory's PM runs stay in factory.runs as history.
ALTER TABLE "reins"."plan_sessions" RENAME TO "conversations";--> statement-breakpoint
ALTER TABLE "reins"."plan_messages" RENAME TO "messages";--> statement-breakpoint
ALTER INDEX "reins"."plan_sessions_project_id_updated_at_index" RENAME TO "conversations_project_id_updated_at_index";--> statement-breakpoint
ALTER INDEX "reins"."plan_messages_session_id_created_at_index" RENAME TO "messages_session_id_created_at_index";--> statement-breakpoint
ALTER INDEX "reins"."plan_messages_run_id_index" RENAME TO "messages_run_id_index";--> statement-breakpoint
ALTER TABLE "reins"."conversations" RENAME CONSTRAINT "plan_sessions_parent_session_id_plan_sessions_id_fk" TO "conversations_parent_session_id_conversations_id_fk";--> statement-breakpoint
ALTER TABLE "reins"."conversations" RENAME CONSTRAINT "plan_sessions_project_id_projects_id_fk" TO "conversations_project_id_projects_id_fk";--> statement-breakpoint
ALTER TABLE "reins"."messages" RENAME CONSTRAINT "plan_messages_sender_session_id_plan_sessions_id_fk" TO "messages_sender_session_id_conversations_id_fk";--> statement-breakpoint
ALTER TABLE "reins"."messages" RENAME CONSTRAINT "plan_messages_session_id_plan_sessions_id_fk" TO "messages_session_id_conversations_id_fk";--> statement-breakpoint
ALTER TABLE "reins"."messages" RENAME CONSTRAINT "plan_messages_plan_id_plans_id_fk" TO "messages_plan_id_plans_id_fk";--> statement-breakpoint
ALTER TABLE "reins"."messages" RENAME CONSTRAINT "plan_messages_role_kind" TO "messages_role_kind";--> statement-breakpoint
ALTER TABLE "reins"."messages" RENAME CONSTRAINT "plan_messages_question_fields" TO "messages_question_fields";--> statement-breakpoint
-- A message's turn is Reins' now, or a Factory run from before: no foreign key
ALTER TABLE "reins"."messages" DROP CONSTRAINT "plan_messages_run_id_runs_id_fk";--> statement-breakpoint
ALTER TABLE "factory"."plans" RENAME CONSTRAINT "plans_session_id_plan_sessions_id_fk" TO "plans_session_id_conversations_id_fk";--> statement-breakpoint
ALTER TABLE "factory"."runs" RENAME CONSTRAINT "runs_plan_session_id_plan_sessions_id_fk" TO "runs_plan_session_id_conversations_id_fk";--> statement-breakpoint
ALTER TABLE "factory"."design_versions" RENAME CONSTRAINT "design_versions_plan_session_id_plan_sessions_id_fk" TO "design_versions_plan_session_id_conversations_id_fk";--> statement-breakpoint
CREATE TABLE "reins"."turns" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conversation_id" uuid NOT NULL,
	"state" text DEFAULT 'queued' NOT NULL,
	"runner_id" text,
	"runner_name" text,
	"epoch" integer DEFAULT 1 NOT NULL,
	"agent_session_id" text,
	"runtime" text NOT NULL,
	"model" text,
	"prompt" text,
	"fallback_prompt" text,
	"lease_expires_at" timestamp with time zone,
	"exit" jsonb,
	"error" text,
	"timings" jsonb,
	"usage" jsonb,
	"events" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	CONSTRAINT "turns_state" CHECK ("reins"."turns"."state" in ('queued', 'running', 'ended')),
	CONSTRAINT "turns_ended_at_matches_state" CHECK (("reins"."turns"."state" = 'ended') = ("reins"."turns"."ended_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "reins"."turns" ADD CONSTRAINT "turns_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "reins"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "turns_conversation_id_created_at_index" ON "reins"."turns" USING btree ("conversation_id","created_at");--> statement-breakpoint
CREATE INDEX "turns_live_index" ON "reins"."turns" USING btree ("state") WHERE "reins"."turns"."state" <> 'ended';--> statement-breakpoint
CREATE TABLE "reins"."agent" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"runtime" text DEFAULT 'claude-code' NOT NULL,
	"model" text,
	"paused" boolean DEFAULT false NOT NULL,
	"paused_until" timestamp with time zone,
	"avatar_blob" text,
	"avatar_content_type" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_avatar_paired" CHECK (("reins"."agent"."avatar_blob" is null) = ("reins"."agent"."avatar_content_type" is null))
);
--> statement-breakpoint
-- Juno, as Factory's PM agent was
INSERT INTO "reins"."agent" ("name", "runtime", "paused", "paused_until", "avatar_blob", "avatar_content_type", "created_at")
SELECT "name", "runtime", "paused", "paused_until", "avatar_blob", "avatar_content_type", "created_at"
FROM "factory"."agents" WHERE "role" = 'pm' ORDER BY "created_at" LIMIT 1;--> statement-breakpoint
-- Factory no longer drives PM runs: a waiting or live one ends here. Its
-- conversation keeps every message; the human sends the next one to Reins.
UPDATE "factory"."runs" SET "state" = 'interrupted', "ended_at" = now(), "lease_expires_at" = NULL,
  "error" = 'Interrupted when Reins took over agent turns from Factory (D36)'
WHERE "role" = 'pm' AND "state" IN ('queued', 'running');--> statement-breakpoint
ALTER TABLE "factory"."runs" DROP COLUMN "pm_job";--> statement-breakpoint
-- The project triggers of migration 0060 read the renamed table
CREATE OR REPLACE FUNCTION "public"."plans_session_same_project"() RETURNS trigger AS $$
DECLARE
  session_project uuid;
BEGIN
  SELECT project_id INTO session_project FROM conversations WHERE id = NEW.session_id FOR SHARE;
  IF session_project IS NOT NULL AND session_project <> NEW.project_id THEN
    RAISE EXCEPTION 'plan % (project %) is in session % of project %', NEW.id, NEW.project_id, NEW.session_id, session_project
      USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'plans_session_same_project_fk';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql SET search_path = factory, reins, corral, public;
