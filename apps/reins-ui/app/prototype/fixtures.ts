import { DEFAULT_AGENT_RUNTIME } from '@corral/core'
import type { Plan, PlanMessage, PlanSession, PlanThreadAttention, PlanThreadItem } from '@corral/contracts'
import { agents, ago, LONG_BLOCK, LONG_CODE, LONG_PATH, LONG_URL, plans, projects, WIDE_TABLE } from '#layers/factory/app/prototype/fixtures'

// Reins' prototype data (D20, `pnpm prototype`): its conversations as the
// Reins server would return them. Their proposed plans and Drafts are
// Factory's (apps/factory-ui/app/prototype/fixtures.ts), as on the server.

export const planSessions: PlanSession[] = [
  {
    id: 's-idle', projectId: 'p-corral', title: 'Explore keyboard shortcuts', runtime: 'codex', model: null,
    preview: 'We can pick this up when you are ready.', unread: false, closed: false,
    status: 'none', activeRunId: null, createdAt: ago(120), updatedAt: ago(90)
  },
  {
    id: 's-1', projectId: 'p-corral', title: 'Design tasks', runtime: DEFAULT_AGENT_RUNTIME, model: null,
    preview: 'Here is a plan with six tasks. Approve it to put them on the board.',
    unread: true, closed: false, status: 'needs_approval', activeRunId: null, createdAt: ago(60 * 26), updatedAt: ago(60 * 25)
  },
  {
    id: 's-2', projectId: 'p-corral', title: 'Mobile push', runtime: DEFAULT_AGENT_RUNTIME, model: null,
    preview: 'Which push service should we use?', unread: false, closed: false, status: 'question', activeRunId: null,
    createdAt: ago(60 * 4), updatedAt: ago(60 * 3)
  },
  {
    id: 's-3', projectId: 'p-corral', title: 'Board polish', runtime: DEFAULT_AGENT_RUNTIME, model: null,
    preview: 'Here is a plan with two tasks. Approve it to put them on the board.', unread: false, closed: false, status: 'needs_approval', activeRunId: null,
    createdAt: ago(60 * 51), updatedAt: ago(60 * 50)
  },
  {
    id: 's-4', projectId: 'p-corral', title: 'Long tokens', runtime: DEFAULT_AGENT_RUNTIME, model: null,
    preview: 'Here is what widens the thread.', unread: false, closed: false, status: 'none', activeRunId: 'r-plan-2',
    createdAt: ago(60 * 2), updatedAt: ago(5)
  },
  {
    id: 's-5', projectId: 'p-corral', title: 'Flaky CI', runtime: DEFAULT_AGENT_RUNTIME, model: null,
    preview: 'The flaky test is the SSE reconnect one.', unread: true, closed: false, status: 'none', activeRunId: null,
    createdAt: ago(60 * 7), updatedAt: ago(60 * 6)
  },
  {
    id: 's-6', projectId: 'p-corral', title: 'Review screen design', runtime: DEFAULT_AGENT_RUNTIME, model: null,
    preview: 'Approve v2 of COR-4: Design review screen. Note: Start with the mobile layout', unread: false, closed: false, status: 'none', activeRunId: null,
    createdAt: ago(60 * 3), updatedAt: ago(60 * 2)
  }
]

export const planMessages: Record<string, PlanMessage[]> = {
  's-idle': [
    { id: 'm-idle', sessionId: 's-idle', role: 'pm', kind: 'message', text: 'We can pick this up when you are ready.', recommendation: null, options: null, planId: null, runId: null, createdAt: ago(90) }
  ],
  's-1': [
    { id: 'm-1', sessionId: 's-1', role: 'human', kind: 'message', text: 'Plan design tasks: prototypes the human approves before the build.', recommendation: null, options: null, planId: null, runId: null, createdAt: ago(60 * 26) },
    { id: 'm-2', sessionId: 's-1', role: 'pm', kind: 'message', text: 'Here is a plan with six tasks. Approve it to put them on the board.', recommendation: null, options: null, planId: 'plan-1', runId: null, createdAt: ago(60 * 25) }
  ],
  's-2': [
    { id: 'm-3', sessionId: 's-2', role: 'human', kind: 'message', text: 'Add push notifications for Needs you.', recommendation: null, options: null, planId: null, runId: null, createdAt: ago(60 * 4) },
    { id: 'm-4', sessionId: 's-2', role: 'pm', kind: 'question', text: 'Which push service should we use?', recommendation: 'Web Push', options: ['Web Push with VAPID keys', 'ntfy'], planId: null, runId: null, createdAt: ago(60 * 3) }
  ],
  's-3': [
    { id: 'm-5', sessionId: 's-3', role: 'human', kind: 'message', text: 'The board jumps around when runs start. Tidy it up.', recommendation: null, options: null, planId: null, runId: null, createdAt: ago(60 * 51) },
    { id: 'm-6', sessionId: 's-3', role: 'pm', kind: 'message', text: 'Here is a plan with two tasks. Approve it to put them on the board.', recommendation: null, options: null, planId: 'plan-3', runId: null, createdAt: ago(60 * 50) }
  ],
  's-4': [
    { id: 'm-7', sessionId: 's-4', role: 'human', kind: 'message', text: `On my phone the thread scrolls sideways. See ${LONG_PATH} and ${LONG_URL}, around \`${LONG_CODE}\`.\n\n${WIDE_TABLE}\n\n${LONG_BLOCK}`, recommendation: null, options: null, planId: null, runId: null, createdAt: ago(60 * 2) },
    { id: 'm-8', sessionId: 's-4', role: 'pm', kind: 'message', text: `Here is what widens the thread:\n\n- ${LONG_PATH}\n- [${LONG_URL}](${LONG_URL})\n- \`${LONG_CODE}\`\n\n${WIDE_TABLE}\n\n${LONG_BLOCK}`, recommendation: null, options: null, planId: 'plan-4', runId: 'r-plan-1', createdAt: ago(60) }
  ],
  's-5': [
    { id: 'm-9', sessionId: 's-5', role: 'human', kind: 'message', text: 'Why does CI keep failing on main?', recommendation: null, options: null, planId: null, runId: null, createdAt: ago(60 * 7) },
    { id: 'm-10', sessionId: 's-5', role: 'pm', kind: 'message', text: 'The flaky test is the SSE reconnect one. It waits a fixed 50 ms for the server to restart; polling for the reconnect would fix it.', recommendation: null, options: null, planId: null, runId: null, createdAt: ago(60 * 6) }
  ],
  's-6': [
    { id: 'm-11', sessionId: 's-6', role: 'human', kind: 'message', text: 'v2 of the review screen looks right. Approve it and start with the mobile layout.', recommendation: null, options: null, planId: null, runId: null, createdAt: ago(60 * 3) },
    {
      id: 'm-12', sessionId: 's-6', role: 'pm', kind: 'confirmation', text: 'Approve v2 of COR-4: Design review screen. Note: Start with the mobile layout', recommendation: null, options: null, planId: null, runId: 'r-plan-1', createdAt: ago(60 * 2),
      pendingAction: { tool: 'approve_design', input: { taskRef: 'COR-4', version: 2, note: 'Start with the mobile layout' }, summary: 'Approve v2 of COR-4: Design review screen. Note: Start with the mobile layout', status: 'pending', targetId: null, error: null, result: null }
    }
  ]
}

// What Juno does next in a session when you reply (mock-api.ts): asks the
// next question, then proposes the plan once they run out or you say stop
export const grilling: Record<string, { questions: Pick<PlanMessage, 'text' | 'recommendation' | 'options'>[], plan: Pick<Plan, 'title' | 'summary' | 'tasks'> }> = {
  's-2': {
    questions: [
      { text: 'What should a push say? Only the task and why it needs you, or a preview of the agent\'s message too?', recommendation: 'Task ref, title and the reason', options: ['Task ref, title and the reason', 'Include a preview of the message'] },
      { text: 'Which items should push? Everything in Needs you can get noisy.', recommendation: 'Questions and human review only', options: ['Everything in Needs you', 'Questions and human review only', 'Only blocked tasks'] },
      { text: 'Should tapping a push open the Inbox item, or the task page?', recommendation: 'The Inbox item', options: ['The Inbox item', 'The task page'] }
    ],
    plan: {
      title: 'Mobile push',
      summary: 'Web Push notifications for Needs you items, opening the Inbox item.',
      tasks: [
        { key: 'T1', change: 'added', revises: false, taskId: null, parentId: null, ref: null, title: 'VAPID keys and push subscriptions', description: '', implementationPlan: '', status: 'draft', priority: 'urgent', humanReview: false, dependsOn: [] },
        { key: 'T2', change: 'added', revises: false, taskId: null, parentId: null, ref: null, title: 'Send a push when an item needs you', description: '', implementationPlan: '', status: 'draft', priority: 'high', humanReview: true, dependsOn: ['T1'] },
        { key: 'T3', change: 'added', revises: false, taskId: null, parentId: null, ref: null, title: 'Open the Inbox item from a push', description: '', implementationPlan: '', status: 'draft', priority: 'low', humanReview: false, dependsOn: ['T2'] }
      ]
    }
  }
}

// What a thread waits on, or nothing when it's missing the data its status needs
function threadAttention(status: PlanSession['status'], last?: PlanMessage, plan?: Plan): PlanThreadAttention | null {
  if (status === 'question') {
    if (last?.kind !== 'question') return null
    return { status, question: { text: last.text, recommendation: last.recommendation, options: last.options }, plan: null, planId: null, failure: null }
  }
  if (status === 'needs_approval') {
    if (!plan) return null
    const summary = { id: plan.id, version: plan.version, title: plan.title, summary: plan.summary, deliveryCount: plan.deliveries.length, taskCount: plan.tasks.filter(t => t.change !== 'removed').length }
    return { status, question: null, plan: summary, planId: plan.id, failure: null }
  }
  return status === 'failed' && last?.kind === 'error' ? { status, question: null, plan: null, planId: null, failure: last.text } : null
}

// The conversations waiting on a decision, as GET /attention lists them for
// the Inbox: a question, a plan needing approval or a failed turn
export function attention(): PlanThreadItem[] {
  const items: PlanThreadItem[] = []
  for (const session of planSessions.filter(s => !s.closed && s.status !== 'none')) {
    const project = projects.find(p => p.id === session.projectId)
    const messages = planMessages[session.id] ?? []
    const last = messages.at(-1)
    const plan = plans[session.id]?.find(p => p.status === 'proposed')
    const waiting = threadAttention(session.status, last, plan)
    if (!waiting) continue
    items.push({
      ...waiting,
      id: session.id, type: 'plan_thread', sessionId: session.id,
      project: project ? { id: project.id, slug: project.slug, name: project.name, thumbnailColor: project.thumbnailColor, thumbnailUrl: project.thumbnailUrl } : null,
      subject: session.title, preview: session.preview ?? '',
      // When it started waiting: the question or failure, or the plan
      sender: { name: agents.find(a => a.role === 'pm')?.name ?? 'PM', role: 'pm' }, at: (session.status === 'needs_approval' ? plan?.createdAt : last?.createdAt) ?? session.updatedAt,
      taskId: null, taskRef: null, prUrl: null, resolution: null,
      runtime: session.runtime, unread: session.unread,
      activeRunId: session.activeRunId
    })
  }
  return items
}
