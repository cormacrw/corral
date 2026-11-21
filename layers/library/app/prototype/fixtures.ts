import type { LibraryPage, LibraryRead, LibraryStagedItem, LibraryStatus } from '@corral/contracts'

// The Library for the static prototype (D20): two pages, one source pair,
// and a librarian turn

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()

export const pages: LibraryPage[] = [
  {
    path: 'overview', title: 'Corral', summary: 'A software factory where agents build, review and ship code, run from your own CLIs.', revision: 3, updatedAt: ago(40),
    statuses: { established: 2 },
    sections: [
      { heading: 'What it is', body: 'Corral runs coding agents through your own `claude` and `codex` logins. **Factory** plans and delivers tasks; **Reins** is the agent you talk to; **Stable** is the network of machines; **Library** keeps the documentation.', status: 'established', sources: ['item-1'] },
      { heading: 'Where things live', body: '- `apps/server`: Factory\n- `packages/reins`: Reins\n- `apps/stable`: Stable\n- `packages/library`: Library', status: 'established', sources: [] }
    ],
    items: { 'item-1': { id: 'item-1', kind: 'code_snapshot', title: 'main at a1b2c3d: survey the repository', url: 'https://github.com/cormacrw/corral', state: null } },
    revisions: [{ revision: 3, change: 'written', reason: 'Library added', turnId: null, createdAt: ago(40) }, { revision: 1, change: 'created', reason: 'First survey', turnId: null, createdAt: ago(600) }]
  },
  {
    path: 'architecture/runner-network', title: 'The runner network', summary: 'How runners join Stable, take work from every app, and update.', revision: 2, updatedAt: ago(20),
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

export const reads: LibraryRead[] = [
  { id: 'read-1', reader: 'factory developer', tool: 'library_search', query: 'how runners reconnect', path: null, results: [{ path: 'architecture/runner-network', rank: 0.21 }], ok: true, helpful: null, note: null, createdAt: ago(8) },
  { id: 'read-2', reader: 'Laptop Claude Code (claude-code)', tool: 'library_search', query: 'kubernetes', path: null, results: [], ok: true, helpful: null, note: null, createdAt: ago(3) }
]
