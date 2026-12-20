import { schema } from '@corral/db'
import { eq } from 'drizzle-orm'
import { expect, it } from 'vitest'
import { claimNextTask } from './claim.ts'
import { publishDeliveryDependents } from './dependent-tasks.ts'
import { approved, createDelivery, git, project, row, submission, t, tick, useTaskIntegration } from './task-integration-fixture.ts'

// Conflicted candidates, old operations and waking dependents (see task-integration.test.ts)

useTaskIntegration()

it('sends a conflicted candidate to a rebase round: the branch stays put and dependents stay blocked', async () => {
  const delivery = await createDelivery()
  const a = await approved(delivery, 'same.txt', 'a\n')
  const b = await approved(delivery, 'same.txt', 'b\n')
  const dependent = await t.createTask(project.slug, { parentId: delivery.id, dependsOn: [b.number] })
  await t.request('POST', `/api/projects/${project.slug}/tasks/${dependent.number}/transitions`, { type: 'approve' })
  await tick()
  await tick()
  const head = await git('rev-parse', delivery.branch)
  expect(await row(a)).toMatchObject({ status: 'merged' })
  expect(await row(b)).toMatchObject({ status: 'in_progress', rebaseOnly: true, approvedHeadSha: b.head, mergedAt: null })
  expect(await submission(b)).toMatchObject({ integratedCommitSha: null })
  expect(await git('rev-list', '--count', `${delivery.base}..${delivery.branch}`)).toBe('1')
  expect(head).toBe((await row(a)).mergeCommitSha)
  const notes = await t.db.select().from(schema.comments).where(eq(schema.comments.taskId, b.id))
  expect(notes.at(-1)!.body).toContain('`same.txt`')
  const [developer] = await t.db.select().from(schema.agents).where(eq(schema.agents.role, 'developer'))
  expect(await claimNextTask(t.db, developer!.id, t.clock.now, [dependent.id])).toBeNull()
})

it('reads operations from before D31 as what they were, by their old wording', async () => {
  const delivery = await createDelivery()
  const task = await approved(delivery, 'a.txt')
  for (const sha of ['a', 'b', 'c']) {
    await t.db.insert(schema.taskIntegrationOperations).values({ submissionId: task.submissionId, parentId: delivery.id, kind: 'integrate', state: 'failed', error: 'The delivery branch moved', expectedTargetSha: sha, leaseEpoch: 1 })
  }
  await tick()
  expect(await row(task)).toMatchObject({ status: 'merged' })
})

it('wakes same-delivery dependents on integration, and others only when the task reaches the target branch', async () => {
  const delivery = await createDelivery()
  const other = await createDelivery()
  const task = await approved(delivery, 'a.txt')
  const approve = (n: number) => t.request('POST', `/api/projects/${project.slug}/tasks/${n}/transitions`, { type: 'approve' })
  const same = await t.createTask(project.slug, { parentId: delivery.id, dependsOn: [task.number] })
  const elsewhere = await t.createTask(project.slug, { parentId: other.id, dependsOn: [task.number] })
  const standalone = await t.createTask(project.slug, { dependsOn: [task.number] })
  for (const dependent of [same, elsewhere, standalone]) await approve(dependent.number)
  await t.db.update(schema.agents).set({ concurrency: 50, wakeIntervalSeconds: null })

  // Approval and a pending integration satisfy nothing
  await t.orchestrator.scheduler.schedule()
  expect(await row(same)).toMatchObject({ status: 'ready' })
  const seen = t.events.length
  await tick()
  await t.orchestrator.scheduler.schedule()
  expect(await row(task)).toMatchObject({ status: 'merged' })
  expect(t.events.slice(seen).some(e => e.type === 'task.updated' && e.task.id === same.id)).toBe(true)
  expect(await row(same)).toMatchObject({ status: 'in_progress' })
  expect(await row(elsewhere)).toMatchObject({ status: 'ready' })
  expect(await row(standalone)).toMatchObject({ status: 'ready' })

  await t.db.update(schema.deliveries).set({ reviewState: 'merged' }).where(eq(schema.deliveries.id, delivery.id))
  expect(await publishDeliveryDependents(t.db, t.bus, delivery.id)).toEqual(expect.arrayContaining([elsewhere.id, standalone.id]))
  await t.orchestrator.scheduler.schedule()
  expect(await row(elsewhere)).toMatchObject({ status: 'in_progress' })
  expect(await row(standalone)).toMatchObject({ status: 'in_progress' })
})
