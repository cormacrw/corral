import { InboxMessages } from './inbox-message-service.ts'
import { stableEnrollmentStorage, type Database } from '@corral/db'
import { join } from 'node:path'
import type { AppDeps } from './app.ts'
import { LocalBlobStore, type BlobStore } from './blob-store.ts'
import { ReleaseNotes } from './deployments.ts'
import type { EventBus } from './events.ts'
import type { GitHubClient } from './github.ts'
import { RunnerGitHub } from './runner-github.ts'
import { Orchestrator } from './orchestrator.ts'
import { PerformanceSamples } from './performance.ts'
import { RunnerHub } from './runner-hub.ts'
import { AGENT_TOOL_CONTRACT } from '@corral/contracts/agent-tools'
import { FACTORY_APP } from '@corral/contracts'
import { Enrollment, StableHub } from '@corral/stable'
import { StableAppClient } from '@corral/stable/client'
import { stableTools } from '@corral/stable/tools'
import { AppToolbox, type ToolSource } from '@corral/app-tools'
import { Transcripts } from './transcripts.ts'

export interface ServiceOptions {
  db: Database
  events: EventBus
  // Where transcripts are spooled while a run is live
  spoolDir: string
  // Blobs under <dataDir>/blobs unless a store is given (tests use MemoryBlobStore)
  blobs?: BlobStore
  blobDir?: string
  // Tests pass FakeGitHub; the real one calls GitHub through the runner (R15)
  github?: GitHubClient
  publicUrl: string
  now?: () => Date
  // The server's build commit, which runners are expected to run
  buildSha?: string
  slowRequestMs?: number
  // The standalone Stable service (D34). Without it Stable runs in this process.
  stable?: { url: string, appToken: string } | undefined
  // Apps besides Stable whose agent tools the PM gets (D35)
  toolSources?: ToolSource[] | undefined
}

export type Services = Omit<AppDeps, 'db' | 'events' | 'actor'> & { github: GitHubClient, stableLink: StableAppClient | null }

// Wires the server's long-lived pieces together (boot.ts)
export function createServices(options: ServiceOptions): Services {
  const { db, events } = options
  const runner = new RunnerHub(events, options.buildSha)
  let stableLink: StableAppClient | null = null
  if (options.stable) {
    stableLink = new StableAppClient(options.stable.url, { app: FACTORY_APP, toolContract: AGENT_TOOL_CONTRACT, token: options.stable.appToken, peer: runner.peer })
    runner.link(stableLink)
  } else {
    // Enrolled machines live in the database's stable schema (D35); boot loads them
    const enrollment = new Enrollment(stableEnrollmentStorage(db))
    runner.embed(new StableHub({ commit: runner.commit, enroller: enrollment }), enrollment)
  }
  // Every other app's tools for the PM (D35): Stable's, in this process or
  // over HTTP, and any app named in CORRAL_APP_TOOLS
  const toolbox = new AppToolbox(options.toolSources ?? [])
  if (stableLink && options.stable) toolbox.add({ kind: 'remote', app: 'stable', url: options.stable.url, token: options.stable.appToken })
  else if (runner.embedded) toolbox.add({ kind: 'local', app: 'stable', tools: stableTools(runner.embedded.hub) })
  const blobs = options.blobs ?? new LocalBlobStore(options.blobDir ?? join(options.spoolDir, '..', 'blobs'))
  const transcripts = new Transcripts(options.spoolDir, blobs)
  const github = options.github ?? new RunnerGitHub(runner)
  const releaseNotes = new ReleaseNotes({ db, events, runner })
  const orchestrator = new Orchestrator({
    db,
    events,
    runner,
    github,
    blobs,
    transcripts,
    releaseNotes,
    publicUrl: options.publicUrl,
    toolbox,
    ...(options.now && { now: options.now })
  })
  runner.setHandlers(orchestrator)
  new InboxMessages(db, events, runner)
  return { runner, stableLink, orchestrator, blobs, transcripts, github, releaseNotes, performance: new PerformanceSamples(db, options.slowRequestMs) }
}
