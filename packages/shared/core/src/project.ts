// Project settings (D13, design/project-settings.md)

// Each project's task ID prefix: 2–5 letters, unique across projects
export const PROJECT_PREFIX_PATTERN = /^[A-Z]{2,5}$/
export const PROJECT_PREFIX_HINT = 'Use 2–5 letters, A–Z.'

export const MERGE_METHODS = ['squash', 'merge', 'rebase'] as const
export type MergeMethod = typeof MERGE_METHODS[number]

// How a parent task's subtasks reach the target branch (D27): through the
// parent's branch and one PR the human reviews as a whole (`parent`), or each
// straight into the target branch with its own PR (`direct`). `each_task`,
// where the human also reviewed every subtask, is retired: it's stored only
// on merged parents, and nothing accepts it.
export const REVIEW_MODES = ['parent', 'each_task', 'direct'] as const
export type ReviewMode = typeof REVIEW_MODES[number]

// The review modes a project, a task or a plan may choose
export const REVIEW_MODE_CHOICES = ['parent', 'direct'] as const satisfies readonly ReviewMode[]
export type ReviewModeChoice = typeof REVIEW_MODE_CHOICES[number]

// Where a parent task's PR is in its review (D27); null until it opens
export const DELIVERY_REVIEW_STATES = ['open', 'in_review', 'human_review', 'changes_requested', 'ready_to_merge', 'merged'] as const
export type DeliveryReviewState = typeof DELIVERY_REVIEW_STATES[number]
