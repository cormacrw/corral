// @vitest-environment happy-dom
import { MutationObserver } from '@tanstack/vue-query'
import { describe, expect, it, vi } from 'vitest'
import type { PlanSessionDetail } from '@corral/contracts'
import { reinsApi } from '#layers/reins/app/queries/api'
import { testQueryClient } from '#layers/ui/app/lib/mount-with-query'
import { addInboxSource, markRead } from '#layers/factory/app/queries/inbox'
import { applyReinsEvent as applyEvent } from './events'
import { planSessionQuery, reinsInboxSource } from './conversations'
import { reinsKeys } from './keys'

vi.mock('#layers/reins/app/queries/api', () => ({ reinsApi: { session: vi.fn(), read: vi.fn() } }))
addInboxSource(reinsInboxSource)
const detail = (): PlanSessionDetail => ({
  id: 's-1', title: 'Search filters', unread: true, updatedAt: '2026-10-29T12:00:00Z',
  messages: [{ id: 'm-1', sessionId: 's-1', role: 'human', kind: 'message', text: 'Add filters' }],
  plans: [{ id: 'plan-1', sessionId: 's-1', version: 1, status: 'proposed' }]
}) as unknown as PlanSessionDetail

describe('Plan session cache', () => {
  it('keeps live replies and plan revisions when an older snapshot finishes, without duplicating messages', async () => {
    const client = testQueryClient()
    const saved = detail()
    client.setQueryData(reinsKeys.session(saved.id), saved)
    let resolve!: (session: PlanSessionDetail) => void
    vi.mocked(reinsApi.session).mockImplementation(() => new Promise((r) => {
      resolve = r
    }))
    const fetching = client.fetchQuery(planSessionQuery(saved.id))
    const message = { ...saved.messages[0]!, id: 'new-reply', role: 'pm' as const, kind: 'message' as const, text: 'A streamed reply', recommendation: null, options: null }
    const plan = { ...saved.plans[0]!, status: 'approved' as const }
    applyEvent(client, { type: 'plan.message', message })
    applyEvent(client, { type: 'plan.message', message })
    applyEvent(client, { type: 'plan.updated', plan })
    resolve(saved)
    await fetching
    const cached = client.getQueryData<PlanSessionDetail>(reinsKeys.session(saved.id))!
    expect(cached.messages.filter(m => m.id === message.id)).toHaveLength(1)
    expect(cached.plans.find(p => p.id === plan.id)?.status).toBe('approved')
  })

  it('does not mask newer snapshot fields when only a message arrived during the fetch', async () => {
    const client = testQueryClient()
    const saved = detail()
    client.setQueryData(reinsKeys.session(saved.id), saved)
    let resolve!: (session: PlanSessionDetail) => void
    vi.mocked(reinsApi.session).mockImplementation(() => new Promise((r) => {
      resolve = r
    }))
    const fetching = client.fetchQuery(planSessionQuery(saved.id))
    applyEvent(client, { type: 'plan.message', message: { ...saved.messages[0]!, id: 'reply' } })
    resolve({ ...saved, title: 'Newer server title', plans: saved.plans.map(p => ({ ...p, status: 'approved' })) })
    await fetching
    expect(client.getQueryData<PlanSessionDetail>(reinsKeys.session(saved.id))).toMatchObject({ title: 'Newer server title', plans: [{ status: 'approved' }] })
  })

  it('acknowledges cached unread sessions in place without refetching or moving the session', async () => {
    const client = testQueryClient()
    const saved = detail()
    client.setQueryData(reinsKeys.sessions(), [{ ...saved, id: 'newest' }, saved])
    client.setQueryData(reinsKeys.session(saved.id), saved)
    vi.mocked(reinsApi.read).mockResolvedValue({ ...saved, unread: false })
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    void new MutationObserver(client, markRead).mutate({ type: 'plan_thread', id: saved.id })
    applyEvent(client, { type: 'plan.session', session: { ...saved, unread: false } })
    await vi.waitFor(() => expect(reinsApi.read).toHaveBeenCalledWith(saved.id))
    expect(invalidate).not.toHaveBeenCalled()
    expect(client.getQueryData<PlanSessionDetail>(reinsKeys.session(saved.id))?.unread).toBe(false)
    expect(client.getQueryData<PlanSessionDetail[]>(reinsKeys.sessions())?.map(s => s.id)).toEqual(['newest', saved.id])
  })
})
