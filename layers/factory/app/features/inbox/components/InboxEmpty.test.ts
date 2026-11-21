// @vitest-environment happy-dom
import { VueQueryPlugin } from '@tanstack/vue-query'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as vue from 'vue'
import { AGENTS_MAY_BE_WORKING, useInboxView } from '#layers/factory/app/features/inbox/composables/useInboxView'
import { testQueryClient } from '#layers/ui/app/lib/mount-with-query'
import { inboxOf, taskItem } from '#layers/factory/app/features/inbox/test-items'
import InboxEmpty from '#layers/factory/app/features/inbox/components/InboxEmpty.vue'
import { provideInboxThreads } from '#layers/factory/app/features/inbox/composables/useInboxThreads'

enableAutoUnmount(afterEach)

// A module that shows conversations in the Inbox, and knows session-1
provideInboxThreads({
  pane: vue.defineComponent({ setup: () => () => null }),
  mobilePane: vue.defineComponent({ setup: () => () => null }),
  useDelete: () => ({ pending: vue.ref([]), remove: vi.fn() }),
  useGoneLink: id => vue.computed(() => id() === 'session-1' ? { to: '/reins/session-1', label: 'Open in Reins' } : null)
})
vi.mock('#layers/factory/app/features/inbox/composables/useInboxView', async importOriginal => ({ ...await importOriginal<object>(), useInboxView: vi.fn() }))

const replace = vi.fn()
const done = taskItem('COR-3', 'activity', { id: 'audit-1', resolution: 'Merged' })
const button = vue.defineComponent({ props: ['label', 'to'], emits: ['click'], setup: (props, { emit }) => () => vue.h('a', { href: props.to, onClick: () => emit('click') }, props.label) })

async function show(selectedId: string | null, count = 0) {
  const tab = vue.ref('needsYou')
  vi.mocked(useInboxView).mockReturnValue({ inbox: vue.ref(inboxOf([], { resolved: [done] })), count: vue.ref(count), selected: vue.ref(null), selectedId: vue.ref(selectedId), tab } as never)
  const wrapper = mount(InboxEmpty, { global: {
    plugins: [[VueQueryPlugin, { queryClient: testQueryClient() }]],
    components: { AppButton: button },
    stubs: { Icon: true }
  } })
  await flushPromises()
  return { wrapper, tab }
}

beforeEach(() => {
  vi.stubGlobal('computed', vue.computed)
  vi.stubGlobal('useRouter', () => ({ replace }))
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

it('explains an empty queue without saying the work is finished', async () => {
  const { wrapper } = await show(null)
  expect(wrapper.text()).toContain(AGENTS_MAY_BE_WORKING)
  expect(wrapper.findAll('a')).toHaveLength(0)
})

it('sends a link to a read conversation to where it can be read, with no decision to make', async () => {
  const { wrapper } = await show('session-1')
  expect(wrapper.findAll('a').map(a => a.attributes('href'))).toEqual(['/reins/session-1'])
})

it('sends a link to a resolved task to the task', async () => {
  const { wrapper } = await show(done.taskId)
  expect(wrapper.findAll('a').map(a => a.attributes('href'))).toEqual(['/tasks/COR-3'])
})

it('says an unknown link has nothing to decide, with nowhere to send it', async () => {
  const { wrapper } = await show('gone')
  expect(wrapper.text()).not.toContain(AGENTS_MAY_BE_WORKING)
  expect(wrapper.findAll('a')).toHaveLength(0)
})
