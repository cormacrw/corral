// @vitest-environment happy-dom
import { VueQueryPlugin } from '@tanstack/vue-query'
import type { DeliveryDetail, Project, Task } from '@corral/contracts'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as vue from 'vue'
import { api } from '#layers/factory/app/queries/api'
import { useProjectLists } from '#layers/factory/app/features/projects/composables/useProjectLists'
import { applyEvent } from '#layers/factory/app/queries/dependencies'
import { keys } from '#layers/factory/app/queries/keys'
import { testQueryClient } from '#layers/ui/app/lib/mount-with-query'
import DeliveryDetailView from '#layers/factory/app/features/deliveries/components/DeliveryDetail.vue'

const at = '2026-11-01T12:00:00.000Z'
const project = {
  id: 'p-1', name: 'Corral', slug: 'corral', prefix: 'TA', thumbnailColor: null, thumbnailUrl: null, nextTaskNumber: 10,
  repository: 'o/corral', defaultBranch: 'main', mergeMethod: 'squash', requiredChecks: [], paused: false, humanReviewDefault: false,
  defaultReviewMode: 'parent', reviewRoundCap: 3, failedRunCap: 3, createdAt: at, updatedAt: at
} as Project
const baseDelivery: DeliveryDetail = {
  id: 'own', taskId: null, taskRef: null, mergedAt: null, projectId: project.id, title: 'Saved searches', description: 'Keep searches',
  dependsOn: [], blocks: [], reviewMode: 'direct', branch: null, prNumber: null, prUrl: null, prHeadSha: null,
  approvedHeadSha: null, approvedBaseSha: null, reviewState: null, sync: null, reviewModeLocked: false,
  taskCount: 0, mergedCount: 0, createdAt: at, updatedAt: at, tasks: [], fixes: []
}

enableAutoUnmount(afterEach)
beforeEach(() => {
  // The parent task's history joins the delivery's activity
  vi.spyOn(api.tasks, 'history').mockResolvedValue([])
  // Anything else unmocked fails at once rather than reaching the network
  vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('Unmocked request'))))
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('updates prerequisite and blocks progress and the waiting alert from task events alone', async () => {
  const client = testQueryClient()
  client.setDefaultOptions({ queries: { staleTime: Infinity, retry: false, gcTime: Infinity } })
  const own: DeliveryDetail = { ...baseDelivery, title: 'Current delivery', dependsOn: ['pre'], blocks: ['next'] }
  const prerequisite = { ...own, id: 'pre', title: 'Prerequisite', taskCount: 1, mergedCount: 0 }
  const blocked = { ...own, id: 'next', title: 'Follow-up', taskCount: 1, mergedCount: 0 }
  const task = (over: Partial<Task> = {}) => ({ id: 't1', number: 1, ref: 'TA-1', projectId: project.id, parentId: 'pre', status: 'ready', type: 'task', ...over }) as Task
  client.setQueryData(keys.projects.list(), [project])
  client.setQueryData(keys.tasks.list(project.slug), [task(), task({ id: 't2', ref: 'TA-2', parentId: 'next', type: 'design' })])
  client.setQueryData(keys.deliveries.list(project.slug), [own, prerequisite, blocked])
  vi.spyOn(api.deliveries, 'get').mockResolvedValue(own)
  vi.spyOn(api.deliveries, 'history').mockResolvedValue([])
  vi.spyOn(api.deliveries, 'activity').mockResolvedValue([])
  const list = vi.spyOn(api.deliveries, 'list')
  for (const name of ['ref', 'computed', 'watch', 'onMounted', 'onBeforeUnmount'] as const) vi.stubGlobal(name, vue[name])
  vi.stubGlobal('useLocalStorage', (_key: string, initial: unknown) => vue.ref(initial))
  vi.stubGlobal('useProjectLists', useProjectLists)
  vi.stubGlobal('useShell', () => ({ projects: [project] }))
  vi.stubGlobal('useTaskFlyout', () => ({ ref: vue.ref(null) }))
  vi.stubGlobal('useToast', () => ({ add: vi.fn() }))
  const Alert = vue.defineComponent({
    props: ['title'],
    setup: props => () => vue.h('div', { role: 'alert' }, props.title)
  })
  const Link = vue.defineComponent({
    props: ['to'],
    setup: (props, { slots }) => () => vue.h('a', { href: props.to }, slots.default?.())
  })
  const wrapper = mount(DeliveryDetailView, {
    props: { parentId: own.id, mode: 'page' },
    global: {
      plugins: [[VueQueryPlugin, { queryClient: client }]],
      components: { AppAlert: Alert, NuxtLink: Link },
      stubs: {
        AppButton: true, Icon: true, AppBadge: true, AppTextarea: true,
        AppBreadcrumb: true, AppSelect: true, AppTabs: true, AsyncDeliveryGraph: true, MarkdownText: true,
        TaskTypeBadge: true
      }
    }
  })
  try {
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('Prerequisite')
    expect(wrapper.get('a[href="/deliveries/pre"]').text()).toContain('0/1')
    expect(wrapper.get('a[href="/deliveries/next"]').text()).toContain('0/1')

    applyEvent(client, { type: 'task.updated', task: task({ status: 'merged' }) })
    applyEvent(client, { type: 'task.updated', task: task({ id: 't2', ref: 'TA-2', parentId: 'next', type: 'design', status: 'approved' }) })
    await flushPromises()
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(wrapper.get('a[href="/deliveries/pre"]').text()).toContain('1/1')
    expect(wrapper.get('a[href="/deliveries/next"]').text()).toContain('1/1')

    applyEvent(client, { type: 'task.created', task: task({ id: 't3', ref: 'TA-3' }) })
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('Prerequisite')
    expect(wrapper.get('a[href="/deliveries/pre"]').text()).toContain('1/2')

    applyEvent(client, { type: 'task.deleted', projectId: project.id, taskId: 't3' })
    await flushPromises()
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(wrapper.get('a[href="/deliveries/pre"]').text()).toContain('1/1')
    expect(list).not.toHaveBeenCalled()
  } finally {
    wrapper.unmount()
    client.clear()
  }
})

it('keeps an open delivery\'s task list live as its tasks change, join and leave', async () => {
  const client = testQueryClient()
  client.setDefaultOptions({ queries: { staleTime: Infinity, retry: false, gcTime: Infinity } })
  const task = (over: Partial<Task> = {}) => ({ id: 't1', number: 1, ref: 'TA-1', title: 'First', projectId: project.id, parentId: 'own', status: 'ready', type: 'task', priority: 'medium', dependsOn: [], ...over }) as Task
  const own: DeliveryDetail = { ...baseDelivery, tasks: [task()] }
  client.setQueryData(keys.projects.list(), [project])
  client.setQueryData(keys.tasks.list(project.slug), [task()])
  client.setQueryData(keys.deliveries.list(project.slug), [own])
  client.setQueryData(keys.deliveries.detail('own'), own)
  const get = vi.spyOn(api.deliveries, 'get').mockImplementation(async () => client.getQueryData<DeliveryDetail>(keys.deliveries.detail('own'))!)
  vi.spyOn(api.deliveries, 'history').mockResolvedValue([])
  vi.spyOn(api.deliveries, 'activity').mockResolvedValue([])
  for (const name of ['ref', 'computed', 'watch', 'onMounted', 'onBeforeUnmount'] as const) vi.stubGlobal(name, vue[name])
  vi.stubGlobal('useLocalStorage', (_key: string, initial: unknown) => vue.ref(initial))
  vi.stubGlobal('useProjectLists', useProjectLists)
  vi.stubGlobal('useShell', () => ({ projects: [project] }))
  vi.stubGlobal('useTaskFlyout', () => ({ ref: vue.ref(null) }))
  vi.stubGlobal('useToast', () => ({ add: vi.fn() }))
  const Badge = vue.defineComponent({ props: ['status'], setup: props => () => vue.h('i', { 'data-testid': 'status' }, props.status) })
  const wrapper = mount(DeliveryDetailView, {
    props: { parentId: 'own', mode: 'page' },
    global: {
      plugins: [[VueQueryPlugin, { queryClient: client }]],
      components: { StatusBadge: Badge },
      stubs: { AppButton: true, Icon: true, AppBadge: true, AppAlert: true, AppTextarea: true, AppBreadcrumb: true, AppSelect: true, AppTabs: true, AsyncDeliveryGraph: true, MarkdownText: true, NuxtLink: true }
    }
  })
  const statuses = () => wrapper.findAll('li [data-testid="status"]').map(s => s.text())
  try {
    await flushPromises()
    expect(statuses()).toEqual(['ready'])

    const stale = applyEvent(client, { type: 'task.updated', task: task({ status: 'in_progress' }) })
    await flushPromises()
    expect(statuses()).toEqual(['in_progress'])
    expect(get).not.toHaveBeenCalled()
    expect(stale).toContainEqual(keys.deliveries.detail('own'))

    applyEvent(client, { type: 'task.created', task: task({ id: 't2', ref: 'TA-2', status: 'backlog' }) })
    await flushPromises()
    expect(statuses()).toEqual(['in_progress', 'backlog'])

    // Leaving the delivery carries no delivery ID for it, so the delivery is found by its tasks
    const left = applyEvent(client, { type: 'task.updated', task: task({ id: 't2', ref: 'TA-2', parentId: null, status: 'backlog' }) })
    await flushPromises()
    expect(statuses()).toEqual(['in_progress'])
    expect(left).toContainEqual(keys.deliveries.detail('own'))
  } finally {
    wrapper.unmount()
    client.clear()
  }
})

// The page with its delivery cached, and every request it makes mocked
async function mountDelivery({ tab = 'tasks', activity = async () => [] as never[] }: { tab?: string, activity?: () => Promise<never[]> } = {}) {
  const client = testQueryClient()
  client.setDefaultOptions({ queries: { staleTime: Infinity, retry: false, gcTime: Infinity } })
  const own = baseDelivery
  client.setQueryData(keys.projects.list(), [project])
  client.setQueryData(keys.tasks.list(project.slug), [])
  client.setQueryData(keys.deliveries.list(project.slug), [own])
  client.setQueryData(keys.deliveries.detail('own'), own)
  vi.spyOn(api.deliveries, 'get').mockResolvedValue(own)
  vi.spyOn(api.deliveries, 'history').mockResolvedValue([])
  vi.spyOn(api.deliveries, 'activity').mockImplementation(activity)
  for (const name of ['ref', 'computed', 'watch', 'onMounted', 'onBeforeUnmount'] as const) vi.stubGlobal(name, vue[name])
  vi.stubGlobal('useLocalStorage', (key: string, initial: unknown) => vue.ref(key === 'corral.delivery.tab' ? tab : initial))
  vi.stubGlobal('useShell', () => ({ projects: [project] }))
  vi.stubGlobal('useProjectLists', useProjectLists)
  vi.stubGlobal('useTaskFlyout', () => ({ ref: vue.ref(null), canGoBack: vue.ref(false) }))
  vi.stubGlobal('useToast', () => ({ add: vi.fn() }))
  const AppButton = vue.defineComponent({ props: ['label'], setup: props => () => vue.h('button', props.label) })
  const wrapper = mount(DeliveryDetailView, {
    props: { parentId: 'own', mode: 'page' },
    global: {
      plugins: [[VueQueryPlugin, { queryClient: client }]],
      components: { AppButton },
      stubs: { Icon: true, AppBadge: true, AppAlert: true, AppLoadError: { props: ['title'], template: '<p role="alert">{{ title }}</p>' }, AppTextarea: true, AppBreadcrumb: true, AppSelect: true, AppTabs: true, AppTooltip: true, AsyncDeliveryGraph: true, MarkdownText: true, NuxtLink: true }
    }
  })
  await flushPromises()
  return { wrapper, own, button: (label: string) => wrapper.findAll('button').find(b => b.text() === label) }
}

it('keeps the description editor open when saving fails', async () => {
  const patch = vi.spyOn(api.deliveries, 'patch').mockRejectedValue(new Error('Conflict'))
  const { wrapper, button } = await mountDelivery()
  await wrapper.get('[aria-label="Edit description"]').trigger('click')
  await button('Save')!.trigger('click')
  await flushPromises()
  expect(patch).toHaveBeenCalledOnce()
  expect(button('Save')).toBeDefined()
})

it('keeps the delivery page when only its activity can\'t load', async () => {
  const { wrapper, own } = await mountDelivery({ tab: 'activity', activity: () => Promise.reject(new Error('Down')) })
  expect((wrapper.get('[aria-label="Task title"]').element as HTMLInputElement).value).toBe(own.title)
  expect(wrapper.findAll('[role="alert"]')).toHaveLength(1)
})
