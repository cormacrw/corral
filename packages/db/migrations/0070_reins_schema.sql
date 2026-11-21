-- Factory's Plan is now Reins, an app of its own (D36)
ALTER SCHEMA "plan" RENAME TO "reins";--> statement-breakpoint
ALTER FUNCTION "public"."plans_session_same_project"() SET search_path = factory, reins, corral, public;--> statement-breakpoint
ALTER FUNCTION "public"."plan_sessions_keep_plans_project"() SET search_path = factory, reins, corral, public;
