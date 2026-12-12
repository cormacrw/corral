// @vitest-environment happy-dom
import { VueQueryPlugin } from '@tanstack/vue-query'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { computed } from 'vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Task } from '@corral/contracts'
import { api } from '#layers/factory/app/queries/api'
import { testQueryClient } from '#layers/ui/app/lib/mount-with-query'
import InboxPanelDeliveryContext from '#layers/factory/app/features/inbox/components/InboxPanelDeliveryContext.vue'

vi.mock('#layers/factory/app/queries/api', () => ({ api: { deliveries: { get: vi.fn() } } }))

const wrappers: VueWrapper[] = []
const openDelivery = vi.fn()
beforeEach(() => {
  vi.resetAllMocks()
  vi.stubGlobal('computed', computed)
  vi.stubGlobal('useTaskFlyout', () => ({ openDelivery }))
})
afterEach(() => {
  wrappers.splice(0).forEach(w => w.unmount())
  vi.unstubAllGlobals()
})

async function show(task: Partial<Task>, reviewMode = 'parent') {
  vi.mocked(api.deliveries.get).mockResolvedValue({ id: 'delivery-1', title: 'Saved searches', reviewMode } as Awaited<ReturnType<typeof api.deliveries.get>>)
  const wrapper = mount(InboxPanelDeliveryContext, {
    props: { task: task as Task, prNumber: '64', canAct: true },
    global: { plugins: [[VueQueryPlugin, { queryClient: testQueryClient() }]], stubs: { Icon: true } }
  })
  wrappers.push(wrapper)
  await flushPromises()
  return wrapper
}

it('names a parent reviewed as a whole, with a link that opens it', async () => {
  const wrapper = await show({ parentId: 'delivery-1', type: 'task' })
  expect(wrapper.text()).toContain('Saved searches')
  await wrapper.get('button').trigger('click')
  expect(openDelivery).toHaveBeenCalledWith('delivery-1')
})

it.each([
  ['task', true],
  ['spike', false],
  ['design', false]
] as const)('mentions merging the PR into the parent for a %s: %s, and never once it can\'t act', async (type, mentioned) => {
  const wrapper = await show({ parentId: 'delivery-1', type })
  expect(wrapper.text().includes('PR #64')).toBe(mentioned)
  await wrapper.setProps({ canAct: false })
  expect(wrapper.text()).not.toContain('PR #64')
})

it('adds nothing for a parent whose tasks merge directly', async () => {
  const wrapper = await show({ parentId: 'delivery-1', type: 'task' }, 'direct')
  expect(wrapper.text()).toBe('')
})

it('does not fetch a parent or add context for a standalone task', async () => {
  const wrapper = await show({ parentId: null, type: 'task' })
  expect(wrapper.text()).toBe('')
  expect(api.deliveries.get).not.toHaveBeenCalled()
})
