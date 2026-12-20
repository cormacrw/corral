import type { LibraryStatus } from '@corral/contracts'
import { expect, it, vi } from 'vitest'
import { createTestApp } from './test-app.ts'

it('discovers Factory repositories on startup and on the next Library sweep', async () => {
  const app = await createTestApp('pglite')
  try {
    const project = await app.createProject({ repository: 'acme/widgets', defaultBranch: 'develop' })
    await app.request('PATCH', `/api/projects/${project.slug}`, { paused: true })
    await app.restart()
    const status = async () => (await app.request('GET', '/api/library/status')).json() as Promise<LibraryStatus>
    expect(await status()).toMatchObject({ sources: [
      { repository: project.repository, branch: 'develop', kind: 'code' },
      { repository: project.repository, branch: 'develop', kind: 'github_prs' }
    ] })

    await app.createProject({ repository: 'acme/gadgets' })
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    app.library!.start()
    await vi.advanceTimersByTimeAsync(15_000)
    await vi.waitFor(async () => expect((await status()).sources).toHaveLength(4))
  } finally {
    app.library?.stop()
    vi.useRealTimers()
    await app.close()
  }
})
