import { describe, expect, it } from 'vitest'
import { mockReins } from './mock-api'

describe('Reins prototype API', () => {
  it('answers the conversations', async () => {
    const sessions = await mockReins('GET /sessions')
    expect(sessions.length).toBeGreaterThan(0)
    await expect(mockReins('GET /sessions/:id', { params: { id: sessions[0]!.id } })).resolves.toMatchObject({ id: sessions[0]!.id, messages: expect.any(Array) })
  })
})
