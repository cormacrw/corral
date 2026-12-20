import { databaseFixture } from '@corral/db/testing'
import type { FlowMetrics } from '@corral/contracts'
import { schema } from '@corral/db'
import { eq } from 'drizzle-orm'
import { afterAll, describe, expect, it } from 'vitest'
import { cycleStart, flowMetrics, percentiles, workspaceFlow } from './flow-metrics.ts'
import { createTestApp, type TestApp } from './test-app.ts'

const hour = 3_600_000
const now = new Date()
const at = (hours: number) => new Date(now.getTime() + hours * hour)

describe.each(['pglite', 'postgres'] as const)('flow metrics on %s', (driver) => {
  let t: TestApp
  databaseFixture(driver, async () => {
    t = await createTestApp(driver)
  })
  afterAll(async () => {
    await t?.close()
  })

  it('aggregates lifetime status visits and runs for only the project/window cohort', async () => {
    const p = await t.createProject()
    const other = await t.createProject()
    const [agent] = await t.db.select().from(schema.agents).where(eq(schema.agents.role, 'developer'))
    const seed = async (projectId: string, number: number, mergedHours: number, extra = {}) => {
      const [task] = await t.db.insert(schema.tasks).values({ projectId, number, createdBy: t.actor, title: 'Flow sample', description: {}, type: 'task', status: 'merged', createdAt: at(mergedHours - 100), mergedAt: at(mergedHours), ...extra }).returning()
      return task!
    }
    const one = await seed(p.id, 1, -1)
    const two = await seed(p.id, 2, -2, { createdAt: at(-52) })
    // Older creation is allowed; older merge, future merge, deletion and other projects are not.
    await seed(p.id, 3, -24 * 8)
    await seed(p.id, 4, 1)
    await seed(p.id, 5, -1, { deletedAt: at(0) })
    await seed(other.id, 1, -1)
    const transition = (taskId: string, from: string, to: string, hours: number) => ({ projectId: p.id, taskId, actor: t.actor, action: to === 'in_progress' ? 'task.claimed' : 'task.transition', detail: { from, to }, createdAt: at(hours) })
    await t.db.insert(schema.auditLog).values([
      transition(one.id, 'backlog', 'ready', -91),
      transition(one.id, 'ready', 'in_progress', -81),
      transition(one.id, 'in_progress', 'agent_review', -71),
      transition(one.id, 'agent_review', 'ready', -66),
      transition(one.id, 'ready', 'in_progress', -64),
      transition(one.id, 'in_progress', 'human_review', -61),
      transition(one.id, 'human_review', 'human_review', -51),
      transition(one.id, 'human_review', 'ready_to_merge', -11),
      transition(one.id, 'ready_to_merge', 'merged', -1),
      transition(two.id, 'ready', 'in_progress', -42),
      transition(two.id, 'in_progress', 'human_review', -32),
      transition(two.id, 'human_review', 'merged', -2)
    ])
    await t.db.insert(schema.runs).values([
      { projectId: p.id, taskId: one.id, agentId: agent!.id, role: 'developer', queuedAt: at(-81), state: 'completed', startedAt: at(-80), endedAt: at(-74) },
      { projectId: p.id, taskId: one.id, agentId: agent!.id, role: 'developer', queuedAt: at(-66), state: 'completed', startedAt: at(-63), endedAt: at(-61) },
      { projectId: p.id, taskId: two.id, agentId: agent!.id, role: 'reviewer', queuedAt: at(-32), state: 'completed', startedAt: at(-30), endedAt: at(-29) },
      // Missing timestamps don't invent zero-duration samples.
      { projectId: p.id, taskId: two.id, agentId: agent!.id, role: 'developer', queuedAt: at(-42) },
      // Runs queued after the merge are not part of the task's delivery.
      { projectId: p.id, taskId: one.id, agentId: agent!.id, role: 'developer', queuedAt: at(0) }
    ])
    const result = await flowMetrics(t.db, p, '7d', now)
    const response = await t.request('GET', `/api/projects/${p.slug}/metrics/flow?window=7d`)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual(result)
    expect(result.mergedTaskCount).toBe(2)
    expect(result.leadTime).toEqual({ medianMs: 75 * hour, p90Ms: 95 * hour })
    expect(result.cycleTime).toEqual({ medianMs: 60 * hour, p90Ms: 76 * hour })
    expect(result.timeInStatus).toEqual([
      { status: 'backlog', medianMs: 10 * hour, p90Ms: 10 * hour },
      { status: 'ready', medianMs: 11 * hour, p90Ms: 11.8 * hour },
      { status: 'in_progress', medianMs: 11.5 * hour, p90Ms: 12.7 * hour },
      { status: 'agent_review', medianMs: 5 * hour, p90Ms: 5 * hour },
      { status: 'human_review', medianMs: 40 * hour, p90Ms: 48 * hour },
      { status: 'ready_to_merge', medianMs: 10 * hour, p90Ms: 10 * hour }
    ])
    expect(result.runsByRole).toEqual([
      { role: 'developer', queueWait: { medianMs: 2 * hour, p90Ms: 2.8 * hour }, duration: { medianMs: 4 * hour, p90Ms: 5.6 * hour } },
      { role: 'reviewer', queueWait: { medianMs: 2 * hour, p90Ms: 2 * hour }, duration: { medianMs: hour, p90Ms: hour } }
    ])
    expect(result.averageDeveloperRuns).toBe(1.5)
    expect(result.slowestTasks).toEqual([
      { ref: `${p.prefix}-1`, leadTimeMs: 100 * hour, dominantStatus: 'human_review' },
      { ref: `${p.prefix}-2`, leadTimeMs: 50 * hour, dominantStatus: 'human_review' }
    ])
    expect((await flowMetrics(t.db, p, '30d', now)).mergedTaskCount).toBe(3)
    expect((await flowMetrics(t.db, p, '90d', now)).mergedTaskCount).toBe(3)
  })

  it('returns the slowest ten, includes the lower boundary, and handles absent histories', async () => {
    const p = await t.createProject()
    await t.db.insert(schema.tasks).values(Array.from({ length: 12 }, (_, i) => ({ projectId: p.id, number: i + 1, createdBy: t.actor, title: 'Historical task', type: 'task' as const, status: 'merged' as const, createdAt: at(-168 - i - 1), mergedAt: at(-168) })))
    const result = await flowMetrics(t.db, p, '7d', now)
    expect(result.mergedTaskCount).toBe(12)
    expect(result.cycleTime).toEqual({ medianMs: 0, p90Ms: 0 })
    expect(result.slowestTasks).toHaveLength(10)
    expect(result.slowestTasks.map(task => task.ref)).toEqual(Array.from({ length: 10 }, (_, i) => `${p.prefix}-${12 - i}`))
    expect(result.slowestTasks[0]).toMatchObject({ dominantStatus: 'backlog', leadTimeMs: 12 * hour })
  })

  it('keeps the completed duration of a reviewer that ends just after a spike merges', async () => {
    const p = await t.createProject()
    const [agent] = await t.db.select().from(schema.agents).where(eq(schema.agents.role, 'reviewer'))
    const [task] = await t.db.insert(schema.tasks).values({ projectId: p.id, number: 1, createdBy: t.actor, title: 'Spike', type: 'spike', status: 'merged', createdAt: at(-3), mergedAt: at(-1) }).returning()
    await t.db.insert(schema.runs).values({ projectId: p.id, taskId: task!.id, agentId: agent!.id, role: 'reviewer', queuedAt: at(-2.5), state: 'completed', startedAt: at(-2), endedAt: new Date(at(-1).getTime() + 100) })
    const result = await flowMetrics(t.db, p, '7d', now)
    expect(result.runsByRole).toEqual([{ role: 'reviewer', queueWait: { medianMs: 0.5 * hour, p90Ms: 0.5 * hour }, duration: { medianMs: hour + 100, p90Ms: hour + 100 } }])
  })

  it('never counts time in Merged when the audit row predates mergedAt', async () => {
    const p = await t.createProject()
    const seed = async (number: number, type: 'task' | 'spike', from: string, createdHours: number) => {
      const [task] = await t.db.insert(schema.tasks).values({ projectId: p.id, number, createdBy: t.actor, title: 'Merged', type, status: 'merged', createdAt: at(createdHours), mergedAt: at(-1) }).returning()
      // The audit row takes the transaction's start time, mergedAt the app clock
      await t.db.insert(schema.auditLog).values({ projectId: p.id, taskId: task!.id, actor: t.actor, action: 'task.transition', detail: { from, to: 'merged' }, createdAt: new Date(at(-1).getTime() - 28) })
    }
    await seed(1, 'task', 'ready_to_merge', -3)
    await seed(2, 'task', 'human_review', -5) // merged_outside
    await seed(3, 'spike', 'agent_review', -9)
    const result = await flowMetrics(t.db, p, '7d', now)
    expect(result.timeInStatus).toEqual([
      { status: 'agent_review', medianMs: 8 * hour - 28, p90Ms: 8 * hour - 28 },
      { status: 'human_review', medianMs: 4 * hour - 28, p90Ms: 4 * hour - 28 },
      { status: 'ready_to_merge', medianMs: 2 * hour - 28, p90Ms: 2 * hour - 28 }
    ])
    expect(result.slowestTasks.map(task => task.dominantStatus)).toEqual(['agent_review', 'human_review', 'ready_to_merge'])
  })

  it('serves zero/empty metrics and validates windows and project slugs', async () => {
    const p = await t.createProject()
    for (const window of ['7d', '30d', '90d', ''] as const) {
      const response = await t.request('GET', `/api/projects/${p.slug}/metrics/flow${window ? `?window=${window}` : ''}`)
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({ window: window || '30d', mergedTaskCount: 0, leadTime: { medianMs: 0, p90Ms: 0 }, cycleTime: { medianMs: 0, p90Ms: 0 }, timeInStatus: [], runsByRole: [], averageDeveloperRuns: 0, slowestTasks: [], fixes: { reReviewed: 0, skippedReview: 0, deliveryDeveloperRuns: 0 }, deliveryReviews: { reviews: 0, deliveries: 0, perDelivery: 0 }, tokens: { firstBuild: 0, followUp: 0 }, sessions: [] } satisfies FlowMetrics)
    }
    expect((await t.request('GET', `/api/projects/${p.slug}/metrics/flow?window=1d`)).status).toBe(400)
    expect((await t.request('GET', '/api/projects/no-such-project/metrics/flow')).status).toBe(404)
  })
})

it('uses continuous percentiles for empty, singleton, odd and even samples', () => {
  expect(percentiles([])).toEqual({ medianMs: 0, p90Ms: 0 })
  expect(percentiles([5])).toEqual({ medianMs: 5, p90Ms: 5 })
  expect(percentiles([30, 10, 20])).toEqual({ medianMs: 20, p90Ms: 28 })
  expect(percentiles([10, 20])).toEqual({ medianMs: 15, p90Ms: 19 })
})

describe('cycle start', () => {
  const step = (from: string, to: string, hours: number) => ({ from, to, createdAt: at(hours) })
  it('starts at the first move from waiting into work, and never resets', () => {
    expect(cycleStart(at(-10).getTime(), [step('backlog', 'ready', -9), step('ready', 'in_progress', -8), step('in_progress', 'ready', -7), step('ready', 'in_progress', -6)])).toBe(at(-8).getTime())
  })
  it('starts at creation for a task created in a working status', () => {
    expect(cycleStart(at(-10).getTime(), [step('in_progress', 'human_review', -5)])).toBe(at(-10).getTime())
  })
  it('has no start for a direct merge', () => {
    expect(cycleStart(at(-10).getTime(), [step('ready', 'merged', -5)])).toBeNull()
    expect(cycleStart(at(-10).getTime(), [])).toBeNull()
  })
})

describe.each(['pglite', 'postgres'] as const)('workspace flow on %s', (driver) => {
  let t: TestApp
  databaseFixture(driver, async () => {
    t = await createTestApp(driver)
  })
  afterAll(async () => {
    await t?.close()
  })

  it('pools cycle times across projects for the window and the one before', async () => {
    const a = await t.createProject()
    const b = await t.createProject()
    const seed = async (projectId: string, number: number, startHours: number | null, mergedHours: number, extra = {}) => {
      const [task] = await t.db.insert(schema.tasks).values({ projectId, number, createdBy: t.actor, title: 'Flow sample', description: {}, type: 'task', status: 'merged', createdAt: at(mergedHours - 200), mergedAt: at(mergedHours), ...extra }).returning()
      if (startHours !== null) {
        await t.db.insert(schema.auditLog).values({ projectId, taskId: task!.id, actor: t.actor, action: 'task.transition', detail: { from: 'ready', to: 'in_progress' }, createdAt: at(startHours) })
      }
    }
    // This week: 2h and 6h in different projects
    await seed(a.id, 1, -3, -1)
    await seed(b.id, 1, -10, -4)
    // The week before: 20h
    await seed(a.id, 2, -24 * 8 - 20, -24 * 8)
    // Too old, deleted, or not merged yet: left out
    await seed(a.id, 3, -24 * 20, -24 * 15)
    await seed(b.id, 2, -5, -2, { deletedAt: at(0) })
    await seed(b.id, 3, -5, 2)

    const result = await workspaceFlow(t.db, '7d', now)
    const response = await t.request('GET', '/api/metrics/flow?window=7d')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual(result)
    expect(result).toEqual({
      window: '7d',
      current: { mergedTaskCount: 2, cycleTime: { medianMs: 4 * hour, p90Ms: 5.6 * hour } },
      previous: { mergedTaskCount: 1, cycleTime: { medianMs: 20 * hour, p90Ms: 20 * hour } }
    })
    expect((await t.request('GET', '/api/metrics/flow?window=1y')).status).toBe(400)
  })

  it('lists every run queued since a time, past the default page', async () => {
    const p = await t.createProject()
    const [agent] = await t.db.select().from(schema.agents).where(eq(schema.agents.role, 'developer'))
    const [task] = await t.db.insert(schema.tasks).values({ projectId: p.id, number: 1, createdBy: t.actor, title: 'Busy task', description: {}, type: 'task', status: 'in_progress' }).returning()
    await t.db.insert(schema.runs).values(Array.from({ length: 60 }, (_, i) => ({ projectId: p.id, taskId: task!.id, agentId: agent!.id, role: 'developer' as const, queuedAt: at(-i), state: 'completed' as const, startedAt: at(-i), endedAt: at(-i) })))
    const since = at(-55.5).toISOString()
    const runs = await t.request('GET', `/api/runs?since=${encodeURIComponent(since)}`).then(r => r.json()) as { queuedAt: string }[]
    expect(runs).toHaveLength(56)
    expect(runs.every(r => r.queuedAt >= since)).toBe(true)
    expect(await t.request('GET', '/api/runs').then(r => r.json())).toHaveLength(50)
    expect((await t.request('GET', '/api/runs?since=yesterday')).status).toBe(400)
  })
})
