import { DEFAULT_AGENT_RUNTIME } from '@corral/core'
import type { Plan, PlanMessage, PlanSession } from '@corral/contracts'
import { ago, LONG_BLOCK, LONG_CODE, LONG_PATH, LONG_URL, WIDE_TABLE } from '#layers/factory/app/prototype/fixtures'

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
  },
  // Opened by Send to Factory in the Design module (D41)
  {
    id: 's-design-alert', projectId: 'p-corral', title: 'Build: Compact alerts', runtime: DEFAULT_AGENT_RUNTIME, model: null,
    preview: 'I read v1 of Compact alerts. I\'ll propose two build tasks, each pinned to v1.', unread: false, closed: false, status: 'none', activeRunId: null,
    createdAt: ago(60 * 24 * 4), updatedAt: ago(60 * 24 * 4 - 3)
  }
]

export const planMessages: Record<string, PlanMessage[]> = {
  's-design-alert': [
    { id: 'm-d1', sessionId: 's-design-alert', role: 'human', kind: 'message', text: 'Build [design v1 of “Compact alerts”](#/design/sessions/ds-alert) (AppAlert).\n\nCompact, one-line alerts for banners. Build the horizontal layout first.', recommendation: null, options: null, planId: null, runId: null, createdAt: ago(60 * 24 * 4) },
    { id: 'm-d2', sessionId: 's-design-alert', role: 'pm', kind: 'message', text: 'I read v1 of Compact alerts with `get_design`: it covers AppAlert\'s **Compact** and **Error with retry** stories. I\'ll propose two build tasks, each pinned to v1 and the stories it covers.', recommendation: null, options: null, planId: null, runId: null, createdAt: ago(60 * 24 * 4 - 3) }
  ],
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
