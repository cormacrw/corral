ALTER TABLE "factory"."task_design_pins" ALTER COLUMN "design_version_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "factory"."task_design_pins" ADD COLUMN "session_id" uuid;--> statement-breakpoint
ALTER TABLE "factory"."task_design_pins" ADD COLUMN "session_version_id" uuid;--> statement-breakpoint
ALTER TABLE "factory"."task_design_pins" ADD COLUMN "session_version" integer;--> statement-breakpoint
ALTER TABLE "factory"."task_design_pins" ADD COLUMN "components" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
CREATE INDEX "task_design_pins_session_id_index" ON "factory"."task_design_pins" USING btree ("session_id");