import type { LibraryDashboard, LibraryPage, LibraryProject, LibraryStagedItem, LibraryStatus } from '@corral/contracts'

// The Library for the static prototype (D20): two pages, one source pair,
// and a librarian turn

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()

export const pages: LibraryPage[] = [
  {
    project: 'corral', path: 'overview', title: 'Corral', summary: 'A software factory where agents build, review and ship code, run from your own CLIs.', revision: 3, updatedAt: ago(40),
    statuses: { established: 2 },
    sections: [
      { heading: 'What it is', body: 'Corral runs coding agents through your own `claude` and `codex` logins. **Factory** plans and delivers tasks; **Chat** is where you talk to the agent; **Stable** is the network of machines; **Library** keeps the documentation.', status: 'established', sources: ['item-1'] },
      { heading: 'Where things live', body: '- `apps/factory-svc`: Factory\n- `apps/reins-svc`: Reins\n- `apps/stable-svc`: Stable\n- `apps/library-svc`: Library', status: 'established', sources: [] }
    ],
    items: { 'item-1': { id: 'item-1', kind: 'code_snapshot', title: 'main at a1b2c3d: survey the repository', url: 'https://github.com/cormacrw/corral', state: null } },
    revisions: [{ revision: 3, change: 'written', reason: 'Library added', turnId: null, createdAt: ago(40) }, { revision: 1, change: 'created', reason: 'First survey', turnId: null, createdAt: ago(600) }]
  },
  {
    project: 'corral', path: 'architecture/runner-network', title: 'The runner network', summary: 'How runners join Stable, take work from every app, and update.', revision: 2, updatedAt: ago(20),
    statuses: { established: 1, in_progress: 1 },
    sections: [
      { heading: 'Runners dial Stable', body: 'Each runner dials out to Stable over a WebSocket and keeps a credential of its own (D25, D34).', status: 'established', sources: ['item-2'] },
      { heading: 'The Library capability', body: 'Runners gain an agent capability for Library, which also reads GitHub with `gh` for it.', status: 'in_progress', sources: ['item-3'] }
    ],
    items: {
      'item-2': { id: 'item-2', kind: 'pull_request', title: '#412 Stable: one runner network for every app', url: 'https://github.com/cormacrw/corral/pull/412', state: 'merged' },
      'item-3': { id: 'item-3', kind: 'pull_request', title: '#431 Library', url: 'https://github.com/cormacrw/corral/pull/431', state: 'open' }
    },
    revisions: [{ revision: 2, change: 'written', reason: 'PR #431 opened', turnId: null, createdAt: ago(20) }]
  }
]

export const projects: LibraryProject[] = [
  { key: 'corral', name: 'corral', repository: 'cormacrw/corral', pages: 2, statuses: { established: 3, in_progress: 1 } }
]

export const items: LibraryStagedItem[] = [
  { id: 'item-3', kind: 'pull_request', title: '#431 Library', url: 'https://github.com/cormacrw/corral/pull/431', state: 'open', sourceKind: 'github_prs', repository: 'cormacrw/corral', status: 'absorbed', note: null, stagedAt: ago(25), processedAt: ago(20) },
  { id: 'item-4', kind: 'pull_request', title: '#432 Bump vitest', url: 'https://github.com/cormacrw/corral/pull/432', state: 'merged', sourceKind: 'github_prs', repository: 'cormacrw/corral', status: 'discarded', note: 'Dependency bump', stagedAt: ago(25), processedAt: ago(20) }
]

export const status: LibraryStatus = {
  syncing: false,
  sources: [
    { id: 'source-1', kind: 'code', repository: 'cormacrw/corral', branch: 'main', lastSyncedAt: ago(5), lastError: null, items: { pending: 0, absorbed: 3, discarded: 0 } },
    { id: 'source-2', kind: 'github_prs', repository: 'cormacrw/corral', branch: 'main', lastSyncedAt: ago(5), lastError: null, items: { pending: 1, absorbed: 12, discarded: 4 } }
  ],
  turns: [{ id: 'turn-1', state: 'ended', repository: 'cormacrw/corral', itemCount: 6, summary: 'Updated architecture/runner-network for #431; discarded the vitest bump.', error: null, startedAt: ago(24), endedAt: ago(20) }]
}

// A month of reads, rising as agents learn the Library is there
const day = (offset: number) => new Date(Date.now() - offset * 86_400_000).toISOString().slice(0, 10)
export const dashboard: LibraryDashboard = {
  days: 30, pages: 17, sections: 62, words: 14_820, bytes: 104_300,
  statuses: { established: 58, in_progress: 2, proposed: 1, superseded: 1 },
  projects: [{ project: 'corral', name: 'corral', pages: 16, words: 14_450 }, { project: null, name: 'Top level', pages: 1, words: 370 }],
  reads: {
    total: 412, window: 388, previous: 24, searches: 151, emptySearches: 17,
    byDay: Array.from({ length: 30 }, (_, i) => ({ date: day(29 - i), inCorral: Math.round(4 + i * 0.6 + (i % 3)), outside: Math.round(i / 6 + (i % 4 === 0 ? 2 : 0)) })),
    // 151 searches, 17 of them unanswered, fewer as the librarian fills the gaps
    searchesByDay: Array.from({ length: 30 }, (_, i) => ({ date: day(29 - i), answered: 3 + (i % 5 === 0 ? 2 : 1) + (i > 21 ? 1 : 0), unanswered: i < 12 ? 1 : i % 4 === 0 ? 1 : 0 }))
  },
  mostRead: [
    { project: 'corral', path: 'architecture/stable', title: 'Stable: the runner network', reads: 64 }, { project: 'corral', path: 'flows/task-integration', title: 'Delivering tasks with subtasks', reads: 41 },
    { project: 'corral', path: 'architecture/reins', title: 'Reins: the agent app', reads: 33 }, { project: 'corral', path: 'dev/commands-checks-and-ci', title: 'Commands, checks, tests and CI', reads: 29 },
    { project: 'corral', path: 'overview', title: 'Corral overview', reads: 22 }
  ],
  searchesThatFoundNothing: [{ query: 'kubernetes helm chart', times: 4 }, { query: 'how do I add a migration', times: 3 }, { query: 'cloudflare access policy', times: 2 }],
  growth: Array.from({ length: 30 }, (_, i) => ({ date: day(29 - i), pages: i < 8 ? 0 : Math.min(17, 16 + (i > 20 ? 1 : 0)) })),
  staged: { pending: 1, absorbed: 31, discarded: 4 },
  librarianTurns: 5
}
