CREATE TABLE "factory"."pm_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid,
	"session_id" uuid,
	"run_id" uuid NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"read_at" timestamp with time zone,
	"dismissed_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "factory"."pm_messages" ADD CONSTRAINT "pm_messages_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "factory"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "factory"."pm_messages" ADD CONSTRAINT "pm_messages_session_id_conversations_id_fk" FOREIGN KEY ("session_id") REFERENCES "reins"."conversations"("id") ON DELETE set null ON UPDATE no action;