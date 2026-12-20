ALTER TABLE "factory"."tasks" ADD COLUMN "rework_reason" text;--> statement-breakpoint
-- A stopped author's retry remains stopped after the move to Ready.
UPDATE factory.tasks
SET retry_stop = jsonb_set(retry_stop, '{status}', '"ready"')
WHERE retry_stop->>'status' = 'in_progress';
--> statement-breakpoint
UPDATE factory.tasks t
SET status = 'ready',
    rework_reason = CASE
      WHEN rebase_only THEN 'base_conflict'
      WHEN ci_fix IS NOT NULL THEN 'ci_failed'
      ELSE COALESCE((
        SELECT coalesce(detail->'event'->>'type', detail->>'event')
        FROM factory.audit_log
        WHERE task_id = t.id AND action = 'task.transition'
          AND coalesce(detail->'event'->>'type', detail->>'event')
              IN ('human_request_changes', 'changes_requested', 'base_conflict', 'ci_failed')
        ORDER BY created_at DESC, id DESC LIMIT 1
      ), CASE WHEN review_rounds > 0 THEN 'changes_requested' END)
    END
WHERE status = 'in_progress' AND lease_run_id IS NULL;
