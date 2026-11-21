import { describe, expect, it } from 'vitest'
import { mockReins } from './mock-api'

describe('Reins prototype API', () => {
  it('answers the conversations and what waits on you', async () => {
    const sessions = await mockReins('GET /sessions')
    expect(sessions.length).toBeGreaterThan(0)
    await expect(mockReins('GET /sessions/:id', { params: { id: sessions[0]!.id } })).resolves.toMatchObject({ id: sessions[0]!.id, messages: expect.any(Array) })
    const waiting = await mockReins('GET /attention')
    expect(waiting.length).toBeGreaterThan(0)
    expect(waiting.every(item => item.type === 'plan_thread')).toBe(true)
  })
})
