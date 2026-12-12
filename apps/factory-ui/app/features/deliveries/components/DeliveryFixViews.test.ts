// @vitest-environment happy-dom
import type { Delivery, DeliveryFixRun, DeliverySync } from '@corral/contracts'
import { enableAutoUnmount, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { computed, defineComponent, h, ref } from 'vue'
import BoardDeliveryCard from '#layers/factory/app/features/board/components/BoardDeliveryCard.vue'
import DeliveryFixAlert from '#layers/factory/app/features/deliveries/components/DeliveryFixAlert.vue'
import DeliveryFixRuns from '#layers/factory/app/features/deliveries/components/DeliveryFixRuns.vue'

enableAutoUnmount(afterEach)
beforeEach(() => {
  vi.stubGlobal('computed', computed)
  vi.stubGlobal('ref', ref)
  vi.stubGlobal('useTaskFlyout', () => ({ delivery: ref(null), openDelivery: vi.fn() }))
})
afterEach(() => {
  vi.unstubAllGlobals()
})

const NuxtLink = defineComponent({ props: { to: String }, setup: (p, { slots }) => () => h('a', { href: p.to }, slots.default?.()) })
const Passthrough = defineComponent({ setup: (_, { slots }) => () => h('div', slots.default?.()) })
const global = { components: { NuxtLink, BorderGlow: Passthrough, AppPopover: Passthrough, AppButton: Passthrough, Icon: Passthrough, AgentAvatar: Passthrough } }

type Fixing = Extract<DeliverySync, { state: 'fixing' }>
const fixing = (over: Partial<Fixing> = {}): Fixing => ({
  state: 'fixing', fix: 'ci', reason: 'CI failed on the delivery PR. lint: failed', files: [],
  developer: { agentId: 'a', name: 'Atlas', runId: 'r1', runNumber: 41 }, attempts: 0, ...over
} as Fixing)
const delivery = (sync: DeliverySync | null) => ({ id: 'e', title: 'Saved searches', taskCount: 2, mergedCount: 2, reviewMode: 'parent', sync, dependsOn: [] }) as unknown as Delivery
const card = (sync: DeliverySync) => mount(BoardDeliveryCard, { props: { delivery: delivery(sync), waitingOn: [], workingAgents: [] }, global })

it('names who is fixing a delivery and why on its page', () => {
  const alert = mount(DeliveryFixAlert, { props: { sync: fixing({ attempts: 2 }) }, global })
  expect(alert.text()).toContain('Atlas')
  expect(alert.text()).toContain('#41')
  expect(alert.text()).toContain('CI failed on the delivery PR. lint: failed')
  expect(alert.text()).toMatch(/2 earlier/)
  expect(alert.find('a').attributes('href')).toContain('r1')
})

it('links no run while a delivery is still waiting for a developer', () => {
  const alert = mount(DeliveryFixAlert, { props: { sync: fixing({ developer: null }) }, global })
  expect(alert.find('a').exists()).toBe(false)
  expect(alert.text()).not.toContain('Atlas')
})

it('names who and why on the board card', () => {
  const text = card(fixing({ fix: 'conflict', reason: 'The rebase conflicts in a.ts' })).find('[data-testid="delivery-card-fix"]').text()
  expect(text).toContain('Atlas')
  expect(text).toContain('The rebase conflicts in a.ts')
})

it('shows a stopped delivery\'s failure on the board card', () => {
  const text = card({ state: 'failed', fix: 'ci', error: 'CI still failing after 3 fixes' } as DeliverySync).find('[data-testid="delivery-card-stopped"]').text()
  expect(text).toContain('CI still failing after 3 fixes')
})

it('shows a pending conflict as progress on the board card', () => {
  const pending = card({ state: 'conflict_pending', files: ['a.ts'] })
  expect(pending.find('[data-testid="delivery-card-conflict-pending"]').exists()).toBe(true)
  expect(pending.find('[data-testid="delivery-card-stopped"]').exists()).toBe(false)
})

it('lists past fixes with their reason and whether behaviour changed', () => {
  const run = (over: Partial<DeliveryFixRun>): DeliveryFixRun => ({ runId: 'r', runNumber: 7, fix: 'ci', developer: 'Atlas', reason: 'CI failed', state: 'completed', outcome: 'pr_updated', summary: 'Fixed the fixture', behaviourChanged: false, reReviewed: false, at: '2026-11-02T00:00:00.000Z', ...over })
  const rows = mount(DeliveryFixRuns, { props: { runs: [run({}), run({ runId: 'r2', fix: 'review', reason: 'Reviewer asked', behaviourChanged: true, reReviewed: true })] }, global }).findAll('li')
  expect(rows[0]!.text()).toContain('CI failed')
  expect(rows[0]!.text()).toContain('Fixed the fixture')
  expect(rows[0]!.text()).toContain('Behaviour unchanged')
  expect(rows[0]!.text()).toContain('Kept approval')
  expect(rows[1]!.text()).toContain('Reviewer asked')
  expect(rows[1]!.text()).toContain('Reviewed again')
})
