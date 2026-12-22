CREATE TABLE "design"."version_tasks" (
	"version_id" uuid NOT NULL,
	"ref" text NOT NULL,
	"title" text NOT NULL,
	"status" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "version_tasks_version_id_ref_pk" PRIMARY KEY("version_id","ref")
);
--> statement-breakpoint
ALTER TABLE "design"."version_tasks" ADD CONSTRAINT "version_tasks_version_id_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "design"."versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "version_tasks_ref_index" ON "design"."version_tasks" USING btree ("ref");