import { beforeEach, expect, it, vi } from 'vitest'
import { testQueryClient } from '#layers/ui/app/lib/mount-with-query'
import { reinsApi } from '#layers/reins/app/queries/api'

const client = testQueryClient()
vi.mock('@tanstack/vue-query', async original => ({ ...await original<typeof import('@tanstack/vue-query')>(), useQueryClient: () => client }))
vi.mock('#layers/reins/app/queries/api', () => ({ reinsApi: { sessions: vi.fn(async () => [{ id: 'session', closed: true }]) } }))
vi.stubGlobal('defineNuxtRouteMiddleware', (fn: unknown) => fn)
vi.stubGlobal('navigateTo', (path: string) => path)
const { default: middleware } = await import('./inbox-chat.global') as unknown as {
  default: (to: { path: string, params: { itemId: string } }) => Promise<string | undefined>
}
const visit = (itemId: string) => middleware({ path: `/inbox/${itemId}`, params: { itemId } })

beforeEach(() => client.clear())

it('redirects legacy conversation links, including closed sessions, and leaves other IDs alone', async () => {
  expect(await visit('session')).toBe('/chat/session')
  expect(await visit('task')).toBeUndefined()
  expect(reinsApi.sessions).toHaveBeenCalledOnce()
})

it('keeps the Inbox accessible when Chat is unavailable', async () => {
  vi.mocked(reinsApi.sessions).mockRejectedValueOnce(new Error('Offline'))
  expect(await visit('task')).toBeUndefined()
})
