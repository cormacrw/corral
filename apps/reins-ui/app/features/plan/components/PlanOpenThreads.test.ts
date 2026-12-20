// @vitest-environment happy-dom
import type { PlanSession } from '@corral/contracts'
import { useQuery, VueQueryPlugin } from '@tanstack/vue-query'
import { testQueryClient } from '#layers/ui/app/lib/mount-with-query'
import { planSessionsQuery } from '#layers/reins/app/queries/conversations'
import { enableAutoUnmount, flushPromises, mount, type MountingOptions } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, ref, resolveComponent } from 'vue'
import PlanOpenThreads from '#layers/reins/app/features/plan/components/PlanOpenThreads.vue'

// Nuxt UI needs the Nuxt app, so its card, badge and icon are plain elements
const AppBadge = defineComponent({ props: { label: String, color: String }, setup: props => () => h('span', { 'data-badge': props.color }, props.label) })
const AppCard = defineComponent({ setup: (_, { slots }) => () => h('div', slots.default?.()) })
const Icon = defineComponent({ props: { name: String }, setup: props => () => h('i', { 'data-icon': props.name }) })
const NuxtLink = defineComponent({ props: { to: { type: String, required: true } }, setup: (props, { slots }) => () => h('a', { href: props.to }, slots.default?.()) })
const AppButton = defineComponent({ props: ['label'], setup: props => () => h('button', props.label) })
const Dialog = defineComponent({ props: ['open', 'title'], setup: (props, { slots }) => () => props.open ? h('dialog', [props.title, slots.body?.()]) : null })
const components = { AppBadge, AppCard, Icon, NuxtLink, AppButton, AppModal: Dialog, AppDrawer: Dialog }
const mountOptions = (): MountingOptions<unknown>['global'] => ({
  components,
  plugins: [[VueQueryPlugin, { queryClient: testQueryClient() }]]
})
const api = vi.hoisted(() => ({ close: vi.fn(), sessions: vi.fn() }))
vi.mock('#layers/reins/app/queries/api', () => ({ reinsApi: api }))
const remove = vi.fn()
const add = vi.fn()
const action = '[data-testid="plan-close-all-threads"]'

enableAutoUnmount(afterEach)
beforeEach(() => {
  vi.stubGlobal('resolveComponent', resolveComponent)
  vi.stubGlobal('useDevice', () => ({ isMobile: ref(false) }))
  vi.stubGlobal('usePlanThreads', () => ({ remove }))
  vi.stubGlobal('useToast', () => ({ add }))
  vi.stubGlobal('useShell', () => ({ agents: [] }))
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})

const at = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
const session = (id: string, patch: Partial<PlanSession>): PlanSession => ({
  id, projectId: 'p-1', title: id, runtime: 'claude-code', model: null, preview: '', unread: false, closed: false,
  status: 'none', activeRunId: null, createdAt: at(100), updatedAt: at(10), ...patch
})
const sessions = [
  session('Older', { updatedAt: at(30), status: 'question' }),
  session('Closed', { updatedAt: at(1), closed: true }),
  session('Newest', { updatedAt: at(2), status: 'needs_approval', unread: true }),
  session('Failing', { updatedAt: at(20), status: 'failed' }),
  session('Quiet', { updatedAt: at(25) })
]

describe('PlanOpenThreads', () => {
  it('lists open threads, most recently updated first, with an unread dot and labels for waiting threads', () => {
    const wrapper = mount(PlanOpenThreads, { props: { sessions }, global: mountOptions() })
    expect(wrapper.find(action).exists()).toBe(true)
    const rows = wrapper.findAll('[data-testid="plan-open-thread"]')
    expect(rows.map(r => ['Newest', 'Failing', 'Quiet', 'Older'].find(name => r.text().includes(name)))).toEqual(['Newest', 'Failing', 'Quiet', 'Older'])
    expect(rows.map(r => r.find('[data-badge]').exists())).toEqual([true, true, false, true])
    expect(rows.map(r => r.find('[data-testid="plan-session-unread"]').exists())).toEqual([true, false, false, false])
  })

  it('links each row to its session', () => {
    const wrapper = mount(PlanOpenThreads, { props: { sessions }, global: mountOptions() })
    expect(wrapper.findAll('[data-testid="plan-open-thread"]').map(a => a.attributes('href'))).toEqual(['/chat/Newest', '/chat/Failing', '/chat/Quiet', '/chat/Older'])
  })

  it('drops a thread once it closes, and hides when none are open', async () => {
    const wrapper = mount(PlanOpenThreads, { props: { sessions }, global: mountOptions() })
    await wrapper.setProps({ sessions: sessions.map(s => s.id === 'Newest' ? { ...s, closed: true } : s) })
    expect(wrapper.findAll('[data-testid="plan-open-thread"]')).toHaveLength(3)
    await wrapper.setProps({ sessions: [sessions[1]!] })
    expect(wrapper.find('[data-testid="plan-open-threads"]').exists()).toBe(false)
    expect(wrapper.find(action).exists()).toBe(false)
  })

  it('dismisses the phone confirmation when the last thread closes elsewhere', async () => {
    vi.stubGlobal('useDevice', () => ({ isMobile: ref(true) }))
    const wrapper = mount(PlanOpenThreads, { props: { sessions, mobile: true }, global: mountOptions() })
    await wrapper.get(action).trigger('click')
    expect(wrapper.get('dialog').text()).toContain('4')
    await wrapper.setProps({ sessions: [] })
    await wrapper.setProps({ sessions: [session('New', {})] })
    expect(wrapper.find('dialog').exists()).toBe(false)
    expect(api.close).not.toHaveBeenCalled()
  })

  it('cancels without closing, then confirms the current open list only once', async () => {
    const wrapper = mount(PlanOpenThreads, { props: { sessions }, global: mountOptions() })
    await wrapper.get(action).trigger('click')
    const click = (label: string) => wrapper.get('dialog').findAll('button').find(b => b.text() === label)!.trigger('click')
    await click('Cancel')
    expect(wrapper.find('dialog').exists()).toBe(false)
    expect(api.close).not.toHaveBeenCalled()

    await wrapper.get(action).trigger('click')
    await wrapper.setProps({ sessions: sessions.slice(0, 3) })
    expect(wrapper.get('dialog').text()).toContain('2')
    await Promise.all([click('Close all'), click('Close all')])
    await flushPromises()
    expect(api.close).toHaveBeenCalledTimes(2)
    expect(api.close).toHaveBeenCalledWith('Newest')
    expect(api.close).toHaveBeenCalledWith('Older')
    expect(remove).toHaveBeenCalledTimes(2)
    expect(remove).toHaveBeenCalledWith('Newest')
    expect(remove).toHaveBeenCalledWith('Older')
    expect(add).toHaveBeenCalledWith(expect.objectContaining({ title: expect.stringContaining('2') }))
    expect(wrapper.find('dialog').exists()).toBe(false)
  })

  it('refreshes the list without live events and keeps failed threads for retry', async () => {
    let stored = sessions
    api.sessions.mockImplementation(async () => stored)
    api.close.mockImplementation(async (id: string) => {
      if (id === 'Failing') throw new Error('Offline')
      stored = stored.map(s => s.id === id ? { ...s, closed: true } : s)
      return stored.find(s => s.id === id)
    })
    const Page = defineComponent({
      setup() {
        const query = useQuery(planSessionsQuery())
        return () => h(PlanOpenThreads, { sessions: query.data.value ?? [] })
      }
    })
    const wrapper = mount(Page, { global: mountOptions() })
    await flushPromises()
    await wrapper.get(action).trigger('click')
    await wrapper.get('dialog').findAll('button').find(b => b.text() === 'Close all')!.trigger('click')
    await flushPromises()
    expect(wrapper.findAll('[data-testid="plan-open-thread"]').map(row => row.attributes('href'))).toEqual(['/chat/Failing'])
    expect(remove).not.toHaveBeenCalledWith('Failing')
    expect(add).toHaveBeenCalledWith(expect.objectContaining({ color: 'error', title: expect.stringContaining('1'), description: 'Offline' }))
  })
})
