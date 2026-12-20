import { ago } from '#layers/factory/app/prototype/fixtures'
import type { CatalogComponent, CatalogManifest, CatalogStory, DesignCatalogBuild, DesignMessage, DesignOrigin, DesignProject, DesignSession, DesignTurn, DesignVersion } from '#layers/design/app/queries/types'

// Design's prototype data (D20, `pnpm prototype`): what the Design service
// (D41) would return. The catalog lists real Corral components, so the
// stand-in viewer (DesignStoryStage) can render them.

const build = (id: string, status: DesignCatalogBuild['status'], commit: string, commitTitle: string, taskRef: string | null, started: number, took: number | null, extra: Partial<DesignCatalogBuild> = {}): DesignCatalogBuild =>
  ({ id, status, commit, commitTitle, taskRef, runner: 'home-server', startedAt: ago(started), finishedAt: took === null ? null : ago(started - took), error: null, log: null, ...extra })

const CORRAL_DECLARATION = { stories: '{apps/factory-ui,packages/frontend/ui}/app/**/*.stories.ts', command: 'pnpm --filter web catalog', folder: 'apps/web-ui/catalog-dist', declaredIn: '.corral/agents/designer.md' }

export const BUILD_LOG = `$ pnpm catalog
> mobile-app@0.4.0 catalog
> corral-catalog build --out catalog-dist

collected 14 story files
src/components/TripCard.stories.ts:12:3
  error: story "delayed" names prop "status" with value "late",
  which TripCard does not accept ("on_time" | "delayed" | "cancelled")

1 story file failed. No catalog written.
 ELIFECYCLE  Command failed with exit code 1.`

export const projects: DesignProject[] = [
  {
    key: 'corral', name: 'Corral', repository: 'cormacrw/corral', defaultBranch: 'main', setup: 'declared', declaration: CORRAL_DECLARATION,
    catalog: build('b-41', 'succeeded', '59b0321b', 'COR-560: Decide the Design module (D41)', 'COR-560', 95, 2), build: null, components: 0, openSessions: 0
  },
  {
    key: 'mobile-app', name: 'Mobile app', repository: 'cormacrw/corral-mobile', defaultBranch: 'main', setup: 'declared',
    declaration: { stories: 'src/components/**/*.stories.ts', command: 'pnpm catalog', folder: 'catalog-dist', declaredIn: 'CORRAL.md' },
    catalog: build('b-17', 'succeeded', '8c41d2aa', 'MOB-31: Trip list empty state', 'MOB-31', 60 * 30, 2),
    build: build('b-18', 'failed', 'e07f5b13', 'MOB-34: Delayed trips', 'MOB-34', 42, 1, { error: 'The catalog command failed with exit code 1.', log: BUILD_LOG }),
    components: 0, openSessions: 0
  },
  {
    key: 'docs-site', name: 'Docs site', repository: 'cormacrw/corral-docs', defaultBranch: 'main', setup: 'declared',
    declaration: { stories: 'components/**/*.stories.ts', command: 'pnpm catalog', folder: 'catalog-dist', declaredIn: 'CLAUDE.md' },
    catalog: null, build: build('b-1', 'building', '2f9a6c04', 'DOC-12: Declare the component catalog', 'DOC-12', 1, null), components: 0, openSessions: 0
  },
  {
    key: 'billing', name: 'Billing', repository: 'cormacrw/billing', defaultBranch: 'main', setup: 'declared',
    declaration: { stories: 'web/src/**/*.stories.ts', command: 'pnpm catalog', folder: 'web/catalog-dist', declaredIn: 'CORRAL.md' },
    catalog: build('b-3', 'succeeded', '71be09d5', 'BIL-8: Declare the component catalog', 'BIL-8', 60 * 5, 1), build: null, components: 0, openSessions: 0
  },
  {
    key: 'marketing-site', name: 'Marketing site', repository: 'cormacrw/marketing-site', defaultBranch: 'main', setup: 'not_set_up', declaration: null,
    catalog: null, build: null, components: 0, openSessions: 0
  }
]

const story = (component: string, id: string, title: string, props: Record<string, unknown>, slot?: string): CatalogStory =>
  ({ id, title, path: `stories/${component}/${id}/index.html`, props, ...(slot && { slot }) })
const prop = (name: string, type: string, fallback: string | null, description: string) => ({ name, type, default: fallback, description })

const BASE = 'packages/frontend/ui/app/components/app'
const SHARED = 'apps/factory-ui/app/components/shared'
const TABS = [{ label: 'Overview', value: 'overview' }, { label: 'Evidence', value: 'evidence', badge: 4 }, { label: 'Activity', value: 'activity' }]

export const components: CatalogComponent[] = [
  {
    id: 'app-button', title: 'AppButton', group: 'Base', source: `${BASE}/AppButton.vue`,
    notes: 'Every button in the product: a shadcn Button with icon, loading, tone and link handling in one place. Defaults to a compact solid primary button.\n\n- Use `color="neutral" variant="outline"` for the secondary action beside a primary one.\n- `loading` keeps the label and swaps the icon for a spinner, so the button doesn\'t change width.',
    props: [prop('label', 'string', null, 'The button\'s text'), prop('icon', 'string', null, 'Leading icon, an `i-hugeicons-…` name'), prop('color', 'Tone', '\'primary\'', 'primary, neutral, success, warning, info or error'), prop('variant', 'ButtonAppearance', '\'solid\'', 'solid, outline, soft, subtle, ghost or link'), prop('size', '\'xs\' | \'sm\' | \'md\' | \'lg\' | \'xl\'', '\'md\'', 'Height and type size'), prop('loading', 'boolean', 'false', 'Shows a spinner and blocks clicks'), prop('to', 'string', null, 'Renders a link instead of a button')],
    stories: [
      story('app-button', 'primary', 'Primary', { label: 'Save changes' }),
      story('app-button', 'secondary', 'Secondary', { label: 'Cancel', color: 'neutral', variant: 'outline' }),
      story('app-button', 'with-icon', 'With icon', { label: 'New task', icon: 'i-hugeicons-add-01' }),
      story('app-button', 'loading', 'Loading', { label: 'Saving', loading: true }),
      story('app-button', 'destructive', 'Destructive', { label: 'Delete project', color: 'error', icon: 'i-hugeicons-delete-02' }),
      story('app-button', 'ghost', 'Ghost', { label: 'Dismiss', color: 'neutral', variant: 'ghost' })
    ]
  },
  {
    id: 'app-badge', title: 'AppBadge', group: 'Base', source: `${BASE}/AppBadge.vue`,
    notes: 'A short label with a tone. Subtle is the default in lists; solid is for counts that need attention.',
    props: [prop('label', 'string | number', null, 'The badge\'s text'), prop('color', 'Tone', '\'primary\'', 'The tone'), prop('variant', 'Appearance', '\'solid\'', 'solid, outline, soft or subtle'), prop('size', '\'xs\' | \'sm\' | \'md\' | \'lg\'', '\'md\'', 'Height and type size')],
    stories: [
      story('app-badge', 'solid', 'Solid', { label: 'New' }),
      story('app-badge', 'subtle-success', 'Subtle, success', { label: 'Merged', color: 'success', variant: 'subtle' }),
      story('app-badge', 'subtle-warning', 'Subtle, warning', { label: 'Needs you', color: 'warning', variant: 'subtle' }),
      story('app-badge', 'outline', 'Outline', { label: 'Draft', color: 'neutral', variant: 'outline' })
    ]
  },
  {
    id: 'app-alert', title: 'AppAlert', group: 'Base', source: `${BASE}/AppAlert.vue`,
    notes: 'An inline message with a tone, an optional icon and actions. Errors that can be retried carry a Retry action.',
    props: [prop('title', 'string', null, 'The first line'), prop('description', 'string', null, 'The detail under it'), prop('color', 'Tone', '\'neutral\'', 'The tone'), prop('actions', 'AlertAction[]', '[]', 'Buttons under the text'), prop('orientation', '\'horizontal\' | \'vertical\'', '\'vertical\'', 'Where the actions sit')],
    stories: [
      story('app-alert', 'info', 'Info', { title: 'A newer design version was sent', description: 'Two build tasks pinned to v1 haven\'t started. Review them before they do.', color: 'info', icon: 'i-hugeicons-information-circle' }),
      story('app-alert', 'error-retry', 'Error with retry', { title: 'Could not load the board', description: 'The server didn\'t answer.', color: 'error', icon: 'i-hugeicons-alert-circle', actions: [{ label: 'Retry' }] }),
      story('app-alert', 'compact', 'Compact', { title: 'Runner offline', color: 'warning', icon: 'i-hugeicons-alert-02', orientation: 'horizontal', actions: [{ label: 'Open Stable', color: 'neutral', variant: 'outline' }] })
    ]
  },
  {
    id: 'app-input', title: 'AppInput', group: 'Base', source: `${BASE}/AppInput.vue`,
    notes: 'A one-line text field. Inside `AppFormField` it takes the field\'s id and label.',
    props: [prop('icon', 'string', null, 'Leading icon'), prop('size', '\'xs\' | \'sm\' | \'md\' | \'lg\' | \'xl\'', '\'md\'', 'Height and type size'), prop('variant', '\'outline\' | \'soft\' | \'ghost\' | \'none\'', null, 'The field\'s chrome')],
    stories: [
      story('app-input', 'empty', 'Empty', { placeholder: 'Project name', class: 'w-64' }),
      story('app-input', 'search', 'Search', { placeholder: 'Search tasks…', icon: 'i-hugeicons-search-01', class: 'w-64' }),
      story('app-input', 'filled', 'Filled', { modelValue: 'Corral', class: 'w-64' })
    ]
  },
  {
    id: 'app-switch', title: 'AppSwitch', group: 'Base', source: `${BASE}/AppSwitch.vue`,
    notes: 'An on/off setting that applies as soon as it is flipped.',
    props: [prop('label', 'string', null, 'The text beside the switch'), prop('disabled', 'boolean', 'false', 'Can\'t be flipped')],
    stories: [
      story('app-switch', 'off', 'Off', { label: 'Pause this project' }),
      story('app-switch', 'on', 'On', { label: 'Require human review', modelValue: true }),
      story('app-switch', 'disabled', 'Disabled', { label: 'Auto-merge', disabled: true })
    ]
  },
  {
    id: 'app-tabs', title: 'AppTabs', group: 'Base', source: `${BASE}/AppTabs.vue`,
    notes: 'Tabs for the sections of one page. Pills sit in toolbars; links sit under a page header.',
    props: [prop('items', 'TabItem[]', null, 'Label, value, icon and badge per tab'), prop('variant', '\'pill\' | \'link\'', '\'pill\'', 'The look'), prop('content', 'boolean', 'true', 'Render each tab\'s slot under the list')],
    stories: [
      story('app-tabs', 'pill', 'Pill', { items: TABS, content: false, modelValue: 'overview' }),
      story('app-tabs', 'link', 'Link', { items: TABS, content: false, variant: 'link', modelValue: 'evidence' })
    ]
  },
  {
    id: 'app-avatar', title: 'AppAvatar', group: 'Base', source: `${BASE}/AppAvatar.vue`,
    notes: 'A picture, or initials when there is none.',
    props: [prop('text', 'string', null, 'Initials shown without a picture'), prop('src', 'string', null, 'The picture'), prop('size', '\'2xs\' … \'3xl\'', '\'md\'', 'The box')],
    stories: [story('app-avatar', 'initials', 'Initials', { text: 'CW' }), story('app-avatar', 'large', 'Large', { text: 'IR', size: 'xl' })]
  },
  {
    id: 'status-badge', title: 'StatusBadge', group: 'Shared', source: `${SHARED}/StatusBadge.vue`,
    notes: 'A task\'s status in the shared vocabulary, with its tone. Never write a status label by hand.',
    props: [prop('status', 'TaskStatus', null, 'The task status'), prop('size', '\'xs\' | \'sm\' | \'md\'', '\'sm\'', 'Height and type size'), prop('label', 'string', null, 'Overrides the status\'s own label')],
    stories: [
      story('status-badge', 'ready', 'Ready', { status: 'ready' }),
      story('status-badge', 'in-progress', 'In progress', { status: 'in_progress' }),
      story('status-badge', 'in-review', 'In review', { status: 'in_review' }),
      story('status-badge', 'merged', 'Merged', { status: 'merged' })
    ]
  },
  {
    id: 'agent-avatar', title: 'AgentAvatar', group: 'Shared', source: `${SHARED}/AgentAvatar.vue`,
    notes: 'An agent\'s avatar, or the human\'s, with the working dot while it has a run.',
    props: [prop('name', 'string', null, 'The agent\'s name, or "You"'), prop('working', 'boolean', 'false', 'Shows the working dot'), prop('size', '\'2xs\' … \'4xl\'', '\'sm\'', 'The box')],
    stories: [story('agent-avatar', 'idle', 'Idle', { name: 'Iris', size: 'lg' }), story('agent-avatar', 'working', 'Working', { name: 'Victor', size: 'lg', working: true })]
  },
  {
    id: 'stat-tile', title: 'StatTile', group: 'Shared', source: `${SHARED}/StatTile.vue`,
    notes: 'One number on a dashboard, with its change against the window before and an optional sparkline.',
    props: [prop('label', 'string', null, 'What the number is'), prop('value', 'string | number', null, 'The number'), prop('hint', 'string', null, 'A line under it'), prop('delta', 'number', null, 'Change against the window before'), prop('spark', 'number[]', null, 'Values for the sparkline')],
    stories: [
      story('stat-tile', 'plain', 'Plain', { label: 'Merged this week', value: 12, hint: 'Across 2 projects', class: 'w-56' }),
      story('stat-tile', 'trend', 'With trend', { label: 'Cycle time', value: '3h 12m', delta: -18, deltaLabel: 'vs last week', goodWhen: 'down', spark: [8, 7, 7, 5, 6, 4, 3], class: 'w-56' })
    ]
  },
  {
    id: 'run-system-divider', title: 'RunSystemDivider', group: 'Runs', source: 'apps/factory-ui/app/features/runs/components/RunSystemDivider.vue',
    notes: 'A system line between an agent\'s messages: a session resumed, a model changed.',
    props: [prop('text', 'string', null, 'The line; task refs in it become links')],
    stories: [story('run-system-divider', 'resumed', 'Session resumed', { text: 'Session resumed on home-server', class: 'w-80' })]
  }
]

// The Mobile app's own components. The stand-in viewer draws them with the
// nearest Corral component (DesignStoryStage).
const MOBILE = 'src/components'
export const mobileComponents: CatalogComponent[] = [
  {
    id: 'primary-button', title: 'PrimaryButton', group: 'Controls', source: `${MOBILE}/PrimaryButton.tsx`,
    notes: 'The one main action on a screen. Full width at the bottom of a sheet.',
    props: [prop('label', 'string', null, 'The button\'s text'), prop('loading', 'boolean', 'false', 'Shows a spinner and blocks taps')],
    stories: [story('primary-button', 'default', 'Default', { label: 'Book this trip', size: 'lg' }), story('primary-button', 'loading', 'Loading', { label: 'Booking', size: 'lg', loading: true })]
  },
  {
    id: 'trip-status-badge', title: 'TripStatusBadge', group: 'Trips', source: `${MOBILE}/TripStatusBadge.tsx`,
    notes: 'A trip\'s status: on time, delayed or cancelled.',
    props: [prop('status', '\'on_time\' | \'delayed\' | \'cancelled\'', null, 'The trip\'s status')],
    stories: [
      story('trip-status-badge', 'on-time', 'On time', { label: 'On time', color: 'success', variant: 'subtle' }),
      story('trip-status-badge', 'delayed', 'Delayed', { label: 'Delayed 12 min', color: 'warning', variant: 'subtle' }),
      story('trip-status-badge', 'cancelled', 'Cancelled', { label: 'Cancelled', color: 'error', variant: 'subtle' })
    ]
  },
  {
    id: 'rider-avatar', title: 'RiderAvatar', group: 'Trips', source: `${MOBILE}/RiderAvatar.tsx`,
    notes: 'The rider\'s picture, or their initials.',
    props: [prop('name', 'string', null, 'The rider\'s name'), prop('size', '\'md\' | \'xl\'', '\'md\'', 'The box')],
    stories: [story('rider-avatar', 'initials', 'Initials', { text: 'MK' }), story('rider-avatar', 'large', 'Large', { text: 'MK', size: 'xl' })]
  }
]

// Which of them each project's current catalog holds
export const manifests: Record<string, CatalogManifest> = {
  'corral': { version: 1, components },
  'mobile-app': { version: 1, components: mobileComponents },
  'billing': { version: 1, components: [] }
}

const origin = (commit: string, minutes: number, taskRef: string | null, taskTitle: string | null, version: DesignOrigin['version'] = null): DesignOrigin => ({ commit, mergedAt: ago(minutes), taskRef, taskTitle, version })
export const origins: Record<string, DesignOrigin> = {
  'app-button': origin('1f6e0c92', 60 * 24 * 9, 'COR-512', 'Buttons keep their width while loading'),
  'app-badge': origin('a3d94e10', 60 * 24 * 20, 'COR-431', 'Badge sizes'),
  'app-alert': origin('4a37c5db', 60 * 24 * 2, 'COR-555', 'Alerts: horizontal layout', { sessionId: 'ds-alert', sessionTitle: 'Compact alerts', number: 1 }),
  'app-input': origin('b71c2f08', 60 * 24 * 31, 'COR-377', 'Input variants'),
  'app-switch': origin('0c2d7e55', 60 * 24 * 44, null, null),
  'app-tabs': origin('6b6b8f3f', 60 * 24 * 3, 'COR-548', 'Tabs: link variant'),
  'app-avatar': origin('d9120aa7', 60 * 24 * 60, null, null),
  'status-badge': origin('0151e875', 60 * 24 * 4, 'COR-545', 'Shared status vocabulary'),
  'agent-avatar': origin('18b92962', 60 * 24 * 5, 'COR-544', 'Working dot on avatars'),
  'stat-tile': origin('5e0b77c1', 60 * 24 * 12, 'COR-489', 'Flow metrics'),
  'run-system-divider': origin('18b92962', 60 * 24 * 5, 'COR-544', 'Turn setup events above the agent bubble'),
  'primary-button': origin('3b7e11c0', 60 * 24 * 14, 'MOB-22', 'Booking sheet'),
  'trip-status-badge': origin('8c41d2aa', 60 * 30, 'MOB-31', 'Trip list empty state'),
  'rider-avatar': origin('f20c6d71', 60 * 24 * 40, 'MOB-9', 'Rider profile')
}

const touched = (componentId: string, storyId: string, change: 'added' | 'changed', props?: Record<string, unknown>, title?: string): DesignSession['stories'][number] => {
  const c = components.find(x => x.id === componentId)!
  const base = c.stories.find(s => s.id === storyId)
  return { componentId, storyId, componentTitle: c.title, change, story: { ...(base ?? story(componentId, storyId, title ?? storyId, {})), ...(title && { title }), ...(props && { props: { ...base?.props, ...props } }) } }
}
const message = (sessionId: string, n: number, role: DesignMessage['role'], text: string, turnId: string | null, minutes: number, kind: DesignMessage['kind'] = 'message'): DesignMessage =>
  ({ id: `${sessionId}-m${n}`, sessionId, role, kind, text, turnId, createdAt: ago(minutes) })
const turn = (sessionId: string, number: number, status: DesignTurn['status'], commit: string | null, minutes: number, buildOf: DesignTurn['build'], refs: DesignTurn['touched']): DesignTurn =>
  ({ id: `${sessionId}-t${number}`, number, status, commit, steps: 0, startedAt: ago(minutes), endedAt: status === 'running' || status === 'queued' ? null : ago(minutes - 2), build: buildOf, touched: refs })
const ok = (seconds: number) => ({ status: 'succeeded' as const, seconds, error: null, log: null })

const SESSION_LOG = `$ pnpm --filter web catalog
collected 31 story files
packages/frontend/ui/app/components/app/AppButton.stories.ts:41:7
  error TS2322: Type '"right"' is not assignable to type '"start" | "end" | undefined'.

Catalog build failed. No bundle written.`

const base = (id: string, title: string, minutes: number, over: Partial<DesignSession>): DesignSession => ({
  id, project: 'corral', title, branch: `design/session-${id}`, designer: 'Iris', status: 'idle', components: ['app-button'],
  createdAt: ago(minutes + 60), updatedAt: ago(minutes), latestVersion: null, changedSinceVersion: false,
  messages: [], turns: [], stories: [], preview: null, versions: [], live: [], ...over
})

const alertVersion: DesignVersion = {
  id: 'dv-alert-1', sessionId: 'ds-alert', number: 1, note: 'Compact, one-line alerts for banners. Build the horizontal layout first.', branch: 'design/session-ds-alert', commit: 'c41f88e2', sentAt: ago(60 * 24 * 4),
  covers: [{ componentId: 'app-alert', title: 'AppAlert', stories: [{ id: 'compact', title: 'Compact' }, { id: 'error-retry', title: 'Error with retry' }] }],
  screenshots: 2, planSessionId: 's-design-alert',
  tasks: [{ ref: 'COR-555', title: 'Alerts: horizontal layout', status: 'merged' }, { ref: 'COR-556', title: 'Alerts: use compact in the runner banner', status: 'in_progress' }]
}

export const sessions: DesignSession[] = [
  // Idle: two turns, both rebuilt; ready to send
  base('ds-button', 'Button with a trailing shortcut hint', 12, {
    messages: [
      message('ds-button', 1, 'human', 'I want AppButton to show a keyboard shortcut after its label, like "Save ⌘S". Add a story for it.', null, 58),
      message('ds-button', 2, 'designer', 'Added a `shortcut` prop to AppButton and a **With shortcut** story. The hint sits after the label in a muted `kbd`, and hides while `loading`.', 'ds-button-t1', 55),
      message('ds-button', 3, 'human', 'Good. Make the hint work on the secondary button too, and show the loading state next to it so I can compare.', null, 20),
      message('ds-button', 4, 'designer', 'Done. The secondary story now carries a hint in the neutral tone, and **Loading** keeps the button\'s width with the hint hidden. Three stories changed in this session; switch between them above the preview.', 'ds-button-t2', 14)
    ],
    turns: [
      turn('ds-button', 1, 'built', '7be1a04c', 57, ok(41), [{ componentId: 'app-button', storyId: 'with-shortcut', change: 'added' }]),
      turn('ds-button', 2, 'built', 'e2c9d310', 19, ok(38), [{ componentId: 'app-button', storyId: 'secondary', change: 'changed' }, { componentId: 'app-button', storyId: 'loading', change: 'changed' }])
    ],
    stories: [
      touched('app-button', 'with-shortcut', 'added', { label: 'Save changes  ⌘S' }, 'With shortcut'),
      touched('app-button', 'secondary', 'changed', { label: 'Cancel  Esc' }),
      touched('app-button', 'loading', 'changed')
    ],
    preview: { turnId: 'ds-button-t2', turn: 2, commit: 'e2c9d310', builtAt: ago(12) }
  }),
  // The designer is working: the preview still shows the last turn
  base('ds-badge', 'Badge with a status dot', 1, {
    status: 'running', components: ['app-badge'],
    messages: [
      message('ds-badge', 1, 'human', 'Give AppBadge an optional leading dot for live states.', null, 30),
      message('ds-badge', 2, 'designer', 'Added a `dot` prop and a **With dot** story.', 'ds-badge-t1', 27),
      message('ds-badge', 3, 'human', 'Pulse the dot when the badge is the success tone.', null, 1)
    ],
    turns: [turn('ds-badge', 1, 'built', '90ab3e17', 29, ok(36), [{ componentId: 'app-badge', storyId: 'with-dot', change: 'added' }]), turn('ds-badge', 2, 'running', null, 1, null, [])],
    stories: [touched('app-badge', 'with-dot', 'added', { label: '● Live', color: 'success', variant: 'subtle' }, 'With dot')],
    preview: { turnId: 'ds-badge-t1', turn: 1, commit: '90ab3e17', builtAt: ago(26) },
    live: [
      { type: 'message', text: 'I\'ll add the pulse to the dot in AppBadge and cover it with a story.' },
      { type: 'tool_call', id: 'c1', tool: 'Read', input: { file_path: 'packages/frontend/ui/app/components/app/AppBadge.vue' } },
      { type: 'tool_result', id: 'c1', output: '<script lang="ts">…', isError: false },
      { type: 'tool_call', id: 'c2', tool: 'Edit', input: { file_path: 'packages/frontend/ui/app/components/app/AppBadge.vue' } }
    ]
  }),
  // The turn ended; its catalog build is running
  base('ds-tabs', 'Tabs with counts', 0, {
    status: 'rebuilding', components: ['app-tabs', 'app-badge'],
    messages: [
      message('ds-tabs', 1, 'human', 'Show a count on each tab, using AppBadge.', null, 40),
      message('ds-tabs', 2, 'designer', 'Each tab takes a `badge`, drawn with AppBadge in the subtle neutral tone.', 'ds-tabs-t1', 37),
      message('ds-tabs', 3, 'human', 'Make the active tab\'s badge the primary tone.', null, 4),
      message('ds-tabs', 4, 'designer', 'The active tab\'s badge is now solid primary; the others stay subtle. I changed both tab stories and added a badge story for the count.', 'ds-tabs-t2', 1)
    ],
    turns: [
      turn('ds-tabs', 1, 'built', '3c07b5e9', 39, ok(44), [{ componentId: 'app-tabs', storyId: 'pill', change: 'changed' }]),
      turn('ds-tabs', 2, 'rebuilding', 'f18a02d6', 3, { status: 'building', seconds: null, error: null, log: null }, [{ componentId: 'app-tabs', storyId: 'link', change: 'changed' }, { componentId: 'app-badge', storyId: 'count', change: 'added' }])
    ],
    stories: [touched('app-tabs', 'pill', 'changed'), touched('app-tabs', 'link', 'changed'), touched('app-badge', 'count', 'added', { label: 4, size: 'sm' }, 'Count')],
    preview: { turnId: 'ds-tabs-t1', turn: 1, commit: '3c07b5e9', builtAt: ago(36) }
  }),
  // The last turn's build failed: the preview keeps turn 1's bundle
  base('ds-icon', 'Button icon on the right', 6, {
    messages: [
      message('ds-icon', 1, 'human', 'Let AppButton put its icon after the label.', null, 50),
      message('ds-icon', 2, 'designer', 'Added `trailingIcon` stories: **Trailing icon** shows an arrow after the label.', 'ds-icon-t1', 46),
      message('ds-icon', 3, 'human', 'Rename the prop to `iconPosition` with start and end.', null, 9),
      message('ds-icon', 4, 'designer', 'Renamed to `iconPosition`. The stories are updated, but the catalog didn\'t build: one story still passes the old value. I can fix it in the next turn.', 'ds-icon-t2', 7)
    ],
    turns: [
      turn('ds-icon', 1, 'built', 'ab40c1f7', 49, ok(40), [{ componentId: 'app-button', storyId: 'trailing-icon', change: 'added' }]),
      turn('ds-icon', 2, 'build_failed', '5d7e93b0', 8, { status: 'failed', seconds: 12, error: 'The catalog command failed with exit code 2.', log: SESSION_LOG }, [{ componentId: 'app-button', storyId: 'trailing-icon', change: 'changed' }])
    ],
    stories: [touched('app-button', 'trailing-icon', 'added', { label: 'Continue', trailingIcon: 'i-hugeicons-arrow-right-02' }, 'Trailing icon')],
    preview: { turnId: 'ds-icon-t1', turn: 1, commit: 'ab40c1f7', builtAt: ago(45) }
  }),
  // Sent to Factory: v1 frozen, its Plan session open, build tasks pinned
  base('ds-alert', 'Compact alerts', 60 * 24 * 4, {
    components: ['app-alert'],
    latestVersion: { id: alertVersion.id, number: 1, sentAt: alertVersion.sentAt, planSessionId: alertVersion.planSessionId },
    messages: [
      message('ds-alert', 1, 'human', 'Banners need a one-line alert. Add a compact layout with the action on the right.', null, 60 * 24 * 4 + 40),
      message('ds-alert', 2, 'designer', 'Added `orientation="horizontal"` and a **Compact** story: title and action on one line, wrapping under 360 px.', 'ds-alert-t1', 60 * 24 * 4 + 35)
    ],
    turns: [turn('ds-alert', 1, 'built', 'c41f88e2', 60 * 24 * 4 + 38, ok(39), [{ componentId: 'app-alert', storyId: 'compact', change: 'added' }, { componentId: 'app-alert', storyId: 'error-retry', change: 'changed' }])],
    stories: [touched('app-alert', 'compact', 'added'), touched('app-alert', 'error-retry', 'changed')],
    preview: { turnId: 'ds-alert-t1', turn: 1, commit: 'c41f88e2', builtAt: ago(60 * 24 * 4 + 34) },
    versions: [alertVersion]
  })
]
