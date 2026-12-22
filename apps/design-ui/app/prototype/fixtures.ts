import type { CatalogComponent, DesignCatalogBuild, DesignOrigin, DesignProject, DesignSession, DesignTurn } from '@corral/contracts'

// The Design module's data for the static prototype (`pnpm prototype`, D20):
// one project per catalog state. Times are relative to when the bundle loads.

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()

const build = (id: string, status: DesignCatalogBuild['status'], commit: string, commitTitle: string, minutes: number, extra: Partial<DesignCatalogBuild> = {}): DesignCatalogBuild => ({
  id, status, commit, commitTitle, taskRef: null, runner: 'home-server', startedAt: ago(minutes + 2),
  finishedAt: status === 'succeeded' || status === 'failed' ? ago(minutes) : null, error: null, log: null, ...extra
})

const declaration = (stories: string) => ({ stories, command: 'pnpm catalog', folder: 'catalog-dist', declaredIn: '.corral/agents/designer.md' })

export const projects: DesignProject[] = [
  {
    key: 'web', name: 'Web app', repository: 'acme/web', defaultBranch: 'main', setup: 'declared',
    declaration: declaration('src/components/**/*.stories.ts'),
    catalog: build('b-web-2', 'succeeded', '4be1a9c', 'Merge WEB-88: Tag input accepts pasted lists', 95, { taskRef: 'WEB-88' }),
    build: null, components: 6, openSessions: 0
  },
  {
    key: 'field', name: 'Field app', repository: 'acme/field', defaultBranch: 'main', setup: 'declared',
    declaration: declaration('src/ui/**/*.stories.tsx'),
    catalog: build('b-field-1', 'succeeded', 'a07d3e2', 'Merge FLD-12: Larger tap targets', 60 * 26),
    build: build('b-field-2', 'failed', 'c91f0b7', 'Merge FLD-15: Offline banner', 40, {
      error: 'The catalog command exited with code 1.',
      log: '$ pnpm catalog\n> vite build --config catalog.config.ts\nsrc/ui/OfflineBanner.stories.tsx:4:10\n  error: Cannot find module "./OfflineBanner"\nERR_PNPM_RECURSIVE_RUN_FIRST_FAIL  exit code 1'
    }),
    components: 2, openSessions: 0
  },
  {
    key: 'handbook', name: 'Handbook', repository: 'acme/handbook', defaultBranch: 'main', setup: 'declared',
    declaration: declaration('theme/**/*.stories.ts'),
    catalog: null, build: build('b-hb-1', 'building', '5d2c8aa', 'Declare the component catalog', 1),
    components: 0, openSessions: 0
  },
  {
    key: 'invoices', name: 'Invoices', repository: 'acme/invoices', defaultBranch: 'main', setup: 'declared',
    declaration: declaration('packages/ui/**/*.stories.ts'),
    catalog: build('b-inv-1', 'succeeded', 'e3b9f21', 'Declare the component catalog', 60 * 5),
    build: null, components: 0, openSessions: 0
  },
  {
    key: 'landing', name: 'Landing site', repository: 'acme/landing', defaultBranch: 'main', setup: 'not_set_up',
    declaration: null, catalog: null, build: null, components: 0, openSessions: 0
  }
]

const origin = (commit: string, days: number, taskRef: string | null, taskTitle: string | null): DesignOrigin =>
  ({ commit, mergedAt: ago(days * 24 * 60), taskRef, taskTitle, version: null })

const component = (id: string, title: string, group: string, source: string, stories: [string, string, Record<string, unknown>][]): CatalogComponent => ({
  id, title, group, source,
  notes: `**${title}** as the product uses it.\n\n- Keep labels short.\n- Prefer the defaults.`,
  props: [
    { name: 'label', type: 'string', default: null, description: 'What the control says.' },
    { name: 'tone', type: `'neutral' | 'brand' | 'danger'`, default: `'brand'`, description: 'Colour, chosen by what the control does rather than how it should look.' },
    { name: 'disabled', type: 'boolean', default: 'false', description: 'Shown but not usable.' }
  ],
  stories: stories.map(([storyId, storyTitle, props]) => ({ id: storyId, title: storyTitle, path: `stories/${id}/${storyId}.html`, props }))
})

export const components: { project: string, component: CatalogComponent, origin: DesignOrigin }[] = [
  { project: 'web', origin: origin('19ac0e4', 3, 'WEB-71', 'Buttons keep their width while loading'), component: component('button', 'Button', 'Actions', 'src/components/actions/Button.vue', [['primary', 'Primary', { label: 'Save' }], ['danger', 'Danger', { label: 'Delete', tone: 'danger' }], ['disabled', 'Disabled', { label: 'Save', disabled: true }]]) },
  { project: 'web', origin: origin('77d01f3', 12, 'WEB-52', 'Menus close on Escape'), component: component('menu-button', 'MenuButton', 'Actions', 'src/components/actions/MenuButton.vue', [['default', 'Default', { label: 'More' }]]) },
  { project: 'web', origin: origin('4be1a9c', 0.1, 'WEB-88', 'Tag input accepts pasted lists'), component: component('tag-input', 'TagInput', 'Forms', 'src/components/forms/TagInput.vue', [['empty', 'Empty', { label: 'Tags' }], ['filled', 'Filled', { label: 'Tags', value: ['design', 'ops'] }]]) },
  { project: 'web', origin: origin('0f6e2d1', 30, null, null), component: component('text-field', 'TextField', 'Forms', 'src/components/forms/TextField.vue', [['default', 'Default', { label: 'Name' }], ['error', 'With an error', { label: 'Email', error: 'Not an address' }]]) },
  { project: 'web', origin: origin('b22c9e0', 8, 'WEB-60', 'Toasts stack from the bottom'), component: component('toast', 'Toast', 'Feedback', 'src/components/feedback/notifications/Toast.vue', [['info', 'Info', { label: 'Saved' }], ['error', 'Error', { label: 'Could not save', tone: 'danger' }]]) },
  { project: 'web', origin: origin('c3e5a71', 20, 'WEB-33', 'Empty states say what to do next'), component: component('empty-state', 'EmptyState', 'Feedback', 'src/components/feedback/EmptyState.vue', [['default', 'Default', { label: 'Nothing here yet' }]]) },
  {
    project: 'web',
    origin: { ...origin('5a1d0c9', 2, 'WEB-95', 'Alerts: compact layout'), version: { sessionId: 'ds-alert', sessionTitle: 'Compact alerts', number: 1 } },
    component: component('alert', 'Alert', 'Feedback', 'src/components/feedback/Alert.vue', [['info', 'Info', { label: 'Saved' }], ['error-retry', 'Error with retry', { label: 'Could not save', tone: 'danger' }], ['compact', 'Compact', { label: 'Runner offline', orientation: 'horizontal' }]])
  },
  { project: 'field', origin: origin('a07d3e2', 2, 'FLD-12', 'Larger tap targets'), component: component('tap-button', 'TapButton', 'Controls', 'src/ui/controls/TapButton.tsx', [['default', 'Default', { label: 'Check in' }]]) },
  { project: 'field', origin: origin('a07d3e2', 2, 'FLD-9', 'Job status at a glance'), component: component('job-status', 'JobStatus', 'Status', 'src/ui/status/JobStatus.tsx', [['on-site', 'On site', { label: 'On site' }], ['late', 'Late', { label: 'Late', tone: 'danger' }]]) }
]

// One idle session on the Web app's Button: two built turns, the second in the preview
const turn = (id: string, number: number, commit: string, minutes: number, touched: DesignTurn['touched']): DesignTurn => ({
  id, number, status: 'built', commit, steps: 3, startedAt: ago(minutes + 2), endedAt: ago(minutes),
  build: { status: 'succeeded', seconds: 38, error: null, log: null }, touched
})
const buttonStories = components[0]!.component.stories
const alertStories = components.find(c => c.component.id === 'alert')!.component.stories
export const sessions: DesignSession[] = [{
  id: 'ds-button', project: 'web', title: 'Button with a loading state', branch: 'design/session-ds-button', designer: 'Iris',
  status: 'idle', components: ['button'], createdAt: ago(40), updatedAt: ago(12), latestVersion: null, changedSinceVersion: false,
  messages: [
    { id: 'm1', sessionId: 'ds-button', role: 'human', kind: 'message', text: 'Give Button a loading state, with a story for it.', turnId: 't1', createdAt: ago(40) },
    { id: 'm2', sessionId: 'ds-button', role: 'designer', kind: 'message', text: 'Added a `loading` prop and a **Loading** story.', turnId: 't1', createdAt: ago(36) },
    { id: 'm3', sessionId: 'ds-button', role: 'human', kind: 'message', text: 'Keep the width while it loads.', turnId: 't2', createdAt: ago(20) },
    { id: 'm4', sessionId: 'ds-button', role: 'designer', kind: 'message', text: 'Done: the button keeps its width.', turnId: 't2', createdAt: ago(14) }
  ],
  turns: [
    turn('t1', 1, '7be1a04', 36, [{ componentId: 'button', storyId: 'loading', change: 'added' }]),
    turn('t2', 2, 'e2c9d31', 14, [{ componentId: 'button', storyId: 'loading', change: 'added' }, { componentId: 'button', storyId: 'primary', change: 'changed' }])
  ],
  stories: [
    { componentId: 'button', storyId: 'loading', componentTitle: 'Button', change: 'added', story: { id: 'loading', title: 'Loading', path: 'stories/button/loading.html', props: { label: 'Save', loading: true } } },
    { componentId: 'button', storyId: 'primary', componentTitle: 'Button', change: 'changed', story: buttonStories[0]! }
  ],
  preview: { turnId: 't2', turn: 2, commit: 'e2c9d31', builtAt: ago(12) },
  versions: [], live: []
},
// Sent to Factory as v1 four days ago; its build tasks pin that version
{
  id: 'ds-alert', project: 'web', title: 'Compact alerts', branch: 'design/session-ds-alert', designer: 'Iris',
  status: 'idle', components: ['alert'], createdAt: ago(60 * 24 * 4 + 30), updatedAt: ago(60 * 24 * 4),
  latestVersion: { id: 'v-alert-1', number: 1, sentAt: ago(60 * 24 * 4), planSessionId: 's-design-alert' }, changedSinceVersion: false,
  messages: [
    { id: 'ma1', sessionId: 'ds-alert', role: 'human', kind: 'message', text: 'Banners need a one-line alert. Add a compact layout with the action on the right.', turnId: 'ta1', createdAt: ago(60 * 24 * 4 + 30) },
    { id: 'ma2', sessionId: 'ds-alert', role: 'designer', kind: 'message', text: 'Added `orientation="horizontal"` and a **Compact** story: title and action on one line.', turnId: 'ta1', createdAt: ago(60 * 24 * 4 + 22) }
  ],
  turns: [turn('ta1', 1, 'c41f88e', 60 * 24 * 4 + 20, [{ componentId: 'alert', storyId: 'compact', change: 'added' }, { componentId: 'alert', storyId: 'error-retry', change: 'changed' }])],
  stories: [
    { componentId: 'alert', storyId: 'compact', componentTitle: 'Alert', change: 'added', story: alertStories[2]! },
    { componentId: 'alert', storyId: 'error-retry', componentTitle: 'Alert', change: 'changed', story: alertStories[1]! }
  ],
  preview: { turnId: 'ta1', turn: 1, commit: 'c41f88e', builtAt: ago(60 * 24 * 4 + 20) },
  versions: [{
    id: 'v-alert-1', sessionId: 'ds-alert', number: 1, note: '', branch: 'design/session-ds-alert', commit: 'c41f88e', sentAt: ago(60 * 24 * 4),
    covers: [{ componentId: 'alert', title: 'Alert', stories: [{ id: 'compact', title: 'Compact' }, { id: 'error-retry', title: 'Error with retry' }] }],
    screenshots: 2, planSessionId: 's-design-alert',
    tasks: [{ ref: 'WEB-95', title: 'Alerts: compact layout', status: 'merged' }, { ref: 'WEB-96', title: 'Banners use the compact alert', status: 'in_progress' }]
  }],
  live: []
},
// The last turn's rebuild failed: nothing can be sent until a turn builds
{
  id: 'ds-icon', project: 'web', title: 'Button icon on the right', branch: 'design/session-ds-icon', designer: 'Iris',
  status: 'idle', components: ['button'], createdAt: ago(90), updatedAt: ago(30), latestVersion: null, changedSinceVersion: false,
  messages: [
    { id: 'mi1', sessionId: 'ds-icon', role: 'human', kind: 'message', text: 'Let Button put its icon after the label.', turnId: 'ti1', createdAt: ago(90) },
    { id: 'mi2', sessionId: 'ds-icon', role: 'designer', kind: 'message', text: 'Added `trailing` and a **Trailing icon** story.', turnId: 'ti1', createdAt: ago(84) },
    { id: 'mi3', sessionId: 'ds-icon', role: 'human', kind: 'message', text: 'Space it like the leading icon.', turnId: 'ti2', createdAt: ago(40) },
    { id: 'mi4', sessionId: 'ds-icon', role: 'designer', kind: 'message', text: 'Matched the gap.', turnId: 'ti2', createdAt: ago(32) }
  ],
  turns: [
    turn('ti1', 1, 'ab40c1f', 82, [{ componentId: 'button', storyId: 'trailing', change: 'added' }]),
    { ...turn('ti2', 2, '9e07d55', 30, []), status: 'build_failed', build: { status: 'failed', seconds: 9, error: 'The catalog command exited with code 1.', log: '$ pnpm catalog\nsrc/components/actions/Button.vue:12:3\n  error: Unexpected token\nexit code 1' } }
  ],
  stories: [
    { componentId: 'button', storyId: 'trailing', componentTitle: 'Button', change: 'added', story: { id: 'trailing', title: 'Trailing icon', path: 'stories/button/trailing.html', props: { label: 'Next', trailing: true } } }
  ],
  preview: { turnId: 'ti1', turn: 1, commit: 'ab40c1f', builtAt: ago(80) },
  versions: [], live: []
}]
