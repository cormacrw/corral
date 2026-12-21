import { databaseFixture } from '@corral/db/testing'
import type { Inbox, Project, Task, TaskInboxItem } from '@corral/contracts'
import type { ReworkReason } from '@corral/core'
import { schema } from '@corral/db'
import { and, desc, eq, ne, sql } from 'drizzle-orm'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { GitHubError } from './github.ts'
import { createTestApp, type TestApp } from './test-app.ts'
import { FakeRunner } from './fake-runner.ts'

const { agents, auditLog, comments, runs, tasks } = schema

// The merge orchestrator, deletion, the kill switch and the Inbox, on
// Postgres with a fake runner and FakeGitHub
describe('merge orchestrator and human controls', () => {
  let t: TestApp
  let runner: FakeRunner

  databaseFixture('postgres', async () => {
    t = await createTestApp('postgres', { listen: true })
    await t.db.update(agents).set({ concurrency: 50 }).where(ne(agents.role, 'pm'))
    runner = await FakeRunner.connect(t.server!.url)
  })

  afterAll(async () => {
    runner?.close()
    await t?.close()
  })

  // Every test works in its own project. Pausing them all here, even after a
  // failure, keeps a test's leftovers out of the next test's scheduler passes.
  afterEach(async () => {
    await t?.db.update(schema.projects).set({ paused: true })
  })

  async function taskRow(id: string) {
    const [row] = await t.db.select().from(tasks).where(eq(tasks.id, id))
    return row!
  }

  // Oldest first. Postgres returns rows in no promised order without this,
  // and an updated row (a comment that loses its pin) can move to the end.
  async function notesOf(taskId: string) {
    return t.db.select().from(comments).where(eq(comments.taskId, taskId)).orderBy(comments.createdAt)
  }

  // A kicked-back task waits in Ready with no lease, but a scheduler pass
  // already under way may claim it at once, so that step is read from the
  // events rather than the row
  async function kickedBack(taskId: string, reworkReason: ReworkReason) {
    await vi.waitFor(() => expect(t.events).toContainEqual(expect.objectContaining({ type: 'task.updated', task: expect.objectContaining({ id: taskId, status: 'ready', reworkReason, lease: null }) })))
  }

  async function getTask(project: Project, number: number): Promise<Task> {
    return t.request('GET', `/api/projects/${project.slug}/tasks/${number}`).then(r => r.json()) as Promise<Task>
  }

  async function pause(project: Project) {
    await t.db.update(schema.projects).set({ paused: true }).where(eq(schema.projects.id, project.id))
  }

  // Approve, claim, submit with evidence, review and approve: the task waits
  // in Agent review with an approved verdict for 'abc123'
  async function approved(options: { humanReview?: boolean, requiredChecks?: string[], task?: Parameters<TestApp['createTask']>[1], noteEvidence?: boolean, reviewRounds?: number, noVerdicts?: boolean } = {}) {
    const project = await t.createProject()
    await t.request('PATCH', `/api/projects/${project.slug}`, { requiredChecks: options.requiredChecks ?? ['lint'] })
    const created = await t.createTask(project.slug, { ...(options.humanReview !== undefined && { humanReview: options.humanReview }), ...options.task })
    if (options.reviewRounds !== undefined) await t.db.update(tasks).set({ reviewRounds: options.reviewRounds }).where(eq(tasks.id, created.id))
    await t.request('POST', `/api/projects/${project.slug}/tasks/${created.number}/transitions`, { type: 'approve' })
    await t.orchestrator.scheduler.schedule()
    const dev = (await runner.next('run.assign', m => m.job.taskId === created.id)).job
    const task = await getTask(project, created.number)
    t.github.setBranch(project.repository, dev.branch!, 'abc123')
    for (const criterion of task.acceptanceCriteria.filter(c => !c.checkedByHuman)) {
      await runner.call(dev.runId, dev.leaseEpoch, 'attach_evidence', options.noteEvidence
        ? { criterionId: criterion.id, kind: 'note', note: 'No behaviour change' }
        : { criterionId: criterion.id, kind: 'test_output', fileName: 't.txt', contentType: 'text/plain', dataBase64: Buffer.from('ok').toString('base64') })
    }
    expect(await runner.call(dev.runId, dev.leaseEpoch, 'report_outcome', { outcome: 'pr_opened', note: 'Did the work', summary: 'Done', headSha: 'abc123' })).toMatchObject({ ok: true })
    await t.orchestrator.scheduler.schedule()
    const review = (await runner.next('run.assign', m => m.job.taskId === created.id && m.job.role === 'reviewer')).job
    if (task.acceptanceCriteria.some(c => c.checkedByHuman)) expect(review.prompt).toContain('Do not request changes over them or their missing evidence')
    expect(await runner.call(review.runId, review.leaseEpoch, 'report_outcome', {
      outcome: 'approved', summary: 'Looks right', ...(!options.noVerdicts && { criteria: task.acceptanceCriteria.filter(c => !c.checkedByHuman).map(c => ({ criterionId: c.id, met: true, note: '' })) })
    })).toMatchObject({ ok: true })
    const pr = [...t.github.pulls.values()].find(p => p.head === dev.branch)!
    return { project, task: await getTask(project, created.number), pr, dev }
  }

  it('takes a reviewer approval with no verdicts when every criterion is a human check', async () => {
    const { task } = await approved({ humanReview: false, requiredChecks: [], noVerdicts: true, task: { acceptanceCriteria: [{ text: 'Plays on a real iPhone', checkedByHuman: true }] } })
    expect(task).toMatchObject({ status: 'human_review' })
  })

  it.each([1, 2])('reserves flagged criteria for the human, without requiring agent evidence or verdicts, and merges after Inbox approval (%i human checks)', async (humanChecks) => {
    const { project, task, pr, dev } = await approved({
      humanReview: false, requiredChecks: [],
      task: { acceptanceCriteria: ['Login works', ...Array.from({ length: humanChecks }, (_, i) => ({ text: `Playback works on real device ${i + 1}`, checkedByHuman: true }))] }
    })
    expect(dev.prompt).toContain('Do not attempt these checks or produce evidence for them')
    expect(task).toMatchObject({ status: 'human_review', humanReview: false })
    expect(task.latestReview?.criteria).toEqual([
      expect.objectContaining({ met: true }),
      ...Array.from({ length: humanChecks }, () => expect.objectContaining({ met: null, note: 'Needs human check' }))
    ])
    expect(task.acceptanceCriteria[1]).toMatchObject({ checkedByHuman: true, met: null })
    const inbox = await t.request('GET', '/api/inbox').then(r => r.json()) as Inbox
    const item = inbox.needsYou.find((i): i is TaskInboxItem => i.taskId === task.id)!
    expect(item.body).toContain('human check')
    await t.mergePass()
    expect(t.github.pulls.get(pr.number)?.merged).toBe(false)
    const statuses = await t.request('GET', `/api/projects/${project.slug}/pull-requests`).then(r => r.json()) as { humanReviewOutstanding: boolean }[]
    expect(statuses[0]?.humanReviewOutstanding).toBe(true)
    const res = await t.request('POST', `/api/inbox/${item.id}/actions`, { action: 'approve' })
    expect(res.status).toBe(200)
    await t.mergePass()
    await vi.waitFor(async () => expect((await getTask(project, task.number)).status).toBe('merged'), { timeout: 5000 })
  })

  // D28: approving is the attestation, for the checks the review showed
  describe('approving a review with human checks', () => {
    const checked = () => approved({ humanReview: false, task: { acceptanceCriteria: ['Login works', { text: 'Plays on a real iPhone', checkedByHuman: true }] } })
    const itemOf = async (task: Task) => (await t.request('GET', '/api/inbox').then(r => r.json()) as Inbox).needsYou.find((i): i is TaskInboxItem => i.taskId === task.id)!
    const act = (item: TaskInboxItem, body: object) => t.request('POST', `/api/inbox/${item.id}/actions`, body)

    it('confirms the checks it was shown, records them, and shows them met by a person', async () => {
      const { project, task } = await checked()
      const check = task.acceptanceCriteria[1]!
      expect(check).toMatchObject({ checkedByHuman: true, met: null })
      const res = await act(await itemOf(task), { action: 'approve', shownChecks: [{ id: check.id, text: check.text }] })
      expect(res.status).toBe(200)
      const after = await getTask(project, task.number)
      expect(after.status).toBe('ready_to_merge')
      expect(after.acceptanceCriteria[1]).toMatchObject({ id: check.id, checkedByHuman: true, confirmedByHuman: true, met: true })
      expect(after.acceptanceCriteria[0]).not.toHaveProperty('confirmedByHuman')
      // No verdict is invented for it: the reviewer's record still leaves it to a person
      expect(after.latestReview?.criteria[1]).toMatchObject({ met: null, note: 'Needs human check' })
      const audit = await t.db.select().from(auditLog).where(and(eq(auditLog.taskId, task.id), eq(auditLog.action, 'task.transition')))
      expect(audit.map(a => a.detail)).toContainEqual(expect.objectContaining({ event: 'human_approve', confirmedChecks: [{ id: check.id, text: check.text }] }))

      // Rewording it afterwards reopens it: the approval was for the old wording
      await t.request('PATCH', `/api/projects/${project.slug}/tasks/${task.number}`, {
        acceptanceCriteria: after.acceptanceCriteria.map(c => ({ id: c.id, text: c.id === check.id ? 'Plays on a real Android phone' : c.text, checkedByHuman: c.checkedByHuman }))
      })
      const reworded = (await getTask(project, task.number)).acceptanceCriteria[1]!
      expect(reworded).toMatchObject({ checkedByHuman: true, met: null })
      expect(reworded).not.toHaveProperty('confirmedByHuman')
    })

    it.each([
      ['added', (task: Task) => task.acceptanceCriteria.map(c => ({ id: c.id, text: c.text, checkedByHuman: true }))],
      ['reworded', (task: Task) => task.acceptanceCriteria.map(c => ({ id: c.id, text: c.checkedByHuman ? `${c.text}, in landscape` : c.text, checkedByHuman: c.checkedByHuman }))]
    ])('refuses when a check was %s after the review was read, and confirms nothing', async (_change, edit) => {
      const { project, task } = await checked()
      const shownChecks = task.acceptanceCriteria.filter(c => c.checkedByHuman).map(c => ({ id: c.id, text: c.text }))
      const item = await itemOf(task)
      expect((await t.request('PATCH', `/api/projects/${project.slug}/tasks/${task.number}`, { acceptanceCriteria: edit(task) })).status).toBe(200)
      const res = await act(item, { action: 'approve', shownChecks })
      expect(res.status).toBe(409)
      expect(await res.json()).toMatchObject({ error: { constraint: 'human_checks_unconfirmed' } })
      const current = await getTask(project, task.number)
      expect(current.status).toBe('human_review')
      expect(current.acceptanceCriteria.filter(c => c.checkedByHuman).every(c => c.met === null && !c.confirmedByHuman)).toBe(true)
      // The refreshed checks approve
      expect((await act(item, { action: 'approve', shownChecks: current.acceptanceCriteria.filter(c => c.checkedByHuman).map(c => ({ id: c.id, text: c.text })) })).status).toBe(200)
    })

    it('leaves the checks unconfirmed when the human requests changes', async () => {
      const { project, task } = await checked()
      const res = await act(await itemOf(task), { action: 'request_changes', text: 'The sound is missing' })
      expect(res.status).toBe(200)
      const after = await getTask(project, task.number)
      expect(after.status).not.toBe('human_review')
      expect(after.acceptanceCriteria[1]).toMatchObject({ checkedByHuman: true, met: null })
      expect(after.acceptanceCriteria[1]).not.toHaveProperty('confirmedByHuman')
      const audit = await t.db.select().from(auditLog).where(and(eq(auditLog.taskId, task.id), eq(auditLog.action, 'task.transition')))
      expect(audit.some(a => 'confirmedChecks' in (a.detail as object))).toBe(false)
    })
  })

  it('returns to Human review when the human adds a check after agent approval', async () => {
    const { project, task } = await approved({ humanReview: false })
    expect(task.status).toBe('ready_to_merge')
    const res = await t.request('PATCH', `/api/projects/${project.slug}/tasks/${task.number}`, {
      acceptanceCriteria: task.acceptanceCriteria.map(c => ({ id: c.id, text: c.text, checkedByHuman: true }))
    })
    expect(res.status).toBe(200)
    expect(await getTask(project, task.number)).toMatchObject({ status: 'human_review', humanReview: false })
    // Old clients editing text without the flag must preserve the human's choice.
    await t.request('PATCH', `/api/projects/${project.slug}/tasks/${task.number}`, {
      acceptanceCriteria: task.acceptanceCriteria.map(c => ({ id: c.id, text: c.text + ' on screen' }))
    })
    expect((await getTask(project, task.number)).acceptanceCriteria[0]?.checkedByHuman).toBe(true)
    const inbox = await t.request('GET', '/api/inbox').then(r => r.json()) as Inbox
    const item = inbox.needsYou.find((i): i is TaskInboxItem => i.taskId === task.id)!
    expect(item.body).toContain('human check')
  })

  it('waits while required checks are pending, and sends CI failures back to the developer', async () => {
    const { task, pr } = await approved()
    expect(await taskRow(task.id)).toMatchObject({ status: 'ready_to_merge' })
    await t.mergePass()
    expect(await taskRow(task.id)).toMatchObject({ status: 'ready_to_merge' })

    t.github.setChecks(pr.headSha, [{ name: 'lint', conclusion: 'failure', url: 'https://ci/1' }])
    await t.mergePass()
    await kickedBack(task.id, 'ci_failed')
    const notes = await notesOf(task.id)
    expect(notes.at(-1)?.body).toContain('lint')
    expect(notes.at(-1)?.body).toContain('https://ci/1')
    expect(notes.at(-1)?.body).toContain('pr_updated')
    // The pass the reviewer's handoff poked may already have claimed the task,
    // so wait for the developer's run rather than expecting a gap before it
    await t.orchestrator.scheduler.schedule()
    const rework = (await runner.next('run.assign', m => m.job.taskId === task.id && m.job.role === 'developer')).job
    expect(await taskRow(task.id)).toMatchObject({ status: 'in_progress', leaseRunId: rework.runId })
  })

  it('updates a branch that fell behind, keeps the approval over the update, then merges and cleans up', async () => {
    const { project, task, pr } = await approved()
    t.github.setChecks('abc123', [{ name: 'lint', conclusion: 'success', url: null }])
    t.github.pulls.get(pr.number)!.mergeableState = 'behind'
    await t.mergePass()
    expect(t.github.calls.filter(c => c.method === 'updateBranch')).toHaveLength(1)
    expect(await taskRow(task.id)).toMatchObject({ status: 'ready_to_merge', branchUpdateRequested: true })

    // GitHub rebased the branch, rewriting every commit, so the head is new; CI runs again on it
    t.github.setBranch(project.repository, pr.head, 'def456')
    await t.mergePass()
    expect(await taskRow(task.id)).toMatchObject({ status: 'ready_to_merge', headSha: 'def456', branchUpdateRequested: false })
    const reviews = await t.request('GET', `/api/projects/${project.slug}/tasks/${task.number}/reviews`).then(r => r.json()) as { headSha: string, verdict: string, round: number }[]
    expect(reviews[0]).toMatchObject({ headSha: 'def456', verdict: 'approved', round: task.reviewRounds })
    expect((await taskRow(task.id)).reviewRounds).toBe(task.reviewRounds)
    await t.orchestrator.scheduler.schedule()
    expect(runner.received.filter(m => m.type === 'run.assign' && m.job.taskId === task.id)).toHaveLength(0)

    t.github.setChecks('def456', [{ name: 'lint', conclusion: 'success', url: null }])
    await t.mergePass()
    expect(await taskRow(task.id)).toMatchObject({ status: 'merged', mergeCommitSha: 'merge-sha' })
    expect(t.github.pulls.get(pr.number)).toMatchObject({ merged: true })
    // D10 keeps merged task metadata immutable; comments remain available.
    expect((await t.request('PATCH', `/api/projects/${project.slug}/tasks/${task.number}`, { title: 'Changed' })).status).toBe(409)
    expect((await t.request('POST', `/api/projects/${project.slug}/tasks/${task.number}/comments`, { body: 'Shipped, thanks' })).status).toBe(201)
    const readHistory = async () => await t.request('GET', `/api/projects/${project.slug}/tasks/${task.number}/history`).then(r => r.json()) as { action: string, detail: Record<string, unknown> }[]
    // Cleanup is a runner job round trip after the merge
    await expect.poll(async () => (await readHistory()).map(h => h.action)).toContain('worktrees.cleaned')
    const history = await readHistory()
    expect(history.map(h => h.action)).toEqual(expect.arrayContaining(['task.claimed', 'review.recorded', 'branch.update_requested', 'branch.head_moved', 'task.transition', 'worktrees.cleaned']))
    expect(history.find(h => h.action === 'worktrees.cleaned')?.detail).toMatchObject({ removed: [`worktrees/${task.id}`] })
  })

  it('treats note-only evidence as complete and merges (D21)', async () => {
    const { project, task, pr } = await approved({ noteEvidence: true })
    const evidence = await t.db.select().from(schema.evidence).where(eq(schema.evidence.taskId, task.id))
    expect(evidence.map(e => ({ kind: e.kind, blob: e.blob }))).toEqual([{ kind: 'note', blob: null }])
    t.github.setChecks('abc123', [{ name: 'lint', conclusion: 'success', url: null }])
    const status = await t.request('GET', `/api/projects/${project.slug}/pull-requests`).then(r => r.json()) as { taskRef: string, evidenceComplete: boolean, merge: { eligible: boolean } }[]
    expect(status.find(s => s.taskRef === task.ref)).toMatchObject({ evidenceComplete: true, merge: { eligible: true } })
    await t.mergePass()
    expect(await taskRow(task.id)).toMatchObject({ status: 'merged' })
    expect(t.github.pulls.get(pr.number)).toMatchObject({ merged: true })
  })

  it('needs a fresh review when a commit other than a base update arrives', async () => {
    const { project, task, pr } = await approved()
    t.github.setBranch(project.repository, pr.head, 'fff999')
    await t.mergePass()
    expect(await taskRow(task.id)).toMatchObject({ status: 'agent_review', headSha: 'fff999' })
    await t.orchestrator.scheduler.schedule()
    const review = await runner.next('run.assign', m => m.job.taskId === task.id && m.job.role === 'reviewer')
    expect(review.job.headSha).toBe('fff999')
  })

  it('sends a conflicting branch back to the developer', async () => {
    const { project, task, pr } = await approved({ reviewRounds: 2 })
    t.github.setChecks('abc123', [{ name: 'lint', conclusion: 'success', url: null }])
    t.github.pulls.get(pr.number)!.mergeable = false
    t.github.pulls.get(pr.number)!.mergeableState = 'dirty'
    await t.mergePass()
    await kickedBack(task.id, 'base_conflict')
    expect(await taskRow(task.id)).toMatchObject({ rebaseOnly: true, approvedHeadSha: 'abc123', reviewRounds: task.reviewRounds })
    const notes = await notesOf(task.id)
    expect(notes.at(-1)?.body).toContain('origin/main')
    expect(notes.at(-1)?.body).toContain('pr_rebased')
    expect(notes.at(-1)?.body).not.toContain('Merge')
    await t.orchestrator.scheduler.schedule()
    const rebase = (await runner.next('run.assign', m => m.job.taskId === task.id && m.job.role === 'developer')).job
    expect(rebase.prompt).toContain('rebase-only round')
    expect(rebase.prompt).not.toContain('This is a revision')
    expect(await getTask(project, task.number)).toMatchObject({ status: 'in_progress', lease: { runId: rebase.runId }, reviewRounds: task.reviewRounds })
    expect(await runner.call(rebase.runId, rebase.leaseEpoch, 'report_outcome', { outcome: 'pr_updated', note: 'Resolved conflicts', summary: 'Resolved', headSha: 'rebased' })).toMatchObject({ ok: false, error: expect.stringContaining('pr_rebased') })
    t.github.setBranch(project.repository, rebase.branch!, 'rebased')
    expect(await runner.call(rebase.runId, rebase.leaseEpoch, 'report_outcome', { outcome: 'pr_rebased', behaviourChanged: false, review: 'needs_review', conflictedFiles: ['app.ts'], note: 'Resolved conflicts', summary: 'Kept both changes in app.ts', headSha: 'rebased' })).toMatchObject({ ok: true })
    expect(await taskRow(task.id)).toMatchObject({ status: 'agent_review', reviewRounds: task.reviewRounds, approvedHeadSha: 'abc123', headSha: 'rebased' })
    expect(await getTask(project, task.number)).toMatchObject({ status: 'agent_review', reviewRounds: task.reviewRounds })
    const inbox = await t.request('GET', '/api/inbox').then(r => r.json()) as Inbox
    expect(inbox.activity.find(i => i.taskId === task.id && i.preview.includes(`#${pr.number}`)))
      .toMatchObject({ prUrl: pr.url, type: 'activity' })

    await t.orchestrator.scheduler.schedule()
    const review = (await runner.next('run.assign', m => m.job.taskId === task.id && m.job.role === 'reviewer')).job
    expect(await runner.call(review.runId, review.leaseEpoch, 'report_outcome', {
      outcome: 'approved', summary: 'Rebase preserves the approved work', criteria: task.acceptanceCriteria.map(c => ({ criterionId: c.id, met: true, note: '' }))
    })).toMatchObject({ ok: true })
    expect(await taskRow(task.id)).toMatchObject({ status: 'ready_to_merge', rebaseOnly: false, approvedHeadSha: 'abc123' })
    t.github.pulls.get(pr.number)!.state = 'closed'
    await t.mergePass()
    expect(await getTask(project, task.number)).toMatchObject({ status: 'failed' })
    expect((await t.request('POST', `/api/projects/${project.slug}/tasks/${task.number}/transitions`, { type: 'resolve', to: 'ready' })).status).toBe(200)
    await t.orchestrator.scheduler.schedule()
    const fix = (await runner.next('run.assign', m => m.job.taskId === task.id && m.job.role === 'developer')).job
    expect(fix.prompt).not.toContain('rebase-only round')
    expect(await runner.call(fix.runId, fix.leaseEpoch, 'report_outcome', { outcome: 'pr_rebased', behaviourChanged: false, review: 'needs_review', conflictedFiles: ['app.ts'], note: 'Fixed merge failure', summary: 'Restored PR', headSha: 'fixed' }))
      .toMatchObject({ ok: false, error: expect.stringContaining('pr_opened or pr_updated') })
    t.github.setBranch(project.repository, fix.branch!, 'fixed')
    expect(await runner.call(fix.runId, fix.leaseEpoch, 'report_outcome', { outcome: 'pr_updated', note: 'Fixed merge failure', summary: 'Restored PR', headSha: 'fixed' }))
      .toMatchObject({ ok: true })
    expect(await getTask(project, task.number)).toMatchObject({ status: 'agent_review', headSha: 'fixed', reviewRounds: task.reviewRounds })
  })

  it('sends a branch back to the developer when the rebase onto the base conflicts', async () => {
    const { project, task, pr } = await approved()
    t.github.setChecks('abc123', [{ name: 'lint', conclusion: 'success', url: null }])
    t.github.pulls.get(pr.number)!.mergeableState = 'behind'
    t.github.updateBranchResult = false
    try {
      await t.mergePass()
    } finally {
      t.github.updateBranchResult = true
    }
    expect(t.github.calls.filter(c => c.method === 'updateBranch' && c.args[1] === pr.number)).toHaveLength(1)
    await kickedBack(task.id, 'base_conflict')
    expect(await taskRow(task.id)).toMatchObject({ branchUpdateRequested: false })
    const notes = await notesOf(task.id)
    expect(notes.at(-1)?.body).toContain('origin/main')
    expect(notes.at(-1)?.body).toContain('pr_rebased')
    expect(notes.at(-1)?.body).not.toContain('Merge')
    const history = await t.request('GET', `/api/projects/${project.slug}/tasks/${task.number}/history`).then(r => r.json()) as { action: string, detail: Record<string, unknown> }[]
    expect(history.find(h => h.action === 'task.transition' && h.detail.event === 'base_conflict')).toBeDefined()
  })

  it('hands a flagged task to the human; approving moves it to Ready to merge and Corral merges it', async () => {
    const { project, task, pr } = await approved({ humanReview: true })
    expect(await taskRow(task.id)).toMatchObject({ status: 'human_review' })
    t.github.setChecks('abc123', [{ name: 'lint', conclusion: 'success', url: 'https://ci/lint' }])
    // Nothing merges while the human hasn't approved
    await t.mergePass()
    expect(t.github.pulls.get(pr.number)).toMatchObject({ merged: false })

    const inbox = await t.request('GET', '/api/inbox').then(r => r.json()) as Inbox
    const item = inbox.needsYou.find((i): i is TaskInboxItem => i.taskId === task.id)
    expect(item).toMatchObject({ type: 'human_review', taskRef: task.ref, prUrl: pr.url, sender: { name: 'Vera', role: 'reviewer' } })
    // It arrived when it entered Human review; an update that keeps the status, such as the PR head moving, doesn't move it
    const [entered] = await t.db.select().from(auditLog).where(and(eq(auditLog.taskId, task.id), eq(auditLog.action, 'task.transition'))).orderBy(desc(auditLog.createdAt)).limit(1)
    expect(item?.at).toBe(entered!.createdAt.toISOString())
    await t.db.update(tasks).set({ headSha: 'def456', updatedAt: new Date(Date.now() + 60_000) }).where(eq(tasks.id, task.id))
    const moved = await t.request('GET', '/api/inbox').then(r => r.json()) as Inbox
    expect(moved.needsYou.find(i => i.taskId === task.id)?.at).toBe(item?.at)
    await t.db.update(tasks).set({ headSha: 'abc123' }).where(eq(tasks.id, task.id))

    // The human's part is done on approval: the item resolves at once and
    // the merge finishes in the background
    const res = await t.request('POST', `/api/inbox/${task.id}/actions`, { action: 'approve' })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ task: { status: 'ready_to_merge' } })
    const resolved = await t.request('GET', '/api/inbox').then(r => r.json()) as Inbox
    expect(resolved.needsYou.some(i => i.taskId === task.id)).toBe(false)
    expect(resolved.resolved.find(i => i.taskId === task.id)?.resolution).toContain('approved')
    await vi.waitFor(async () => expect(await taskRow(task.id)).toMatchObject({ status: 'merged', gateChecks: [{ name: 'lint', url: 'https://ci/lint' }] }), { timeout: 5000 })
    const merge = t.github.calls.findLast(c => c.method === 'merge')
    expect(merge?.args).toEqual([project.repository, pr.number, 'squash', 'abc123'])
    const audit = await t.db.select().from(auditLog).where(and(eq(auditLog.taskId, task.id), eq(auditLog.action, 'task.transition')))
    expect(audit.map(a => (a.detail as { event?: string }).event)).toEqual(expect.arrayContaining(['review_approved', 'human_approve', 'merged']))
    expect(audit.find(a => (a.detail as { event?: string }).event === 'human_approve')?.actor).toEqual(t.actor)
  })

  it('sends a human-approved task back to the developer when CI fails', async () => {
    const { project, task } = await approved({ humanReview: true })
    t.github.setChecks('abc123', [{ name: 'lint', conclusion: 'failure', url: null }])
    expect((await t.request('POST', `/api/projects/${project.slug}/tasks/${task.number}/approve`)).status).toBe(200)
    await kickedBack(task.id, 'ci_failed')
  })

  it('merges an unflagged task on the reviewer\'s approval when the project has no required checks', async () => {
    const { task, pr } = await approved({ requiredChecks: [], humanReview: false })
    expect(await taskRow(task.id)).toMatchObject({ status: 'ready_to_merge' })
    await t.mergePass()
    expect(await taskRow(task.id)).toMatchObject({ status: 'merged' })
    expect(t.github.pulls.get(pr.number)).toMatchObject({ merged: true })
  })

  it('lets the human request changes, which pins the request for the developer', async () => {
    const { task } = await approved({ humanReview: true })
    const res = await t.request('POST', `/api/inbox/${task.id}/actions`, { action: 'request_changes', text: 'Use the shared button' })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ task: { status: 'ready', reworkReason: 'human_request_changes', lease: null } })
    const notes = await notesOf(task.id)
    expect(notes.at(-1)).toMatchObject({ body: 'Use the shared button', pinned: true, author: { kind: 'human' } })
  })

  it('never marks a task Merged when GitHub refuses, and fails it after repeated refusals', async () => {
    const { task, pr } = await approved()
    t.github.setChecks('abc123', [{ name: 'lint', conclusion: 'success', url: null }])
    t.github.mergeResult = { merged: false, sha: null, message: 'Required status check is expected' }
    for (let i = 0; i < 2; i++) {
      await t.mergePass()
      expect(await taskRow(task.id)).toMatchObject({ status: 'ready_to_merge' })
    }
    await t.mergePass()
    expect(await taskRow(task.id)).toMatchObject({ status: 'failed', statusReason: expect.stringContaining('refused the merge 3 times'), retryStop: expect.objectContaining({ capped: true, sessionId: null }) })
    expect(t.github.pulls.get(pr.number)).toMatchObject({ merged: false })
    t.github.mergeResult = { merged: true, sha: 'merge-sha', message: '' }
  })

  it('re-reads the PR after an ambiguous merge error and records the merge it finds', async () => {
    const { task, pr } = await approved()
    t.github.setChecks('abc123', [{ name: 'lint', conclusion: 'success', url: null }])
    t.github.mergeResult = new Error('socket hang up')
    // The merge did go through on GitHub's side
    const live = t.github.pulls.get(pr.number)!
    const original = t.github.merge.bind(t.github)
    t.github.merge = async (...args) => {
      live.merged = true
      live.state = 'closed'
      live.mergeCommitSha = 'ambiguous-sha'
      return original(...args)
    }
    await t.mergePass()
    expect(await taskRow(task.id)).toMatchObject({ status: 'merged', mergeCommitSha: 'ambiguous-sha' })
    t.github.merge = original
    t.github.mergeResult = { merged: true, sha: 'merge-sha', message: '' }
  })

  describe('a veto while the merge pass is reading GitHub', () => {
    const vetoes: [string, (project: Project, task: Task) => Promise<unknown>][] = [
      ['the human requests changes', (project, task) => t.request('POST', `/api/projects/${project.slug}/tasks/${task.number}/transitions`, { type: 'human_request_changes' })],
      ['the human adds a human check', (project, task) => t.request('PATCH', `/api/projects/${project.slug}/tasks/${task.number}`, { acceptanceCriteria: task.acceptanceCriteria.map(c => ({ id: c.id, text: c.text, checkedByHuman: true })) })],
      ['the task is paused', (_project, task) => t.db.update(tasks).set({ paused: true }).where(eq(tasks.id, task.id))],
      ['the task is deleted', (project, task) => t.request('DELETE', `/api/projects/${project.slug}/tasks/${task.number}`)],
      ['the project is paused', project => pause(project)],
      ['the kill switch fires', () => t.request('POST', '/api/stop-all')]
    ]

    it.each(vetoes)('never merges when %s', async (_name, veto) => {
      const { project, task, pr } = await approved()
      t.github.setChecks('abc123', [{ name: 'lint', conclusion: 'success', url: null }])
      const merges = () => t.github.calls.filter(c => c.method === 'merge' && c.args[0] === project.repository)
      const live = t.github.checks.bind(t.github)
      // The pass has read the task; the veto lands while it's asking GitHub
      const spy = vi.spyOn(t.github, 'checks').mockImplementationOnce(async (...args) => {
        await veto(project, task)
        return live(...args)
      })
      await t.mergePass()
      spy.mockRestore()
      expect(merges()).toHaveLength(0)
      expect(t.github.pulls.get(pr.number)).toMatchObject({ merged: false })
      expect((await taskRow(task.id)).status).not.toBe('merged')
      await t.request('POST', '/api/resume-all')
    })

    it('makes a veto sent during the merge wait for it, then find the task Merged', async () => {
      const { project, task, pr } = await approved()
      t.github.setChecks('abc123', [{ name: 'lint', conclusion: 'success', url: null }])
      let veto: Promise<Response> | null = null
      let settled = false
      const original = t.github.merge.bind(t.github)
      t.github.merge = async (...args) => {
        veto = t.request('POST', `/api/projects/${project.slug}/tasks/${task.number}/transitions`, { type: 'human_request_changes' })
        void veto.then(() => {
          settled = true
        })
        // The veto is queued behind the merge's lock, not finished
        await expect.poll(async () => ((await t.db.execute(sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`)) as unknown as { rows: { n: number }[] }).rows[0]!.n).toBeGreaterThan(0)
        expect(settled).toBe(false)
        return original(...args)
      }
      await t.mergePass()
      t.github.merge = original
      expect((await veto!).status).toBe(409)
      expect(await taskRow(task.id)).toMatchObject({ status: 'merged', mergeCommitSha: 'merge-sha' })
      expect(t.github.pulls.get(pr.number)).toMatchObject({ merged: true })
    })

    it('blocks a task sent back while GitHub shows its PR merged, rather than handing it to a developer', async () => {
      const { project, task, pr } = await approved()
      await pause(project)
      await t.request('POST', `/api/projects/${project.slug}/tasks/${task.number}/transitions`, { type: 'human_request_changes' })
      expect(await taskRow(task.id)).toMatchObject({ status: 'ready' })
      const live = t.github.pulls.get(pr.number)!
      Object.assign(live, { merged: true, state: 'closed', mergeCommitSha: 'outside-sha' })
      const row = await taskRow(task.id)
      // Paused for the pass: a scheduler pass could lease the task once it's
      // back in Ready, and a leased task is left to its run
      const developers = eq(agents.role, 'developer')
      await t.db.update(agents).set({ paused: true }).where(developers)
      await t.db.update(tasks).set({ status: 'ready_to_merge' }).where(eq(tasks.id, task.id))
      await t.db.update(schema.projects).set({ paused: false }).where(eq(schema.projects.id, project.id))
      // The pass reads Ready to merge; the human's change lands before it records anything
      const spy = vi.spyOn(t.github, 'getPullRequest').mockImplementationOnce(async () => {
        await t.db.update(tasks).set({ status: row.status }).where(eq(tasks.id, task.id))
        return { ...live }
      })
      await t.mergePass()
      spy.mockRestore()
      expect(await taskRow(task.id)).toMatchObject({ status: 'blocked', statusReason: expect.stringContaining(`PR #${pr.number} merged`) })
      await pause(project)
      await t.db.update(agents).set({ paused: false }).where(developers)
    })
  })

  describe('retries and head changes', () => {
    const lintPassed = (sha: string) => t.github.setChecks(sha, [{ name: 'lint', conclusion: 'success', url: null }])
    const refused = { merged: false, sha: null, message: 'Base branch was modified' }
    const merges = { merged: true, sha: 'merge-sha', message: '' }

    it('keeps retrying when GitHub or the runner gives no real answer, and counts real answers', async () => {
      const { task, pr } = await approved()
      lintPassed('abc123')
      t.github.mergeResult = new GitHubError(502, 'Bad gateway')
      for (let i = 0; i < 4; i++) await t.mergePass()
      expect(await taskRow(task.id)).toMatchObject({ status: 'ready_to_merge', failedRuns: 0 })
      t.github.mergeResult = new GitHubError(422, 'Pull Request is not mergeable')
      for (let i = 0; i < 3; i++) await t.mergePass()
      expect(await taskRow(task.id)).toMatchObject({ status: 'failed', statusReason: expect.stringContaining('merge failed 3 times'), retryStop: expect.objectContaining({ capped: true, sessionId: null }) })
      expect(t.github.pulls.get(pr.number)).toMatchObject({ merged: false })
      t.github.mergeResult = merges
    })

    it('waits before retrying after a transient failure', async () => {
      const { pr } = await approved()
      lintPassed('abc123')
      t.github.mergeResult = new GitHubError(502, 'Bad gateway')
      const attempts = () => t.github.calls.filter(c => c.method === 'merge' && c.args[1] === pr.number).length
      await t.mergePass()
      expect(attempts()).toBe(1)
      await t.orchestrator.mergePass()
      expect(attempts()).toBe(1)
      t.github.mergeResult = merges
      await t.mergePass()
      expect(t.github.pulls.get(pr.number)).toMatchObject({ merged: true })
    })

    it('counts merge attempts per head', async () => {
      const { project, task, pr } = await approved()
      lintPassed('abc123')
      t.github.mergeResult = refused
      for (let i = 0; i < 2; i++) await t.mergePass()
      await t.db.update(tasks).set({ branchUpdateRequested: true }).where(eq(tasks.id, task.id))
      t.github.setBranch(project.repository, pr.head, 'def456')
      lintPassed('def456')
      await t.mergePass()
      expect(await taskRow(task.id)).toMatchObject({ status: 'ready_to_merge', headSha: 'def456' })
      await t.mergePass()
      expect(await taskRow(task.id)).toMatchObject({ status: 'ready_to_merge' })
      t.github.mergeResult = merges
    })

    it('reads the base-update flag from the locked row, not the pass\'s older copy', async () => {
      const { project, task, pr } = await approved()
      const live = t.github.getPullRequest.bind(t.github)
      const spy = vi.spyOn(t.github, 'getPullRequest').mockImplementationOnce(async (...args) => {
        await t.db.update(tasks).set({ branchUpdateRequested: true }).where(eq(tasks.id, task.id))
        t.github.setBranch(project.repository, pr.head, 'def456')
        return live(...args)
      })
      await t.mergePass()
      spy.mockRestore()
      expect(await taskRow(task.id)).toMatchObject({ status: 'ready_to_merge', headSha: 'def456', branchUpdateRequested: false })
    })

    it('flags a base update before asking, so a timeout on one that worked keeps the approval', async () => {
      const { project, task, pr } = await approved()
      lintPassed('abc123')
      t.github.pulls.get(pr.number)!.mergeableState = 'behind'
      const original = t.github.updateBranch.bind(t.github)
      t.github.updateBranch = async () => {
        expect(await taskRow(task.id)).toMatchObject({ branchUpdateRequested: true })
        t.github.setBranch(project.repository, pr.head, 'def456')
        throw new Error('Runner job github timed out')
      }
      await t.mergePass()
      t.github.updateBranch = original
      expect(await taskRow(task.id)).toMatchObject({ branchUpdateRequested: true })
      await t.mergePass()
      expect(await taskRow(task.id)).toMatchObject({ status: 'ready_to_merge', headSha: 'def456', branchUpdateRequested: false })
    })

    it('does not try to merge while a base update is due, and asks again if the request was lost', async () => {
      const { task, pr } = await approved()
      lintPassed('abc123')
      const live = t.github.pulls.get(pr.number)!
      live.mergeableState = 'behind'
      await t.mergePass()
      expect(await taskRow(task.id)).toMatchObject({ branchUpdateRequested: true })
      const asked = () => t.github.calls.filter(c => c.method === 'merge' && c.args[1] === pr.number).length
      await t.mergePass()
      expect(asked()).toBe(0)
      t.clock.now = new Date(t.clock.now.getTime() + 5 * 60_000)
      await t.mergePass()
      expect(await taskRow(task.id)).toMatchObject({ status: 'ready_to_merge', branchUpdateRequested: false })
    })

    it('clears a requested base update when the task leaves Ready to merge', async () => {
      const { project, task } = await approved()
      await t.db.update(tasks).set({ branchUpdateRequested: true }).where(eq(tasks.id, task.id))
      await t.request('POST', `/api/projects/${project.slug}/tasks/${task.number}/transitions`, { type: 'human_request_changes' })
      await kickedBack(task.id, 'human_request_changes')
      expect(await taskRow(task.id)).toMatchObject({ branchUpdateRequested: false })
    })

    it('reviews a same-head resubmission afresh, whatever approval came before it', async () => {
      const { project, task, dev } = await approved()
      await t.request('POST', `/api/projects/${project.slug}/tasks/${task.number}/transitions`, { type: 'human_request_changes' })
      await t.orchestrator.scheduler.schedule()
      const again = (await runner.next('run.assign', m => m.job.taskId === task.id && m.job.role === 'developer' && m.job.runId !== dev.runId)).job
      expect(await runner.call(again.runId, again.leaseEpoch, 'report_outcome', { outcome: 'pr_updated', note: 'Looked again', summary: 'Same commit', headSha: 'abc123' })).toMatchObject({ ok: true })
      expect(await taskRow(task.id)).toMatchObject({ status: 'agent_review' })
      await t.mergePass()
      await t.orchestrator.scheduler.schedule()
      await runner.next('run.assign', m => m.job.taskId === task.id && m.job.role === 'reviewer' && m.job.runId !== again.runId)
      expect((await taskRow(task.id)).status).toBe('agent_review')
    })

    it('moves on an approval a reviewer claim would leave waiting forever', async () => {
      const { task } = await approved()
      await t.db.update(tasks).set({ status: 'agent_review' }).where(eq(tasks.id, task.id))
      await t.mergePass()
      // The same pass may go on to merge it: 'abc123' is shared between tests
      expect(['ready_to_merge', 'merged']).toContain((await taskRow(task.id)).status)
    })

    it('sends a task back to the developer when a criterion that needs evidence is added', async () => {
      const { project, task } = await approved()
      const res = await t.request('PATCH', `/api/projects/${project.slug}/tasks/${task.number}`, {
        acceptanceCriteria: [...task.acceptanceCriteria.map(c => ({ id: c.id, text: c.text })), { text: 'Works on mobile' }]
      })
      expect(res.status).toBe(200)
      await kickedBack(task.id, 'human_request_changes')
      const notes = await t.db.select().from(comments).where(eq(comments.taskId, task.id))
      expect(notes.find(c => c.pinned)).toMatchObject({ body: expect.stringContaining('report pr_updated') })
    })

    it('records failed gates once per commit', async () => {
      const { task } = await approved()
      lintPassed('abc123')
      await t.db.delete(schema.evidence).where(eq(schema.evidence.taskId, task.id))
      for (let i = 0; i < 2; i++) await t.mergePass()
      const entries = await t.db.select().from(auditLog).where(and(eq(auditLog.taskId, task.id), eq(auditLog.action, 'merge.gates_failed')))
      expect(entries).toMatchObject([{ detail: { headSha: 'abc123', gates: ['evidenceComplete'] } }])
    })

    it.each(['neutral', 'skipped'] as const)('merges when a required check is %s', async (conclusion) => {
      const { task, pr } = await approved()
      t.github.setChecks('abc123', [{ name: 'lint', conclusion, url: 'https://ci/2' }])
      await t.mergePass()
      expect(await taskRow(task.id)).toMatchObject({ status: 'merged', gateChecks: [{ name: 'lint', url: 'https://ci/2' }] })
      expect(t.github.pulls.get(pr.number)).toMatchObject({ merged: true })
    })

    it('polls a task waiting on CI less often', async () => {
      const { pr } = await approved()
      const reads = () => t.github.calls.filter(c => c.method === 'getPullRequest' && c.args[1] === pr.number).length
      await t.mergePass()
      const before = reads()
      await t.orchestrator.mergePass()
      expect(reads()).toBe(before)
    })

    it('reads the PR and its checks once on the way to a merge', async () => {
      const { pr } = await approved()
      lintPassed('abc123')
      const before = t.github.calls.length
      await t.mergePass()
      const made = t.github.calls.slice(before).filter(c => c.args[1] === pr.number || c.args[1] === 'abc123')
      expect(made.filter(c => c.method === 'checks')).toHaveLength(1)
    })
  })

  it('keeps a task being deleted from being claimed while its PR closes', async () => {
    const { project, task, pr } = await approved()
    await t.db.update(tasks).set({ status: 'ready' }).where(eq(tasks.id, task.id))
    const closing = t.github.closePullRequest.bind(t.github)
    const spy = vi.spyOn(t.github, 'closePullRequest').mockImplementationOnce(async (...args) => {
      await t.orchestrator.scheduler.schedule()
      return closing(...args)
    })
    expect((await t.request('DELETE', `/api/projects/${project.slug}/tasks/${task.number}`)).status).toBe(204)
    spy.mockRestore()
    const live = await t.db.select().from(runs).where(and(eq(runs.taskId, task.id), ne(runs.state, 'completed'), ne(runs.state, 'interrupted')))
    expect(live).toEqual([])
    expect(await taskRow(task.id)).toMatchObject({ leaseRunId: null, deletedAt: expect.any(Date) })
    expect(t.github.pulls.get(pr.number)).toMatchObject({ state: 'closed' })
  })

  it('deletes a Backlog task outright and keeps its audit entry', async () => {
    const project = await t.createProject()
    const task = await t.createTask(project.slug)
    const res = await t.request('DELETE', `/api/projects/${project.slug}/tasks/${task.number}`)
    expect(res.status).toBe(204)
    expect(await t.db.select().from(tasks).where(eq(tasks.id, task.id))).toHaveLength(0)
    const audit = await t.db.select().from(auditLog).where(and(eq(auditLog.action, 'task.deleted'), eq(auditLog.projectId, project.id)))
    expect(audit).toMatchObject([{ detail: { number: task.number } }])
    expect(t.events.some(e => e.type === 'task.deleted' && e.taskId === task.id)).toBe(true)
  })

  it('soft-deletes a task in flight: stops the run, closes the PR, deletes the branch and blocks dependents', async () => {
    const { project, task, pr, dev } = await approved()
    const dependent = await t.createTask(project.slug, { dependsOn: [task.number] })
    await t.request('POST', `/api/projects/${project.slug}/tasks/${dependent.number}/transitions`, { type: 'approve' })
    // Give the task a live run again
    await t.db.update(tasks).set({ status: 'ready' }).where(eq(tasks.id, task.id))
    await t.orchestrator.scheduler.schedule()
    const run = (await runner.next('run.assign', m => m.job.taskId === task.id)).job

    const res = await t.request('DELETE', `/api/projects/${project.slug}/tasks/${task.number}`, { reason: 'Not needed' })
    expect(res.status).toBe(204)
    await runner.next('run.stop', m => m.runId === run.runId)
    expect((await t.db.select().from(runs).where(eq(runs.id, run.runId)))[0]).toMatchObject({ state: 'interrupted' })
    expect(t.github.pulls.get(pr.number)).toMatchObject({ state: 'closed', merged: false })
    expect(t.github.branches.has(`${project.repository}#${dev.branch}`)).toBe(false)
    expect(await taskRow(task.id)).toMatchObject({ deletedAt: expect.any(Date) })
    expect((await t.request('GET', `/api/projects/${project.slug}/tasks/${task.number}`)).status).toBe(404)
    expect(await taskRow(dependent.id)).toMatchObject({ status: 'blocked', statusReason: 'A dependency was deleted' })
    const inbox = await t.request('GET', '/api/inbox').then(r => r.json()) as Inbox
    expect(inbox.needsYou.find(i => i.taskId === dependent.id)).toMatchObject({ type: 'blocked' })
    expect(inbox.resolved.find(i => i.taskId === task.id)?.resolution).toContain('deleted')
  })

  it('refuses to delete a Merged task', async () => {
    const { project, task } = await approved()
    t.github.setChecks('abc123', [{ name: 'lint', conclusion: 'success', url: null }])
    await t.mergePass()
    expect(await taskRow(task.id)).toMatchObject({ status: 'merged' })
    expect((await t.request('DELETE', `/api/projects/${project.slug}/tasks/${task.number}`)).status).toBe(409)
  })

  it('stops everything with the kill switch and starts again on resume', async () => {
    const project = await t.createProject()
    const task = await t.createTask(project.slug)
    await t.request('POST', `/api/projects/${project.slug}/tasks/${task.number}/transitions`, { type: 'approve' })
    await t.orchestrator.scheduler.schedule()
    const run = (await runner.next('run.assign', m => m.job.taskId === task.id)).job

    expect((await t.request('POST', '/api/stop-all')).status).toBe(200)
    await runner.next('run.stop', m => m.runId === run.runId)
    expect((await t.db.select().from(runs).where(eq(runs.id, run.runId)))[0]).toMatchObject({ state: 'interrupted' })
    expect(await taskRow(task.id)).toMatchObject({ status: 'ready', leaseRunId: null, failedRuns: 0 })
    expect(await t.request('GET', '/api/status').then(r => r.json())).toMatchObject({ stopped: true, updating: false })
    await t.orchestrator.scheduler.schedule()
    expect(runner.received.filter(m => m.type === 'run.assign' && m.job.taskId === task.id)).toHaveLength(0)

    await t.request('POST', '/api/resume-all')
    const again = await runner.next('run.assign', m => m.job.taskId === task.id)
    expect(again.job.leaseEpoch).toBe(run.leaseEpoch + 1)
  })

  it('holds new work for an update while running work finishes, then carries on', async () => {
    const project = await t.createProject()
    const task = await t.createTask(project.slug)
    await t.request('POST', `/api/projects/${project.slug}/tasks/${task.number}/transitions`, { type: 'approve' })
    await t.orchestrator.scheduler.schedule()
    const run = (await runner.next('run.assign', m => m.job.taskId === task.id)).job

    const { busy } = await t.request('POST', '/api/update-hold').then(r => r.json()) as { busy: number }
    expect(busy).toBeGreaterThan(0)
    expect(await t.request('GET', '/api/status').then(r => r.json())).toMatchObject({ stopped: false, updating: true })
    expect(runner.received.some(m => m.type === 'run.stop' && m.runId === run.runId)).toBe(false)

    // A task approved during the hold waits
    const waiting = await t.createTask(project.slug)
    await t.request('POST', `/api/projects/${project.slug}/tasks/${waiting.number}/transitions`, { type: 'approve' })
    await t.orchestrator.scheduler.schedule()
    expect(runner.received.filter(m => m.type === 'run.assign' && m.job.taskId === waiting.id)).toHaveLength(0)

    runner.send({ type: 'run.ended', runId: run.runId, leaseEpoch: run.leaseEpoch, exit: { kind: 'stopped' }, headSha: null })
    await vi.waitFor(async () => {
      const again = await t.request('POST', '/api/update-hold').then(r => r.json()) as { busy: number }
      expect(again.busy).toBe(busy - 1)
    }, { timeout: 20_000 })

    expect(await t.request('DELETE', '/api/update-hold').then(r => r.json())).toEqual({ stopped: false, updating: false })
    await runner.next('run.assign', m => m.job.taskId === waiting.id)
  })

  it('pauses a project and an agent through their PATCH endpoints', async () => {
    const project = await t.createProject()
    const task = await t.createTask(project.slug)
    // Paused before approving: approval pokes the scheduler straight away
    expect(await t.request('PATCH', `/api/projects/${project.slug}`, { paused: true }).then(r => r.json())).toMatchObject({ paused: true })
    await t.request('POST', `/api/projects/${project.slug}/tasks/${task.number}/transitions`, { type: 'approve' })
    await t.orchestrator.scheduler.schedule()
    expect(runner.received.filter(m => m.type === 'run.assign' && m.job.taskId === task.id)).toHaveLength(0)

    // Likewise the agent is paused before the project resumes
    const [atlas] = await t.db.select().from(agents).where(eq(agents.role, 'developer'))
    expect(await t.request('PATCH', `/api/agents/${atlas!.id}`, { paused: true }).then(r => r.json())).toMatchObject({ paused: true })
    await t.request('PATCH', `/api/projects/${project.slug}`, { paused: false })
    await t.orchestrator.scheduler.schedule()
    expect(runner.received.filter(m => m.type === 'run.assign' && m.job.taskId === task.id)).toHaveLength(0)
    await t.request('PATCH', `/api/agents/${atlas!.id}`, { paused: false })
    await runner.next('run.assign', m => m.job.taskId === task.id)
  })

  it('edits a task field by field and keeps criteria IDs', async () => {
    const project = await t.createProject()
    const task = await t.createTask(project.slug)
    const other = await t.createTask(project.slug)
    const criterion = task.acceptanceCriteria[0]!
    const res = await t.request('PATCH', `/api/projects/${project.slug}/tasks/${task.number}`, {
      title: 'Add login (OAuth)',
      priority: 'high',
      humanReview: true,
      acceptanceCriteria: [{ id: criterion.id, text: 'Shows a clear error on a bad password' }, { text: 'Logs in with Google' }],
      dependsOn: [other.number]
    })
    expect(res.status).toBe(200)
    const updated = await res.json() as Task
    expect(updated).toMatchObject({ title: 'Add login (OAuth)', priority: 'high', humanReview: true, dependsOn: [other.ref] })
    expect(updated.acceptanceCriteria.map(c => [c.id === criterion.id, c.text])).toEqual([[true, 'Shows a clear error on a bad password'], [false, 'Logs in with Google']])

    // A cycle is rejected by core
    const cycle = await t.request('PATCH', `/api/projects/${project.slug}/tasks/${other.number}`, { dependsOn: [task.number] })
    expect(cycle.status).toBe(400)
    expect(await cycle.json()).toMatchObject({ error: { code: 'invalid_dependencies', problems: [{ code: 'cycle' }] } })
    expect((await t.request('GET', `/api/tasks/${task.ref}`).then(r => r.json()) as Task).id).toBe(task.id)
  })
})
