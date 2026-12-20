// @vitest-environment happy-dom
import { VueQueryPlugin } from '@tanstack/vue-query'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { computed, defineComponent, h, ref, watch } from 'vue'
import type { RunnerInfo, RunnerStatus } from '@corral/contracts'
import { testQueryClient } from '#layers/ui/app/lib/mount-with-query'
import { uncoveredRoles } from '#layers/stable/app/lib/machines'
import MachineList from './MachineList.vue'
import MachineDetail from './MachineDetail.vue'
import MachineBadges from './MachineBadges.vue'
import MachinePause from './MachinePause.vue'

vi.stubGlobal('computed', computed)
vi.stubGlobal('ref', ref)
vi.stubGlobal('watch', watch)
enableAutoUnmount(afterEach)

const machine = {
  id: 'machine-a', name: 'north', roles: ['pm', 'developer'], runtimes: ['codex'],
  slots: 4, slotsInUse: 2, paused: true, online: true, connectedAt: new Date().toISOString(), lastHeartbeatAt: new Date().toISOString()
} as RunnerInfo
const status = { runners: [machine] } as RunnerStatus
const global = () => ({
  plugins: [[VueQueryPlugin, { queryClient: testQueryClient() }] as [typeof VueQueryPlugin, { queryClient: ReturnType<typeof testQueryClient> }]],
  components: {
    MachinePause, MachineBadges,
    AppCard: defineComponent({ setup: (_, { slots }) => () => h('section', slots.default?.()) }),
    AppButton: defineComponent({ props: ['label'], setup: props => () => h('button', props.label) }),
    AppModal: defineComponent({ props: ['open'], setup: (props, { slots }) => () => props.open ? h('dialog', slots.footer?.()) : null }),
    NuxtLink: defineComponent({ props: ['to'], setup: (props, { slots }) => () => h('a', { href: props.to }, slots.default?.()) })
  },
  stubs: { AppBadge: true, MachineUpdate: true, MachineForget: true, AppAlert: true }
})

it('links to the machine and resumes a paused row only after confirmation', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ...machine, paused: false })))
  const wrapper = mount(MachineList, { props: { status }, global: global() })
  expect(wrapper.get('a').attributes('href')).toBe('/stable/machines/machine-a')
  expect(wrapper.get('progress').element.value).toBe(2)
  await wrapper.get('button').trigger('click')
  expect(fetch).not.toHaveBeenCalled()
  await wrapper.get('dialog button:last-child').trigger('click')
  await flushPromises()
  expect(fetch).toHaveBeenCalledWith('/api/stable/machines/machine-a/resume', expect.objectContaining({ method: 'POST' }))
  await wrapper.setProps({ status: { ...status, runners: [{ ...machine, online: false }] } })
  expect(wrapper.find('progress').exists()).toBe(false)
})

it('replaces the fallback with host data and hides the login command once signed in', async () => {
  const wrapper = mount(MachineDetail, { props: { status, runner: machine }, global: global() })
  expect(wrapper.find('[data-testid="missing-host"]').exists()).toBe(true)
  const runner: RunnerInfo = {
    ...machine, host: { platform: 'linux', dataDir: '/vol/machines', cpuModel: 'Processor A' },
    clis: [{ id: 'codex', version: '1.2.3', signedIn: false }]
  }
  await wrapper.setProps({ runner })
  expect(wrapper.find('[data-testid="missing-host"]').exists()).toBe(false)
  expect(wrapper.text()).toContain('/vol/machines')
  expect(wrapper.text()).toContain('Processor A')
  expect(wrapper.text()).toContain('1.2.3')
  expect(wrapper.text()).toContain('codex login')
  await wrapper.setProps({ runner: { ...runner, clis: [{ ...runner.clis![0]!, signedIn: true }] } })
  expect(wrapper.text()).not.toContain('codex login')
})

it('warns only for roles losing their last eligible machine', () => {
  const target = { ...machine, paused: false }
  const other = { ...target, id: 'other', roles: ['developer'] } satisfies RunnerInfo
  expect(uncoveredRoles(target, [target, other, machine])).toEqual(['pm'])
  expect(uncoveredRoles(target, [target, { ...other, draining: true }])).toEqual(['pm', 'developer'])
})
