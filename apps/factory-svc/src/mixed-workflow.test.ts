import type { DeliveryReviewItem } from '@corral/contracts'
import { schema } from '@corral/db'
import { and, eq } from 'drizzle-orm'
import { expect, it } from 'vitest'
import { approveDelivery, branchExists, capture, connectRunner, createDelivery, deliver, deliveryRow, events, git, history, inbox, integrationReview, log, merged, mergePasses, passes, project, runner, t, taskPrs, taskRow, tick, trailers, useMixedWorkflow } from './mixed-workflow-fixture.ts'

useMixedWorkflow()

it('lands a feature of several PR-free tasks through one task\'s PR and one human approval', async () => {
  await connectRunner()
  const delivery = await createDelivery()
  const human = { text: 'Works on a real phone', checkedByHuman: true }
  const a = await deliver(delivery.id, 'api.txt')
  const b = await deliver(delivery.id, 'ui.txt', 'ui\n', { humanReview: true })
  const c = await deliver(delivery.id, 'docs.txt', 'docs\n', { acceptanceCriteria: ['Documented', human] })
  const before = await git('rev-parse', 'main')

  await Promise.all([tick(), tick()])
  await passes(2)
  const branch = (await deliveryRow(delivery.id)).branch!
  for (const task of [a, b, c]) {
    const [commit, ...extra] = await trailers(branch, task.submissionId)
    expect(extra).toEqual([])
    expect(await taskRow(task.id)).toMatchObject({ status: 'merged', mergeCommitSha: commit })
  }
  expect((await inbox()).needsYou).toEqual([])
  expect(await git('rev-parse', 'main')).toBe(before)

  // Every board task is in: one PR, however often the pass runs
  await t.orchestrator.scheduler.schedule()
  await t.orchestrator.scheduler.schedule()
  expect(await taskPrs(branch)).toEqual([])
  expect(t.github.pulls.size).toBe(1)
  expect([...t.github.pulls.values()][0]).toMatchObject({ head: branch, base: 'main', state: 'open' })
  await mergePasses(2)
  expect(await git('rev-parse', 'main')).toBe(before)

  await integrationReview(delivery.id)
  await mergePasses(2)
  expect(await git('rev-parse', 'main')).toBe(before)
  const needsYou = (await inbox()).needsYou
  expect(needsYou.map(i => [i.type, i.id])).toEqual([['delivery_review', delivery.id]])
  const item = needsYou[0] as DeliveryReviewItem
  expect(item.tasks.map(entry => entry.task.pr)).toEqual([null, null, null])
  expect(item.tasks.map(entry => entry.task.submission?.integrated?.sha)).toEqual(await Promise.all([a, b, c].map(async task => (await taskRow(task.id)).mergeCommitSha)))

  // The tasks' human obligations are confirmed on this one approval
  const refused = await approveDelivery(delivery.id, item.headSha)
  expect(refused.status).toBe(409)
  expect(await refused.json()).toMatchObject({ error: { constraint: 'human_checks_unconfirmed' } })
  const check = c.acceptanceCriteria.find(x => x.checkedByHuman)!
  expect((await approveDelivery(delivery.id, item.headSha, { confirmedTasks: [b.id], confirmedCriteria: [check.id] })).status).toBe(200)
  expect((await approveDelivery(delivery.id, item.headSha, { confirmedTasks: [b.id], confirmedCriteria: [check.id] })).status).toBe(409)
  await t.mergePass()

  expect(await deliveryRow(delivery.id)).toMatchObject({ reviewState: 'merged', mergeCommitSha: await git('rev-parse', 'main') })
  expect(await git('rev-list', '--count', `${before}..main`)).toBe('1')
  expect((await git('ls-tree', '--name-only', 'main')).split('\n')).toEqual(expect.arrayContaining(['api.txt', 'ui.txt', 'docs.txt']))
  expect(merged).toHaveLength(1)
  expect((await events(delivery.id)).filter(e => e === 'human_approved')).toHaveLength(1)
  expect((await events(delivery.id)).filter(e => e === 'opened')).toHaveLength(1)
  expect(await branchExists(branch)).toBeNull()
  await capture('one-feature-pr.json', {
    scenario: 'Three PR-free tasks, one flagged humanReview and one with a human check, delivered by agents and integrated by two concurrent passes.',
    pullRequests: [...t.github.pulls.values()].map(pr => ({ number: pr.number, head: pr.head, base: pr.base, state: pr.state, merged: pr.merged })),
    taskPrs: 0,
    needsYouDuringFeature: needsYou.map(i => ({ type: i.type, subject: i.subject })),
    approvalWithoutConfirmingObligations: { status: refused.status, constraint: 'human_checks_unconfirmed' },
    commitsAddedToTarget: await log(`${before}..main`),
    filesOnTarget: (await git('ls-tree', '--name-only', 'main')).split('\n'),
    deliveryHistory: (await history(delivery.id)).map(e => `${e.actor}: ${e.text}`)
  })
})

it('holds the task\'s PR review until its required checks settle, and shows the reviewer a failure', async () => {
  await connectRunner()
  // Required from the start, so no review can start before it was
  await t.db.update(schema.projects).set({ requiredChecks: ['ci'] }).where(eq(schema.projects.id, project.id))
  const delivery = await createDelivery()
  const task = await deliver(delivery.id, 'feature.txt')
  // The candidate's check never appears, so it's left to the PR
  await mergePasses(3)
  expect(await taskRow(task.id)).toMatchObject({ status: 'merged' })
  const reviews = async () => t.db.select().from(schema.runs).where(and(eq(schema.runs.parentId, delivery.id), eq(schema.runs.role, 'reviewer')))
  const later = async () => {
    t.clock.now = new Date(t.clock.now.getTime() + 10 * 60_000)
    await t.orchestrator.scheduler.schedule()
  }
  await t.orchestrator.scheduler.schedule()
  await t.orchestrator.scheduler.schedule()
  const { prHeadSha } = await deliveryRow(delivery.id)
  expect(prHeadSha).toBeTruthy()
  expect(await reviews()).toEqual([])
  t.github.setChecks(prHeadSha!, [{ name: 'ci', conclusion: 'pending', url: null }])
  await later()
  expect(await reviews()).toEqual([])

  t.github.setChecks(prHeadSha!, [{ name: 'ci', conclusion: 'failure', url: 'https://ci/1' }])
  await later()
  const job = (await runner.next('run.assign', m => m.job.parentId === delivery.id && m.job.role === 'reviewer')).job
  expect(job.prompt).toContain('https://ci/1')
})
