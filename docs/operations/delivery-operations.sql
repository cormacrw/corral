-- READ ONLY. What each parent task's writer lock is doing, for docs/operations/pr-free-subtasks.md.
-- Lists active operations and those that failed in the last day, newest first.
-- A parent's delivery is its own tasks row (migration 0075); an unlisted parent
-- has no number, so its one subtask names it.
SELECT p.slug AS project, d.title AS parent, p.prefix || '-' || d.number AS parent_ref,
       o.kind, o.state, o.error,
       o.expected_target_sha, o.onto_sha, o.result_head_sha, o.runner_id, o.push_attempts,
       o.conflict_files, o.fix, p.prefix || '-' || s.number AS subtask,
       d.delivery_review_state, d.delivery_sync_error, o.created_at, o.updated_at
FROM task_integration_operations o
JOIN tasks d ON d.id = o.parent_id
JOIN projects p ON p.id = d.project_id
LEFT JOIN task_submissions ts ON ts.id = o.submission_id
LEFT JOIN tasks s ON s.id = ts.task_id
WHERE o.state IN ('pending', 'running', 'reconciling')
   OR (o.state = 'failed' AND o.updated_at > now() - interval '1 day')
ORDER BY o.updated_at DESC;
