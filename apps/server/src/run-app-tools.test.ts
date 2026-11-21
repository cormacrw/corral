import { appToolRoutes, defineTool, type ToolCallRecord } from '@corral/app-tools'
import type { AppPeer } from '@corral/stable'
import { schema } from '@corral/db'
import { serve, type ServerType } from '@hono/node-server'
import { ne } from 'drizzle-orm'
import { Hono } from 'hono'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { FakeRunner } from './fake-runner.ts'
import { createTestApp, TEST_APP_TOKEN, type TestApp } from './test-app.ts'

// Other apps' tools for Factory's runs (D37): an app registered with Stable
// offers a read toolset, and a developer run gets its tools that act without
// a human, calling them as itself through Factory
describe('other apps\' tools in a run', () => {
  let t: TestApp
  let runner: FakeRunner
  let wiki: ServerType
  const calls: ToolCallRecord[] = []

  const tools = [
    defineTool({ name: 'wiki_search', description: 'Searches the wiki', input: z.object({ query: z.string() }), confirm: 'never', toolset: 'wiki.read', run: async input => ({ pages: [`About ${input.query}`] }) }),
    defineTool({ name: 'wiki_rewrite', description: 'Rewrites a page', input: z.object({ page: z.string() }), confirm: 'never', toolset: 'wiki.curate', run: async () => 'rewritten' }),
    defineTool({ name: 'wiki_purge', description: 'Purges the wiki', input: z.object({}), confirm: 'always', toolset: 'wiki.read', run: async () => 'purged' })
  ]
  const quiet: AppPeer = { runnerConnected: async () => {}, runnerHeartbeat: () => {}, runnerDisconnected: () => {}, message: () => {}, status: () => {} }

  beforeAll(async () => {
    t = await createTestApp('pglite', { listen: true })
    await t.db.update(schema.agents).set({ concurrency: 50 }).where(ne(schema.agents.role, 'pm'))
    const root = new Hono().route('/api/agent-tools', appToolRoutes('wiki', tools, TEST_APP_TOKEN, { onCall: record => void calls.push(record) }))
    const url = await new Promise<string>((resolve) => {
      wiki = serve({ fetch: root.fetch, hostname: '127.0.0.1', port: 0 }, (info: AddressInfo) => resolve(`http://127.0.0.1:${info.port}`))
    })
    t.runner.embedded!.hub.attach('wiki', 'wiki-v1', quiet).registerTools({ url, catalogueHash: 'h1' })
    // The wiki has code on runners too, as an app on Stable does; a runner
    // without it would be drained until it updated
    runner = await FakeRunner.connect(t.server!.url, [], 'r1', { slots: 50, otherApps: { wiki: 'wiki-v1' } })
  })

  afterAll(async () => {
    runner?.close()
    wiki?.close()
    await t?.close()
  })

  it('offers a developer its role\'s toolsets, and calls them as the run', async () => {
    const project = await t.createProject()
    const task = await t.createTask(project.slug)
    expect((await t.request('POST', `/api/projects/${project.slug}/tasks/${task.number}/transitions`, { type: 'approve' })).status).toBe(200)
    await t.orchestrator.scheduler.schedule()
    const { job } = await runner.next('run.assign', m => m.job.taskId === task.id)

    // Not the curation toolset, and not a tool that needs a human
    expect(job.appTools?.map(spec => spec.name)).toEqual(['wiki_search'])
    expect(await runner.call(job.runId, job.leaseEpoch, 'wiki_search', { query: 'auth' })).toMatchObject({ ok: true, result: { pages: ['About auth'] } })
    expect(calls).toEqual([expect.objectContaining({
      tool: 'wiki_search',
      context: expect.objectContaining({ caller: { kind: 'run', app: 'factory', runId: job.runId, role: 'developer' }, toolsets: ['wiki.read'], projectId: project.id, conversationId: null })
    })])

    expect(await runner.call(job.runId, job.leaseEpoch, 'wiki_rewrite', { page: 'x' })).toMatchObject({ ok: false })
    expect(await runner.call(job.runId, job.leaseEpoch, 'wiki_purge', {})).toMatchObject({ ok: false })
    // A stale run is stopped by its lease before the wiki hears of it
    expect(await runner.call(job.runId, job.leaseEpoch - 1, 'wiki_search', { query: 'auth' })).toMatchObject({ ok: false, error: expect.stringContaining('lease') })
    expect(calls).toHaveLength(1)
  })
})
