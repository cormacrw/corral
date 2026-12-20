// @vitest-environment happy-dom
import { VueQueryPlugin } from '@tanstack/vue-query'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import * as vue from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { useTaskFlyout } from '#layers/factory/app/composables/useTaskFlyout'
import { testQueryClient } from '#layers/ui/app/lib/mount-with-query'
import PlanModelPicker from '#layers/reins/app/features/plan/components/PlanModelPicker.vue'
import PlanNewSession from '#layers/reins/app/features/plan/components/PlanNewSession.vue'
import PlanSheets from '#layers/reins/app/features/plan/components/PlanSheets.vue'
import PlanPage from './index.vue'

vi.mock('#layers/factory/app/queries/api', () => ({
  api: { setup: { clis: vi.fn(async () => []) } }
}))
vi.mock('#layers/reins/app/queries/api', () => ({ reinsApi: { sessions: vi.fn(async () => []) } }))

// Opens the delivery the way the sheet's breadcrumb and Delivery row do
const TaskDetail = vue.defineComponent({
  props: ['taskRef', 'mode'],
  setup(props) {
    const flyout = useTaskFlyout()
    return () => vue.h('button', { 'data-task': props.taskRef, 'data-mode': props.mode, 'onClick': () => flyout.openDelivery('delivery-1') })
  }
})
const DeliveryDetail = vue.defineComponent({
  props: ['parentId', 'mode'],
  setup: props => () => vue.h('section', { 'data-delivery': props.parentId, 'data-mode': props.mode })
})
const AppDrawer = vue.defineComponent({
  props: ['open', 'title'],
  emits: ['update:open'],
  setup: (props, { slots, emit }) => () => props.open
    ? vue.h('div', { 'data-drawer': props.title }, [
        vue.h('button', { 'data-close': '', 'onClick': () => emit('update:open', false) }),
        slots.content?.()
      ])
    : null
})
const AppPanel = vue.defineComponent({
  setup: (_props, { slots }) => () => vue.h('div', slots.default?.())
})
const mounted: { unmount: () => void }[] = []

async function render(url: string) {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/:all(.*)*', component: { template: '<div />' } }] })
  await router.push(url)
  for (const name of ['ref', 'computed', 'watch', 'provide'] as const) vi.stubGlobal(name, vue[name])
  vi.stubGlobal('useRoute', () => ({
    get query() { return router.currentRoute.value.query },
    get fullPath() { return router.currentRoute.value.fullPath }
  }))
  vi.stubGlobal('useRouter', () => router)
  vi.stubGlobal('useDevice', () => ({ isMobile: vue.ref(true) }))
  vi.stubGlobal('useTaskFlyout', useTaskFlyout)
  vi.stubGlobal('useSeoMeta', vi.fn())
  vi.stubGlobal('definePageMeta', vi.fn())
  vi.stubGlobal('useState', (_key: string, init: () => unknown) => vue.ref(init()))
  vi.stubGlobal('onBeforeRouteLeave', vi.fn())
  vi.stubGlobal('useLocalStorage', (_key: string, value: unknown) => vue.ref(value))
  vi.stubGlobal('useShell', () => ({ loaded: true, runner: { online: false }, agents: [], projects: [] }))
  vi.stubGlobal('useProjectLists', () => ({ tasks: vue.ref([]) }))
  vi.stubGlobal('usePlanThreads', () => ({ add: vi.fn() }))
  const wrapper = mount(PlanPage, {
    global: {
      plugins: [router, [VueQueryPlugin, { queryClient: testQueryClient() }]],
      components: { AsyncTaskDetail: TaskDetail, AsyncDeliveryDetail: DeliveryDetail, PlanNewSession, PlanModelPicker, PlanSheets, AppDrawer, AppPanel },
      stubs: { AgentAvatar: true, PlanRunnerOffline: true, PromptComposer: { template: '<div><slot name="send-tools" /></div>' }, AppSelectMenu: { template: '<button role="combobox" />' }, PlanDrafts: true, TaskFlyout: true }
    }
  })
  mounted.push(wrapper)
  await flushPromises()
  return { wrapper, router }
}

afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount()
  vi.unstubAllGlobals()
})

it('keeps the sheet open on the parent opened from the attached task', async () => {
  const { wrapper, router } = await render('/chat?task=COR-1')
  await wrapper.get('[data-drawer] [data-task="COR-1"]').trigger('click')
  await flushPromises()
  expect(router.currentRoute.value.fullPath).toBe('/chat?delivery=delivery-1')
  expect(wrapper.get('[data-drawer] [data-delivery="delivery-1"]').attributes('data-mode')).toBe('flyout')
  expect(wrapper.find('[data-task]').exists()).toBe(false)
})

it('closes a parent task with the sheet', async () => {
  const { wrapper, router } = await render('/chat?delivery=delivery-1')
  await wrapper.get('[data-close]').trigger('click')
  await flushPromises()
  expect(router.currentRoute.value.fullPath).toBe('/chat')
})

it('offers model selection on phones while keeping the last runtime and project', async () => {
  const { wrapper } = await render('/chat')
  expect(wrapper.find('[aria-label="Model"]').exists()).toBe(true)
  expect(wrapper.find('[aria-label="Runtime"]').exists()).toBe(false)
  expect(wrapper.find('[aria-label="Project"]').exists()).toBe(false)
})
