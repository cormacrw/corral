import type { CatalogComponent, DesignCatalogBuild, DesignOrigin, DesignProject } from '@corral/contracts'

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
  { project: 'field', origin: origin('a07d3e2', 2, 'FLD-12', 'Larger tap targets'), component: component('tap-button', 'TapButton', 'Controls', 'src/ui/controls/TapButton.tsx', [['default', 'Default', { label: 'Check in' }]]) },
  { project: 'field', origin: origin('a07d3e2', 2, 'FLD-9', 'Job status at a glance'), component: component('job-status', 'JobStatus', 'Status', 'src/ui/status/JobStatus.tsx', [['on-site', 'On site', { label: 'On site' }], ['late', 'Late', { label: 'Late', tone: 'danger' }]]) }
]
