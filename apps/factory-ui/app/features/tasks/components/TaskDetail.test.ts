// @vitest-environment happy-dom
import { VueQueryPlugin } from '@tanstack/vue-query'
import { enableAutoUnmount, flushPromises, mount, type DOMWrapper, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as vue from 'vue'
import type { AuditEntry, Comment, Run, Task } from '@corral/contracts'
import { api } from '#layers/factory/app/queries/api'
import { applyEvent } from '#layers/factory/app/queries/dependencies'
import { keys } from '#layers/factory/app/queries/keys'
import { testQueryClient } from '#layers/ui/app/lib/mount-with-query'
import AuditActivity from '#layers/factory/app/features/activity/components/AuditActivity.vue'
import TaskActivity from '#layers/factory/app/features/activity/components/TaskActivity.vue'
import TaskActivityFeed from '#layers/factory/app/features/activity/components/TaskActivityFeed.vue'
import DetailLoading from '#layers/factory/app/components/shared/DetailLoading.vue'
import DraftComposer from '#layers/factory/app/components/shared/DraftComposer.vue'
import TaskSectionToggle from '#layers/factory/app/features/tasks/components/TaskSectionToggle.vue'
import TaskRunTab from '#layers/factory/app/features/runs/components/TaskRunTab.vue'
import RunTranscript from '#layers/factory/app/features/runs/components/RunTranscript.vue'
import TaskCriteria from '#layers/factory/app/features/tasks/components/TaskCriteria.vue'
import TaskDeleteSection from '#layers/factory/app/features/tasks/components/TaskDeleteSection.vue'
import TaskDependencies from '#layers/factory/app/features/tasks/components/TaskDependencies.vue'
import TaskRichTextField from '#layers/factory/app/features/tasks/components/TaskRichTextField.vue'
import TaskDetail from '#layers/factory/app/features/tasks/components/TaskDetail.vue'
import TaskStatusNotices from '#layers/factory/app/features/tasks/components/TaskStatusNotices.vue'

vi.mock('#layers/factory/app/queries/api', () => ({
  ApiError: class extends Error {},
  api: {
    tasks: { byRef: vi.fn(), comments: vi.fn(), history: vi.fn(), evidence: vi.fn(), reviews: vi.fn(), patch: vi.fn(), remove: vi.fn(), comment: vi.fn(), transition: vi.fn(), resume: vi.fn() },
    runs: { list: vi.fn(), transcript: vi.fn() }
  }
}))

// A plain task with every field the detail reads
const baseTask = {
  id: 't-1', projectId: 'p-corral', ref: 'COR-1', number: 1, title: 'Task', description: null, implementationPlan: null,
  priority: 'medium', type: 'task', kind: 'normal', parentId: null, parentTask: null, rollup: null, humanReview: false,
  reviewRounds: 0, failedRuns: 0, paused: false, branch: null, pr: null, acceptanceCriteria: [], dependsOn: [], waitingOnDeliveries: [],
  lease: null, developer: null, reviewer: null, headSha: null, latestReview: null, mergeCommitSha: null, mergedAt: null,
  submission: null, gateChecks: null, design: null, status: 'backlog', statusReason: null, draftSession: null,
  createdAt: '2026-10-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z'
} as Task
const taskA = { ...baseTask, id: 'task-a', ref: 'COR-1', number: 1, title: 'Task A' } as Task
const taskB = { ...taskA, id: 'task-b', ref: 'COR-2', number: 2, title: 'Task B' } as Task

function deferred<T>() {
  let resolve = (_: T) => {}
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

// Stand-ins for the shared UI kit, with the controls a person uses
const { defineComponent, h } = vue
const value = (e: Event) => (e.target as HTMLInputElement).value
const AppButton = defineComponent({
  inheritAttrs: false,
  props: ['label', 'disabled', 'loading', 'type'],
  setup: (props, { attrs, slots }) => () => h('button', { ...attrs, type: props.type ?? 'button', disabled: props.disabled }, props.label ?? slots.default?.())
})
const AppInput = defineComponent({
  props: ['modelValue', 'placeholder'],
  emits: ['update:modelValue'],
  setup: (props, { emit }) => () => h('input', { placeholder: props.placeholder, value: props.modelValue, onInput: (e: Event) => emit('update:modelValue', value(e)) })
})
const AppTabs = defineComponent({
  props: ['modelValue', 'items'],
  emits: ['update:modelValue'],
  setup: (props, { emit, slots }) => () => h('div', (props.items as { label: string, value: string }[]).map(item =>
    h('button', { role: 'tab', onClick: () => emit('update:modelValue', item.value) }, [item.label, slots.trailing?.({ item })])))
})
const AppSwitch = defineComponent({
  props: ['modelValue'],
  emits: ['update:modelValue'],
  setup: (props, { emit }) => () => h('button', { role: 'switch', onClick: () => emit('update:modelValue', !props.modelValue) })
})
const AppModal = defineComponent({
  props: ['open'],
  setup: (props, { slots }) => () => props.open ? h('div', { role: 'dialog' }, [slots.body?.(), slots.footer?.()]) : null
})
const PromptComposer = defineComponent({
  props: { modelValue: { type: String, default: '' }, onSubmit: { type: Function, default: undefined } },
  emits: ['update:modelValue'],
  setup: (props, { emit }) => () => h('form', { onSubmit: (e: Event) => {
    e.preventDefault()
    void props.onSubmit?.(props.modelValue)
  } }, [h('textarea', { 'aria-label': 'Comment', 'value': props.modelValue, 'onInput': (e: Event) => emit('update:modelValue', value(e)) })])
})
const MarkdownText = defineComponent({ props: ['text'], setup: props => () => h('p', props.text) })
const AsyncTaskDescription = defineComponent({ setup: () => () => h('div', { 'data-testid': 'description-editor' }) })
const UiSkeleton = defineComponent({ name: 'UiSkeleton', setup: () => () => h('div') })

// The detail's own parts render; everything they're built from stays an inert tag
const components = {
  TaskActivity, TaskActivityFeed, TaskRunTab, RunTranscript, TaskSectionToggle, TaskCriteria, TaskDeleteSection, TaskDependencies, TaskRichTextField, TaskStatusNotices, DetailLoading, DraftComposer,
  AppButton, AppInput, AppTabs, AppSwitch, AuditActivity, AppModal, PromptComposer, MarkdownText, AsyncTaskDescription, UiSkeleton
}
const stubs = { TimeAgo: true, CriterionMetIcon: true, AgentAvatar: true, NuxtLink: true, teleport: true }

enableAutoUnmount(afterEach)
beforeEach(() => {
  sessionStorage.clear()
  for (const name of ['ref', 'computed', 'watch', 'onMounted', 'onBeforeUnmount', 'useTemplateRef', 'toRaw', 'nextTick'] as const) vi.stubGlobal(name, vue[name])
  vi.stubGlobal('useRoute', () => ({ query: {} }))
  vi.stubGlobal('useToast', () => ({ add: vi.fn() }))
  vi.stubGlobal('useTaskFlyout', () => ({ close: vi.fn(), open: vi.fn() }))
  vi.stubGlobal('useDevice', () => ({ isMobile: vue.ref(false) }))
  vi.stubGlobal('useShell', () => ({ projects: [{ id: taskA.projectId, slug: 'corral', prefix: 'COR', name: 'Corral' }], agents: [] }))
  vi.stubGlobal('useProjectLists', () => ({ tasks: vue.ref([]), deliveries: vue.ref([]) }))
  vi.mocked(api.tasks.byRef).mockImplementation(async ref => ref === 'COR-1' ? taskA : taskB)
  for (const side of [api.tasks.comments, api.tasks.history, api.tasks.evidence, api.tasks.reviews, api.runs.list]) vi.mocked(side).mockResolvedValue([])
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})

function mountDetail(client = testQueryClient()) {
  return mount(TaskDetail, {
    props: { taskRef: 'COR-1', mode: 'page' },
    global: { plugins: [[VueQueryPlugin, { queryClient: client }]], components, stubs }
  })
}
async function mounted(client = testQueryClient()) {
  const wrapper = mountDetail(client)
  await flushPromises()
  return wrapper
}

const box = (wrapper: VueWrapper) => wrapper.find<HTMLTextAreaElement>('textarea[aria-label="Comment"]')
async function submitComment(wrapper: VueWrapper, text: string) {
  await box(wrapper).setValue(text)
  await box(wrapper).element.form!.dispatchEvent(new Event('submit', { cancelable: true }))
  await flushPromises()
}
const button = (root: VueWrapper | Pick<DOMWrapper<Element>, 'findAll'>, label: string) => root.findAll('button').find(b => b.text() === label)!
const comment = (over: Partial<Comment> = {}) => ({ id: 'c-1', taskId: taskA.id, author: { kind: 'human', userId: 'me' }, body: 'Hello', pinned: false, createdAt: new Date().toISOString(), ...over }) as Comment
const switchTo = async (wrapper: VueWrapper, taskRef: string) => {
  await wrapper.setProps({ taskRef })
  await flushPromises()
}

it('keeps the count visible when folding criteria and resets on another task', async () => {
  vi.mocked(api.tasks.byRef).mockResolvedValueOnce({ ...taskA, acceptanceCriteria: [
    { id: 'a', position: 0, text: 'First check', met: true },
    { id: 'b', position: 1, text: 'Second check', met: null }
  ] })
  const wrapper = await mounted()
  const criteria = () => wrapper.get('[aria-label="Acceptance criteria"]')
  const toggle = () => criteria().get('button')
  function checkClosed() {
    expect(toggle().attributes('aria-expanded')).toBe('false')
    expect(toggle().text()).toContain('1 of 2')
    expect(criteria().find('li, form, p').exists()).toBe(false)
  }
  checkClosed()
  await toggle().trigger('click')
  expect(toggle().attributes('aria-expanded')).toBe('true')
  expect(criteria().text()).toContain('First check')
  expect(criteria().find('form').exists()).toBe(true)
  await toggle().trigger('click')
  checkClosed()
  await toggle().trigger('click')
  await switchTo(wrapper, 'COR-2')
  expect(toggle().attributes('aria-expanded')).toBe('false')
})

describe('task runs', () => {
  const latest = { id: 'new', number: 9, state: 'completed', agentName: 'Alex', role: 'developer' } as Run
  const older = { ...latest, id: 'old', number: 8, agentName: 'Sam' }
  async function openRun(runs: Run[]) {
    const client = testQueryClient()
    vi.mocked(api.runs.list).mockResolvedValue(runs)
    vi.mocked(api.runs.transcript).mockResolvedValue([{ type: 'message', text: 'Initial line' }])
    const wrapper = await mounted(client)
    expect(api.runs.transcript).not.toHaveBeenCalled()
    await button(wrapper, 'Run').trigger('click')
    await flushPromises()
    return { wrapper, client }
  }

  it('marks the Run tab only while a run is active, without loading its transcript', async () => {
    const client = testQueryClient()
    const wrapper = await mounted(client)
    const indicator = () => button(wrapper, 'Run').find('[role="img"]')
    expect(indicator().exists()).toBe(false)
    const key = keys.runs.list({ taskId: taskA.id })
    client.setQueryData(key, [{ ...older, state: 'running' }, latest])
    await flushPromises()
    expect(indicator().exists()).toBe(true)
    client.setQueryData(key, [latest, older])
    await flushPromises()
    expect(indicator().exists()).toBe(false)
    expect(api.runs.transcript).not.toHaveBeenCalled()
  })

  it('opens the active run ahead of a newer finished run and appends live lines', async () => {
    const { wrapper, client } = await openRun([latest, { ...older, state: 'running', endedAt: null, outcome: null }])
    expect(api.runs.transcript).toHaveBeenCalledWith(older.id)
    expect(wrapper.text()).toContain('Initial line')
    applyEvent(client, { type: 'run.events', runId: older.id, offset: 1, events: [{ type: 'message', text: 'Next line' }] })
    await flushPromises()
    expect(wrapper.text()).toContain('Next line')
    expect(api.runs.transcript).toHaveBeenCalledTimes(1)
  })

  it('opens the latest finished run when none is active', async () => {
    await openRun([latest, older])
    expect(api.runs.transcript).toHaveBeenCalledWith(latest.id)
  })

  it('shows an empty state without requesting a transcript', async () => {
    const { wrapper } = await openRun([])
    expect(wrapper.getComponent(TaskRunTab).find('[role="status"]').exists()).toBe(true)
    expect(api.runs.transcript).not.toHaveBeenCalled()
  })
})

it('expands the activity feed in time order and resets it for the next task', async () => {
  const at = (minute: number) => new Date(2026, 0, 1, 12, minute).toISOString()
  const event = (id: number, action: string, detail = {}): AuditEntry => ({
    id, action, detail, createdAt: at(id), projectId: taskA.projectId, taskId: taskA.id,
    actor: { kind: 'agent', role: 'developer', runId: 'r1' }, agentName: 'Robin'
  })
  const error = 'Connection lost'
  const history: AuditEntry[] = [
    // The server ends a failed run, so its entry stays under Corral and keeps the error
    { ...event(5, 'run.ended', { runId: 'r2', runNumber: 2, state: 'failed', error }), actor: { kind: 'system', component: 'server' }, agentName: null },
    event(4, 'run.ended', { runId: 'r1', runNumber: 1, state: 'completed', outcome: 'pr_rebased', review: 'needs_review', conflictedFiles: ['search.ts', 'index.ts'] }),
    event(2, 'task.claimed', { from: 'ready', to: 'in_progress' }),
    event(1, 'task.updated', { changed: ['priority'] })
  ]
  vi.mocked(api.tasks.history).mockResolvedValue(history)
  vi.mocked(api.tasks.comments).mockResolvedValue([comment({ body: 'Check ranking', createdAt: at(3) })])
  vi.mocked(api.runs.list).mockResolvedValue([{ id: 'r2', agentName: 'Robin', number: 2, state: 'failed', error, endedAt: at(5) } as Run])
  const wrapper = await mounted()
  const feed = () => wrapper.getComponent(TaskActivityFeed).text()
  expect(wrapper.findAll('[role="tab"]')).toHaveLength(3)
  expect(feed()).toMatch(/priority.*Check ranking.*Connection lost/)
  expect(feed()).not.toMatch(/ready|search.ts/)
  await box(wrapper).setValue('Draft')
  await wrapper.get('[role="switch"]').trigger('click')
  expect(feed()).toMatch(/priority.*Robin.*ready.*Check ranking.*needs_review.*search.ts.*index.ts.*Connection lost/)
  expect(feed().match(/Connection lost/g)).toHaveLength(1)
  expect(box(wrapper).element.value).toBe('Draft')
  await switchTo(wrapper, 'COR-2')
  expect(feed()).not.toContain('search.ts')
})

it('opens evidence directly from a PR link', async () => {
  vi.stubGlobal('useRoute', () => ({ query: { evidence: '1' } }))
  const wrapper = await mounted()
  expect(box(wrapper).exists()).toBe(false)
  await button(wrapper, 'Activity').trigger('click')
  expect(box(wrapper).exists()).toBe(true)
})

it('opens the next task on the default tab', async () => {
  const wrapper = await mounted()
  await wrapper.findAll('[role="tab"]').find(t => t.text().startsWith('Evidence'))!.trigger('click')
  expect(box(wrapper).exists()).toBe(false)
  await switchTo(wrapper, 'COR-2')
  expect(box(wrapper).exists()).toBe(true)
})

it('shows a task from a loaded project list while its own entry loads', async () => {
  vi.mocked(api.tasks.byRef).mockReturnValue(new Promise(() => {}))
  const loading = await mounted()
  expect(loading.findComponent(DetailLoading).exists()).toBe(true)

  const client = testQueryClient()
  client.setQueryData(keys.tasks.list('corral'), [taskA])
  const wrapper = await mounted(client)
  expect(wrapper.findComponent(DetailLoading).exists()).toBe(false)
  expect(wrapper.get<HTMLInputElement>('[aria-label="Title"]').element.value).toBe(taskA.title)
})

it('drops a save that finishes after moving to another task', async () => {
  const wrapper = await mounted()
  const save = deferred<Task>()
  vi.mocked(api.tasks.patch).mockReturnValue(save.promise)
  const title = wrapper.get('[aria-label="Title"]')
  await title.trigger('change')
  await switchTo(wrapper, 'COR-2')

  save.resolve({ ...taskA, title: 'Task A saved' })
  await flushPromises()
  expect(wrapper.get<HTMLInputElement>('[aria-label="Title"]').element.value).toBe('Task B')
  await title.trigger('change')
  expect(api.tasks.patch).toHaveBeenLastCalledWith(expect.anything(), 2, expect.anything())
})

it('leaves the next task\'s comments and draft alone when an older comment lands', async () => {
  const wrapper = await mounted()
  const sent = deferred<Comment>()
  vi.mocked(api.tasks.comment).mockReturnValue(sent.promise)
  await submitComment(wrapper, 'For task A')
  await switchTo(wrapper, 'COR-2')
  await box(wrapper).setValue('Draft for B')

  sent.resolve(comment({ id: 'c-a', body: 'For task A' }))
  await flushPromises()
  expect(box(wrapper).element.value).toBe('Draft for B')
  expect(wrapper.text()).not.toContain('For task A')
})

it('reopens from cache at once and refetches nothing while the data is fresh', async () => {
  const client = testQueryClient()
  client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, staleTime: 30_000 } })
  const first = await mounted(client)
  first.unmount()
  vi.clearAllMocks()
  const reopened = mountDetail(client)
  // Before anything has had a chance to resolve
  expect(reopened.find('[aria-label="Title"]').exists()).toBe(true)
  expect(reopened.findComponent(DetailLoading).exists()).toBe(false)
  await flushPromises()
  expect(api.tasks.byRef).not.toHaveBeenCalled()
  expect(api.tasks.comments).not.toHaveBeenCalled()
})

it('shows an agent\'s comment without refetching history or evidence', async () => {
  const client = testQueryClient()
  const wrapper = await mounted(client)
  vi.clearAllMocks()
  applyEvent(client, { type: 'comment.created', comment: comment({ body: 'From the agent', author: { kind: 'agent', agentId: 'a', runId: 'r', role: 'developer' } as Comment['author'] }) })
  await flushPromises()
  expect(wrapper.text()).toContain('From the agent')
  expect(api.tasks.history).not.toHaveBeenCalled()
  expect(api.tasks.evidence).not.toHaveBeenCalled()
})

it('shows a posted comment and empties the box before the server answers', async () => {
  const client = testQueryClient()
  const wrapper = await mounted(client)
  const sent = deferred<Comment>()
  vi.mocked(api.tasks.comment).mockReturnValue(sent.promise)
  await submitComment(wrapper, 'Hello')
  expect(wrapper.text()).toContain('Hello')
  expect(box(wrapper).element.value).toBe('')

  // The event can beat the response; only one comment ever stays
  applyEvent(client, { type: 'comment.created', comment: comment() })
  vi.mocked(api.tasks.comments).mockResolvedValue([comment()])
  sent.resolve(comment())
  await flushPromises()
  expect(client.getQueryData<Comment[]>(keys.tasks.comments('COR-1'))?.map(c => c.id)).toEqual(['c-1'])
})

it('removes a comment whose post failed and puts its draft back', async () => {
  const wrapper = await mounted()
  vi.mocked(api.tasks.comment).mockRejectedValue(new Error('Offline'))
  await submitComment(wrapper, 'Keep me')
  expect(wrapper.findAllComponents(MarkdownText).some(c => c.text() === 'Keep me')).toBe(false)
  expect(box(wrapper).element.value).toBe('Keep me')
})

it('keeps a failed comment\'s draft for when you return to its task', async () => {
  const wrapper = await mounted()
  const sent = deferred<Comment>()
  vi.mocked(api.tasks.comment).mockReturnValue(sent.promise.then(() => {
    throw new Error('Offline')
  }))
  await submitComment(wrapper, 'For task A')
  await switchTo(wrapper, 'COR-2')
  sent.resolve(comment())
  await flushPromises()
  expect(box(wrapper).element.value).toBe('')
  await switchTo(wrapper, 'COR-1')
  expect(box(wrapper).element.value).toBe('For task A')
})

it('shows a resume in the open task from its response', async () => {
  vi.mocked(api.tasks.byRef).mockResolvedValue({ ...taskA, paused: true })
  const wrapper = await mounted()
  const resumed = { ...taskA, paused: false }
  vi.mocked(api.tasks.resume).mockResolvedValue(resumed)
  vi.mocked(api.tasks.byRef).mockResolvedValue(resumed)
  await button(wrapper.get('[data-testid="task-paused"]'), 'Resume').trigger('click')
  await flushPromises()
  expect(api.tasks.resume).toHaveBeenCalledOnce()
  expect(wrapper.find('[data-testid="task-paused"]').exists()).toBe(false)
})

describe('a save that fails', () => {
  it('keeps the description editor open', async () => {
    const wrapper = await mounted()
    await wrapper.get('[aria-label="Edit description"]').trigger('click')
    const editor = () => wrapper.find('[data-testid="description-editor"]')
    expect(editor().exists()).toBe(true)
    vi.mocked(api.tasks.patch).mockRejectedValue(new Error('Conflict'))
    await button(wrapper, 'Save').trigger('click')
    await flushPromises()
    expect(editor().exists()).toBe(true)
    vi.mocked(api.tasks.patch).mockResolvedValue(taskA)
    await button(wrapper, 'Save').trigger('click')
    await flushPromises()
    expect(editor().exists()).toBe(false)
  })

  it('keeps a new criterion\'s text', async () => {
    const wrapper = await mounted()
    await wrapper.get('[aria-label="Acceptance criteria"] button').trigger('click')
    const input = () => wrapper.get<HTMLInputElement>('input[placeholder="Add criterion"]')
    await input().setValue('It works')
    vi.mocked(api.tasks.patch).mockRejectedValue(new Error('Conflict'))
    await input().element.form!.dispatchEvent(new Event('submit', { cancelable: true }))
    await flushPromises()
    expect(api.tasks.patch).toHaveBeenCalledWith(expect.anything(), 1, expect.objectContaining({ acceptanceCriteria: expect.arrayContaining([{ text: 'It works' }]) }))
    expect(input().element.value).toBe('It works')
    vi.mocked(api.tasks.patch).mockResolvedValue(taskA)
    await input().element.form!.dispatchEvent(new Event('submit', { cancelable: true }))
    await flushPromises()
    expect(input().element.value).toBe('')
  })
})

it('deletes once however often Delete is pressed', async () => {
  const wrapper = await mounted()
  const removing = deferred<undefined>()
  vi.mocked(api.tasks.remove).mockReturnValue(removing.promise as never)
  await button(wrapper, 'Delete task').trigger('click')
  const dialog = wrapper.get('[role="dialog"]')
  await button(dialog, 'Delete').trigger('click')
  await flushPromises()
  await button(dialog, 'Delete').trigger('click')
  expect(api.tasks.remove).toHaveBeenCalledOnce()
  removing.resolve(undefined)
  await flushPromises()
})
