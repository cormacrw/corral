import { schema } from '@corral/db'
import { ne } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { FakeRunner } from './fake-runner.ts'
import { createTestApp, type TestApp } from './test-app.ts'

// Other apps' tools for Factory's runs (D37, D38): a developer run is given
// the Library's read toolset, and reads it as itself through Factory, logged
// for the librarian
describe('other apps\' tools in a run', () => {
  let t: TestApp
  let runner: FakeRunner

  beforeAll(async () => {
    t = await createTestApp('pglite', { listen: true })
    await t.db.update(schema.agents).set({ concurrency: 50 }).where(ne(schema.agents.role, 'pm'))
    await t.library!.pages.write(null, { path: 'architecture/runner-network', title: 'The runner network', summary: 'How runners join Stable.', sections: [{ heading: 'Runners', body: 'Runners dial out to Stable.', status: 'established', sources: [] }], reason: 'First' }, null)
    runner = await FakeRunner.connect(t.server!.url, [], 'r1', { slots: 50 })
  })

  afterAll(async () => {
    runner?.close()
    await t?.close()
  })

  it('offers a developer the Library to read, not to curate, and calls it as the run', async () => {
    const project = await t.createProject()
    const task = await t.createTask(project.slug)
    expect((await t.request('POST', `/api/projects/${project.slug}/tasks/${task.number}/transitions`, { type: 'approve' })).status).toBe(200)
    await t.orchestrator.scheduler.schedule()
    const { job } = await runner.next('run.assign', m => m.job.taskId === task.id)

    expect(job.appTools?.map(spec => spec.name).sort()).toEqual(['library_feedback', 'library_list', 'library_read', 'library_search'])
    expect(await runner.call(job.runId, job.leaseEpoch, 'library_search', { query: 'runners' })).toMatchObject({ ok: true, result: { hits: [expect.objectContaining({ path: 'architecture/runner-network' })] } })
    expect(await runner.call(job.runId, job.leaseEpoch, 'library_write_page', { path: 'x', title: 'x', summary: 'x', sections: [], reason: 'x' })).toMatchObject({ ok: false })
    // A stale run is stopped by its lease before the Library hears of it
    expect(await runner.call(job.runId, job.leaseEpoch - 1, 'library_search', { query: 'runners' })).toMatchObject({ ok: false, error: expect.stringContaining('lease') })
    expect((await t.library!.reads.list(10)).map(read => [read.tool, read.reader])).toEqual([['library_search', 'factory developer']])
  })
})
