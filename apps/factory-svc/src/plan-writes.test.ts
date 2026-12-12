import { schema } from '@corral/db'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, expectTypeOf, it } from 'vitest'
import { type ApprovePlanCommand, type PlanTaskWrite } from './plan-proposals.ts'
import { createTestApp, type TestApp } from './test-app.ts'
import { insertDeliveries } from './test-deliveries.ts'

let t: TestApp
beforeAll(async () => {
  t = await createTestApp('pglite')
})
afterAll(async () => {
  await t?.close()
})

it('requires complete human approvals and prevents revisions on removed writes', () => {
  expectTypeOf<{ approvedBy: { kind: 'human', userId: string } }>().not.toExtend<ApprovePlanCommand>()
  expectTypeOf<{ approvedAt: Date }>().not.toExtend<ApprovePlanCommand>()
  expectTypeOf<{ approvedBy: { kind: 'agent', agentId: string }, approvedAt: Date }>().not.toExtend<ApprovePlanCommand>()
  type Removed = Extract<PlanTaskWrite, { change: 'removed' }>
  expectTypeOf<Removed['revision']>().toEqualTypeOf<null | undefined>()
  expectTypeOf<{ planId: string, key: string, position: number, change: 'added', taskId: null, revision: null }>().not.toExtend<PlanTaskWrite>()
})

it('loads historical staged items after their task and delivery are deleted', async () => {
  const project = await t.createProject()
  const task = await t.createTask(project.slug)
  const [session] = await t.db.insert(schema.conversations).values({ projectId: project.id, title: 'History', createdBy: t.actor }).returning()
  const [delivery] = await insertDeliveries(t.db, { projectId: project.id, title: 'Feature', createdBy: t.actor }).returning()
  const approvedAt = new Date('2026-10-30T12:00:00Z')
  const [plan] = await t.db.insert(schema.plans).values({ sessionId: session!.id, projectId: project.id, parentId: delivery!.id, title: 'Plan', version: 1, status: 'approved', approvedBy: t.actor, approvedAt }).returning()
  await t.db.insert(schema.planTasks).values({ planId: plan!.id, taskId: task.id, key: 'existing', change: 'unchanged', position: 0, revision: { title: 'Staged title', description: '', type: 'task', priority: 'medium', humanReview: false, acceptanceCriteria: [], parentId: delivery!.id, dependsOn: [] } })
  await t.db.insert(schema.planDeliveries).values({ planId: plan!.id, parentId: delivery!.id, key: 'feature', position: 0 })
  await t.db.delete(schema.tasks).where(eq(schema.tasks.id, task.id))
  await t.db.delete(schema.tasks).where(eq(schema.tasks.id, delivery!.id))
  await t.db.update(schema.plans).set({ status: 'superseded' }).where(eq(schema.plans.id, plan!.id))
  const response = await t.request('GET', `/api/reins/sessions/${session!.id}`)
  expect(response.status).toBe(200)
  expect(await response.json()).toMatchObject({ plans: [{ status: 'superseded', approvedAt: approvedAt.toISOString(), parentId: null, deliveries: [], tasks: [{ taskId: null, ref: null, revises: true, title: 'Staged title' }] }] })
})
