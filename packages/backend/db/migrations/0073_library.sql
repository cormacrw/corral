CREATE SCHEMA "library";
--> statement-breakpoint
CREATE TABLE "library"."items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source_id" uuid NOT NULL,
	"external_id" text NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"url" text,
	"state" text,
	"payload" jsonb NOT NULL,
	"content_hash" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"note" text,
	"staged_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "library"."page_revisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"page_id" uuid,
	"path" text NOT NULL,
	"revision" integer NOT NULL,
	"title" text NOT NULL,
	"summary" text NOT NULL,
	"sections" jsonb NOT NULL,
	"change" text NOT NULL,
	"reason" text NOT NULL,
	"turn_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "library"."pages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"path" text NOT NULL,
	"title" text NOT NULL,
	"summary" text NOT NULL,
	"sections" jsonb NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pages_path_unique" UNIQUE("path")
);
--> statement-breakpoint
CREATE TABLE "library"."reads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"caller" jsonb NOT NULL,
	"session" text NOT NULL,
	"tool" text NOT NULL,
	"query" text,
	"path" text,
	"results" jsonb NOT NULL,
	"ok" boolean NOT NULL,
	"helpful" boolean,
	"note" text,
	"ms" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "library"."sources" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"repository" text NOT NULL,
	"branch" text NOT NULL,
	"cursor" jsonb,
	"last_synced_at" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "library"."turns" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"state" text NOT NULL,
	"runner_id" text NOT NULL,
	"epoch" integer NOT NULL,
	"repository" text NOT NULL,
	"item_count" integer NOT NULL,
	"agent_session_id" text,
	"summary" text,
	"error" text,
	"exit" jsonb,
	"events" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "library"."items" ADD CONSTRAINT "items_source_id_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "library"."sources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "library"."page_revisions" ADD CONSTRAINT "page_revisions_page_id_pages_id_fk" FOREIGN KEY ("page_id") REFERENCES "library"."pages"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "items_source_id_external_id_index" ON "library"."items" USING btree ("source_id","external_id");--> statement-breakpoint
CREATE INDEX "items_status_staged_at_index" ON "library"."items" USING btree ("status","staged_at");--> statement-breakpoint
CREATE INDEX "page_revisions_page_id_revision_index" ON "library"."page_revisions" USING btree ("page_id","revision");--> statement-breakpoint
CREATE INDEX "reads_created_at_index" ON "library"."reads" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "reads_session_index" ON "library"."reads" USING btree ("session");--> statement-breakpoint
CREATE UNIQUE INDEX "sources_kind_repository_index" ON "library"."sources" USING btree ("kind","repository");--> statement-breakpoint
CREATE INDEX "turns_state_index" ON "library"."turns" USING btree ("state");