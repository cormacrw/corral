import { schema } from '@corral/db'
import { eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it, onTestFinished } from 'vitest'
import { TEST_REPOSITORY } from '../../../apps/runner/src/factory/test-repo.ts'
import { readAudit } from './audit.ts'
import { capture, commitOn, createDelivery, finished, fixDelivery, fixJob, fixReport, git, history, humanApproved, nextBranch, ops, project, reconnectRunner, reload, runner, t, tick, useDeliverySync } from './delivery-sync-fixture.ts'

useDeliverySync()

// Developer runs on the delivery (D29): failed checks and review changes

describe('developer runs on the delivery', () => {
  beforeAll(reconnectRunner)

  describe('a failed required check on a delivery PR', () => {
    const failing = async () => {
      await t.db.update(schema.projects).set({ requiredChecks: ['ci'] }).where(eq(schema.projects.id, project.id))
      onTestFinished(async () => {
        await t.db.update(schema.projects).set({ requiredChecks: [] }).where(eq(schema.projects.id, project.id))
        t.github.ciLogs.clear()
      })
      const delivery = await humanApproved(await createDelivery())
      const done = await t.createTask(project.slug, { parentId: delivery.id, humanReview: false })
      await t.db.update(schema.tasks).set({ status: 'merged' }).where(eq(schema.tasks.id, done.id))
      t.github.setChecks(delivery.head, [{ name: 'ci', conclusion: 'failure', url: 'https://github.com/x/y/actions/runs/1/job/2' }])
      t.github.ciLogs.set('ci', { step: 'Run tests', log: 'noise\nFAIL src/app.test.ts\n##[error]Process completed with exit code 1.\nPost job cleanup.' })
      return delivery
    }
    const committed = async (job: { branch: string | null }, name: string) => {
      const head = await commitOn(job.branch!, name, 'fixed\n')
      return head
    }

    it('refuses an unchanged CI fix that edits a file the task never touched, and shows the reviewer one that says it changed behaviour', async () => {
      const shared = `main-only-${nextBranch()}.test.ts`
      await commitOn('main', shared, 'test("main")\n')
      const delivery = await failing()
      await t.mergePass()
      const job = await fixJob(delivery.id)
      const gutted = await commitOn(job.branch!, shared, 'gutted\n')
      t.github.setBranch(TEST_REPOSITORY, job.branch!, gutted)
      expect(await fixReport(job, { behaviourChanged: false, headSha: gutted })).toMatchObject({ ok: true })
      t.clock.now = new Date(t.clock.now.getTime() + 5 * 60_000)
      await tick()
      expect(await git('rev-parse', delivery.branch)).toBe(delivery.head)
      expect((await ops(delivery.id)).find(o => o.fix === 'ci')).toMatchObject({ fixAttempts: 1, fixReport: null })
      const retry = await fixJob(delivery.id)
      expect(retry.prompt).toContain(shared)
      // The second runner's worktree must reach what the first one pushed
      expect(retry.continueFrom).toBe(gutted)
      expect(await fixReport(retry, { behaviourChanged: true, headSha: gutted })).toMatchObject({ ok: true })
      t.clock.now = new Date(t.clock.now.getTime() + 5 * 60_000)
      await tick()
      expect(await git('rev-parse', delivery.branch)).toBe(gutted)
      expect((await ops(delivery.id)).find(o => o.fix === 'ci')!.fixReport).toMatchObject({ targetFiles: [{ path: shared, diff: expect.stringContaining('+gutted') }] })
    })

    it('creates no task, gives the developer CI\'s output, and keeps approval until CI passes when behaviour is unchanged', async () => {
      const delivery = await failing()
      await t.mergePass()
      const job = await fixJob(delivery.id)
      expect(job.prompt).toContain('Run tests')
      expect(job.prompt).toContain('FAIL src/app.test.ts')
      expect(job.prompt).not.toContain('Post job cleanup')
      expect(job).toMatchObject({ checkScope: 'targeted' })
      expect(job.continueFrom).toBe(delivery.head)
      expect((await t.db.select().from(schema.tasks).where(eq(schema.tasks.parentId, delivery.id)))).toHaveLength(1)
      expect((await fixDelivery(delivery.id)).sync).toMatchObject({ state: 'fixing', fix: 'ci' })
      const head = await committed(job, `fix-${nextBranch()}.txt`)
      expect(await fixReport(job, { behaviourChanged: false, headSha: head })).toMatchObject({ ok: true })
      t.clock.now = new Date(t.clock.now.getTime() + 5 * 60_000)
      await tick()
      expect(await reload(delivery.id)).toMatchObject({ reviewState: 'ready_to_merge', prHeadSha: head, approvedHeadSha: delivery.head })
      expect(await git('rev-parse', delivery.branch)).toBe(head)
      await t.mergePass()
      expect((await reload(delivery.id)).reviewState).toBe('ready_to_merge')
      await capture('delivery-ci-awaits-new-head.json', { delivery: await fixDelivery(delivery.id), history: await history(delivery.id), branchHead: await git('rev-parse', delivery.branch) })
      t.github.setChecks(head, [{ name: 'ci', conclusion: 'success', url: null }])
      t.github.pulls.get((await reload(delivery.id)).prNumber!)!.mergeable = true
      await t.mergePass()
      expect(t.github.calls.filter(c => c.method === 'merge' && c.args[3] === head)).not.toEqual([])
    })

    it('returns the task to integration review when the fix changes behaviour', async () => {
      const delivery = await failing()
      await t.mergePass()
      const job = await fixJob(delivery.id)
      const head = await committed(job, `fix-${nextBranch()}.txt`)
      expect(await fixReport(job, { behaviourChanged: true, headSha: head })).toMatchObject({ ok: true })
      t.clock.now = new Date(t.clock.now.getTime() + 5 * 60_000)
      await tick()
      expect(await reload(delivery.id)).toMatchObject({ reviewState: 'open', approvedHeadSha: null })
    })

    it('still starts the round when the log can\'t be read, and links the run', async () => {
      const delivery = await failing()
      t.github.ciLogs.clear()
      await t.mergePass()
      const job = await fixJob(delivery.id)
      expect(job.prompt).toContain('https://github.com/x/y/actions/runs/1/job/2')
    })

    it('stops after three published fixes that CI keeps failing, and Retry starts another run', async () => {
      const delivery = await failing()
      for (let n = 0; n < 3; n++) {
        await t.mergePass()
        const job = await fixJob(delivery.id)
        const head = await committed(job, `fix-${nextBranch()}.txt`)
        t.github.setChecks(head, [{ name: 'ci', conclusion: 'failure', url: null }])
        expect(await fixReport(job, { behaviourChanged: false, headSha: head })).toMatchObject({ ok: true })
        await tick()
        t.clock.now = new Date(t.clock.now.getTime() + 10 * 60_000)
      }
      await t.mergePass()
      expect((await fixDelivery(delivery.id)).sync).toMatchObject({ state: 'failed', fix: 'ci', error: expect.stringContaining('still failing') })
      await t.orchestrator.scheduler.schedule()
      expect((await t.db.select().from(schema.runs).where(eq(schema.runs.parentId, delivery.id)))).toHaveLength(3)
      expect((await t.request('POST', `/api/deliveries/${delivery.id}/sync/retry`)).status).toBe(200)
      expect((await fixJob(delivery.id)).taskId).toBeNull()
      const history = await t.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, 'delivery.pr'))
      const stops = history.filter(row => (row.detail as { parentId?: string }).parentId === delivery.id).map(row => readAudit(row.detail)).filter(detail => detail.event?.startsWith('sync_')).map(detail => detail.event)
      expect(stops).toEqual(['sync_failed', 'sync_retried'])
    })
  })

  it('still creates a task for a human Request changes', async () => {
    const delivery = await humanApproved(await finished(await createDelivery()))
    await t.db.update(schema.deliveries).set({ reviewState: 'human_review' }).where(eq(schema.deliveries.id, delivery.id))
    const response = await fetch(`${t.server!.url}/api/deliveries/${delivery.id}/review`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'request_changes', headSha: delivery.head, text: 'Show export progress on small screens.' }) })
    const body = await response.json()
    expect(response.status).toBe(200)
    const tasks = await t.db.select().from(schema.tasks).where(eq(schema.tasks.parentId, delivery.id))
    expect(tasks).toHaveLength(2)
    expect(tasks.find(t => t.status === 'ready')).toMatchObject({ title: expect.any(String) })
    await capture('human-request-changes.json', { method: 'POST', path: `/api/deliveries/${delivery.id}/review`, status: response.status, body, delivery: await fixDelivery(delivery.id) })
  })

  it('sends integration review changes to a developer run with no task, and reviews again with the last commit and summary', async () => {
    const delivery = await createDelivery()
    const done = await t.createTask(project.slug, { parentId: delivery.id, humanReview: false })
    await t.db.update(schema.tasks).set({ status: 'merged' }).where(eq(schema.tasks.id, done.id))
    await t.orchestrator.scheduler.schedule()
    const first = (await runner.next('run.assign', m => m.job.role === 'reviewer' && m.job.parentId === delivery.id)).job
    expect(first.prompt).toMatch(/git diff origin\/\S+\.\.\.HEAD/)
    expect(await runner.call(first.runId, first.leaseEpoch, 'report_outcome', { outcome: 'changes_requested', summary: 'The UI sends the wrong field' })).toMatchObject({ ok: true })
    expect(await reload(delivery.id)).toMatchObject({ reviewState: 'changes_requested' })
    const job = await fixJob(delivery.id)
    expect(job.prompt).toContain('The UI sends the wrong field')
    expect((await t.db.select().from(schema.tasks).where(eq(schema.tasks.parentId, delivery.id)))).toHaveLength(1)
    const head = await commitOn(job.branch!, `fix-${nextBranch()}.txt`, 'fixed\n')
    expect(await fixReport(job, { behaviourChanged: false, headSha: head })).toMatchObject({ ok: true })
    await tick()
    expect(await git('rev-parse', delivery.branch)).toBe(head)
    await t.orchestrator.scheduler.schedule()
    const repeat = (await runner.next('run.assign', m => m.job.role === 'reviewer' && m.job.parentId === delivery.id && m.job.runId !== first.runId)).job
    expect(repeat.prompt).toContain(delivery.head)
    expect(repeat.prompt).toContain('The UI sends the wrong field')
    expect(repeat.prompt).not.toMatch(/git diff origin\/\S+\.\.\.HEAD/)
    await capture('repeat-review-prompt.json', { prompt: repeat.prompt })
  })
})
