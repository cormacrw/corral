import type { RunnerMessage } from '@corral/contracts'
import type { Database } from '@corral/db'
import { AgentTools } from './agent-tools.ts'
import type { BlobStore } from './blob-store.ts'
import { Commands } from './commands.ts'
import { Controls } from './controls.ts'
import type { ReleaseNotes } from './deployments.ts'
import { DeliveryFixes } from './delivery-fix-runs.ts'
import { DeliveryMerger } from './delivery-merge.ts'
import { DeliveryPullRequests } from './delivery-prs.ts'
import { DeliveryReviewRuns } from './delivery-review-runs.ts'
import { DeliverySynchronizer } from './delivery-sync.ts'
import type { EventBus } from './events.ts'
import type { GitHubClient } from './github.ts'
import { HumanActions } from './human-actions.ts'
import { LeaseReconcile } from './lease-reconcile.ts'
import { MergeOrchestrator } from './merge.ts'
import { Placement } from './placement.ts'
import { RunAppTools } from './run-app-tools.ts'
import { PlanProposals } from './plan-proposals.ts'
import { pmBoardTools } from './pm-board-tools.ts'
import { pmCalls } from './pm-calls.ts'
import { pmDecisions } from './pm-decisions.ts'
import { pmDirectTools } from './pm-direct-tools.ts'
import { PmToolRunner } from './pm-tools.ts'
import { factoryTools } from './factory-tools.ts'
import type { AppTool, AppToolbox } from '@corral/app-tools'
import type { Actor } from '@corral/core'
import type { DesignLink, ReinsLink } from '@corral/contracts/app-links'
import { SessionPinReports } from './design-pin-reports.ts'
import { FactoryForReins } from './reins-link-service.ts'
import { pmDesignTools } from './pm-design-tools.ts'
import { RecoveryPass } from './recovery-pass.ts'
import { RunContexts } from './run-context.ts'
import { RunEnding } from './run-ending.ts'
import { RunExits } from './run-exits.ts'
import { RunGate } from './run-gate.ts'
import { RunJobs } from './run-jobs.ts'
import { RunOutcomes } from './run-outcomes.ts'
import { RUNNER_STALE_MS, type RunnerHandlers, type RunnerHub } from './runner-hub.ts'
import { Scheduler } from './scheduler.ts'
import { TaskIntegrator } from './task-integration.ts'
import type { Transcripts } from './transcripts.ts'
import { WorktreeSweep } from './worktree-sweep.ts'

interface OrchestratorDeps {
  db: Database
  events: EventBus
  runner: RunnerHub
  github: GitHubClient
  blobs: BlobStore
  transcripts: Transcripts
  releaseNotes: ReleaseNotes
  // Where people open Corral, for links in PR bodies
  publicUrl: string
  now?: () => Date
  // Reins, where Juno's conversations and turns are (D36)
  reins: ReinsLink
  // Corral's one human, whose plan approvals Juno carries out (D1)
  owner: Actor
  // Other apps' tools, which runs are given by role (D37)
  otherApps: Pick<AppToolbox, 'specs' | 'call'>
  // Design (D41), for session versions; null when there's none
  design?: (() => DesignLink | null) | undefined
}

type ActiveRuns = { runId: string, leaseEpoch: number }[]

// Drives runs (flows.md §2). Only wires the parts together, each with what it
// calls, and runs the timer; routes call the part that owns what they do. The
// scheduler claims and assigns, lease-reconcile keeps leases alive and
// reconciles lost runs, agent-tools and run-outcomes handle every agent tool
// call, each fenced by its lease epoch, and run-ending owns how runs end.
export class Orchestrator implements RunnerHandlers {
  readonly gate = new RunGate()
  // Reins, where Juno's conversations are (D36): the Inbox asks it about triage
  readonly reins: ReinsLink
  // Design (D41), once it's there; null when there's none
  readonly design: () => DesignLink | null
  // Tells Design the tasks pinned to its session versions
  readonly pinReports: SessionPinReports
  readonly runs: RunContexts
  readonly ending: RunEnding
  readonly placement: Placement
  readonly jobs: RunJobs
  readonly outcomes: RunOutcomes
  readonly deliveryPrs: DeliveryPullRequests
  readonly deliveryReviews: DeliveryReviewRuns
  readonly fixes: DeliveryFixes
  readonly merges: MergeOrchestrator
  readonly integrations: TaskIntegrator
  readonly deliveryMerges: DeliveryMerger
  readonly sweep: WorktreeSweep
  readonly commands: Commands
  readonly proposals: PlanProposals
  readonly human: HumanActions
  readonly recovery: RecoveryPass
  readonly scheduler: Scheduler
  readonly controls: Controls
  // Factory's tools for Juno and any app's agent, at /api/agent-tools (D36)
  readonly appTools: AppTool[]
  // What Reins asks Factory about its conversations (D36)
  readonly forReins: FactoryForReins
  readonly leases: LeaseReconcile
  readonly exits: RunExits
  readonly tools: AgentTools
  #runner: RunnerHub
  #releaseNotes: ReleaseNotes
  #now: () => Date
  #timer: NodeJS.Timeout | null = null
  #ticking: Promise<void> | null = null

  constructor(deps: OrchestratorDeps) {
    const { db, events, runner, github, blobs, transcripts, publicUrl } = deps
    const now = () => deps.now?.() ?? new Date()
    const gate = this.gate
    // The scheduler is built last; the parts before it only wake it later
    const wake = (taskIds: readonly string[] = []) => this.scheduler.poke(taskIds)
    this.#runner = runner
    this.reins = deps.reins
    this.design = deps.design ?? (() => null)
    this.pinReports = new SessionPinReports({ db, events, design: this.design })
    this.#releaseNotes = deps.releaseNotes
    this.#now = now

    const runs = this.runs = new RunContexts(db)
    const deliveryPrs = this.deliveryPrs = new DeliveryPullRequests({ db, events, github, publicUrl, now })
    const deliveryReviews = this.deliveryReviews = new DeliveryReviewRuns({ db, events, github, now })
    // Three passes merge work: task PRs, PR-free subtasks onto their task's
    // branch (which the synchronizer keeps on its target), and tasks' own PRs
    const merges = this.merges = new MergeOrchestrator({ db, events, github, runner, gate, now, wake })
    const settled = (taskId: string) => merges.settled(taskId)
    const sync = new DeliverySynchronizer({ db, events, github, runner, gate, now, wake })
    const integrations = this.integrations = new TaskIntegrator({ db, events, github, runner, gate, now, wake, sync, settled })
    const deliveryMerges = this.deliveryMerges = new DeliveryMerger({ db, events, github, runner, gate, now, wake, headMoved: id => deliveryPrs.headMoved(id) })
    // A redeploy waits for merges in flight in any of them
    const merging = {
      get inFlight() {
        return merges.inFlight + integrations.inFlight + deliveryMerges.inFlight
      }
    }
    this.sweep = new WorktreeSweep({ db, runner, now })
    const commands = this.commands = new Commands({ db, events, blobs, runner, merges, now, wake, noticeTaskEdit: (taskId, edit, actor) => this.human.noticeTaskEdit(taskId, edit, actor) })
    const proposals = this.proposals = new PlanProposals({ db, events, reins: deps.reins, wake, design: this.design })
    this.forReins = new FactoryForReins({ db, events, proposals, recoveryReady: taskIds => void this.scheduler.schedule(taskIds) })
    const ending = this.ending = new RunEnding({ db, events, runner, transcripts, github, now, runs, deliveryPrs, deliveryReviews, wake })
    const appTools = new RunAppTools(deps.otherApps)
    const placement = this.placement = new Placement({ runner, gate, runs, ending, appTools })
    const jobs = this.jobs = new RunJobs({ db, github, runner, now, ending })
    const outcomes = this.outcomes = new RunOutcomes({ db, events, github, blobs, publicUrl, runs, ending })
    const fixes = this.fixes = new DeliveryFixes({ db, github, now, ending, publishDelivery: id => deliveryPrs.publish(id) })
    const human = this.human = new HumanActions({ db, events, runner, github, now, runs, ending, reins: deps.reins, merges, commands, wake })
    const recovery = this.recovery = new RecoveryPass({ db, events, github, runner, now, reins: deps.reins })
    const scheduler = this.scheduler = new Scheduler({ db, github, runner, gate, now, runs, ending, placement, jobs, deliveryPrs, deliveryReviews, fixes, recovery })
    const controls = this.controls = new Controls({ db, events, gate, now, runs, ending, scheduler, merges: merging })
    // Every PM tool, and the cards of those that ask the human first (D30),
    // as Factory's app tools for Juno in Reins (D36)
    const pmRunner = new PmToolRunner(db, {
      ...pmBoardTools({ db, blobs, owner: deps.owner, proposals, commands, design: this.design }),
      ...pmDirectTools({ db, events, runner, reins: deps.reins, transcripts, controls, human, commands }),
      ...pmCalls({ db, runs, human, controls, commands }),
      ...pmDecisions({ db, human }),
      ...pmDesignTools({ design: () => this.design() })
    })
    this.appTools = factoryTools(pmRunner)
    const leases = this.leases = new LeaseReconcile({ db, runner, transcripts, now, runs, ending })
    this.exits = new RunExits({ db, events, transcripts, now, runs, ending, leases, deliveryPrs, deliveryReviews, wake })
    this.tools = new AgentTools({ db, events, blobs, publicUrl, runs, ending, jobs, outcomes, fixes, deliveryReviews, appTools, design: this.design })
  }

  // Called once at startup
  async init(): Promise<void> {
    await this.controls.init()
  }

  start(intervalMs = 15_000): void {
    if (this.#timer) clearInterval(this.#timer)
    // A runner reconnects within its backoff and next heartbeat, so within the time a silent one is dropped
    this.leases.sweepFrom = this.#now().getTime() + RUNNER_STALE_MS
    this.#timer = setInterval(() => void this.tick(), intervalMs)
    this.sweep.start()
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer)
    this.#timer = null
    this.sweep.stop()
    this.pinReports.stop()
  }

  // One at a time: a slow GitHub call can outlast the interval, and a second
  // pass would work from older rows than the first has already acted on.
  // Silent runners are dropped even so, since they're what makes a pass slow.
  tick(): Promise<void> {
    this.#runner.dropSilent()
    this.#ticking ??= this.#tickOnce().finally(() => {
      this.#ticking = null
    })
    return this.#ticking
  }

  async #tickOnce(): Promise<void> {
    await this.leases.sweepLeases().catch(error => console.error('Lease sweep failed', error))
    await this.mergePass().catch(error => console.error('Merge pass failed', error))
    await this.scheduler.schedule()
    if (this.leases.spoolSweepDue()) await this.leases.sweepSpools().catch(error => console.error('Spool sweep failed', error))
  }

  async mergePass(): Promise<void> {
    if (this.gate.halted || !this.#runner.online) return
    await this.merges.tick()
    if (this.gate.halted) return
    await this.integrations.tick()
    await this.deliveryMerges.tick()
  }

  onConnected(activeRuns: ActiveRuns, runnerId: string): Promise<void> {
    return this.leases.onConnected(activeRuns, runnerId)
  }

  onReady(): void {
    this.scheduler.poke()
    void this.#releaseNotes.sweep()
    void this.sweep.run()
  }

  onHeartbeat(activeRuns: ActiveRuns, runnerId: string, sentAt?: number): Promise<void> {
    return this.leases.onHeartbeat(activeRuns, runnerId, sentAt)
  }

  onRunMessage(message: Extract<RunnerMessage, { type: 'run.started' | 'run.events' | 'run.ended' }>, runnerId: string): Promise<void> {
    return this.exits.onRunMessage(message, runnerId)
  }

  onToolCall(message: Extract<RunnerMessage, { type: 'tool.call' }>, runnerId: string): Promise<unknown> {
    return this.tools.onToolCall(message, runnerId)
  }
}
