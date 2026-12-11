import type { AppToolbox } from '@corral/app-tools'
import type { Actor } from '@corral/core'
import type { Database } from '@corral/db'
import { Actions } from './actions.ts'
import { ensureAgent } from './agent.ts'
import { Conversations } from './conversations.ts'
import type { ReinsEvents } from './events.ts'
import { NO_FACTORY, type FactoryLink } from '@corral/contracts/app-links'
import { ReinsTools } from './tools.ts'
import { Turns } from './turns.ts'

export interface ReinsOptions {
  db: Database
  events: ReinsEvents
  // Who web requests act as: Corral's one human (D1)
  actor: Actor
  // Every app's tools for Juno (D35): Factory's and Stable's at least
  toolbox: AppToolbox
  // Factory, in this process or over HTTP; set once Factory is built
  factory?: FactoryLink
  now?: () => Date
  // How long a conversation's CLI process outlives its turn (CORRAL_PM_WARM_SECONDS)
  warmSeconds?: number
}

const SWEEP_INTERVAL_MS = 15_000

// The Reins server as a library (D36, docs/reins.md §2): the conversations,
// Juno's turns on Stable's runners, its tools and cards. Embedded in Factory's
// server when CORRAL_REINS_URL is unset (tests, the demo), standalone in
// apps/reins-svc otherwise. Its peer attaches to Stable as app `reins`.
export class Reins {
  readonly db: Database
  readonly events: ReinsEvents
  readonly actor: Actor
  readonly turns: Turns
  readonly conversations: Conversations
  readonly actions: Actions
  readonly tools: ReinsTools
  #factory: FactoryLink
  #timer: NodeJS.Timeout | null = null
  #ticking: Promise<void> | null = null

  constructor(options: ReinsOptions) {
    const { db, events, toolbox } = options
    const now = () => options.now?.() ?? new Date()
    this.db = db
    this.events = events
    this.actor = options.actor
    this.#factory = options.factory ?? NO_FACTORY
    const factory = () => this.#factory
    const turns = this.turns = new Turns({ db, events, now, warmSeconds: options.warmSeconds ?? 300 })
    const conversations = this.conversations = new Conversations({ db, events, turns, factory, now })
    const actions = this.actions = new Actions({ db, conversations, toolbox })
    const tools = this.tools = new ReinsTools({ db, conversations, actions, toolbox, factory })
    turns.setHandlers({
      started: (turn, agentSessionId) => conversations.onStarted(turn, agentSessionId),
      ended: (turn, outcome) => conversations.onEnded(turn, outcome),
      toolCall: (turn, tool, input) => tools.call(turn, tool, input),
      toolSpecs: () => tools.specs()
    })
  }

  // Factory's link, when it's built after Reins (embedded)
  setFactory(factory: FactoryLink): void {
    this.#factory = factory
  }

  get factory(): FactoryLink {
    return this.#factory
  }

  // Once at startup, before runners can reach Reins
  async init(): Promise<void> {
    await ensureAgent(this.db)
    await this.actions.recoverInterrupted()
  }

  // The lease sweep, and turns that waited while nothing could take them
  start(intervalMs = SWEEP_INTERVAL_MS): void {
    if (this.#timer) clearInterval(this.#timer)
    this.#timer = setInterval(() => void this.tick(), intervalMs)
    this.#timer.unref()
  }

  async tick(): Promise<void> {
    if (this.#ticking) return this.#ticking
    this.#ticking = (async () => {
      await this.turns.sweep().catch(error => console.error('Reins turn sweep failed', error))
      await this.turns.dispatch().catch(error => console.error('Starting turns failed', error))
    })().finally(() => {
      this.#ticking = null
    })
    return this.#ticking
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer)
    this.#timer = null
    this.turns.detach()
  }
}
