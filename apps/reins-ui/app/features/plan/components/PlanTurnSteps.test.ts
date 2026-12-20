// @vitest-environment happy-dom
import { VueQueryPlugin } from '@tanstack/vue-query'
import { testQueryClient } from '#layers/ui/app/lib/mount-with-query'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { computed, defineComponent, h, ref, watch } from 'vue'
import { afterEach, expect, it, vi } from 'vitest'
import type { RunEvent } from '@corral/contracts'
import { reinsApi } from '#layers/reins/app/queries/api'
import RunTranscript from '#layers/factory/app/features/runs/components/RunTranscript.vue'
import RunSystemDivider from '#layers/factory/app/features/runs/components/RunSystemDivider.vue'
import PlanTurnSteps from '#layers/reins/app/features/plan/components/PlanTurnSteps.vue'

enableAutoUnmount(afterEach)
vi.mock('#layers/reins/app/queries/api', () => ({ reinsApi: { transcript: vi.fn() } }))

const Text = defineComponent({ props: ['text'], setup: props => () => h('span', props.text) })

const events: RunEvent[] = [
  { type: 'system', text: 'Checkout main' },
  { type: 'tool_call', id: 'a', tool: 'Read', input: { file_path: 'a.ts' } },
  { type: 'tool_result', id: 'a', output: 'one', isError: false },
  { type: 'tool_call', id: 'b', tool: 'Bash', input: { command: 'ls' } },
  { type: 'tool_result', id: 'b', output: 'two', isError: false },
  { type: 'system', text: 'Reconnected' },
  { type: 'message', text: 'Done.' }
]

async function mountSteps(steps?: number) {
  vi.stubGlobal('watch', watch)
  vi.stubGlobal('ref', ref)
  vi.stubGlobal('computed', computed)
  vi.mocked(reinsApi.transcript).mockReset().mockResolvedValue(events)
  const wrapper = mount(PlanTurnSteps, {
    props: { runId: 'r-1', replies: ['Done.'], agentName: 'Juno', ...steps !== undefined && { steps, setupCount: 1 } },
    global: { plugins: [[VueQueryPlugin, { queryClient: testQueryClient() }]], components: { RunTranscript, RunSystemDivider, TaskRefText: Text, MarkdownText: Text, AppBadge: { render: () => null }, Icon: { render: () => null }, AppLoadError: { render: () => null } } }
  })
  await flushPromises()
  return wrapper
}

it('shows nothing for a turn that took no steps, and loads nothing', async () => {
  const wrapper = await mountSteps(0)
  expect(wrapper.find('button').exists()).toBe(false)
  expect(reinsApi.transcript).not.toHaveBeenCalled()
})

it('counts a turn\'s steps without loading them, and loads them when opened', async () => {
  const wrapper = await mountSteps(2)
  const toggle = wrapper.get('button')
  expect(toggle.text()).toBe('2 steps')
  expect(reinsApi.transcript).not.toHaveBeenCalled()
  await toggle.trigger('click')
  await flushPromises()
  expect(reinsApi.transcript).toHaveBeenCalledWith('r-1')
  expect(wrapper.text()).toContain('Reconnected')
  expect(wrapper.text()).not.toContain('Checkout main')
  expect(wrapper.text()).not.toContain('Done.')
})

it('offers the steps of a turn it has no count for, and counts them once opened', async () => {
  const wrapper = await mountSteps()
  expect(wrapper.get('button').text()).toBe('Steps')
  await wrapper.get('button').trigger('click')
  await flushPromises()
  expect(wrapper.get('button').text()).toBe('2 steps')
  expect(wrapper.text()).toContain('Checkout main')
})
