import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from '#layers/factory/app/queries/api'
import { reinsApi } from '#layers/reins/app/queries/api'

vi.mock('#layers/factory/app/queries/api', () => ({ api: { runs: { transcript: vi.fn() } } }))

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

afterEach(() => {
  vi.unstubAllGlobals()
  vi.mocked(api.runs.transcript).mockReset()
})

describe('a turn transcript', () => {
  it('comes from Reins when Reins has the turn', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => reply(200, [{ type: 'message', text: 'From Reins' }])))
    expect(await reinsApi.transcript('t-1')).toEqual([{ type: 'message', text: 'From Reins' }])
    expect(api.runs.transcript).not.toHaveBeenCalled()
  })

  it('falls back to Factory for a turn from before Reins ran its own', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => reply(404, { error: { code: 'not_found' } })))
    vi.mocked(api.runs.transcript).mockResolvedValue([{ type: 'message', text: 'From Factory' }])
    expect(await reinsApi.transcript('r-1')).toEqual([{ type: 'message', text: 'From Factory' }])
  })

  it('reports any other failure', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => reply(500, { error: { code: 'internal' } })))
    await expect(reinsApi.transcript('t-1')).rejects.toMatchObject({ status: 500 })
    expect(api.runs.transcript).not.toHaveBeenCalled()
  })
})
