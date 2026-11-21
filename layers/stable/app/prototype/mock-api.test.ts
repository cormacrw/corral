import { describe, expect, it } from 'vitest'
import { mockStable } from './mock-api'

describe('Stable prototype API', () => {
  it('answers the machines page and the join flow', async () => {
    await expect(mockStable('GET /status')).resolves.toMatchObject({ runners: expect.any(Array) })
    await expect(mockStable('POST /join-tokens', { body: {} })).resolves.toMatchObject({ token: expect.any(String), commands: { docker: expect.any(String), linux: expect.any(String) } })
  })

  it('refuses to forget a machine that is online', async () => {
    const { runners } = await mockStable('GET /status')
    const online = runners.find(r => r.online)!
    await expect(mockStable('DELETE /runners/:runnerId', { params: { runnerId: online.id } })).rejects.toMatchObject({ status: 409, code: 'runner_online' })
  })
})
