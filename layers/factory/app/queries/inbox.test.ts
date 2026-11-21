import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ActionableInboxItem } from '@corral/contracts'
import { api } from '#layers/factory/app/queries/api'
import { inboxOf, planThread, taskItem } from '#layers/factory/app/features/inbox/test-items'
import { testQueryClient } from '#layers/ui/app/lib/mount-with-query'
import { ApiError } from './client'
import { addInboxSource, inboxQuery } from './inbox'

vi.mock('#layers/factory/app/queries/api', () => ({ api: { inbox: { get: vi.fn() } } }))

const stops: (() => void)[] = []
afterEach(() => {
  stops.splice(0).forEach(stop => stop())
})

const at = (minutes: number) => new Date(Date.UTC(2026, 10, 1, 12, minutes)).toISOString()
const fetchInbox = () => testQueryClient().fetchQuery(inboxQuery())

describe('the Inbox with another module\'s items', () => {
  it('lists them among Factory\'s, newest first, and counts them', async () => {
    vi.mocked(api.inbox.get).mockResolvedValue(inboxOf([taskItem('COR-1', 'question', { at: at(30) }), taskItem('COR-2', 'failed', { at: at(10) })]))
    stops.push(addInboxSource({ types: ['plan_thread'], items: async () => [planThread('s-1', { at: at(20) })] as ActionableInboxItem[], read: vi.fn() }))
    const inbox = await fetchInbox()
    expect(inbox.needsYou.map(i => i.id)).toEqual(['t-COR-1', 's-1', 't-COR-2'])
    expect(inbox.count).toBe(3)
  })

  it('shows an item both list once', async () => {
    vi.mocked(api.inbox.get).mockResolvedValue(inboxOf([planThread('s-1', { at: at(20) })]))
    stops.push(addInboxSource({ types: ['plan_thread'], items: async () => [planThread('s-1', { at: at(20) })] as ActionableInboxItem[], read: vi.fn() }))
    const inbox = await fetchInbox()
    expect(inbox.needsYou.map(i => i.id)).toEqual(['s-1'])
    expect(inbox.count).toBe(1)
  })

  it('still shows Factory\'s items when the module doesn\'t answer yet', async () => {
    vi.mocked(api.inbox.get).mockResolvedValue(inboxOf([taskItem('COR-1', 'question', { at: at(30) })]))
    stops.push(addInboxSource({ types: ['plan_thread'], items: () => Promise.reject(new ApiError(404, { code: 'not_found' }, 'Not found')), read: vi.fn() }))
    const inbox = await fetchInbox()
    expect(inbox.needsYou).toHaveLength(1)
    expect(inbox.count).toBe(1)
  })
})
