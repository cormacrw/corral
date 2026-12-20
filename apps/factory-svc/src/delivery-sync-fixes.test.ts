import { schema } from '@corral/db'
import { eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it, onTestFinished } from 'vitest'
import { GitHubError } from './github.ts'
import { approvalEvents, capture, commitOn, conflictFix, conflicted, fixDelivery, fixJob, fixReport, git, history, humanApproved, ops, project, reconnectRunner, reload, resolve, runner, t, tick, useDeliverySync } from './delivery-sync-fixture.ts'

useDeliverySync()

// Developer runs on the delivery (D29): conflict fixes

describe('developer runs on the delivery', () => {
  beforeAll(reconnectRunner)

  describe('at and before the final checkpoint (COR-445)', () => {
    async function underReview(delivery: Awaited<ReturnType<typeof conflicted>>, values: Partial<typeof schema.deliveries.$inferInsert> = {}) {
      await humanApproved(delivery)
      await t.db.update(schema.deliveries).set({ reviewState: 'human_review', approvedHeadSha: null, approvedBaseSha: null, ...values }).where(eq(schema.deliveries.id, delivery.id))
      return delivery
    }
    const rebases = async (id: string) => (await ops(id)).filter(o => o.kind === 'rebase')

    it('starts no developer on an approved task whose head moved outside Corral', async () => {
      const delivery = await humanApproved(await conflicted())
      await t.db.update(schema.deliveries).set({ prHeadSha: 'a-foreign-head' }).where(eq(schema.deliveries.id, delivery.id))
      await tick()
      expect(await rebases(delivery.id)).toMatchObject([{ state: 'failed', fix: null }])
    })

    it('holds review back when the target has moved since the conflict was found', async () => {
      const delivery = await underReview(await conflicted())
      await tick()
      expect((await reload(delivery.id)).reviewState).toBe('human_review')
      await t.db.update(schema.deliveries).set({ reviewState: 'open' }).where(eq(schema.deliveries.id, delivery.id))
      await commitOn('main', 'unrelated.txt', 'moved\n')
      await t.orchestrator.deliveryPrs.reconcile()
      expect((await reload(delivery.id)).reviewState).toBe('open')
    })

    it('clears a pending conflict when the branch reaches the target outside Corral', async () => {
      const delivery = await underReview(await conflicted())
      await tick()
      expect((await fixDelivery(delivery.id)).sync).toMatchObject({ state: 'conflict_pending' })

      const handMade = await resolve(delivery.branch, delivery.onto, delivery.file, 'target version\ndelivery version\n')
      await t.db.update(schema.deliveries).set({ prHeadSha: handMade }).where(eq(schema.deliveries.id, delivery.id))
      await t.mergePass()
      expect((await fixDelivery(delivery.id)).sync).toBeNull()
      expect(await rebases(delivery.id)).toHaveLength(1)
    })
  })

  it('resolves a conflict on the task with no task, keeping approval when behaviour is unchanged and only the conflicted files differ', async () => {
    const delivery = await humanApproved(await conflicted())
    const boardBefore = (await t.db.select().from(schema.tasks).where(eq(schema.tasks.parentId, delivery.id))).length
    const { operation, job, resolved } = await conflictFix(delivery)

    expect(operation).toMatchObject({ kind: 'rebase', state: 'running', fix: 'conflict', conflictFiles: [delivery.file] })
    expect(job).toMatchObject({ checkScope: null }) // No required checks here
    expect(job).toMatchObject({ taskId: null, branch: `corral/delivery-rebase/${operation.id}`, parentId: delivery.id, baseBranch: 'main' })
    expect(job.prompt).toContain(delivery.onto)
    const during = await fixDelivery(delivery.id)
    expect(during.sync).toMatchObject({ state: 'fixing', fix: 'conflict', files: [delivery.file], developer: { runId: job.runId, name: expect.any(String) } })
    await capture('fix-in-progress.json', { sync: during.sync })
    {
      const response = await t.request('POST', '/api/reins/sessions', { projectId: project.id, text: 'Which developer is fixing the task?' })
      expect(response.status).toBe(201)
      const pm = await runner.nextTurn()
      const activity = await runner.call(pm.runId, pm.leaseEpoch, 'get_agent_activity', {})
      expect(activity.ok).toBe(true)
      await capture('delivery-fix-agent-activity.json', { request: { tool: 'get_agent_activity', input: {} }, response: activity })
      const path = `/api/runs?agentId=${(await t.db.select().from(schema.runs).where(eq(schema.runs.id, job.runId)))[0]!.agentId}`
      const listed = await fetch(`${t.server!.url}${path}`)
      await capture('delivery-fix-agent-history.json', { method: 'GET', path, status: listed.status, body: await listed.json() })
    }
    const [row] = await t.db.select().from(schema.runs).where(eq(schema.runs.id, job.runId))
    expect(row).toMatchObject({ role: 'developer', parentId: delivery.id, taskId: null, operationId: operation.id, fixKind: 'conflict' })

    expect(await fixReport(job, { behaviourChanged: false, headSha: resolved })).toMatchObject({ ok: false, error: expect.stringContaining('conflictedFiles') })
    expect(await fixReport(job, { headSha: resolved, conflictedFiles: [delivery.file] })).toMatchObject({ ok: false, error: expect.stringContaining('behaviourChanged') })
    expect(await fixReport(job, { behaviourChanged: false, headSha: resolved, conflictedFiles: [delivery.file] })).toMatchObject({ ok: true })
    expect(await git('rev-parse', delivery.branch)).toBe(delivery.head)
    await tick()

    expect(await git('rev-parse', delivery.branch)).toBe(resolved)
    expect(await reload(delivery.id)).toMatchObject({ reviewState: 'ready_to_merge', prHeadSha: resolved, approvedHeadSha: delivery.head })
    expect((await t.db.select().from(schema.tasks).where(eq(schema.tasks.parentId, delivery.id)))).toHaveLength(boardBefore)
    const { fixes, sync } = await fixDelivery(delivery.id)
    expect(sync).toBeNull()
    expect(fixes).toMatchObject([{ runId: job.runId, fix: 'conflict', behaviourChanged: false, reReviewed: false }])
    expect((await approvalEvents(delivery.id)).at(-1)).toMatchObject({ event: 'approval_retained' })
    await expect(git('rev-parse', '--verify', job.branch!)).rejects.toThrow()
    await capture('fix-conflict-kept.json', { history: (await history(delivery.id)).map(e => e.text), fixes })
  })

  // COR-434: a delivery's change can force an edit to a file only the target changed
  it('publishes a target-only edit only when the fix sends the task back to review', async () => {
    const base = await humanApproved(await conflicted())
    const delivery = { ...base, onto: await commitOn('main', 'target-only.md', 'target\n') }
    const { job } = await conflictFix(delivery)
    const adapted = await commitOn(job.branch!, 'target-only.md', 'adapted\n')
    expect(await fixReport(job, { behaviourChanged: false, headSha: adapted, conflictedFiles: [delivery.file] })).toMatchObject({ ok: true })
    await tick()
    expect(await git('rev-parse', delivery.branch)).toBe(delivery.head)
    const retry = await fixJob(delivery.id)
    expect(await fixReport(retry, { behaviourChanged: true, headSha: adapted, conflictedFiles: [delivery.file] })).toMatchObject({ ok: true })
    await tick()
    expect(await git('rev-parse', delivery.branch)).toBe(adapted)
    expect(await reload(delivery.id)).toMatchObject({ reviewState: 'open', approvedHeadSha: null })
    await t.db.update(schema.deliveries).set({ reviewState: 'in_review', prHeadSha: adapted }).where(eq(schema.deliveries.id, delivery.id))
    await t.orchestrator.scheduler.schedule()
    const review = (await runner.next('run.assign', m => m.job.role === 'reviewer' && m.job.parentId === delivery.id)).job
    expect(review.prompt).toContain('`target-only.md`')
    expect(review.prompt).toContain('+adapted')
  })

  it('waits for a later pass when GitHub fails before a fix can start, spending no attempt', async () => {
    const delivery = await humanApproved(await conflicted())
    // Before the pass: its scheduler poke can claim the fix straight away
    const { createBranch } = t.github
    t.github.createBranch = async () => {
      throw new GitHubError(502, 'Bad gateway')
    }
    onTestFinished(() => {
      t.github.createBranch = createBranch
    })
    await tick()
    await t.orchestrator.scheduler.schedule()
    await t.orchestrator.scheduler.schedule()
    const started = await t.db.select().from(schema.runs).where(eq(schema.runs.parentId, delivery.id))
    expect(started).toMatchObject([{ state: 'interrupted' }])
    expect((await ops(delivery.id))[0]).toMatchObject({ fixAttempts: 0 })
    expect((await reload(delivery.id)).syncError).toBeNull()
    t.github.createBranch = createBranch
    t.clock.now = new Date(t.clock.now.getTime() + 10 * 60_000)
    expect((await fixJob(delivery.id)).parentId).toBe(delivery.id)
  })
})
