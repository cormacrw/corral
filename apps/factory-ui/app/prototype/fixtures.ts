import { DEFAULT_AGENT_RUNTIME, deliveryCounts, isOnBoard, isTaskDone, needsStatusReason, parentStage, type DeliveryRebaseDecision } from '@corral/core'
import corralThumbnail from '#layers/factory/app/assets/images/corral-thumbnail.svg'
import type {
  McpSettings,
  McpToken,
  Agent,
  AuditEntry,
  CliStatus,
  DeliveryHistoryEntry,
  Comment,
  TaskDesignVersion,
  Delivery,
  DeliveryActivityItem,
  DeliveryReview,
  DeliveryReviewTaskRow,
  Evidence,
  GlobalStatus,
  DeliveryFixRun,
  FlowMetrics,
  FlowMetricsQuery,
  Inbox,
  PmMessageItem,
  ReleaseNotesItem,
  PerfSummary,
  PerfWindow,
  Plan,
  Profile,
  Project,
  TaskInboxItem,
  PullRequestDetail,
  PullRequestFile,
  PullRequestStatus,
  RepoList,
  Review,
  Run,
  RunEvent,
  Task
} from '@corral/contracts'

// The prototype's data (D20, `pnpm prototype`): what the server would return,
// as plain objects of the contract types. Design agents edit or add to these
// so a screen shows the states they're designing; app/prototype/mock-api.ts
// serves them in place of /api. Nothing here reaches dev or production builds.

// An ISO time `minutes` before the page loaded, so the fixtures always look recent
const loadedAt = Date.now()
export function ago(minutes: number): string {
  return new Date(loadedAt - minutes * 60_000).toISOString()
}

export const profile: Profile = { id: 'user-1', name: 'Cormac', avatarUrl: null }

// Machines come from Stable's fixtures, so both modules show the same ones
export { runner } from '#layers/stable/app/prototype/fixtures'

export const status: GlobalStatus = { stopped: false, updating: false }

export const projects: Project[] = [
  {
    id: 'p-corral',
    name: 'Corral',
    slug: 'corral',
    prefix: 'COR',
    thumbnailUrl: corralThumbnail,
    thumbnailColor: '#14b8a6',
    nextTaskNumber: 13,
    repository: 'cormacrw/corral',
    defaultBranch: 'main',
    mergeMethod: 'squash',
    requiredChecks: ['lint', 'test'],
    paused: false,
    humanReviewDefault: false,
    defaultReviewMode: 'parent',
    reviewRoundCap: 3,
    failedRunCap: 3,
    createdAt: ago(60 * 24 * 14),
    updatedAt: ago(60)
  },
  {
    id: 'p-site',
    name: 'Marketing site',
    slug: 'marketing-site',
    prefix: 'WEB',
    thumbnailUrl: null,
    thumbnailColor: '#8b5cf6',
    nextTaskNumber: 3,
    repository: 'cormacrw/site',
    defaultBranch: 'main',
    mergeMethod: 'squash',
    requiredChecks: [],
    paused: true,
    humanReviewDefault: true,
    defaultReviewMode: 'direct',
    reviewRoundCap: 3,
    failedRunCap: 3,
    createdAt: ago(60 * 24 * 3),
    updatedAt: ago(60 * 5)
  }
]

export const agents: Agent[] = [
  { id: 'a-design', name: 'Iris', role: 'designer', runtime: DEFAULT_AGENT_RUNTIME, concurrency: 1, paused: false, model: null, wakeIntervalSeconds: null, pausedUntil: null, activeRuns: 1, avatarUrl: null },
  { id: 'a-paused', name: 'Pax', role: 'developer', runtime: 'codex', concurrency: 1, paused: true, model: null, wakeIntervalSeconds: null, pausedUntil: null, activeRuns: 0, avatarUrl: null },
  { id: 'a-limited', name: 'Uma', role: 'reviewer', runtime: 'codex', concurrency: 1, paused: false, model: null, wakeIntervalSeconds: null, pausedUntil: ago(-120), activeRuns: 0, avatarUrl: null },
  { id: 'a-librarian', name: 'Sage', role: 'librarian', runtime: DEFAULT_AGENT_RUNTIME, concurrency: 1, paused: false, model: 'sonnet', wakeIntervalSeconds: null, pausedUntil: null, activeRuns: 0, avatarUrl: null },
  { id: 'a-pm', name: 'Pam', role: 'pm', runtime: DEFAULT_AGENT_RUNTIME, concurrency: 1, paused: false, model: null, wakeIntervalSeconds: null, pausedUntil: ago(60), activeRuns: 0, avatarUrl: null },
  { id: 'a-dev', name: 'Victor', role: 'developer', runtime: DEFAULT_AGENT_RUNTIME, concurrency: 2, paused: false, model: null, wakeIntervalSeconds: null, pausedUntil: null, activeRuns: 1, avatarUrl: null },
  { id: 'a-dev2', name: 'Dana', role: 'developer', runtime: 'codex', concurrency: 1, paused: false, model: null, wakeIntervalSeconds: null, pausedUntil: null, activeRuns: 1, avatarUrl: null },
  { id: 'a-rev', name: 'Rita', role: 'reviewer', runtime: DEFAULT_AGENT_RUNTIME, concurrency: 1, paused: false, model: null, wakeIntervalSeconds: null, pausedUntil: null, activeRuns: 2, avatarUrl: null }
]

const deliveryRows: Omit<Delivery, 'taskId' | 'taskRef' | 'mergedAt'>[] = [
  {
    id: 'e-searches',
    dependsOn: [],
    blocks: [],
    projectId: 'p-corral',
    title: 'Saved searches',
    description: 'Save a board search and come back to it.',
    reviewMode: 'parent',
    branch: 'corral/delivery-e-searches-saved-searches',
    prNumber: 212,
    prUrl: 'https://github.com/cormacrw/corral/pull/212',
    prHeadSha: '6f1c2ab94d',
    approvedHeadSha: null,
    approvedBaseSha: null,
    reviewState: 'ready_to_merge',
    sync: { state: 'deciding', question: 'Should a CSV export keep filtered rows only, now that main exports everything?' },
    reviewModeLocked: true,
    taskCount: 3,
    mergedCount: 3,
    createdAt: ago(60 * 24 * 3),
    updatedAt: ago(12)
  },
  {
    id: 'e-design',
    dependsOn: ['e-mobile'],
    blocks: [],
    projectId: 'p-corral',
    title: 'Design tasks',
    description: 'Versioned, sandboxed prototypes the human approves before the build is planned (D20).',
    reviewMode: 'parent',
    branch: null,
    prNumber: null,
    prUrl: null,
    prHeadSha: null,
    approvedHeadSha: null,
    approvedBaseSha: null,
    reviewState: null,
    sync: null,
    reviewModeLocked: true,
    taskCount: 9,
    mergedCount: 3,
    createdAt: ago(60 * 24 * 2),
    updatedAt: ago(60)
  },
  {
    id: 'e-mobile',
    dependsOn: [],
    blocks: ['e-design'],
    projectId: 'p-corral',
    title: 'Mobile app',
    description: 'The installable app for phones (D17).',
    reviewMode: 'direct',
    branch: null,
    prNumber: null,
    prUrl: null,
    prHeadSha: null,
    approvedHeadSha: null,
    approvedBaseSha: null,
    reviewState: null,
    sync: null,
    reviewModeLocked: true,
    taskCount: 3,
    mergedCount: 1,
    createdAt: ago(60 * 24 * 7),
    updatedAt: ago(60 * 24)
  },
  {
    id: 'e-site', projectId: 'p-site', title: 'Website refresh',
    description: 'Refresh the landing page and navigation.', dependsOn: [], blocks: [],
    reviewMode: 'direct', branch: null, prNumber: null, prUrl: null, prHeadSha: null, approvedHeadSha: null, approvedBaseSha: null, reviewState: null, sync: null, reviewModeLocked: false,
    taskCount: 2, mergedCount: 0, createdAt: ago(60 * 24), updatedAt: ago(30)
  },
  {
    id: 'e-shipped', projectId: 'p-site', title: 'Pricing fixes',
    description: 'Completed fixes.', dependsOn: [], blocks: [],
    reviewMode: 'direct', branch: null, prNumber: null, prUrl: null, prHeadSha: null, approvedHeadSha: null, approvedBaseSha: null, reviewState: null, sync: null, reviewModeLocked: false,
    taskCount: 1, mergedCount: 1, createdAt: ago(60 * 24), updatedAt: ago(10)
  },
  {
    id: 'e-empty', projectId: 'p-site', title: 'Future campaigns',
    description: 'Planning only.', dependsOn: [], blocks: [],
    reviewMode: 'direct', branch: null, prNumber: null, prUrl: null, prHeadSha: null, approvedHeadSha: null, approvedBaseSha: null, reviewState: null, sync: null, reviewModeLocked: false,
    taskCount: 0, mergedCount: 0, createdAt: ago(60), updatedAt: ago(5)
  },
  // Nothing has opened a PR, so its review mode can still change
  {
    id: 'e-exports', projectId: 'p-corral', title: 'CSV exports',
    description: 'Export the board and run history as CSV.', dependsOn: [], blocks: [],
    reviewMode: 'parent', branch: 'corral/delivery-e-exports-csv-exports', prNumber: null, prUrl: null, prHeadSha: null, approvedHeadSha: null, approvedBaseSha: null, reviewState: null, sync: null, reviewModeLocked: false,
    taskCount: 2, mergedCount: 0, createdAt: ago(60 * 5), updatedAt: ago(40)
  },
  // One delivery in each other delivery PR review state (D27), its tasks all merged
  // but for the fix still open under changes requested
  deliveryInReview('e-alerts', 'Failure alerts', 'human_review', 214),
  deliveryInReview('e-webhooks', 'Webhook retries', 'open', 215),
  deliveryInReview('e-audit', 'Audit trail', 'in_review', 216),
  deliveryInReview('e-themes', 'Project themes', 'changes_requested', 217),
  deliveryInReview('e-digest', 'Weekly digest', 'ready_to_merge', 218),
  deliveryInReview('e-tags', 'Task tags', 'merged', 219),
  // Delivery review in the Inbox: a later round, checks owed and a head that moved
  deliveryInReview('e-history', 'Run history export', 'human_review', 223),
  deliveryInReview('e-checklist', 'Release checklist', 'human_review', 224),
  deliveryInReview('e-moved', 'Keyboard shortcuts', 'human_review', 225),
  deliveryInReview('e-capped', 'Bulk task moves', 'human_review', 226),
  // A developer on the delivery, with no task (D29), and two that are stopped or waiting
  { ...deliveryInReview('e-search', 'Saved searches', 'ready_to_merge', 220), sync: { state: 'fixing', fix: 'conflict', reason: 'The rebase onto main conflicts in apps/factory-svc/src/search.ts.', files: ['apps/factory-svc/src/search.ts'], developer: { agentId: 'a-dev', name: 'Victor', runId: 'run-fix-1', runNumber: 3901 }, attempts: 0 } },
  { ...deliveryInReview('e-feeds', 'Activity feeds', 'ready_to_merge', 221), sync: { state: 'fixing', fix: 'ci', reason: 'CI failed on the task\'s PR. ci: failed', files: [], developer: null, attempts: 1 } },
  { ...deliveryInReview('e-exportpdf', 'PDF exports', 'ready_to_merge', 222), sync: { state: 'failed', fix: 'ci', error: '3 fixes for CI failure have been published and it\'s still failing. The last: CI failed on the task\'s PR. ci: failed' } }
]
export const deliveries: Delivery[] = deliveryRows.map(delivery => ({ ...delivery, taskId: null, taskRef: null, mergedAt: delivery.reviewState === 'merged' ? delivery.updatedAt : null }))

export const deliveryFixes: Record<string, DeliveryFixRun[]> = {
  'e-search': [
    { runId: 'run-fix-0', runNumber: 3890, fix: 'ci', developer: 'Victor', reason: 'CI failed on the task\'s PR. ci: failed', state: 'completed', outcome: 'pr_updated', summary: 'Fixed the flaky search fixture.', behaviourChanged: false, reReviewed: false, at: ago(90) },
    { runId: 'run-fix-00', runNumber: 3872, fix: 'review', developer: 'Victor', reason: 'The filter panel and API disagree on the field name.', state: 'completed', outcome: 'pr_updated', summary: 'Renamed the field in the panel.', behaviourChanged: true, reReviewed: true, at: ago(200) }
  ],
  'e-exportpdf': [
    { runId: 'run-fix-2', runNumber: 3880, fix: 'ci', developer: 'Victor', reason: 'CI failed on the task\'s PR. ci: failed', state: 'failed', outcome: 'failed', summary: 'The run ended with an error', behaviourChanged: null, reReviewed: null, at: ago(30) }
  ]
}

function deliveryInReview(id: string, title: string, reviewState: Delivery['reviewState'], prNumber: number): Omit<Delivery, 'taskId' | 'taskRef' | 'mergedAt'> {
  const fixing = reviewState === 'changes_requested'
  return {
    id, projectId: 'p-corral', title, description: `${title}, reviewed as one PR.`, dependsOn: [], blocks: [],
    reviewMode: 'parent', branch: `corral/delivery-${id}`, prNumber, prUrl: `https://github.com/cormacrw/corral/pull/${prNumber}`,
    prHeadSha: `${prNumber}c2ab94d`, approvedHeadSha: null, approvedBaseSha: null, reviewState, sync: null, reviewModeLocked: true,
    taskCount: fixing ? 3 : 2, mergedCount: 2, createdAt: ago(60 * 24 * 2), updatedAt: ago(prNumber - 200)
  }
}

// A paragraph of task text, as the editor stores it
function doc(...paragraphs: string[]): Task['description'] {
  return { type: 'doc', content: paragraphs.map(text => ({ type: 'paragraph', content: [{ type: 'text', text }] })) }
}

// A task with sensible defaults; give only what the screen needs
export function task(project: Project, number: number, fields: Partial<Task> & Pick<Task, 'title'> & Pick<Task, 'status'>): Task {
  return {
    id: `t-${project.prefix.toLowerCase()}-${number}`,
    projectId: project.id,
    ref: `${project.prefix}-${number}`,
    number,
    description: doc(`${fields.title}.`),
    implementationPlan: null,
    priority: 'medium',
    type: 'task',
    kind: 'normal',
    parentId: null,
    parentTask: null,
    rollup: null,
    humanReview: project.humanReviewDefault,
    reviewRounds: 0,
    failedRuns: 0,
    paused: false,
    branch: null,
    pr: null,
    acceptanceCriteria: [],
    dependsOn: [],
    waitingOnDeliveries: [],
    lease: null,
    // Filled from the runs below: null until a run of the role claims it (D15)
    developer: null,
    reviewer: null,
    headSha: null,
    latestReview: null,
    mergeCommitSha: null,
    mergedAt: null,
    submission: null,
    gateChecks: null,
    design: null,
    createdAt: ago(60 * 24),
    updatedAt: ago(30),
    ...fields,
    ...fixtureStatus(fields)
  }
}

function fixtureStatus(fields: Partial<Task> & Pick<Task, 'status'>) {
  if (fields.status === 'draft') return { status: fields.status, statusReason: null, draftSession: fields.draftSession ?? null } as const
  if (needsStatusReason(fields.status)) {
    if (!fields.statusReason?.trim()) throw new Error('Fixture needs a reason')
    return { status: fields.status, statusReason: fields.statusReason, draftSession: null } as const
  }
  return { status: fields.status, statusReason: null, draftSession: null } as const
}

function criteria(...texts: string[]): Task['acceptanceCriteria'] {
  return texts.map((text, position) => ({ id: `c-${position + 1}-${text.length}`, position, text, met: null }))
}

const [corral, site] = projects as [Project, Project]

const commitOf = (sha: string) => ({ sha, url: `https://github.com/cormacrw/corral/commit/${sha}` })

export const tasks: Task[] = [
  task(corral, 20, { title: 'Design the agent settings experience', type: 'design', status: 'in_progress', branch: 'design/COR-20', humanReview: true, lease: { agentId: 'a-design', runId: 'r-design', role: 'designer', expiresAt: ago(-10) }, acceptanceCriteria: criteria('Agent settings work on desktop and mobile') }),
  task(corral, 41, { title: 'Navigation design', type: 'design', status: 'human_review', parentId: 'e-design', branch: 'design/COR-41', humanReview: true }),
  task(corral, 40, { title: 'Approved navigation prototype', type: 'design', status: 'approved', parentId: 'e-design', branch: 'design/COR-40', humanReview: true }),
  task(corral, 1, { title: 'Design task type and versions', status: 'merged', parentId: 'e-design', pr: { number: 60, url: 'https://github.com/cormacrw/corral/pull/60' }, mergedAt: ago(60 * 20), mergeCommitSha: 'da0ebe6' }),
  task(corral, 2, { title: 'Serve design bundles sandboxed', status: 'merged', parentId: 'e-design', dependsOn: ['COR-1'], pr: { number: 62, url: 'https://github.com/cormacrw/corral/pull/62' }, mergedAt: ago(60 * 3), mergeCommitSha: 'e5e8457' }),
  task(corral, 3, {
    title: 'Static prototype build with mock data',
    status: 'in_progress',
    priority: 'high',
    parentId: 'e-design',
    dependsOn: ['COR-2'],
    branch: 'corral/cor-3-static-prototype',
    pr: { number: 66, url: 'https://github.com/cormacrw/corral/pull/66' },
    lease: { agentId: 'a-dev2', runId: 'r-1', role: 'developer', expiresAt: ago(-10) },
    acceptanceCriteria: criteria('`pnpm prototype` outputs index.html with fixture data', 'Works from a sub-path with no API', 'CLAUDE.md documents it')
  }),
  task(corral, 4, {
    title: 'Design review screen',
    status: 'agent_review',
    type: 'design',
    parentId: 'e-design',
    branch: 'design/COR-4',
    pr: { number: 63, url: 'https://github.com/cormacrw/corral/pull/63' },
    lease: { agentId: 'a-rev', runId: 'r-2', role: 'reviewer', expiresAt: ago(-12) },
    reviewRounds: 1,
    acceptanceCriteria: criteria('Shows every version with its screenshots', 'Approve and request changes from the page')
  }),
  task(corral, 5, {
    title: 'Approve a design version from the inbox',
    status: 'human_review',
    humanReview: true,
    parentId: 'e-design',
    branch: 'corral/cor-5-approve-design',
    pr: { number: 64, url: 'https://github.com/cormacrw/corral/pull/64' },
    reviewRounds: 1,
    gateChecks: [{ name: 'lint', url: null }, { name: 'test', url: null }],
    acceptanceCriteria: criteria('Approve marks the version approved', 'Earlier versions are superseded', 'The approval response identifies the version', 'Diagnostic artifacts are retained').map(c => ({ ...c, met: true }))
  }),
  // Pinned to v1 of the design after v2 was approved, so it's flagged (D20)
  task(corral, 6, { title: 'Pin build tasks to a design', status: 'ready', parentId: 'e-design', dependsOn: ['COR-5'], design: { taskRef: 'COR-4', version: 1, screens: ['review', 'review-empty'], newerVersion: 2 } }),
  task(corral, 7, { title: 'PM drafts tasks from an approved design', status: 'ready_to_merge', parentId: 'e-design', pr: { number: 65, url: 'https://github.com/cormacrw/corral/pull/65' } }),
  task(corral, 8, { title: 'Push notifications for Needs you', status: 'blocked', parentId: 'e-mobile', statusReason: 'Which push service should the server use: Web Push with VAPID keys, or ntfy?' }),
  task(corral, 9, { title: 'Offline board', status: 'failed', type: 'bug', priority: 'urgent', parentId: 'e-mobile', failedRuns: 3, statusReason: 'The runner lost its worktree three times in a row.' }),
  task(corral, 42, { title: 'Reuse the failed run\'s worktree on Retry', status: 'blocked', statusReason: 'Should Retry reuse the failed run\'s worktree, or start from a fresh checkout?' }),
  task(corral, 10, { title: 'Install sheet on iOS', status: 'merged', parentId: 'e-mobile', mergedAt: ago(60 * 30) }),
  task(corral, 11, { title: 'Dark mode for the subtask graph', status: 'backlog', priority: 'low' }),
  task(corral, 12, { title: 'Spike: Codex reasoning effort', status: 'backlog', type: 'spike' }),
  // Drafts from the proposed plans in planSessions s-1 and s-3
  task(corral, 13, { title: 'Design review screen', status: 'draft', type: 'design', priority: 'high', parentId: 'e-design', draftSession: { id: 's-1', title: 'Design tasks' } }),
  task(corral, 14, { title: 'Approve a design version', status: 'draft', priority: 'urgent', parentId: 'e-design', dependsOn: ['COR-13'], draftSession: { id: 's-1', title: 'Design tasks' } }),
  task(corral, 15, { title: 'Pin a design version to a task', status: 'draft', priority: 'low', parentId: 'e-design', dependsOn: ['COR-14'], draftSession: { id: 's-1', title: 'Design tasks' } }),
  task(corral, 16, { title: 'Cards jump when a run starts', status: 'draft', type: 'bug', draftSession: { id: 's-3', title: 'Board polish' } }),
  task(corral, 17, { title: 'Spike: virtualise long columns', status: 'draft', type: 'spike', priority: 'low', draftSession: { id: 's-3', title: 'Board polish' } }),
  // Stopped by a human, one in each state a run can be stopped in
  task(corral, 18, {
    title: 'Retry webhooks after a server restart',
    status: 'agent_review',
    paused: true,
    branch: 'corral/cor-18-retry-webhooks',
    pr: { number: 67, url: 'https://github.com/cormacrw/corral/pull/67' },
    acceptanceCriteria: criteria('Undelivered webhooks are sent again after a restart')
  }),
  task(corral, 19, { title: 'Keep the run log open across reloads', status: 'ready', started: true, paused: true, branch: 'corral/cor-19-run-log' }),
  ...deliveryTasks('e-searches', 36, ['Save a board search', 'List saved searches', 'Share a saved search']),
  task(corral, 21, { title: 'Export the board as CSV', status: 'ready', parentId: 'e-exports' }),
  task(corral, 22, { title: 'Export run history as CSV', status: 'ready', parentId: 'e-exports', dependsOn: ['COR-21'] }),
  ...deliveryTasks('e-alerts', 23, ['Alert when a run fails', 'Alert when a runner disconnects']).map((t, i) => ({
    ...t,
    pr: null,
    humanReview: i === 0,
    acceptanceCriteria: i === 0
      ? [{ id: 'c-alert-sent', position: 0, text: 'A failed run sends one alert', checkedByHuman: false, met: true }]
      : [{ id: 'c-alert-phone', position: 0, text: 'The alert arrives on a real phone', checkedByHuman: true, met: null }],
    submission: { sequence: 1, targetBranch: 'corral/delivery-e-alerts-failure-alerts', submitted: commitOf('8f3a1c2d9e01'), approved: commitOf('8f3a1c2d9e01'), integrated: commitOf(i === 0 ? '41bd07e6c2aa' : '7ce2951fb03d'), integratedAt: ago(90) }
  })),
  ...deliveryTasks('e-webhooks', 25, ['Queue failed webhooks', 'Back off between retries']),
  ...deliveryTasks('e-audit', 27, ['Record every status change', 'Show the trail on a task']),
  ...deliveryTasks('e-themes', 29, ['Pick a project colour', 'Theme the board header']),
  ...deliveryTasks('e-search', 330, ['Save a search', 'List saved searches']),
  ...deliveryTasks('e-feeds', 332, ['Record activity', 'Show the feed']),
  ...deliveryTasks('e-exportpdf', 334, ['Render a PDF', 'Offer the download']),
  task(corral, 31, { title: 'Fix: theme contrast on the board header', status: 'ready', parentId: 'e-themes' }),
  ...deliveryTasks('e-digest', 32, ['Collect the week\'s merges', 'Send the digest']),
  ...deliveryTasks('e-tags', 34, ['Add tags to tasks', 'Filter the Board by tag'], 60),
  ...deliveryTasks('e-history', 340, ['Export runs as CSV', 'Link the export from a task']),
  { ...task(corral, 342, { title: 'Fix integration: name the export after the project', status: 'merged', parentId: 'e-history', mergedAt: ago(60) }), kind: 'fix' },
  ...deliveryTasks('e-checklist', 343, ['Add the release checklist', 'Block a release on it']).map((t, i) => ({
    ...t,
    pr: null,
    humanReview: i === 0,
    submission: { sequence: 1, targetBranch: 'corral/delivery-e-checklist', submitted: commitOf('7c1d2e3f4a50'), approved: commitOf('7c1d2e3f4a50'), integrated: commitOf('9e8d7c6b5a40'), integratedAt: ago(90) },
    acceptanceCriteria: i === 1 ? [{ id: 'crit-checklist', position: 0, text: 'A release on a real phone stops at the checklist', checkedByHuman: true, met: null }] : t.acceptanceCriteria
  })),
  ...deliveryTasks('e-moved', 345, ['Add a shortcut sheet']),
  ...deliveryTasks('e-capped', 346, ['Move tasks in bulk']),
  task(corral, 39, {
    title: 'Spike: resilient SSE reconnects', type: 'spike', status: 'human_review',
    headSha: 'findings-spike-39',
    acceptanceCriteria: criteria('Recommend a reconnect strategy').map(c => ({ ...c, met: true }))
  }),
  task(site, 1, { title: 'New landing page hero', status: 'ready', type: 'design', parentId: 'e-site' }),
  task(site, 2, { title: 'Fix broken pricing link', status: 'merged', type: 'bug', parentId: 'e-shipped', mergedAt: ago(60 * 24 * 10) }),
  task(site, 3, {
    title: 'Footer links open in the same tab',
    parentId: 'e-site',
    status: 'in_progress',
    type: 'bug',
    branch: 'corral/web-3-footer-links',
    lease: { agentId: 'a-dev', runId: 'r-4', role: 'developer', expiresAt: ago(-14) },
    acceptanceCriteria: criteria('Footer links open in the same tab')
  })
]

// A parent's row for its delivery record (D31), as the migration and plans
// make one. Numbers run on from the project's own.
function parentRow(project: Project, delivery: Delivery, from?: Task): Task {
  project.nextTaskNumber = Math.max(project.nextTaskNumber, ...tasks.filter(t => t.projectId === project.id).map(t => t.number + 1))
  const row = from ?? task(project, project.nextTaskNumber++, { title: delivery.title, status: 'parent', statusReason: null, draftSession: null, description: doc(delivery.description) })
  const subs = tasks.filter(t => t.parentId === delivery.id)
  const counted = subs.filter(t => isOnBoard(t.status))
  const counts = { ...delivery, ...deliveryCounts(subs) }
  Object.assign(row, {
    status: 'parent', pr: delivery.prNumber ? { number: delivery.prNumber, url: delivery.prUrl! } : null,
    rollup: { parentId: delivery.id, stage: parentStage(counts, counted), reviewMode: delivery.reviewMode, done: subs.filter(isTaskDone).length, total: subs.length, planned: counted.length > 0, drafting: false }
  })
  delivery.taskId = row.id
  delivery.taskRef = row.ref
  for (const sub of subs) sub.parentTask = { id: row.id, ref: row.ref, title: row.title }
  return row
}

// Makes a parent of a task, as adding its first sub-task does
export function addParent(project: Project, from: Task): Delivery {
  const delivery: Delivery = { ...deliveryRows[0]!, id: `e-${from.ref.toLowerCase()}`, projectId: project.id, title: from.title, description: '', reviewMode: project.defaultReviewMode, branch: null, prNumber: null, prUrl: null, prHeadSha: null, reviewState: null, sync: null, reviewModeLocked: false, taskCount: 0, mergedCount: 0, dependsOn: [], blocks: [], taskId: null, taskRef: null, mergedAt: null }
  deliveries.push(delivery)
  parentRow(project, delivery, from)
  return delivery
}

for (const delivery of deliveries) {
  if (tasks.filter(t => t.parentId === delivery.id).length < 2) continue
  tasks.push(parentRow(projects.find(p => p.id === delivery.projectId)!, delivery))
}

function deliveryTasks(parentId: string, first: number, titles: string[], mergedMinutesAgo = 60 * 24 * 5): Task[] {
  return titles.map((title, i) => task(corral, first + i, {
    title, status: 'merged', parentId, pr: { number: first + 100 + i, url: `https://github.com/cormacrw/corral/pull/${first + 100 + i}` },
    mergedAt: ago(mergedMinutesAgo), mergeCommitSha: `${first + i}e8457`
  }))
}

const at = (ref: string): Task => tasks.find(t => t.ref === ref)!

export const runs: Run[] = [
  {
    runnerId: 'runner-1', runnerName: 'home-server', id: 'r-design', number: 140, agentId: 'a-design', agentName: 'Iris', agentRuntime: DEFAULT_AGENT_RUNTIME, role: 'designer', projectId: 'p-corral',
    planSessionId: null, taskId: at('COR-20').id, taskRef: 'COR-20', taskTitle: at('COR-20').title, parentId: null, deliveryTitle: null, state: 'running', outcome: null, summary: null,
    error: null, headSha: null, inputTokens: 12000, cacheReadTokens: 80000, outputTokens: 3000, rateLimitResetAt: null,
    queuedAt: ago(12), startedAt: ago(11), endedAt: null, timings: null
  },
  {
    runnerId: 'runner-1', runnerName: 'home-server', id: 'r-design-done', number: 139, agentId: 'a-design', agentName: 'Iris', agentRuntime: DEFAULT_AGENT_RUNTIME, role: 'designer', projectId: 'p-corral',
    planSessionId: null, taskId: at('COR-4').id, taskRef: 'COR-4', taskTitle: at('COR-4').title, parentId: null, deliveryTitle: null, state: 'completed', outcome: 'design_submitted', summary: 'Submitted the review screen prototype.',
    error: null, headSha: 'design-review-v1', inputTokens: 8000, cacheReadTokens: 60000, outputTokens: 2000, rateLimitResetAt: null,
    queuedAt: ago(120), startedAt: ago(119), endedAt: ago(100), timings: null
  },
  {
    runnerId: 'runner-1', runnerName: 'home-server', id: 'r-1', number: 128, agentId: 'a-dev2', agentName: 'Dana', agentRuntime: DEFAULT_AGENT_RUNTIME, role: 'developer', projectId: 'p-corral',
    planSessionId: null, taskId: at('COR-3').id, taskRef: 'COR-3', taskTitle: at('COR-3').title, parentId: null, deliveryTitle: null, state: 'running', outcome: null, summary: null,
    error: null, headSha: null, inputTokens: 18_200, cacheReadTokens: 240_000, outputTokens: 6_100, rateLimitResetAt: null,
    queuedAt: ago(25), startedAt: ago(24), endedAt: null, timings: null
  },
  {
    runnerId: 'runner-1', runnerName: 'home-server', id: 'r-2', number: 129, agentId: 'a-rev', agentName: 'Rita', agentRuntime: DEFAULT_AGENT_RUNTIME, role: 'reviewer', projectId: 'p-corral',
    planSessionId: null, taskId: at('COR-4').id, taskRef: 'COR-4', taskTitle: at('COR-4').title, parentId: null, deliveryTitle: null, state: 'running', outcome: null, summary: null,
    error: null, headSha: '9e71e28', inputTokens: 9_000, cacheWriteTokens: 12_000, sessionStart: 'resumed_warm', cacheReadTokens: 80_000, outputTokens: 1_200, rateLimitResetAt: null,
    queuedAt: ago(8), startedAt: ago(7), endedAt: null, timings: null
  },
  {
    runnerId: 'runner-1', runnerName: 'home-server', id: 'r-3', number: 127, agentId: 'a-dev', agentName: 'Victor', agentRuntime: DEFAULT_AGENT_RUNTIME, role: 'developer', projectId: 'p-corral',
    planSessionId: null, taskId: at('COR-5').id, taskRef: 'COR-5', taskTitle: at('COR-5').title, parentId: null, deliveryTitle: null, state: 'completed', outcome: 'pr_opened',
    summary: 'Approving a version marks it approved and supersedes earlier ones.', error: null, headSha: '5b030d7',
    inputTokens: 30_000, cacheReadTokens: 400_000, outputTokens: 9_800, rateLimitResetAt: null,
    queuedAt: ago(140), startedAt: ago(139), endedAt: ago(95),
    timings: {
      totalMs: 2_700_000,
      phases: [
        { phase: 'worktree_prepare', durationMs: 40_000 },
        { phase: 'session_setup', durationMs: 20_000 },
        { phase: 'agent_cold_start', durationMs: 2_520_000 },
        { phase: 'push', durationMs: 90_000 },
        { phase: 'finish', durationMs: 30_000 }
      ],
      tools: [
        { tool: 'get_task', count: 2, totalMs: 800, maxMs: 500 },
        { tool: 'exec_command', count: 36, totalMs: 1_080_000, maxMs: 240_000 },
        { tool: 'apply_patch', count: 12, totalMs: 6_000, maxMs: 1_200 }
      ]
    }
  },
  {
    runnerId: 'runner-2', runnerName: 'macbook', id: 'r-5', number: 126, agentId: 'a-rev', agentName: 'Rita', agentRuntime: DEFAULT_AGENT_RUNTIME, role: 'reviewer', projectId: 'p-corral',
    planSessionId: null, taskId: at('COR-5').id, taskRef: 'COR-5', taskTitle: at('COR-5').title, parentId: null, deliveryTitle: null, state: 'completed', outcome: 'approved',
    summary: 'Every criterion is met.', error: null, headSha: '5b030d7',
    inputTokens: 12_000, cacheReadTokens: 90_000, outputTokens: 2_000, rateLimitResetAt: null,
    queuedAt: ago(90), startedAt: ago(89), endedAt: ago(80), timings: null
  },
  // One of each way a run gets cut off, so the Activity tab and the run list show their errors
  ...([
    [121, 'failed', 'The run hit its time limit of 60 minutes. Last transcript activity: 2026-10-30T08:59:41.000Z', 410],
    [122, 'interrupted', 'Stopped by the server: The server no longer recognises this run. Last transcript activity: 2026-10-30T09:40:12.000Z', 380],
    [123, 'interrupted', 'The runner shut down (container stop or redeploy) and stopped the agent. Last transcript activity: 2026-10-30T10:12:03.000Z', 330],
    [124, 'failed', 'The agent was killed by SIGTERM, which came from outside Corral. Last transcript activity: 2026-10-30T11:02:55.000Z', 280]
  ] as const).map(([number, state, error, endedAgo]): Run => ({
    runnerId: null, runnerName: null, id: `r-cut-${number}`, number, agentId: 'a-dev2', agentName: 'Dana', agentRuntime: DEFAULT_AGENT_RUNTIME, role: 'developer', projectId: 'p-corral',
    planSessionId: null, taskId: at('COR-3').id, taskRef: 'COR-3', taskTitle: at('COR-3').title, parentId: null, deliveryTitle: null, state, outcome: state === 'failed' ? 'failed' : null, summary: null,
    error, headSha: null, inputTokens: 4_000, cacheReadTokens: 22_000, outputTokens: 900, rateLimitResetAt: null,
    queuedAt: ago(endedAgo + 22), startedAt: ago(endedAgo + 21), endedAt: ago(endedAgo), timings: null
  })),
  // PM turns have no outcome to report: one finished, one stopped
  ...([
    [125, 'completed', 'The flaky test is the SSE reconnect one.', null, 240],
    [120, 'interrupted', null, 'Stopped by a human', 500]
  ] as const).map(([number, state, summary, error, endedAgo]): Run => ({
    runnerId: 'runner-1', runnerName: 'home-server', id: `r-pm-${number}`, number, agentId: 'a-pm', agentName: 'Pam', agentRuntime: DEFAULT_AGENT_RUNTIME, role: 'pm', projectId: 'p-corral',
    planSessionId: null, taskId: null, taskRef: null, taskTitle: null, parentId: null, deliveryTitle: null, state, outcome: null, summary,
    error, headSha: null, inputTokens: 2_000, cacheReadTokens: 12_000, outputTokens: 400, rateLimitResetAt: null,
    queuedAt: ago(endedAgo + 3), startedAt: ago(endedAgo + 2), endedAt: ago(endedAgo), timings: null
  })),
  // A live Codex run, which can't take messages mid-run
  {
    runnerId: 'runner-1', runnerName: 'home-server', id: 'r-4', number: 130, agentId: 'a-dev', agentName: 'Victor', agentRuntime: DEFAULT_AGENT_RUNTIME, role: 'developer', projectId: 'p-site',
    planSessionId: null, taskId: at('WEB-3').id, taskRef: 'WEB-3', taskTitle: at('WEB-3').title, parentId: null, deliveryTitle: null, state: 'running', outcome: null, summary: null,
    error: null, headSha: null, inputTokens: 4_000, cacheReadTokens: 22_000, outputTokens: 900, rateLimitResetAt: null,
    queuedAt: ago(5), startedAt: ago(4), endedAt: null, timings: null
  },
  // A delivery's integration review has no task, live and finished
  {
    runnerId: 'runner-1', runnerName: 'home-server', id: 'r-delivery', number: 131, agentId: 'a-rev', agentName: 'Rita', agentRuntime: DEFAULT_AGENT_RUNTIME, role: 'reviewer', projectId: 'p-corral',
    planSessionId: null, taskId: null, taskRef: null, taskTitle: null, parentId: 'e-searches', deliveryTitle: 'Saved searches', state: 'running', outcome: null, summary: null,
    error: null, headSha: '6f1c2ab94d', inputTokens: 7_000, cacheReadTokens: 50_000, outputTokens: 1_000, rateLimitResetAt: null,
    queuedAt: ago(3), startedAt: ago(2), endedAt: null, timings: null
  },
  {
    runnerId: 'runner-1', runnerName: 'home-server', id: 'r-delivery-done', number: 125, agentId: 'a-rev', agentName: 'Rita', agentRuntime: DEFAULT_AGENT_RUNTIME, role: 'reviewer', projectId: 'p-corral',
    planSessionId: null, taskId: null, taskRef: null, taskTitle: null, parentId: 'e-searches', deliveryTitle: 'Saved searches', state: 'completed', outcome: 'changes_requested',
    summary: 'The UI sends the wrong search field.', error: null, headSha: '4d2be81',
    inputTokens: 11_000, cacheReadTokens: 70_000, outputTokens: 1_800, rateLimitResetAt: null,
    queuedAt: ago(200), startedAt: ago(199), endedAt: ago(190), timings: null
  },
  // A PM turn belongs to a Plan session, not a task or a delivery
  {
    runnerId: 'runner-1', runnerName: 'home-server', id: 'r-pm', number: 120, agentId: 'a-pm', agentName: 'Pam', agentRuntime: DEFAULT_AGENT_RUNTIME, role: 'pm', projectId: 'p-corral',
    planSessionId: null, taskId: null, taskRef: null, taskTitle: null, parentId: null, deliveryTitle: null, state: 'completed', outcome: null, summary: null,
    error: null, headSha: null, inputTokens: 2_000, cacheReadTokens: 10_000, outputTokens: 400, rateLimitResetAt: null,
    queuedAt: ago(300), startedAt: ago(299), endedAt: ago(297), timings: null
  }
]

// A task's author and reviewer are the agents of its latest run of each
// role, as the server fills them; tasks with no run stay "Any available"
for (const t of tasks) {
  const latest = (role: 'developer' | 'designer' | 'reviewer') => runs.filter(r => r.taskId === t.id && r.role === role).sort((a, b) => b.queuedAt.localeCompare(a.queuedAt))[0]
  const developer = latest(t.type === 'design' ? 'designer' : 'developer')
  const reviewer = latest('reviewer')
  t.developer = developer ? { id: developer.agentId, name: developer.agentName } : null
  t.reviewer = reviewer ? { id: reviewer.agentId, name: reviewer.agentName } : null
}

// Unbreakable tokens that once widened the Plan conversation past a phone's screen
export const LONG_PATH = 'apps/web-ui/app/components/plan/conversation/PlanConversationMessageLogWithAVeryLongName.vue'
export const LONG_URL = 'https://github.com/cormacrw/corral/blob/main/apps/web-ui/app/pages/plan/%5BsessionId%5D.vue?plain=1#L180-L260'
export const LONG_CODE = 'useTaskFlyout().openPlanWithAVeryLongOptionName({ replace: true })'
export const WIDE_TABLE = [
  '| File | Change | Reason |',
  '| --- | --- | --- |',
  `| ${LONG_PATH} | Adds overflow-wrap anywhere to every paragraph | A long token widens its flex parent |`,
  '| apps/web-ui/app/components/RunTranscript.vue | Constrains the step list | Tool output is whitespace-pre-wrap |'
].join('\n')
export const LONG_BLOCK = '```ts\nconst message = await api.plan.message(session.value.id, text.value, taskRef.value ?? undefined) // and a long trailing comment\n```'

export const runEvents: Record<string, RunEvent[]> = {
  'r-1': [
    { type: 'system', text: 'Run #128 started on home-server' },
    { type: 'message', text: 'Reading CLAUDE.md and docs/README.md first.' },
    { type: 'tool_call', id: 'call-1', tool: 'Bash', input: { command: 'cat apps/web-ui/nuxt.config.ts' } },
    { type: 'tool_result', id: 'call-1', output: 'export default defineNuxtConfig({ … })', isError: false },
    { type: 'thinking', text: 'All API calls go through one function, so fixtures can replace it.' },
    { type: 'message', text: 'Adding a fixture-backed data layer behind a build flag.' }
  ],
  'r-3': [
    { type: 'system', text: 'Run #127 started on home-server' },
    { type: 'message', text: 'Approving a version marks it approved and supersedes earlier ones.' },
    { type: 'system', text: 'Reported pr_opened' }
  ],
  'r-4': [
    { type: 'system', text: 'Run #130 started on home-server' },
    { type: 'message', text: 'Looking for the footer component.' },
    { type: 'tool_call', id: 'call-1', tool: 'Bash', input: { command: 'grep -rn target=\\"_blank\\" src/components' } },
    { type: 'tool_result', id: 'call-1', output: 'src/components/SiteFooter.vue:14', isError: false }
  ],
  // The Plan session full of long tokens (s-4): a finished turn and the live one
  'r-plan-1': [
    { type: 'thinking', text: `The overflow comes from ${LONG_PATH}, where a ${LONG_CODE} never breaks.` },
    { type: 'tool_call', id: 'call-1', tool: 'Read', input: { file_path: LONG_PATH } },
    { type: 'tool_result', id: 'call-1', output: `${LONG_URL}\n${'x'.repeat(240)}`, isError: false },
    { type: 'tool_call', id: 'call-2', tool: 'Bash', input: { command: `grep -rn "${LONG_CODE}" ${LONG_PATH}` } },
    { type: 'tool_result', id: 'call-2', output: `grep: ${LONG_PATH}: No such file or directory`, isError: true }
  ],
  'r-plan-2': [
    { type: 'thinking', text: `Checking ${LONG_URL} next.` },
    { type: 'tool_call', id: 'call-1', tool: 'Bash', input: { command: `curl -s ${LONG_URL}` } },
    { type: 'tool_result', id: 'call-1', output: 'y'.repeat(300), isError: true }
  ]
}

export const comments: Record<string, Comment[]> = {
  [at('COR-39').id]: [{
    id: 'cm-findings', taskId: at('COR-39').id, author: { kind: 'agent', role: 'developer', runId: 'r-spike' }, pinned: false, createdAt: ago(10),
    body: '## Findings\n\n### Recommendation\n\nUse **exponential backoff** with jitter.\n\n- Resume from the last event ID.\n- Cap the retry delay at 30 seconds.\n\nFollow up: add reconnect coverage for interrupted streams.'
  }],
  [at('COR-3').id]: [
    { id: 'cm-1', taskId: at('COR-3').id, author: { kind: 'human', userId: 'user-1' }, body: 'Keep the fixtures out of the production bundle.', pinned: true, createdAt: ago(40) },
    { id: 'cm-2', taskId: at('COR-3').id, author: { kind: 'agent', role: 'developer', runId: 'r-1' }, body: 'Done: the fixtures load only when the prototype flag is set.', pinned: false, createdAt: ago(10) },
    { id: 'cm-rebase-verified', taskId: at('COR-3').id, author: { kind: 'system', component: 'server' }, body: 'Trivial rebase verified without review: only the conflicted files changed (`apps/factory-svc/src/app.ts`) and no project doc changed on the base. The approval carried over to f6e5d4c3b2.', pinned: false, createdAt: ago(5) }
  ]
}

export const history: Record<string, AuditEntry[]> = {
  [at('COR-3').id]: [
    { id: 1, projectId: 'p-corral', taskId: at('COR-3').id, actor: { kind: 'human', userId: 'user-1' }, agentName: null, action: 'task.created', detail: {}, createdAt: ago(60 * 24) },
    { id: 2, projectId: 'p-corral', taskId: at('COR-3').id, actor: { kind: 'system', component: 'scheduler' }, agentName: null, action: 'task.transition', detail: { from: 'ready', to: 'in_progress' }, createdAt: ago(25) },
    { id: 3, projectId: 'p-corral', taskId: at('COR-3').id, actor: { kind: 'system', component: 'scheduler' }, agentName: null, action: 'run.ended', detail: { runId: 'r-rebase-1', runNumber: 119, state: 'completed', outcome: 'pr_rebased', review: 'trivial', conflictedFiles: ['apps/web-ui/app/components/TaskDetail.vue', 'apps/factory-svc/src/prompts.ts'] }, createdAt: ago(20) },
    { id: 4, projectId: 'p-corral', taskId: at('COR-3').id, actor: { kind: 'system', component: 'scheduler' }, agentName: null, action: 'run.ended', detail: { runId: 'r-rebase-2', runNumber: 120, state: 'completed', outcome: 'pr_rebased', review: 'needs_review', conflictedFiles: ['packages/shared/core/src/task-machine.ts', 'docs/decisions.md'] }, createdAt: ago(15) },
    { id: 5, projectId: 'p-corral', taskId: at('COR-3').id, actor: { kind: 'system', component: 'server' }, agentName: null, action: 'rebase.verified', detail: { approvedHeadSha: 'a1b2c3d4e5', headSha: 'f6e5d4c3b2', conflictedFiles: ['apps/factory-svc/src/app.ts'] }, createdAt: ago(5) }
  ]
}

// D21: human files, note-only proof, mixed evidence and artifact-only proof.
const reviewTask = at('COR-5')
const criterionId = (position: number) => reviewTask.acceptanceCriteria[position]!.id
const fileEvidence = (id: string, position: number | null, kind: Exclude<Evidence['kind'], 'note'>, fileName: string, contentType: string, url: string): Evidence => ({
  id, taskId: reviewTask.id, criterionId: position === null ? null : criterionId(position),
  runId: 'r-2', round: 0, kind, note: '', fileName, contentType, size: 128, url, createdAt: ago(20)
})
const requestUrl = 'data:text/plain,' + encodeURIComponent('POST /api/designs/v1/approve\nHTTP/1.1 200 OK\n{"version":1,"state":"approved"}')
const logUrl = 'data:text/plain,' + encodeURIComponent('Approval recorded for version 1. Earlier versions superseded.')
// A self-contained preview image keeps the prototype independent of the API.
const screenshotUrl = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="#f8fafc"/><rect x="32" y="32" width="576" height="296" rx="12" fill="white" stroke="#cbd5e1"/><text x="64" y="90" font-family="sans-serif" font-size="24" fill="#0f172a">Design version 1</text><text x="64" y="146" font-family="sans-serif" font-size="20" fill="#15803d">✓ Approved</text><text x="64" y="198" font-family="sans-serif" font-size="16" fill="#475569">The build can now be planned.</text></svg>')
export const evidence: Record<string, Evidence[]> = {
  [at('COR-39').id]: [{
    id: 'ev-spike', taskId: at('COR-39').id, criterionId: at('COR-39').acceptanceCriteria[0]!.id, runId: 'r-spike', round: 0, kind: 'note',
    note: '**Investigation:** replaying the last event ID recovered missed events; capped backoff avoided repeated immediate retries.',
    fileName: null, contentType: null, size: 0, url: null, createdAt: ago(15)
  }],
  [reviewTask.id]: [
    fileEvidence('ev-shot', 0, 'screenshot', 'approved-version.svg', 'image/svg+xml', screenshotUrl),
    // Enough screenshots to page the Inbox's evidence carousel
    fileEvidence('ev-shot-2', 1, 'screenshot', 'superseded-versions.svg', 'image/svg+xml', screenshotUrl),
    fileEvidence('ev-shot-3', 2, 'screenshot', 'approval-response.svg', 'image/svg+xml', screenshotUrl),
    fileEvidence('ev-log', 0, 'log', 'approval.log', 'text/plain', logUrl),
    { id: 'ev-note', taskId: reviewTask.id, criterionId: criterionId(1), runId: 'r-2', round: 0, kind: 'note', createdAt: ago(20), fileName: null, contentType: null, url: null, size: 0, note: '**Earlier versions are superseded.** The approval transaction updates previous versions atomically. See `approveDesignVersion` in the design service.' },
    { ...fileEvidence('ev-request', 2, 'request', 'approval-response.txt', 'text/plain', requestUrl), createdAt: ago(40) },
    fileEvidence('ev-output', 3, 'test_output', 'diagnostics.txt', 'text/plain', logUrl),
    fileEvidence('ev-text', null, 'text', 'agent-summary.txt', 'text/plain', logUrl),
    fileEvidence('ev-other', null, 'other', 'debug.json', 'application/json', 'data:application/json,%7B%22version%22%3A1%7D')
  ]
}

// A long file name and link, to keep the Inbox's delivery review honest at phone width
const alertTask = at('COR-23')
evidence[alertTask.id] = [
  fileEvidence('ev-alert-log', null, 'log', 'failed-run-alert-delivered-to-every-open-browser-session.log', 'text/plain', logUrl),
  { id: 'ev-alert-note', taskId: alertTask.id, criterionId: null, runId: 'r-2', round: 0, kind: 'note', createdAt: ago(20), fileName: null, contentType: null, url: null, size: 0, note: 'Checked with https://github.com/cormacrw/corral/blob/main/apps/factory-svc/src/notifications/failed-run-alerts.test.ts and a stopped runner.' }
]

export const reviews: Record<string, Review[]> = {
  [at('COR-39').id]: [{
    id: 'review-spike', taskId: at('COR-39').id, runId: 'r-spike-review', round: 0, headSha: 'findings-spike-39',
    verdict: 'approved', summary: 'The findings answer the investigation.', author: { kind: 'agent', role: 'reviewer', runId: 'r-spike-review' },
    criteria: at('COR-39').acceptanceCriteria.map(c => ({ criterionId: c.id, met: true, note: 'The recommendation covers replay and bounded retries.' })),
    createdAt: ago(5)
  }],
  [reviewTask.id]: [{
    id: 'review-5', taskId: reviewTask.id, runId: 'r-2', round: 0, headSha: '5b030d7e1c',
    verdict: 'approved', summary: 'Approval verified.', author: { kind: 'agent', role: 'reviewer', runId: 'r-2' },
    criteria: reviewTask.acceptanceCriteria.map(c => ({ criterionId: c.id, met: true, note: 'Verified the approval flow and its recorded result.' })),
    createdAt: ago(15)
  }]
}

// Open PRs and their merge gates (GET /projects/:slug/pull-requests), one
// for each state the Pull requests page shows
function pullRequest(ref: string, fields: Partial<PullRequestStatus> & Pick<PullRequestStatus, 'merge'>): PullRequestStatus {
  const t = at(ref)
  const project = projects.find(p => p.id === t.projectId)!
  if (!t.pr) throw new Error('Pull request fixture needs PR data')
  return {
    taskRef: t.ref,
    taskTitle: t.title,
    taskStatus: t.status,
    pr: { number: t.pr.number, url: t.pr.url, state: 'open', headSha: '5b030d7e1c' },
    review: { verdict: 'approved', headSha: '5b030d7e1c', forHeadCommit: true, createdAt: ago(40) },
    ci: { status: 'passing', checks: project.requiredChecks.map(name => ({ name, conclusion: 'success', url: null })) },
    branch: { name: t.branch, mergeable: true, mergeableState: 'clean', upToDate: true, rebase: 'not_needed' },
    evidenceComplete: true,
    humanReviewOutstanding: false,
    ...fields
  }
}
// PR descriptions and diffs by task (GET /projects/:slug/tasks/:number/pull-request)
const approvePatch = [
  '@@ -41,5 +41,8 @@ export async function approveDesignVersion(db: Database, taskId: string, version: number) {',
  '-  await db.update(designVersions).set({ status: \'approved\' }).where(eq(designVersions.version, version))',
  '+  return db.transaction(async (tx) => {',
  '+    await tx.update(designVersions).set({ status: \'superseded\' }).where(eq(designVersions.taskId, taskId))',
  '+    return tx.update(designVersions).set({ status: \'approved\' }).where(eq(designVersions.version, version))',
  '+  })'
].join('\n')
const approveFiles: PullRequestFile[] = [
  { path: 'apps/factory-svc/src/designs.ts', status: 'modified', additions: 4, deletions: 1, patch: approvePatch },
  { path: 'apps/factory-svc/src/designs.test.ts', status: 'added', additions: 1, deletions: 0, patch: '@@ -0,0 +1 @@\n+it(\'supersedes earlier versions in the same transaction\')' }
]
function prDetail(ref: string, body: string, fields: Partial<PullRequestDetail> = {}): PullRequestDetail {
  const t = at(ref)
  return {
    ...t.pr!, title: t.title, body, headBranch: t.branch ?? `corral/${t.ref.toLowerCase()}`, headSha: 'a1b2c3d',
    // In an `delivery` delivery, a task PR's base is the delivery branch (D27)
    baseBranch: deliveries.find(e => e.id === t.parentId)?.branch ?? 'main',
    files: approveFiles, totalFiles: approveFiles.length, truncated: false, ...fields
  }
}
export const pullRequestDetails: PullRequestDetail[] = [
  prDetail('COR-5', '## What\n\nApproving a design version supersedes earlier versions in the same transaction.\n\n## How it was checked\n\n- New `designs.test.ts` covers supersede-on-approve'),
  // Over the cap: the rest of the diff is on GitHub
  prDetail('COR-7', '## What\n\nThe PM drafts tasks from an approved design.', { totalFiles: 34, truncated: true })
]

// What the real delivery review reads live from GitHub and the audit log
const deliveryReviewExtras: Record<string, Partial<DeliveryReview>> = {
  'e-history': {
    rounds: [
      {
        round: 2, verdict: 'approved', reviewer: { id: 'a-rita', name: 'Rita' }, headSha: '223c2ab94d',
        summary: 'The export now takes its name from the project.', findings: [], at: ago(30)
      },
      {
        round: 1, verdict: 'approved', reviewer: { id: 'a-rita', name: 'Rita' }, headSha: 'b2c3d4e5f6',
        summary: 'The CSV and the link agree on the columns.',
        findings: [{ level: 'non_blocking', text: 'COR-340 and COR-341 could share a header row', taskRefs: ['COR-340', 'COR-341'] }], at: ago(60 * 5)
      }
    ],
    lastFeedback: {
      text: 'Name the file after the project, not the delivery.', at: ago(60 * 3), headSha: 'b2c3d4e5f6',
      fixTasks: [{ id: 't-cor-342', ref: 'COR-342', title: 'Fix integration: name the export after the project' }],
      files: approveFiles, totalFiles: approveFiles.length, truncated: false,
      diffUrl: 'https://github.com/cormacrw/corral/compare/b2c3d4e5f6...223c2ab94d'
    }
  },
  // Approved on an older head, and the review of this one stopped retrying
  'e-capped': {
    rounds: [{ round: 1, verdict: 'approved', reviewer: { id: 'a-rita', name: 'Rita' }, headSha: 'older-head', summary: 'Moves work on the old board.', findings: [], at: ago(60 * 8) }]
  },
  'e-moved': { conflictPending: true, targetMovedBy: 2 },
  'e-tags': { mergeCommitSha: '5d4c3b2a1f0e9d8c7b6a' },
  'e-alerts': {
    targetMovedBy: 3,
    rounds: [{
      round: 1, verdict: 'approved', reviewer: { id: 'a-rita', name: 'Rita' }, headSha: '214c2ab94d',
      summary: 'Failed runs and runner disconnects share one alert path.',
      findings: [{ level: 'non_blocking', text: 'Both alerts could share one title format', taskRefs: ['COR-23', 'COR-24'] }], at: ago(45)
    }]
  },
  'e-webhooks': {
    lastFeedback: {
      text: 'Back off for longer after the third failure.', at: ago(120), headSha: 'a1b2c3d4e5',
      fixTasks: [{ id: 't-cor-25', ref: 'COR-25', title: 'Queue failed webhooks' }],
      files: approveFiles, totalFiles: approveFiles.length, truncated: false,
      diffUrl: 'https://github.com/cormacrw/corral/compare/a1b2c3d4e5...215c2ab94d'
    }
  }
}

// Same shape as the server's: one row per board task. Null for an unknown delivery.
export function deliveryReview(id: string): DeliveryReview | null {
  const delivery = deliveries.find(e => e.id === id)
  if (!delivery) return null
  const board = tasks.filter(t => t.parentId === id && isOnBoard(t.status))
  const rows = board.map((t): DeliveryReviewTaskRow => {
    const human = t.humanReview && t.submission === null && t.status === 'merged'
    return {
      id: t.id, ref: t.ref, title: t.title, kind: t.kind, merged: t.status === 'merged',
      prNumber: t.pr?.number ?? null, prUrl: t.pr?.url ?? null, integratedCommit: t.submission?.integrated ?? null,
      reviewedBy: human ? 'human' : t.status === 'merged' || t.status === 'ready_to_merge' ? 'reviewer' : null,
      criteria: t.acceptanceCriteria,
      criteriaMet: t.acceptanceCriteria.filter(c => c.met === true || (human && c.checkedByHuman)).length,
      criteriaTotal: t.acceptanceCriteria.length,
      evidence: evidence[t.id] ?? [],
      humanReview: t.submission !== null && t.humanReview,
      humanChecks: t.submission ? t.acceptanceCriteria.filter(c => c.checkedByHuman).map(c => c.id) : []
    }
  })
  return {
    parentId: id, title: delivery.title, goal: delivery.description, reviewMode: delivery.reviewMode, state: delivery.reviewState,
    targetBranch: 'main', headSha: id === 'e-moved' && delivery.reviewState === 'human_review' ? 'stale-head' : delivery.prHeadSha,
    pr: delivery.prNumber === null ? null : { number: delivery.prNumber, url: delivery.prUrl!, title: delivery.title, body: `## What\n\n${delivery.description}`, baseBranch: 'main', headBranch: delivery.branch!, headSha: 'e7c2a91', files: approveFiles, totalFiles: approveFiles.length, truncated: false },
    gateChecks: [{ name: 'lint', conclusion: 'success', url: null }, { name: 'test', conclusion: 'success', url: null }],
    targetMovedBy: 0, rounds: [], tasks: rows, seenByHuman: rows.filter(r => r.reviewedBy === 'human').length,
    lastFeedback: null, conflictPending: false,
    mergeCommitSha: null, ...deliveryReviewExtras[id]
  }
}

const eligible = { eligible: true, failingGate: null, failedGates: [] }

export const pullRequests: PullRequestStatus[] = [
  // Sent back: changes requested on an older commit, a failing check and a conflict
  pullRequest('COR-3', {
    review: { verdict: 'changes_requested', headSha: '1a2b3c4d5e', forHeadCommit: false, createdAt: ago(90) },
    ci: { status: 'failing', checks: [{ name: 'lint', conclusion: 'success', url: null }, { name: 'test', conclusion: 'failure', url: null }] },
    branch: { name: 'corral/cor-3-static-prototype', mergeable: false, mergeableState: 'dirty', upToDate: true, rebase: 'conflict' },
    evidenceComplete: false,
    merge: { eligible: false, failingGate: 'approvalIsForHeadCommit', failedGates: ['approvalIsForHeadCommit', 'requiredChecksPassed', 'evidenceComplete', 'mergeable'] }
  }),
  // In review: not reviewed yet, CI still running, behind the base
  pullRequest('COR-4', {
    review: null,
    ci: { status: 'pending', checks: [{ name: 'lint', conclusion: 'success', url: null }, { name: 'test', conclusion: 'pending', url: null }] },
    branch: { name: 'design/COR-4', mergeable: true, mergeableState: 'behind', upToDate: false, rebase: 'requested' },
    merge: { eligible: false, failingGate: 'approvalIsForHeadCommit', failedGates: ['approvalIsForHeadCommit', 'requiredChecksPassed'] }
  }),
  pullRequest('COR-5', { humanReviewOutstanding: true, merge: eligible }),
  pullRequest('COR-7', { merge: eligible })
]

// Proposed plans by the Reins conversation that proposed them. Plans are
// Factory's (D36); the conversations are Reins' (apps/reins-ui/app/prototype).
export const plans: Record<string, Plan[]> = {
  's-1': [
    {
      id: 'plan-1', sessionId: 's-1', projectId: 'p-corral', parentId: null, version: 1, title: 'Design tasks',
      summary: 'A design task type whose deliverable is an approved, versioned prototype.', status: 'proposed', approvedAt: null,
      deliveries: [{ key: 'E1', id: 'e-design', title: 'Design tasks', reviewMode: 'parent' }],
      tasks: [
        { key: 'T1', change: 'added', revises: false, taskId: 't-cor-13', parentId: 'e-design', ref: 'COR-13', title: 'Design review screen', description: '', implementationPlan: '', status: 'draft', priority: 'high', humanReview: true, dependsOn: [] },
        { key: 'T2', change: 'added', revises: false, taskId: 't-cor-14', parentId: 'e-design', ref: 'COR-14', title: 'Approve a design version', description: '', implementationPlan: '', status: 'draft', priority: 'urgent', humanReview: false, dependsOn: ['T1'] },
        { key: 'T3', change: 'added', revises: false, taskId: 't-cor-15', parentId: 'e-design', ref: 'COR-15', title: 'Pin a design version to a task', description: '', implementationPlan: '', status: 'draft', priority: 'low', humanReview: false, dependsOn: ['T2'] }
      ],
      createdAt: ago(60 * 25)
    }
  ],
  's-3': [
    {
      id: 'plan-3', sessionId: 's-3', projectId: 'p-corral', parentId: null, version: 1, title: 'Board polish',
      summary: 'Steadier cards while runs start, and a look at long columns.', status: 'proposed', approvedAt: null,
      deliveries: [],
      tasks: [
        { key: 'T1', change: 'added', revises: false, taskId: 't-cor-16', parentId: null, ref: 'COR-16', title: 'Cards jump when a run starts', description: '', implementationPlan: '', status: 'draft', priority: 'medium', humanReview: false, dependsOn: [] },
        { key: 'T2', change: 'added', revises: false, taskId: 't-cor-17', parentId: null, ref: 'COR-17', title: 'Spike: virtualise long columns', description: '', implementationPlan: '', status: 'draft', priority: 'low', humanReview: false, dependsOn: [] }
      ],
      createdAt: ago(60 * 50)
    }
  ],
  's-4': [
    {
      id: 'plan-4', sessionId: 's-4', projectId: 'p-corral', parentId: null, version: 1, title: 'Keep the Plan conversation within a phone\'s screen width',
      summary: 'Long tokens wrap; code blocks and tables scroll in their own box.', status: 'approved', approvedAt: ago(30), deliveries: [],
      tasks: [
        { key: 'T1', change: 'added', revises: false, taskId: null, parentId: null, ref: null, title: 'Wrap long tokens in messages', description: '', implementationPlan: '', status: 'draft', priority: 'high', humanReview: false, dependsOn: [] }
      ],
      createdAt: ago(60)
    }
  ]
}

export const repos: RepoList = {
  signedIn: true,
  fetchedAt: ago(1),
  repos: [
    { nameWithOwner: 'cormacrw/corral', description: 'An autonomous software factory', isPrivate: true, updatedAt: ago(30), defaultBranch: 'main', selectable: false, reason: 'used_by_project', usedBy: { slug: 'corral', name: 'Corral' } },
    { nameWithOwner: 'cormacrw/test-app', description: 'Test repository', isPrivate: false, updatedAt: ago(60 * 24), defaultBranch: 'main', selectable: true, reason: null, usedBy: null }
  ]
}

export const clis: CliStatus[] = [
  { id: 'claude', name: 'Claude Code', version: '2.1.0', signedIn: true },
  { id: 'codex', name: 'Codex', version: '0.50.0', signedIn: false }
]

export const releaseNotes: ReleaseNotesItem[] = [{
  id: 'release-demo', deploymentId: 'release-demo', type: 'release_notes',
  project: { id: projects[0]!.id, slug: projects[0]!.slug, name: projects[0]!.name, thumbnailColor: projects[0]!.thumbnailColor, thumbnailUrl: projects[0]!.thumbnailUrl },
  subject: 'Release notes', preview: 'A clearer board and faster task reviews.',
  sender: { name: agents.find(a => a.role === 'pm')?.name ?? 'PM', role: 'pm' }, at: ago(5),
  fromSha: '6a3b2c1', toSha: '9d8e7f6',
  notes: '## What shipped\n\n- **Clearer board:** COR-3 makes tasks easier to find.\n- Faster task reviews and a more useful Inbox.\n- Attachments are now checked with SHA-256.',
  notesStatus: 'ready', unread: true, taskId: null, taskRef: null, prUrl: null, resolution: null
}]
export const pmMessages: PmMessageItem[] = [{
  id: 'message-demo', type: 'pm_message', project: null, sessionId: 's-3',
  subject: 'Board updates', preview: 'The board now opens faster.', body: 'The board now **opens faster**. See COR-3 for details.',
  sender: releaseNotes[0]!.sender, at: ago(2), unread: true, taskId: null, taskRef: null, prUrl: null, resolution: null
}]
export const resolvedInbox: Inbox['resolved'] = []

// A delivery rebase's question, with what became of an earlier one's approval
const deliveryDecision: DeliveryRebaseDecision = {
  id: 'decision-1', runId: 'run-1', raisedAt: ago(40), answer: null,
  question: 'Should a CSV export keep filtered rows only, now that main exports everything?',
  bindingDecision: 'D31 in docs/decisions.md',
  alternatives: [
    { label: 'Keep filtered exports', effect: 'Exports match the table the user is looking at, as you approved.', changesBehaviour: false },
    { label: 'Follow main', effect: 'Exports always include every row, and the filter is ignored.', changesBehaviour: true }
  ],
  affectedChanges: ['abc1234 on main: export every row', 'COR-41: filtered exports', 'apps/web-ui/app/utils/export.ts']
}

export const deliveryHistory: DeliveryHistoryEntry[] = [
  { id: '1', at: ago(120), actor: 'You', event: 'human_approved', text: 'You approved the task\'s PR', detail: {} },
  { id: '2', at: ago(90), actor: 'Corral', event: 'rebased', text: 'Task\'s PR rebased; CI runs again', detail: {} },
  { id: '3', at: ago(90), actor: 'Corral', event: 'approval_retained', text: 'Approval kept across the rebase: Approved 6f1c2ab94d, rebased 6f1c2ab94d to 2be07c11a3. The reviewer confirmed the resolution keeps the approved behaviour: both sides kept in export.ts.', detail: {} }
]

// Items opened in the prototype, by ID (POST /inbox/read)
export const readItems = new Set<string>()

// The inbox is derived from the tasks above that need the human
export function inbox(): Inbox {
  const needsYou: Inbox['needsYou'] = tasks
    .filter(t => t.status === 'human_review' || t.status === 'blocked' || t.status === 'failed')
    .map((t) => {
      const project = projects.find(p => p.id === t.projectId)!
      const type = t.status === 'human_review' ? 'human_review' as const : t.ref === 'COR-42' ? 'question' as const : t.status === 'blocked' ? 'blocked' as const : 'failed' as const
      const subject = type === 'human_review' ? `Review ${t.title}` : t.title
      const body = (t.type === 'spike' ? comments[t.id]?.findLast(c => c.body.startsWith('## Findings'))?.body : null) ?? t.statusReason ?? 'The reviewer approved this change and it needs your review.'
      const message = t.ref === 'COR-5'
        ? 'I fixed the approval flow you flagged. Approving a version now supersedes earlier versions in the same transaction. The reviewer approved the change; it is ready for your review.'
        : t.type === 'spike' ? 'I recommend exponential backoff with jitter and replay from the last event ID. The findings are ready for you to accept.' : body
      return {
        id: t.id,
        type,
        project: { id: project.id, slug: project.slug, name: project.name, thumbnailColor: project.thumbnailColor, thumbnailUrl: project.thumbnailUrl },
        taskId: t.id,
        taskRef: t.ref,
        subject,
        preview: message.slice(0, 200),
        message,
        since: t.ref === 'COR-5' ? { at: ago(30), text: 'Keep earlier evidence and show the approval result.', notes: [], fixTasks: [] } : null,
        newArtifacts: [
          ...(t.type === 'design' ? (designVersions[t.id] ?? []).slice(0, 1).map(v => ({ id: v.id, kind: 'design' as const, name: `Design v${v.version}`, url: v.previewUrl, taskRef: null, at: v.createdAt })) : []),
          ...(evidence[t.id] ?? []).filter(e => e.kind !== 'note' && e.url && e.createdAt > (t.ref === 'COR-5' ? ago(30) : '')).map(e => ({ id: e.id, kind: e.kind as Exclude<Evidence['kind'], 'note'>, name: e.fileName!, url: e.url!, taskRef: null, at: e.createdAt }))
        ],
        body,
        sender: type === 'failed' ? { name: 'Corral', role: 'system' as const } : type === 'human_review' ? { name: 'Rita', role: 'reviewer' as const } : { name: 'Victor', role: 'developer' as const },
        at: t.updatedAt,
        prUrl: t.pr?.url ?? null,
        resolution: null,
        unread: !readItems.has(t.id)
      }
    })
  for (const review of deliveries.filter(e => e.reviewState === 'human_review')) {
    const project = projects.find(p => p.id === review.projectId)!
    const stopped = review.id === 'e-capped'
    const body = stopped ? 'The integration review failed 3 times on this head. Review it yourself, or request changes.' : 'The combined diff matches the task\'s goal. Failed runs and runner disconnects share one alert path, and the tasks agree on its payload.'
    needsYou.push({
      id: review.id, type: 'delivery_review', findings: [], reviewRounds: [], parentId: review.id, taskId: null, taskRef: null, subject: review.title,
      project: { id: project.id, slug: project.slug, name: project.name, thumbnailColor: project.thumbnailColor, thumbnailUrl: project.thumbnailUrl },
      preview: body, body, message: body, sender: stopped ? { name: 'Corral', role: 'system' } : { name: 'Rita', role: 'reviewer' }, at: review.updatedAt,
      // The head moved after this was read, so the mock refuses any action on it
      prUrl: review.prUrl!, resolution: null, headSha: review.id === 'e-moved' ? 'stale-head' : review.prHeadSha!,
      tasks: tasks.filter(t => t.parentId === review.id).map(task => ({ task, evidence: evidence[task.id] ?? [], humanReview: task.humanReview, humanChecks: task.submission ? task.acceptanceCriteria.filter(c => c.checkedByHuman).map(c => c.id) : [] })),
      since: null, newArtifacts: [], unread: !readItems.has(review.id)
    })
  }
  const conflict = deliveries.find(e => e.sync?.state === 'deciding')
  if (conflict) {
    const project = projects.find(p => p.id === conflict.projectId)!
    const body = deliveryDecision.question
    needsYou.push({
      id: conflict.id, type: 'delivery_conflict', parentId: conflict.id, taskId: null, taskRef: null, subject: conflict.title,
      project: { id: project.id, slug: project.slug, name: project.name, thumbnailColor: project.thumbnailColor, thumbnailUrl: project.thumbnailUrl },
      preview: body, body, message: body, sender: { name: 'Corral', role: 'system' }, at: conflict.updatedAt,
      prUrl: conflict.prUrl!, resolution: null, headSha: conflict.prHeadSha!, targetBranch: 'main', decision: deliveryDecision, since: null, newArtifacts: [], unread: !readItems.has(conflict.id)
    })
  }
  const completed = tasks.find(t => t.status === 'merged')!
  const project = projects.find(p => p.id === completed.projectId)!
  const merged: TaskInboxItem = {
    id: 'activity-merged', type: 'activity',
    project: { id: project.id, slug: project.slug, name: project.name, thumbnailColor: project.thumbnailColor, thumbnailUrl: project.thumbnailUrl },
    taskId: completed.id, taskRef: completed.ref, subject: completed.title,
    preview: 'The task was merged.', body: 'The task was merged.',
    sender: { name: 'Corral', role: 'system' }, at: completed.updatedAt,
    prUrl: completed.pr?.url ?? null, resolution: null, unread: !readItems.has('activity-merged')
  }
  const activity: Inbox['activity'] = [merged]
  needsYou.push(...pmMessages.filter(m => !m.resolution))
  needsYou.sort((a, b) => b.at.localeCompare(a.at))
  activity.push(...releaseNotes.filter(r => !r.resolution))
  activity.sort((a, b) => b.at.localeCompare(a.at))
  const approved = { ...merged, id: 'activity-approved', body: 'You approved and merged it', preview: 'You approved and merged it', resolution: 'You approved and merged it', sender: { name: 'Rita', role: 'reviewer' as const }, unread: false }
  const deliveryMoment = (id: string, parentId: string, event: string, body: string, resolution: string | null): DeliveryActivityItem => {
    const delivery = deliveries.find(e => e.id === parentId)!
    const project = projects.find(p => p.id === delivery.projectId)!
    return {
      id, type: 'delivery_activity', event, parentId, taskId: null, taskRef: null, subject: delivery.title, preview: body, body,
      project: { id: project.id, slug: project.slug, name: project.name, thumbnailColor: project.thumbnailColor, thumbnailUrl: project.thumbnailUrl },
      sender: resolution ? { name: 'You', role: 'system' } : { name: 'Corral', role: 'system' }, at: ago(40), prUrl: delivery.prUrl, resolution, unread: !resolution && !readItems.has(id)
    }
  }
  activity.push(
    deliveryMoment('audit-e-audit', 'e-audit', 'opened', 'Task\'s PR opened', null),
    deliveryMoment('audit-e-themes', 'e-themes', 'conflict', 'Task\'s PR conflict: apps/web-ui/app/pages/board.vue', null),
    deliveryMoment('audit-e-tags', 'e-tags', 'merged', 'Task\'s PR merged', null)
  )
  const approvedDelivery = deliveryMoment('audit-e-digest', 'e-digest', 'human_approved', 'You approved the task\'s PR', 'You approved the task\'s PR')
  return { needsYou, activity, resolved: [...pmMessages.filter(m => m.resolution), ...resolvedInbox, approved, approvedDelivery, ...releaseNotes.filter(r => r.resolution)], count: needsYou.length }
}

// Different cohorts make every window visibly distinct. Marketing site has no
// merges in 7d, demonstrating the window-specific empty state.
export function flowMetrics(slug: string, window: FlowMetricsQuery['window']): FlowMetrics {
  const scale = window === '7d' ? 1 : window === '30d' ? 2 : 3
  const empty = slug === 'marketing-site' && window === '7d'
  const pair = (hours: number) => ({ medianMs: hours * scale * 3_600_000, p90Ms: hours * scale * 1.8 * 3_600_000 })
  return {
    window,
    mergedTaskCount: empty ? 0 : 3 * scale,
    leadTime: empty ? pair(0) : pair(48),
    cycleTime: empty ? pair(0) : pair(12),
    timeInStatus: empty
      ? []
      : [
          { status: 'backlog', ...pair(36) },
          { status: 'ready', ...pair(2) },
          { status: 'in_progress', ...pair(4) },
          { status: 'agent_review', ...pair(1) },
          { status: 'human_review', ...pair(4) },
          { status: 'ready_to_merge', ...pair(1) }
        ],
    runsByRole: empty
      ? []
      : [
          { role: 'developer', duration: pair(0.5), queueWait: pair(0.1) },
          { role: 'reviewer', duration: pair(0.2), queueWait: pair(0.05) },
          { role: 'pm', duration: pair(0.1), queueWait: pair(0.02) }
        ],
    averageDeveloperRuns: empty ? 0 : scale,
    sessions: empty
      ? []
      : [
          { round: 'revision' as const, sessionStart: 'resumed_warm' as const, runs: 6 * scale, inputTokens: 18_000 * scale, cacheWriteTokens: 40_000 * scale, cacheReadTokens: 900_000 * scale, outputTokens: 30_000 * scale, costedRuns: 6 * scale, weightedCost: 1.1 * scale },
          { round: 'revision' as const, sessionStart: 'fresh' as const, runs: 4 * scale, inputTokens: 16_000 * scale, cacheWriteTokens: 240_000 * scale, cacheReadTokens: 400_000 * scale, outputTokens: 24_000 * scale, costedRuns: 4 * scale, weightedCost: 2.48 * scale }
        ],
    fixes: { reReviewed: empty ? 0 : 2 * scale, skippedReview: empty ? 0 : 5 * scale, deliveryDeveloperRuns: empty ? 0 : 3 * scale },
    deliveryReviews: { reviews: empty ? 0 : 5 * scale, deliveries: empty ? 0 : 3 * scale, perDelivery: empty ? 0 : 5 / 3 },
    tokens: { firstBuild: empty ? 0 : 1_400_000 * scale, followUp: empty ? 0 : 450_000 * scale },
    slowestTasks: empty
      ? []
      : (slug === 'corral' ? ['COR-1', 'COR-10', 'COR-2'] : ['WEB-2']).map((ref, i) => ({
          ref, leadTimeMs: (72 - i * 12) * scale * 3_600_000, dominantStatus: 'backlog'
        }))
  }
}

// The Complete column's approved design also exercises the reopening panel.
export const designVersions: Record<string, TaskDesignVersion[]> = {
  't-cor-41': [{
    id: 'design-cor-41-v2', version: 2, status: 'submitted', branch: 'design/COR-41', commitSha: 'prototype-navigation-review',
    spec: '# Navigation prototype\n\n## Screens\n- navigation: project links and board states',
    // In the static fixture, the same app's board is the submitted preview.
    screenshots: [], previewUrl: './#/projects/corral/board', feedback: null, planSessionId: null, createdAt: ago(10)
  }],
  't-cor-40': [{
    id: 'design-cor-40-v1', version: 1, status: 'approved', branch: 'design/COR-40', commitSha: 'prototype-navigation',
    spec: '# Navigation prototype\n\n## Screens\n- navigation: project links and board states',
    screenshots: [], previewUrl: 'about:blank', feedback: null, planSessionId: null, createdAt: ago(30)
  }]
}

// Sorted slowest p95 first, as the server does. The threshold is its default.
export const perfSummaries: Record<PerfWindow, PerfSummary> = {
  '1h': {
    window: '1h',
    slowThresholdMs: 500,
    routes: [
      { name: '/api/projects/:slug/pull-requests', count: 12, p50Ms: 212, p95Ms: 386, maxMs: 402, avgDbTimeMs: 41.2, avgQueries: 6 },
      { name: '/api/tasks/:ref', count: 38, p50Ms: 31, p95Ms: 74, maxMs: 91, avgDbTimeMs: 12.5, avgQueries: 5.2 },
      { name: '/api/inbox', count: 21, p50Ms: 18, p95Ms: 42, maxMs: 55, avgDbTimeMs: 9.1, avgQueries: 3 }
    ],
    pages: [
      { name: '/projects/[slug]/board', count: 9, p50Ms: 240, p95Ms: 430 },
      { name: '/tasks/[ref]', count: 14, p50Ms: 120, p95Ms: 260 }
    ],
    vitals: { LCP: 1840, INP: 120, CLS: 0.04 }
  },
  '24h': {
    window: '24h',
    slowThresholdMs: 500,
    routes: [
      { name: '/api/projects/:slug/pull-requests', count: 184, p50Ms: 318, p95Ms: 942, maxMs: 1610, avgDbTimeMs: 58.4, avgQueries: 6.4 },
      { name: '/api/plan/sessions/:id', count: 96, p50Ms: 142, p95Ms: 561, maxMs: 804, avgDbTimeMs: 96.7, avgQueries: 14.2 },
      { name: '/api/tasks/:ref', count: 612, p50Ms: 34, p95Ms: 118, maxMs: 340, avgDbTimeMs: 14.3, avgQueries: 5.4 },
      { name: '/api/inbox', count: 430, p50Ms: 21, p95Ms: 66, maxMs: 148, avgDbTimeMs: 10.8, avgQueries: 3 },
      { name: '/api/runner', count: 288, p50Ms: 1.4, p95Ms: 3.2, maxMs: 9.8, avgDbTimeMs: 0, avgQueries: 0 }
    ],
    pages: [
      { name: '/projects/[slug]/board', count: 74, p50Ms: 310, p95Ms: 1240 },
      { name: '/inbox/[[itemId]]', count: 121, p50Ms: 180, p95Ms: 620 },
      { name: '/tasks/[ref]', count: 203, p50Ms: 140, p95Ms: 390 },
      { name: '/settings/[[section]]', count: 11, p50Ms: 60, p95Ms: 120 }
    ],
    vitals: { LCP: 2860, INP: 180, CLS: 0.27 }
  },
  '7d': {
    window: '7d',
    slowThresholdMs: 500,
    routes: [
      { name: '/api/projects/:slug/pull-requests', count: 1302, p50Ms: 344, p95Ms: 1180, maxMs: 4120, avgDbTimeMs: 62.9, avgQueries: 6.3 },
      { name: '/api/plan/sessions/:id', count: 701, p50Ms: 156, p95Ms: 720, maxMs: 2230, avgDbTimeMs: 104.1, avgQueries: 14.8 },
      { name: '/api/designs/:versionId/files/*', count: 240, p50Ms: 88, p95Ms: 512, maxMs: 960, avgDbTimeMs: 22, avgQueries: 2 },
      { name: '/api/tasks/:ref', count: 4388, p50Ms: 36, p95Ms: 131, maxMs: 876, avgDbTimeMs: 15, avgQueries: 5.4 },
      { name: '/api/inbox', count: 3127, p50Ms: 23, p95Ms: 71, maxMs: 412, avgDbTimeMs: 11.2, avgQueries: 3 },
      { name: '/api/runner', count: 2016, p50Ms: 1.5, p95Ms: 3.6, maxMs: 21, avgDbTimeMs: null, avgQueries: null }
    ],
    pages: [
      { name: '/projects/[slug]/board', count: 502, p50Ms: 330, p95Ms: 1460 },
      { name: '/inbox/[[itemId]]', count: 866, p50Ms: 190, p95Ms: 710 },
      { name: '/tasks/[ref]', count: 1422, p50Ms: 150, p95Ms: 420 },
      { name: '/reins/[sessionId]', count: 318, p50Ms: 130, p95Ms: 380 },
      { name: '/settings/[[section]]', count: 57, p50Ms: 65, p95Ms: 140 }
    ],
    vitals: { LCP: 4310, INP: 540, CLS: 0.08 }
  }
}

// Settings → MCP (D37): where outside agents connect, and one token in use
export const mcpSettings: McpSettings = {
  url: 'https://mcp.corral.example/mcp',
  toolsets: [
    { toolset: 'factory.read', app: 'factory', tools: [
      { name: 'list_projects', description: 'Every project, with its settings.' },
      { name: 'list_tasks', description: 'A project\'s tasks, by status.' },
      { name: 'get_task', description: 'One task with its criteria and comments.' }
    ] },
    { toolset: 'stable.read', app: 'stable', tools: [
      { name: 'stable_list_machines', description: 'Every machine on the Stable runner network.' }
    ] }
  ]
}

export const mcpTokens: McpToken[] = [
  { id: 'mcp-token-1', name: 'Laptop Claude Code', hint: 'x7Qa', toolsets: ['factory.read'], createdAt: ago(60 * 24 * 3), lastUsedAt: ago(12), lastClient: 'cursor' }
]
