// @vitest-environment happy-dom
import type { Plan } from '@corral/contracts'
import { VueQueryPlugin } from '@tanstack/vue-query'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, defineComponent, h, ref, watch } from 'vue'
import { reinsApi } from '#layers/reins/app/queries/api'
import { testQueryClient } from '#layers/ui/app/lib/mount-with-query'
import { usePlanThread } from '#layers/reins/app/features/plan/composables/usePlanThread'

vi.mock('#layers/reins/app/queries/api', () => ({ reinsApi: { approve: vi.fn(), session: vi.fn(async () => ({ id: 's1', messages: [], plans: [], unread: false, activeRunId: null })), read: vi.fn() } }))

const item = (key: string, change: Plan['tasks'][number]['change'] = 'added'): Plan['tasks'][number] =>
  ({ key, change, revises: false, taskId: null, parentId: null, ref: null, title: key, description: '', implementationPlan: '', status: 'draft', priority: 'medium', humanReview: false, dependsOn: [] })
const plan = (tasks = [item('a'), item('b'), item('c', 'removed')]): Plan =>
  ({ id: 'p1', sessionId: 's1', projectId: 'pr', parentId: null, version: 1, title: 'Plan', summary: '', status: 'proposed', approvedAt: null, deliveries: [], tasks, createdAt: '' })

const calls: string[] = []
const remove = vi.fn()
const toast = { add: vi.fn() }
const flyout = { close: vi.fn(async () => void calls.push('close')) }
beforeEach(() => {
  calls.length = 0
  vi.clearAllMocks()
  for (const [name, value] of Object.entries({ ref, computed, watch })) vi.stubGlobal(name, value)
  vi.stubGlobal('useToast', () => toast)
  vi.stubGlobal('useTaskFlyout', () => flyout)
  vi.stubGlobal('usePlanThreads', () => ({ add: vi.fn(), remove }))
  vi.stubGlobal('useShell', () => ({ loaded: true, runner: { online: true }, agents: [] }))
  vi.mocked(reinsApi.approve).mockImplementation(async (_id, to) => ({ ...plan(), status: 'approved' as const, tasks: plan().tasks.map(t => ({ ...t, status: to })) }))
})
afterEach(() => vi.unstubAllGlobals())

// A caller may opt into navigation after approval.
function thread(movesOn: boolean) {
  let state!: ReturnType<typeof usePlanThread>
  const push = vi.fn(async (path: string) => void calls.push(`push ${path}`))
  mount(defineComponent({ setup() {
    state = usePlanThread(() => 's1', { moveOn: () => movesOn ? () => push('/chat') : null })
    return () => h('div')
  } }), { global: { plugins: [[VueQueryPlugin, { queryClient: testQueryClient() }]] } })
  return { state, push }
}

describe('approving a plan', () => {
  it.each(['ready', 'backlog'] as const)('approving to %s on a screen that moves on closes the sheet, moves on and confirms', async (to) => {
    const { state } = thread(true)
    expect(await state.approve(plan(), to)).toBe(true)
    expect(reinsApi.approve).toHaveBeenCalledWith('p1', to)
    expect(remove).toHaveBeenCalledWith('s1')
    expect(calls).toEqual(['close', 'push /chat'])
    // Counts the tasks it made, not the removed one
    expect(toast.add).toHaveBeenCalledWith(expect.objectContaining({ color: 'success', description: expect.stringContaining('2') }))
  })

  it('stays on the session with the sheet open when approval fails', async () => {
    vi.mocked(reinsApi.approve).mockRejectedValue(new Error('Plan is superseded'))
    const { state, push } = thread(true)
    expect(await state.approve(plan(), 'ready')).toBe(false)
    await flushPromises()
    expect(remove).not.toHaveBeenCalled()
    expect(flyout.close).not.toHaveBeenCalled()
    expect(push).not.toHaveBeenCalled()
    expect(toast.add).toHaveBeenCalledWith(expect.objectContaining({ description: 'Plan is superseded', color: 'error' }))
  })

  it('stays on the session where the screen doesn\'t move on', async () => {
    const { state, push } = thread(false)
    expect(await state.approve(plan(), 'ready')).toBe(true)
    expect(reinsApi.approve).toHaveBeenCalledWith('p1', 'ready')
    expect(flyout.close).not.toHaveBeenCalled()
    expect(push).not.toHaveBeenCalled()
    expect(toast.add).not.toHaveBeenCalled()
  })
})
