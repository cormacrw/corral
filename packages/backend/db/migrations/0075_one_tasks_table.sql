-- One tasks table (D31). A task's delivery (its branch, its PR into the target
-- branch and where that PR is in review) moves from the old delivery table
-- onto the parent task's own row, and subtasks point at their parent task
-- through tasks.parent_id. Every delivery becomes a parent row: the parent it
-- already had, or, for one task delivering alone, an unlisted parent with no
-- number, which people see as that task until a second subtask gives it one.
-- Every id that named a delivery is rewritten to its parent task's id, in
-- columns, plan revisions, audit history and Inbox read state.
CREATE TYPE "factory"."review_mode" AS ENUM('parent', 'each_task', 'direct');--> statement-breakpoint
CREATE TYPE "factory"."delivery_review_state" AS ENUM('open', 'in_review', 'human_review', 'changes_requested', 'ready_to_merge', 'merged');--> statement-breakpoint
ALTER TABLE "factory"."tasks" ALTER COLUMN "number" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "factory"."tasks" ADD COLUMN "parent_id" uuid;--> statement-breakpoint
ALTER TABLE "factory"."tasks" ADD COLUMN "delivery_review_mode" "factory"."review_mode";--> statement-breakpoint
ALTER TABLE "factory"."tasks" ADD COLUMN "delivery_branch" text;--> statement-breakpoint
ALTER TABLE "factory"."tasks" ADD COLUMN "delivery_pr_number" integer;--> statement-breakpoint
ALTER TABLE "factory"."tasks" ADD COLUMN "delivery_pr_head_sha" text;--> statement-breakpoint
ALTER TABLE "factory"."tasks" ADD COLUMN "delivery_approved_head_sha" text;--> statement-breakpoint
ALTER TABLE "factory"."tasks" ADD COLUMN "delivery_approved_base_sha" text;--> statement-breakpoint
ALTER TABLE "factory"."tasks" ADD COLUMN "delivery_review_state" "factory"."delivery_review_state";--> statement-breakpoint
ALTER TABLE "factory"."tasks" ADD COLUMN "delivery_sync_error" text;--> statement-breakpoint
ALTER TABLE "factory"."tasks" ADD COLUMN "delivery_sync_retried_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "factory"."tasks" ADD COLUMN "delivery_merge_commit_sha" text;--> statement-breakpoint
ALTER TABLE "factory"."tasks" ADD COLUMN "delivery_merged_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "factory"."tasks" ADD COLUMN "delivery_updated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "factory"."projects" ADD COLUMN "default_review_mode" "factory"."review_mode" DEFAULT 'parent' NOT NULL;--> statement-breakpoint
UPDATE "factory"."projects" SET "default_review_mode" = (CASE "epic_review_mode_default"::text WHEN 'epic' THEN 'parent' ELSE "epic_review_mode_default"::text END)::"factory"."review_mode";--> statement-breakpoint
-- Each old delivery and the parent task that now carries it
CREATE TABLE "factory"."delivery_parent_map" ("old_id" uuid PRIMARY KEY, "parent_id" uuid NOT NULL);--> statement-breakpoint
INSERT INTO "factory"."delivery_parent_map" ("old_id", "parent_id")
SELECT "id", coalesce("task_id", gen_random_uuid()) FROM "factory"."epics";--> statement-breakpoint
-- A delivery with no task row of its own gets an unlisted parent. Its Markdown
-- description becomes one paragraph of rich text, which a later edit replaces.
INSERT INTO "factory"."tasks" ("id", "project_id", "number", "title", "description", "status", "priority", "type", "created_by", "created_at", "updated_at")
SELECT m."parent_id", e."project_id", NULL, e."title",
  CASE WHEN btrim(e."description") = '' THEN NULL
    ELSE jsonb_build_object('type', 'doc', 'content', jsonb_build_array(jsonb_build_object('type', 'paragraph', 'content', jsonb_build_array(jsonb_build_object('type', 'text', 'text', e."description"))))) END,
  'parent', e."priority", 'task', e."created_by", e."created_at", e."updated_at"
FROM "factory"."epics" e JOIN "factory"."delivery_parent_map" m ON m."old_id" = e."id"
WHERE e."task_id" IS NULL;--> statement-breakpoint
UPDATE "factory"."tasks" t SET
  "delivery_review_mode" = (CASE e."review_mode"::text WHEN 'epic' THEN 'parent' ELSE e."review_mode"::text END)::"factory"."review_mode",
  "delivery_branch" = e."branch",
  "delivery_pr_number" = e."pr_number",
  "delivery_pr_head_sha" = e."pr_head_sha",
  "delivery_approved_head_sha" = e."approved_head_sha",
  "delivery_approved_base_sha" = e."approved_base_sha",
  "delivery_review_state" = e."review_state"::text::"factory"."delivery_review_state",
  "delivery_sync_error" = e."sync_error",
  "delivery_sync_retried_at" = e."sync_retried_at",
  "delivery_merge_commit_sha" = e."merge_commit_sha",
  "delivery_merged_at" = e."merged_at",
  "delivery_updated_at" = e."updated_at"
FROM "factory"."epics" e JOIN "factory"."delivery_parent_map" m ON m."old_id" = e."id"
WHERE t."id" = m."parent_id";--> statement-breakpoint
-- A parent that had lost its delivery gets the project's default mode
UPDATE "factory"."tasks" t SET "delivery_review_mode" = p."default_review_mode", "delivery_updated_at" = t."updated_at"
FROM "factory"."projects" p
WHERE p."id" = t."project_id" AND t."status" = 'parent' AND t."delivery_review_mode" IS NULL;--> statement-breakpoint
UPDATE "factory"."tasks" t SET "parent_id" = m."parent_id"
FROM "factory"."delivery_parent_map" m
WHERE t."epic_id" = m."old_id" AND t."id" <> m."parent_id";--> statement-breakpoint
ALTER TABLE "factory"."runs" ADD COLUMN "parent_id" uuid;--> statement-breakpoint
UPDATE "factory"."runs" r SET "parent_id" = m."parent_id" FROM "factory"."delivery_parent_map" m WHERE r."epic_id" = m."old_id";--> statement-breakpoint
ALTER TABLE "factory"."plans" ADD COLUMN "parent_id" uuid;--> statement-breakpoint
UPDATE "factory"."plans" p SET "parent_id" = m."parent_id" FROM "factory"."delivery_parent_map" m WHERE p."epic_id" = m."old_id";--> statement-breakpoint
ALTER TABLE "factory"."task_integration_operations" ADD COLUMN "parent_id" uuid;--> statement-breakpoint
UPDATE "factory"."task_integration_operations" o SET "parent_id" = m."parent_id" FROM "factory"."delivery_parent_map" m WHERE o."epic_id" = m."old_id";--> statement-breakpoint
ALTER TABLE "factory"."task_integration_operations" ALTER COLUMN "parent_id" SET NOT NULL;--> statement-breakpoint
CREATE TABLE "factory"."delivery_dependencies" (
	"project_id" uuid NOT NULL,
	"parent_id" uuid NOT NULL,
	"depends_on_parent_id" uuid NOT NULL,
	CONSTRAINT "delivery_dependencies_parent_id_depends_on_parent_id_pk" PRIMARY KEY("parent_id","depends_on_parent_id"),
	CONSTRAINT "delivery_dependencies_not_self" CHECK ("factory"."delivery_dependencies"."parent_id" <> "factory"."delivery_dependencies"."depends_on_parent_id")
);
--> statement-breakpoint
INSERT INTO "factory"."delivery_dependencies" ("project_id", "parent_id", "depends_on_parent_id")
SELECT d."project_id", a."parent_id", b."parent_id"
FROM "factory"."epic_dependencies" d
JOIN "factory"."delivery_parent_map" a ON a."old_id" = d."epic_id"
JOIN "factory"."delivery_parent_map" b ON b."old_id" = d."depends_on_epic_id";--> statement-breakpoint
CREATE TABLE "factory"."plan_deliveries" (
	"depends_on" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"plan_id" uuid NOT NULL,
	"parent_id" uuid,
	"key" text NOT NULL,
	"position" integer NOT NULL,
	CONSTRAINT "plan_deliveries_plan_id_key_pk" PRIMARY KEY("plan_id","key")
);
--> statement-breakpoint
INSERT INTO "factory"."plan_deliveries" ("depends_on", "plan_id", "parent_id", "key", "position")
SELECT pe."depends_on", pe."plan_id", m."parent_id", pe."key", pe."position"
FROM "factory"."plan_epics" pe LEFT JOIN "factory"."delivery_parent_map" m ON m."old_id" = pe."epic_id";--> statement-breakpoint
CREATE TABLE "factory"."delivery_review_rounds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"parent_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"reviewer_id" uuid NOT NULL,
	"round" integer NOT NULL,
	"head_sha" text NOT NULL,
	"verdict" "factory"."review_verdict" NOT NULL,
	"summary" text NOT NULL,
	"findings" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "delivery_review_round_positive" CHECK ("factory"."delivery_review_rounds"."round" > 0)
);
--> statement-breakpoint
INSERT INTO "factory"."delivery_review_rounds" ("id", "parent_id", "run_id", "reviewer_id", "round", "head_sha", "verdict", "summary", "findings", "created_at")
SELECT r."id", m."parent_id", r."run_id", r."reviewer_id", r."round", r."head_sha", r."verdict", r."summary", r."findings", r."created_at"
FROM "factory"."epic_review_rounds" r JOIN "factory"."delivery_parent_map" m ON m."old_id" = r."epic_id";--> statement-breakpoint
-- Stored JSON and keys that named a delivery: its id becomes the parent's, and
-- the old names become the new ones
DO $$
DECLARE m record;
BEGIN
  FOR m IN SELECT "old_id"::text AS old_id, "parent_id"::text AS parent_id FROM "factory"."delivery_parent_map" WHERE "old_id" <> "parent_id" LOOP
    UPDATE "factory"."audit_log" SET "detail" = replace("detail"::text, m.old_id, m.parent_id)::jsonb WHERE "detail"::text LIKE '%' || m.old_id || '%';
    UPDATE "factory"."plan_tasks" SET "revision" = replace("revision"::text, m.old_id, m.parent_id)::jsonb WHERE "revision"::text LIKE '%' || m.old_id || '%';
    UPDATE "factory"."inbox_reads" SET "key" = replace("key", m.old_id, m.parent_id) WHERE "key" LIKE '%' || m.old_id || '%';
    UPDATE "factory"."inbox_messages" SET "arrival" = replace("arrival", m.old_id, m.parent_id) WHERE "arrival" LIKE '%' || m.old_id || '%';
  END LOOP;
END $$;--> statement-breakpoint
UPDATE "factory"."audit_log" SET "action" = 'delivery.' || substr("action", 6) WHERE "action" LIKE 'epic.%';--> statement-breakpoint
UPDATE "factory"."audit_log" SET "detail" = replace(replace("detail"::text, '"epicId"', '"parentId"'), '"epicIds"', '"parentIds"')::jsonb WHERE "detail"::text LIKE '%"epicId%';--> statement-breakpoint
UPDATE "factory"."plan_tasks" SET "revision" = replace("revision"::text, '"epicId"', '"parentId"')::jsonb WHERE "revision"::text LIKE '%"epicId"%';--> statement-breakpoint
UPDATE "factory"."inbox_reads" SET "key" = replace("key", 'epic_', 'delivery_') WHERE "key" LIKE '%epic\_%';--> statement-breakpoint
UPDATE "factory"."inbox_messages" SET "arrival" = replace("arrival", 'epic_', 'delivery_') WHERE "arrival" LIKE '%epic\_%';--> statement-breakpoint
ALTER TABLE "factory"."runs" DROP CONSTRAINT "runs_task_unless_pm";--> statement-breakpoint
ALTER TABLE "factory"."runs" DROP CONSTRAINT "runs_role_context";--> statement-breakpoint
ALTER TABLE "factory"."tasks" DROP CONSTRAINT "tasks_integration_protocol";--> statement-breakpoint
ALTER TABLE "factory"."tasks" DROP CONSTRAINT "tasks_parent_shape";--> statement-breakpoint
ALTER TABLE "factory"."plans" DROP CONSTRAINT "plans_epic_id_epics_id_fk";--> statement-breakpoint
ALTER TABLE "factory"."runs" DROP CONSTRAINT "runs_epic_id_epics_id_fk";--> statement-breakpoint
ALTER TABLE "factory"."tasks" DROP CONSTRAINT "tasks_epic_same_project_fk";--> statement-breakpoint
ALTER TABLE "factory"."task_integration_operations" DROP CONSTRAINT "task_integration_operations_epic_id_epics_id_fk";--> statement-breakpoint
DROP INDEX "factory"."runs_epic_id_index";--> statement-breakpoint
DROP INDEX "factory"."tasks_epic_id_index";--> statement-breakpoint
DROP INDEX "factory"."task_integration_one_active_per_epic";--> statement-breakpoint
DROP TABLE "factory"."epic_dependencies" CASCADE;--> statement-breakpoint
DROP TABLE "factory"."plan_epics" CASCADE;--> statement-breakpoint
DROP TABLE "factory"."epic_review_rounds" CASCADE;--> statement-breakpoint
DROP TABLE "factory"."epics" CASCADE;--> statement-breakpoint
DROP TABLE "factory"."delivery_parent_map";--> statement-breakpoint
ALTER TABLE "factory"."plans" DROP COLUMN "epic_id";--> statement-breakpoint
ALTER TABLE "factory"."projects" DROP COLUMN "epic_review_mode_default";--> statement-breakpoint
ALTER TABLE "factory"."runs" DROP COLUMN "epic_id";--> statement-breakpoint
ALTER TABLE "factory"."tasks" DROP COLUMN "epic_id";--> statement-breakpoint
ALTER TABLE "factory"."task_integration_operations" DROP COLUMN "epic_id";--> statement-breakpoint
DROP TYPE "factory"."epic_review_mode";--> statement-breakpoint
DROP TYPE "factory"."epic_review_state";--> statement-breakpoint
ALTER TABLE "factory"."delivery_dependencies" ADD CONSTRAINT "delivery_dependencies_parent_same_project_fk" FOREIGN KEY ("project_id","parent_id") REFERENCES "factory"."tasks"("project_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "factory"."delivery_dependencies" ADD CONSTRAINT "delivery_dependencies_depends_on_same_project_fk" FOREIGN KEY ("project_id","depends_on_parent_id") REFERENCES "factory"."tasks"("project_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "factory"."plan_deliveries" ADD CONSTRAINT "plan_deliveries_plan_id_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "factory"."plans"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "factory"."plan_deliveries" ADD CONSTRAINT "plan_deliveries_parent_id_tasks_id_fk" FOREIGN KEY ("parent_id") REFERENCES "factory"."tasks"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "factory"."delivery_review_rounds" ADD CONSTRAINT "delivery_review_rounds_parent_id_tasks_id_fk" FOREIGN KEY ("parent_id") REFERENCES "factory"."tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "factory"."delivery_review_rounds" ADD CONSTRAINT "delivery_review_rounds_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "factory"."runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "factory"."delivery_review_rounds" ADD CONSTRAINT "delivery_review_rounds_reviewer_id_agents_id_fk" FOREIGN KEY ("reviewer_id") REFERENCES "factory"."agents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "factory"."plans" ADD CONSTRAINT "plans_parent_id_tasks_id_fk" FOREIGN KEY ("parent_id") REFERENCES "factory"."tasks"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "factory"."runs" ADD CONSTRAINT "runs_parent_id_tasks_id_fk" FOREIGN KEY ("parent_id") REFERENCES "factory"."tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "factory"."tasks" ADD CONSTRAINT "tasks_parent_same_project_fk" FOREIGN KEY ("project_id","parent_id") REFERENCES "factory"."tasks"("project_id","id") ON DELETE SET NULL ("parent_id") ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "factory"."task_integration_operations" ADD CONSTRAINT "task_integration_operations_parent_id_tasks_id_fk" FOREIGN KEY ("parent_id") REFERENCES "factory"."tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "delivery_dependencies_depends_on_parent_id_index" ON "factory"."delivery_dependencies" USING btree ("depends_on_parent_id");--> statement-breakpoint
CREATE UNIQUE INDEX "delivery_review_rounds_parent_id_round_index" ON "factory"."delivery_review_rounds" USING btree ("parent_id","round");--> statement-breakpoint
CREATE UNIQUE INDEX "delivery_review_rounds_run_id_index" ON "factory"."delivery_review_rounds" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "runs_parent_id_index" ON "factory"."runs" USING btree ("parent_id");--> statement-breakpoint
CREATE INDEX "tasks_deliveries_index" ON "factory"."tasks" USING btree ("project_id") WHERE "factory"."tasks"."delivery_review_mode" is not null;--> statement-breakpoint
CREATE INDEX "tasks_parent_id_index" ON "factory"."tasks" USING btree ("parent_id");--> statement-breakpoint
CREATE UNIQUE INDEX "task_integration_one_active_per_delivery" ON "factory"."task_integration_operations" USING btree ("parent_id") WHERE "factory"."task_integration_operations"."state" in ('pending', 'running', 'reconciling');--> statement-breakpoint
ALTER TABLE "factory"."runs" ADD CONSTRAINT "runs_task_unless_pm" CHECK ("factory"."runs"."task_id" is not null or "factory"."runs"."role" = 'pm' or ("factory"."runs"."parent_id" is not null and "factory"."runs"."role" in ('reviewer', 'developer')));--> statement-breakpoint
ALTER TABLE "factory"."runs" ADD CONSTRAINT "runs_role_context" CHECK (case "factory"."runs"."role"::text
    when 'pm' then "factory"."runs"."parent_id" is null
    when 'designer' then "factory"."runs"."parent_id" is null
    else "factory"."runs"."task_id" is null or "factory"."runs"."parent_id" is null
  end);--> statement-breakpoint
ALTER TABLE "factory"."tasks" ADD CONSTRAINT "tasks_delivery_on_parent" CHECK ("factory"."tasks"."status" <> 'parent' or "factory"."tasks"."delivery_review_mode" is not null);--> statement-breakpoint
ALTER TABLE "factory"."tasks" ADD CONSTRAINT "tasks_number_unless_unlisted" CHECK ("factory"."tasks"."number" is not null or "factory"."tasks"."status" = 'parent');--> statement-breakpoint
ALTER TABLE "factory"."tasks" ADD CONSTRAINT "tasks_integration_protocol" CHECK ("factory"."tasks"."integration_protocol" >= 0 and ("factory"."tasks"."integration_protocol" = 0 or ("factory"."tasks"."pr_number" is null and "factory"."tasks"."parent_id" is not null and "factory"."tasks"."type"::text in ('task', 'bug'))));--> statement-breakpoint
ALTER TABLE "factory"."tasks" ADD CONSTRAINT "tasks_parent_shape" CHECK ("factory"."tasks"."status" <> 'parent' or ("factory"."tasks"."parent_id" is null and "factory"."tasks"."pr_number" is null and "factory"."tasks"."lease_run_id" is null));
