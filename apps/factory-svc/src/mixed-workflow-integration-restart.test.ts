import { describe, expect, it } from 'vitest'
import { capture, connectRunner, crashDuring, createDelivery, deliver, deliveryRow, git, journal, log, ops, passes, submissionsOf, taskRow, trailers, useMixedWorkflow } from './mixed-workflow-fixture.ts'

useMixedWorkflow()

describe('restarting during an integration', () => {
  it.for([
    { kind: 'integration_prepare', land: false, title: 'while preparing' },
    { kind: 'integration_prepare', land: true, title: 'after preparing, with the answer lost' },
    { kind: 'integration_push', land: false, title: 'as the push starts' },
    { kind: 'integration_push', land: true, title: 'after the push landed, with the answer lost' }
  ] as const)('recovers $title: one commit, nothing lost', async ({ kind, land, title }) => {
    await connectRunner()
    const delivery = await createDelivery()
    const earlier = await deliver(delivery.id, 'earlier.txt')
    await passes(1)
    const task = await deliver(delivery.id, 'task.txt')
    const branch = (await deliveryRow(delivery.id)).branch!

    await crashDuring(kind, land)
    expect(await taskRow(task.id)).toMatchObject({ status: 'ready_to_merge', mergedAt: null })
    const atCrash = await journal(delivery.id)
    await passes()

    const [commit, ...extra] = await trailers(branch, task.submissionId)
    expect(extra).toEqual([])
    expect(await trailers(branch, earlier.submissionId)).toHaveLength(1)
    expect(await taskRow(task.id)).toMatchObject({ status: 'merged', mergeCommitSha: commit })
    expect((await submissionsOf(task.id))[0]).toMatchObject({ integratedCommitSha: commit, agentApprovedHeadSha: task.head })
    expect(await git('show', `${branch}:task.txt`)).toBe('task.txt')
    expect((await ops(delivery.id)).filter(o => o.state === 'succeeded')).toHaveLength(2)
    await capture(`restart-integration-${kind}-${land ? 'landed' : 'unsent'}.json`, { scenario: `The server dies ${title}.`, journalAtCrash: atCrash, journalAfterRecovery: await journal(delivery.id), deliveryLog: await log(branch), taskStatus: 'merged', commitsCarryingThisSubmission: 1 })
  })
})
