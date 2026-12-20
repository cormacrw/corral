// @vitest-environment happy-dom
import { useQuery } from '@tanstack/vue-query'
import type { PlanSession, ServerEvent } from '@corral/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { mountWithQuery, testQueryClient } from '#layers/ui/app/lib/mount-with-query'
import { reinsApi } from './api'
import { connectReins } from './events'
import { reinsKeys } from './keys'

// Reins' events still come on Factory's stream: stand in for it
const live = vi.hoisted(() => ({ listeners: new Set<(event: ServerEvent) => void>() }))
vi.mock('#layers/factory/app/queries/stream', () => ({
  subscribeLive: (listener: (event: ServerEvent) => void) => {
    live.listeners.add(listener)
    return () => live.listeners.delete(listener)
  }
}))
vi.mock('./api', () => ({ reinsApi: { read: vi.fn(async () => ({})) } }))

const emit = (event: unknown) => live.listeners.forEach(listener => listener(event as ServerEvent))
const session = (id: string, fields: Partial<PlanSession> = {}) => ({ id, projectId: 'p-1', unread: true, updatedAt: 'now', ...fields }) as PlanSession

let client = testQueryClient()
let stop = () => {}
beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  client = testQueryClient()
  stop = connectReins(client)
})
afterEach(() => {
  stop()
  vi.useRealTimers()
})

describe('Reins\' live updates', () => {
  it('reads the thread on screen as its session arrives, and leaves others unread', async () => {
    const { wrapper } = mountWithQuery(defineComponent({ setup() {
      useQuery({ queryKey: reinsKeys.session('s-1'), queryFn: () => ({ id: 's-1', unread: false, messages: [], plans: [] }), staleTime: Infinity })
      return () => h('div')
    } }), { client })
    await vi.advanceTimersByTimeAsync(0)
    client.setQueryData(reinsKeys.sessions(), [session('s-1'), session('s-2')])
    emit({ type: 'plan.session', session: session('s-1') })
    emit({ type: 'plan.session', session: session('s-2') })
    expect(client.getQueryData<PlanSession[]>(reinsKeys.sessions())?.map(s => [s.id, s.unread])).toEqual([['s-1', false], ['s-2', true]])
    await vi.advanceTimersByTimeAsync(0)
    expect(reinsApi.read).toHaveBeenCalledExactlyOnceWith('s-1')
    wrapper.unmount()
  })

  it('accepts a conversation started here with none of it on screen', () => {
    const start = { id: 's1', unread: false, messages: [], plans: [] }
    client.setQueryData(reinsKeys.starts(), { s1: { session: start, message: 'Hi', state: 'starting', error: null, sending: true, sessionReceived: false } })
    emit({ type: 'plan.session', session: { id: 's1', unread: false, title: 'Hi' } })
    expect(client.getQueryData<Record<string, { state: string, session: { title?: string } }>>(reinsKeys.starts())?.s1).toMatchObject({ state: 'accepted', session: { title: 'Hi' } })
  })

  it('drops a removed project\'s conversations and keeps global ones', () => {
    client.setQueryData(reinsKeys.sessions(), [session('s-1'), session('s-2', { projectId: 'p-2' }), session('s-global', { projectId: null })])
    client.setQueryData(reinsKeys.session('s-1'), session('s-1'))
    emit({ type: 'project.deleted', projectId: 'p-1' })
    expect(client.getQueryData<PlanSession[]>(reinsKeys.sessions())?.map(s => s.id)).toEqual(['s-2', 's-global'])
    expect(client.getQueryData(reinsKeys.session('s-1'))).toBeUndefined()
  })
})
