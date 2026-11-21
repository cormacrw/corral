import { RUNNER_HEARTBEAT_MS } from '@corral/contracts'
import { AGENT_RUNTIME_IDS } from '@corral/core'
import { answerSetupJob, FakeRunner } from '../fake-runner.ts'
import { demoGuideAnswer } from './demo-guide.ts'

const PM_REPLY = 'This is a demo instance (`pnpm dev:demo`), so I don\'t run here and nothing you send reaches an agent. Run `pnpm dev` with a runner to plan for real.'

// The runner a demo instance connects to itself, so pages don't show the
// runner as offline. It only takes Juno's turns (role pm, D36), answering each with a note that
// this is a demo, and answers setup jobs from canned data. Developers,
// designers and reviewers are never offered to it, so no agent ever starts.
export async function startDemoRunner(serverUrl: string, repositories: () => Promise<string[]>): Promise<() => void> {
  const runner = await FakeRunner.connect(serverUrl, [], 'demo-runner', { slots: 4, roles: ['pm'], runtimes: [...AGENT_RUNTIME_IDS] })
  const active = new Map<string, number>()
  runner.onJob = async (job) => {
    switch (job.kind) {
      case 'list_repos': return { kind: 'list_repos', signedIn: true, repos: (await repositories()).map(nameWithOwner => ({ nameWithOwner, description: null, isPrivate: true, defaultBranch: 'main', canPush: true, updatedAt: new Date().toISOString() })) }
      // The server keeps its fallback for these
      case 'session_title': throw new Error('No titles in the demo')
      case 'inbox_message': throw new Error('No Inbox messages in the demo')
      case 'release_notes': throw new Error('No release notes in the demo')
      // A guide takes a few seconds for real, so the generating state shows
      case 'pr_guide':
        await new Promise(resolve => setTimeout(resolve, 3000))
        return { kind: 'pr_guide', text: demoGuideAnswer(job.prompt) }
      default: {
        const answer = answerSetupJob(job)
        if (!answer) throw new Error(`The demo runner can't do ${job.kind}`)
        return answer
      }
    }
  }
  runner.subscribe((message) => {
    // Juno's turns are Reins' (D36): agent.start, answered as run.* for the
    // turn, which the fake runner speaks to Reins in its own protocol
    if (message.type === 'agent.start') {
      const { turnId: runId, epoch: leaseEpoch } = message
      active.set(runId, leaseEpoch)
      runner.send({ type: 'run.started', runId, leaseEpoch, agentSessionId: null })
      runner.send({ type: 'run.events', runId, leaseEpoch, events: [{ type: 'message', text: PM_REPLY }] })
      setTimeout(() => {
        active.delete(runId)
        runner.send({ type: 'run.ended', runId, leaseEpoch, exit: { kind: 'exited', code: 0 }, headSha: null })
      }, 300)
    }
    if (message.type === 'run.stop' && active.has(message.runId)) {
      const leaseEpoch = active.get(message.runId)!
      active.delete(message.runId)
      runner.send({ type: 'run.ended', runId: message.runId, leaseEpoch, exit: { kind: 'stopped' }, headSha: null })
    }
    // Nothing else is kept, so a long-running server doesn't collect messages
    runner.received.length = 0
  })
  const heartbeat = setInterval(() => {
    runner.send({ type: 'heartbeat', sentAt: Date.now(), activeRuns: [], turns: [...active].map(([runId, leaseEpoch]) => ({ runId, leaseEpoch })) })
  }, RUNNER_HEARTBEAT_MS)
  return () => {
    clearInterval(heartbeat)
    runner.close()
  }
}
