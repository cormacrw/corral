import type { RunJob, RunnerMessage } from '@corral/contracts'
import { Outbox } from '@corral/stable-runner/outbox'

// What runs need from the server connection
export interface RunConnection {
  // Open and hello'd: a message sent now reaches the server's handlers
  readonly connected: boolean
  send(message: RunnerMessage): boolean
  // The run count changed
  refreshUpdateStatus(): Promise<void>
}

type RunTraffic = Extract<RunnerMessage, { type: 'run.started' | 'run.events' | 'run.ended' }>

// A Factory run's outbox (@corral/stable-runner/outbox): its run.started,
// run.events and run.ended, in order, kept while the server is out of reach
export class RunOutbox extends Outbox<RunTraffic> {
  constructor(connection: RunConnection, job: Pick<RunJob, 'runId' | 'leaseEpoch'>, onEnded: () => void) {
    super(message => connection.send(message), {
      events: events => ({ type: 'run.events', runId: job.runId, leaseEpoch: job.leaseEpoch, events }),
      eventsOf: message => message.type === 'run.events' ? message.events : null,
      isEnd: message => message.type === 'run.ended'
    }, onEnded)
  }
}
