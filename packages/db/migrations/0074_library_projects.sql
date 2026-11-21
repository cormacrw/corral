CREATE TABLE "library"."projects" (
	"key" text PRIMARY KEY NOT NULL,
	"repository" text NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "projects_repository_unique" UNIQUE("repository")
);
--> statement-breakpoint
ALTER TABLE "library"."pages" DROP CONSTRAINT "pages_path_unique";--> statement-breakpoint
ALTER TABLE "library"."page_revisions" ADD COLUMN "project" text;--> statement-breakpoint
ALTER TABLE "library"."pages" ADD COLUMN "project" text;--> statement-breakpoint
ALTER TABLE "library"."reads" ADD COLUMN "project" text;--> statement-breakpoint
ALTER TABLE "library"."pages" ADD CONSTRAINT "pages_project_projects_key_fk" FOREIGN KEY ("project") REFERENCES "library"."projects"("key") ON DELETE no action ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "library"."pages" ADD CONSTRAINT "pages_project_path_unique" UNIQUE NULLS NOT DISTINCT("project","path");--> statement-breakpoint
-- A project for each repository the Library already reads, keyed by its name
-- (owner-name where two share one), as Sources.add keys new ones
INSERT INTO "library"."projects" ("key", "repository", "name")
SELECT
  CASE WHEN count(*) OVER (PARTITION BY lower(split_part(repository, '/', 2))) > 1
    THEN regexp_replace(lower(replace(repository, '/', '-')), '[^a-z0-9-]+', '-', 'g')
    ELSE regexp_replace(lower(split_part(repository, '/', 2)), '[^a-z0-9-]+', '-', 'g') END,
  repository,
  split_part(repository, '/', 2)
FROM (SELECT DISTINCT repository FROM "library"."sources") AS repositories
ON CONFLICT DO NOTHING;--> statement-breakpoint
-- Pages written before projects existed came from the only repository, when
-- there was one: they're its project's. With several, they stay top-level for
-- the librarian to file.
UPDATE "library"."pages" SET "project" = (SELECT "key" FROM "library"."projects")
WHERE (SELECT count(*) FROM "library"."projects") = 1;--> statement-breakpoint
UPDATE "library"."page_revisions" SET "project" = (SELECT "key" FROM "library"."projects")
WHERE (SELECT count(*) FROM "library"."projects") = 1;--> statement-breakpoint
UPDATE "library"."reads" SET "project" = (SELECT "key" FROM "library"."projects")
WHERE "path" IS NOT NULL AND (SELECT count(*) FROM "library"."projects") = 1;
