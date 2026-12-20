import type { DeliveryReviewItem } from '@corral/contracts'
import { schema } from '@corral/db'
import { eq } from 'drizzle-orm'
import { expect, it } from 'vitest'
import { TEST_REPOSITORY } from '../../../apps/runner/src/factory/test-repo.ts'
import { approveDelivery, assigned, capture, commitOn, connectRunner, createDelivery, deliver, deliveryRow, develop, git, history, inbox, integrationReview, isAncestor, log, merged, passes, project, review, runner, submissionsOf, t, taskRow, useMixedWorkflow } from './mixed-workflow-fixture.ts'

useMixedWorkflow()

it('completes a task with subtasks mixing a grandfathered task PR with a PR-free task, keeping both contributions and their evidence', async () => {
  // From before PR-free delivery: the subtask's branch already has a task PR
  // into the task's branch, so its developer stays on the PR path
  await connectRunner()
  const delivery = await createDelivery()
  const deliveryBranch = `corral/delivery-${delivery.id}`
  await git('branch', deliveryBranch, 'main')
  await t.db.update(schema.deliveries).set({ branch: deliveryBranch }).where(eq(schema.deliveries.id, delivery.id))
  const legacy = await t.createTask(project.slug, { parentId: delivery.id, humanReview: false, acceptanceCriteria: ['The API answers'] })
  await git('branch', 'corral/legacy-task', deliveryBranch)
  await t.db.update(schema.tasks).set({ branch: 'corral/legacy-task' }).where(eq(schema.tasks.id, legacy.id))
  await t.github.openPullRequest(TEST_REPOSITORY, { head: 'corral/legacy-task', base: deliveryBranch, title: 'Legacy task PR', body: '' })
  expect((await t.request('POST', `/api/projects/${project.slug}/tasks/${legacy.number}/transitions`, { type: 'approve' })).status).toBe(200)
  const { head: legacyHead } = await develop(legacy, 'legacy.txt', 'legacy\n', 'pr_opened')
  const opened = await taskRow(legacy.id)
  expect(opened).toMatchObject({ integrationProtocol: 0, status: 'agent_review', prNumber: expect.any(Number) })
  const { prNumber, prUrl, branch: legacyBranch } = opened

  // Nothing converts it
  await review(legacy, legacyHead, { outcome: 'changes_requested' })
  const revision = await assigned(legacy, 'developer')
  const legacyRevision = await commitOn(legacyBranch!, 'legacy.txt', 'legacy, revised\n')
  await runner.call(revision.runId, revision.leaseEpoch, 'attach_evidence', { criterionId: legacy.acceptanceCriteria[0]!.id, kind: 'note', note: 'Revised and checked' })
  expect(await runner.call(revision.runId, revision.leaseEpoch, 'report_outcome', { outcome: 'commit_submitted', note: 'Done', summary: 'Revised', headSha: legacyRevision, baseSha: 'x' })).toMatchObject({ ok: false })
  expect(await runner.call(revision.runId, revision.leaseEpoch, 'report_outcome', { outcome: 'pr_updated', note: 'Done', summary: 'Revised', headSha: legacyRevision })).toMatchObject({ ok: true })
  expect(await taskRow(legacy.id)).toMatchObject({ integrationProtocol: 0, prNumber, prUrl })
  expect(await submissionsOf(legacy.id)).toEqual([])

  // A new task in the same delivery takes the PR-free path, and the target moves,
  // so the delivery is rebased under the open task PR
  const fresh = await deliver(delivery.id, 'fresh.txt', 'fresh\n', { acceptanceCriteria: ['The UI works'] })
  const landed = await commitOn('main', 'elsewhere.txt', 'other team\n')
  await passes(1)
  expect(await taskRow(fresh.id)).toMatchObject({ status: 'merged', prNumber: null })
  const branch = (await deliveryRow(delivery.id)).branch!
  expect(await isAncestor(landed, branch)).toBe(true)
  expect(t.github.pulls.get(prNumber!)).toMatchObject({ state: 'open', merged: false, base: branch })

  await review(legacy, legacyRevision)
  await passes(4)
  const finished = await taskRow(legacy.id)
  expect(finished).toMatchObject({ status: 'merged', integrationProtocol: 0, prNumber, prUrl, mergeCommitSha: expect.any(String) })
  expect(merged.map(m => [m.number, m.base])).toEqual([[prNumber, branch]])
  expect(t.github.calls.filter(c => c.method === 'closePullRequest')).toEqual([])

  await integrationReview(delivery.id)
  const item = (await inbox()).needsYou.find(i => i.id === delivery.id) as DeliveryReviewItem
  const [one, two] = item.tasks
  expect(one).toMatchObject({ task: { id: legacy.id, pr: { number: prNumber, url: prUrl }, submission: null } })
  expect(two).toMatchObject({ task: { id: fresh.id, pr: null, submission: { sequence: 1, submitted: { sha: fresh.head }, approved: { sha: fresh.head }, integrated: { sha: (await taskRow(fresh.id)).mergeCommitSha } } } })
  // Each round's evidence is still there, for both
  expect(one!.evidence.map(e => e.note)).toEqual(expect.arrayContaining(['legacy.txt works', 'Revised and checked']))
  expect(two!.evidence.map(e => e.note)).toEqual(['fresh.txt works'])

  const before = await git('rev-parse', 'main')
  expect((await approveDelivery(delivery.id, item.headSha)).status).toBe(200)
  await t.mergePass()
  expect((await deliveryRow(delivery.id)).reviewState).toBe('merged')
  expect(await git('rev-list', '--count', `${before}..main`)).toBe('1')
  expect(await git('show', 'main:legacy.txt')).toBe('legacy, revised')
  expect(await git('show', 'main:fresh.txt')).toBe('fresh')
  expect(await git('show', 'main:elsewhere.txt')).toBe('other team')
  await capture('mixed-delivery.json', {
    scenario: 'A subtask PR from before PR-free delivery stays open through a revision and a task rebase; a new subtask in the same task goes PR-free.',
    legacyTask: { protocol: 0, status: finished.status, pr: { number: prNumber, url: prUrl, state: t.github.pulls.get(prNumber!)!.state, merged: t.github.pulls.get(prNumber!)!.merged }, closedByRollout: 0, submissions: 0, evidence: one!.evidence.map(e => e.note) },
    prFreeTask: { protocol: 1, status: 'merged', pr: null, submission: two!.task.submission, evidence: two!.evidence.map(e => e.note) },
    commitsOnTargetAfterMerge: await log(`${landed}~1..main`),
    filesOnTarget: (await git('ls-tree', '--name-only', 'main')).split('\n'),
    deliveryHistory: (await history(delivery.id)).map(e => `${e.actor}: ${e.text}`)
  })
})
