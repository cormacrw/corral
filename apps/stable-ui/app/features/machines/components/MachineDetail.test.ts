// @vitest-environment happy-dom
import { VueQueryPlugin } from '@tanstack/vue-query'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { computed, defineComponent, h, ref, watch } from 'vue'
import type { RunnerInfo, RunnerStatus } from '@corral/contracts'
import { testQueryClient } from '#layers/ui/app/lib/mount-with-query'
import { hostGauges, uncoveredRoles } from '#layers/stable/app/lib/machines'
import MachineList from './MachineList.vue'
import MachineCard from './MachineCard.vue'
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
    MachinePause, MachineBadges, MachineCard,
    AppCard: defineComponent({ setup: (_, { slots }) => () => h('section', slots.default?.()) }),
    AppButton: defineComponent({ props: ['label'], setup: props => () => h('button', props.label) }),
    AppModal: defineComponent({ props: ['open'], setup: (props, { slots }) => () => props.open ? h('dialog', slots.footer?.()) : null }),
    NuxtLink: defineComponent({ props: ['to'], setup: (props, { slots }) => () => h('a', { href: props.to }, slots.default?.()) })
  },
  stubs: { Icon: true, AppBadge: true, MachineUpdate: true, MachineForget: true, AppAlert: true }
})

it('links to the machine and resumes a paused card only after confirmation', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ...machine, paused: false })))
  const wrapper = mount(MachineList, { props: { status }, global: global() })
  expect(wrapper.get('a').attributes('href')).toBe('/stable/machines/machine-a')
  expect(wrapper.get('[role="meter"]').attributes()).toMatchObject({ 'aria-valuenow': '2', 'aria-valuemax': '4' })
  expect(wrapper.find('[data-testid^="machine-gauge"]').exists()).toBe(false)
  await wrapper.get('button').trigger('click')
  expect(fetch).not.toHaveBeenCalled()
  await wrapper.get('dialog button:last-child').trigger('click')
  await flushPromises()
  expect(fetch).toHaveBeenCalledWith('/api/stable/machines/machine-a/resume', expect.objectContaining({ method: 'POST' }))
  await wrapper.setProps({ status: { ...status, runners: [{ ...machine, online: false }] } })
  expect(wrapper.find('[role="meter"]').exists()).toBe(false)
})

it('reads a host as how full it is, and shows no gauge for a reading it lacks or an offline machine', async () => {
  const gib = 1024 ** 3
  const host = { cpuCount: 4, load: [3.8, 1, 1], totalMemory: 16 * gib, freeMemory: 4 * gib, diskFree: 10 * gib }
  expect(hostGauges(host)).toEqual([
    { key: 'memory', label: 'Memory', value: '12 / 16 GiB', percent: 75, tone: 'warning' },
    { key: 'load', label: 'Load', value: '3.80', percent: 95, tone: 'error' }
  ])
  expect(hostGauges(undefined)).toEqual([])
  const runners = [{ ...machine, host }]
  const wrapper = mount(MachineList, { props: { status: { ...status, runners } }, global: global() })
  expect(wrapper.findAll('[data-testid^="machine-gauge"]')).toHaveLength(2)
  await wrapper.setProps({ status: { ...status, runners: [{ ...runners[0]!, online: false }] } })
  expect(wrapper.find('[data-testid^="machine-gauge"]').exists()).toBe(false)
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
