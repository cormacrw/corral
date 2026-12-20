// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import type { PlanSessionDetail } from '@corral/contracts'
import { reinsApi } from '#layers/reins/app/queries/api'
import { applyReinsEvent as applyEvent, type PlanStarts } from '#layers/reins/app/queries/events'
import { mountWithQuery, testQueryClient } from '#layers/ui/app/lib/mount-with-query'
import { reinsKeys } from '#layers/reins/app/queries/keys'
import { usePlanStarts } from '#layers/reins/app/queries/conversations'

vi.mock('#layers/reins/app/queries/api', () => ({ reinsApi: { start: vi.fn() } }))
let client = testQueryClient()
beforeEach(() => {
  client = testQueryClient()
  vi.resetAllMocks()
})
// Each call mounts its own component, as two pages would
function usePending() {
  let starts!: ReturnType<typeof usePlanStarts>
  mountWithQuery(defineComponent({ setup() {
    starts = usePlanStarts()
    return () => h('div')
  } }), { client })
  return starts
}
const entries = () => client.getQueryData<PlanStarts>(reinsKeys.starts()) ?? {}
const real = (s: PlanSessionDetail): PlanSessionDetail => ({ ...s, messages: s.messages.map(m => ({ ...m, id: 'server-human' })) })

describe('optimistic Plan starts', () => {
  it('shares the seeded message and context across routes before any request finishes', async () => {
    const pending = usePending()
    const id = pending.seed('project', 'Build this\n\n![design](attachment:image)', 'codex', 'TA-1', 'gpt-6.3-astra')
    const second = usePending()
    expect(entries()[id]?.session.messages[0]?.text).toContain('![design]')
    expect(client.getQueryData<PlanSessionDetail>(reinsKeys.session(id))?.messages[0]?.text).toContain('![design]')
    expect(entries()[id]?.taskRef).toBe('TA-1')
    let resolve!: (value: PlanSessionDetail) => void
    vi.mocked(reinsApi.start).mockImplementation(() => new Promise((r) => {
      resolve = r
    }))
    const request = second.start(id)
    expect(entries()[id]?.state).toBe('starting')
    resolve(real(entries()[id]!.session))
    await request
    expect(entries()[id]?.session.messages.map(m => m.id)).toEqual(['server-human'])
    expect(client.getQueryData<PlanSessionDetail>(reinsKeys.session(id))?.messages.map(m => m.id)).toEqual(['server-human'])
    expect(reinsApi.start).toHaveBeenCalledWith({ projectId: 'project', text: expect.any(String), taskRef: 'TA-1', runtime: 'codex', model: 'gpt-6.3-astra', id })
  })

  it('keeps a failed message and retries with the same UUID', async () => {
    const pending = usePending()
    const id = pending.seed('project', 'Keep my text', 'codex')
    vi.mocked(reinsApi.start).mockRejectedValueOnce(new Error('Network unavailable'))
    await pending.start(id)
    expect(entries()[id]).toMatchObject({ state: 'failed', error: 'Network unavailable', message: 'Keep my text' })
    vi.mocked(reinsApi.start).mockResolvedValue(real(entries()[id]!.session))
    await pending.start(id)
    expect(vi.mocked(reinsApi.start).mock.calls.map(([body]) => body.id)).toEqual([id, id])
    expect(entries()[id]?.state).toBe('accepted')
    expect(entries()[id]?.session.messages).toHaveLength(1)
  })

  it('deduplicates live messages and preserves events that beat the POST response', async () => {
    const pending = usePending()
    const id = pending.seed('project', 'Hello', 'codex')
    const response = real(entries()[id]!.session)
    let resolve!: (value: PlanSessionDetail) => void
    vi.mocked(reinsApi.start).mockImplementation(() => new Promise((r) => {
      resolve = r
    }))
    const request = pending.start(id)
    applyEvent(client, { type: 'plan.message', message: response.messages[0]! })
    applyEvent(client, { type: 'plan.message', message: response.messages[0]! })
    applyEvent(client, { type: 'plan.session', session: { ...response, activeRunId: 'run' } })
    applyEvent(client, { type: 'plan.message', message: { ...response.messages[0]!, id: 'reply', role: 'pm', kind: 'message', text: 'Working on it', recommendation: null, options: null } })
    resolve(response)
    await request
    expect(entries()[id]?.session.messages.map(m => m.id)).toEqual(['server-human', 'reply'])
    expect(entries()[id]?.session.activeRunId).toBe('run')
  })

  it('uses response metadata when only the human event arrived first', async () => {
    const pending = usePending()
    const id = pending.seed('project', 'Hello', 'codex')
    const response = { ...real(entries()[id]!.session), activeRunId: 'server-run' }
    vi.mocked(reinsApi.start).mockImplementation(async () => {
      applyEvent(client, { type: 'plan.message', message: response.messages[0]! })
      return response
    })
    await pending.start(id)
    expect(entries()[id]?.session.activeRunId).toBe('server-run')
    expect(entries()[id]?.session.messages).toHaveLength(1)
  })

  it('does not show a failed start when live events proved acceptance', async () => {
    const pending = usePending()
    const id = pending.seed('project', 'Hello', 'codex')
    vi.mocked(reinsApi.start).mockImplementation(async () => {
      applyEvent(client, { type: 'plan.session', session: entries()[id]!.session })
      throw new Error('Lost response')
    })
    await pending.start(id)
    expect(entries()[id]?.state).toBe('accepted')
  })
})
