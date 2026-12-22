CREATE TABLE "factory"."design_session_heads" (
	"session_id" uuid PRIMARY KEY NOT NULL,
	"title" text NOT NULL,
	"latest_version" integer NOT NULL,
	"components" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "factory"."task_design_pins" ALTER COLUMN "design_version_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "factory"."task_design_pins" ADD COLUMN "session_id" uuid;--> statement-breakpoint
ALTER TABLE "factory"."task_design_pins" ADD COLUMN "session_version_id" uuid;--> statement-breakpoint
ALTER TABLE "factory"."task_design_pins" ADD COLUMN "session_version" integer;--> statement-breakpoint
ALTER TABLE "factory"."task_design_pins" ADD COLUMN "components" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "factory"."task_design_pins" ADD COLUMN "session_branch" text;--> statement-breakpoint
ALTER TABLE "factory"."task_design_pins" ADD COLUMN "session_commit" text;--> statement-breakpoint
CREATE INDEX "task_design_pins_session_id_index" ON "factory"."task_design_pins" USING btree ("session_id");--> statement-breakpoint
ALTER TABLE "factory"."task_design_pins" ADD CONSTRAINT "task_design_pin_kind" CHECK (("factory"."task_design_pins"."design_version_id" is null) <> ("factory"."task_design_pins"."session_id" is null) and ("factory"."task_design_pins"."session_id" is null or ("factory"."task_design_pins"."session_version_id" is not null and "factory"."task_design_pins"."session_version" is not null)));