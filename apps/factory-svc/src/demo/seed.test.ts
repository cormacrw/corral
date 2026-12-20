import type { Inbox, PlanSession } from '@corral/contracts'
import { schema } from '@corral/db'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { DemoGitHub } from './demo-github.ts'
import { Seeder } from './harness.ts'
import { testEmbeds } from '../test-app.ts'
import { seedDemo } from './scenarios.ts'

// The demo is told through the real flows, so a change to one can break it.
// This runs the whole story and checks the states the demo promises.
it('seeds waiting work, the Inbox items and a GitHub that reloads', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'corral-demo-test-'))
  const seeder = await Seeder.open(dir, 'http://corral.test', testEmbeds())
  try {
    await seedDemo(seeder)
    const work = await seeder.db.select().from(schema.tasks)
    const statuses = work.map(r => r.status)
    for (const status of ['backlog', 'ready', 'agent_review', 'human_review', 'ready_to_merge', 'merged', 'blocked', 'failed', 'parent', 'draft'] as const) {
      expect(statuses, status).toContain(status)
    }
    expect(work.every(t => t.status !== 'in_progress' || t.leaseRunId)).toBe(true)
    const inbox = await seeder.request<Inbox>('GET', '/api/inbox')
    expect(inbox.needsYou.map(i => i.type)).toEqual(expect.arrayContaining(['delivery_review', 'human_review']))
    const sessions = await seeder.request<PlanSession[]>('GET', '/api/reins/sessions')
    expect(inbox.needsYou.some(item => sessions.some(session => session.id === item.id))).toBe(false)
    expect(inbox.activity.some(i => i.type === 'release_notes')).toBe(true)
    // A design waiting on the human
    expect((await seeder.db.select().from(schema.designVersions)).some(d => d.status === 'submitted')).toBe(true)

    seeder.github.save(dir)
    const reloaded = DemoGitHub.load(dir)
    expect(reloaded.pulls.size).toBe(seeder.github.pulls.size)
    expect(reloaded.nextNumber).toBe(seeder.github.nextNumber)
  } finally {
    await seeder.close()
    await rm(dir, { recursive: true, force: true })
  }
}, 120_000)
