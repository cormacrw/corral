import { InboxMessages } from './inbox-message-service.ts'
import { stableEnrollmentStorage, type Database } from '@corral/db'
import { join } from 'node:path'
import type { AppDeps } from './app.ts'
import { LocalBlobStore, type BlobStore } from './blob-store.ts'
import { ReleaseNotes } from './deployments.ts'
import type { EventBus } from './events.ts'
import type { GitHubClient } from './github.ts'
import { RunnerGitHub } from './runner-github.ts'
import { McpTokens } from '@corral/mcp-gateway/tokens'
import { Orchestrator } from './orchestrator.ts'
import { PerformanceSamples } from './performance.ts'
import { RunnerHub } from './runner-hub.ts'
import { AGENT_TOOL_CONTRACT } from '@corral/contracts/agent-tools'
import { FACTORY_APP } from '@corral/contracts'
import { Enrollment, StableHub } from '@corral/stable'
import { StableAppClient } from '@corral/stable/client'
import { stableTools } from '@corral/stable/tools'
import { AppToolbox, catalogueHash } from '@corral/app-tools'
import { Library } from '@corral/library'
import { LIBRARY_APP, REINS_APP, reinsOverHttp } from '@corral/contracts/app-links'
import { McpGateway } from '@corral/mcp-gateway'
import type { Actor } from '@corral/core'
import { Reins, reinsInProcess } from '@corral/reins'
import { AGENT_CONTRACT } from '@corral/stable/agent-contract'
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
  // For other apps calling Factory's agent tools (D36), and Factory's embedded
  // Reins calling theirs
  appToken?: string | undefined
  // Where other apps reach this server, registered with Stable as where
  // Factory's agent tools are (D37). Without it no other app gets them.
  factoryUrl?: string | undefined
  // Where agents outside Corral connect to the MCP gateway, for Settings (D37)
  mcpUrl?: string | undefined
  // False when the gateway runs on its own (apps/mcp); this server then
  // doesn't serve /mcp, but still manages the tokens for Settings
  mcpGateway?: boolean | undefined
  // The standalone Reins server (D36). Without it Reins runs in this process.
  reins?: { url: string, appToken: string } | undefined
  // How long a conversation's CLI process outlives its turn (embedded Reins)
  warmSeconds?: number | undefined
  // Library runs on its own (CORRAL_LIBRARY_URL, D38). Without it Library
  // runs in this process, syncing every this many minutes (0: on request)
  library?: { url: string } | undefined
  librarySyncMinutes?: number | undefined
}

export type Services = Omit<AppDeps, 'db' | 'events' | 'actor'> & {
  github: GitHubClient
  stableLink: StableAppClient | null
  // The MCP gateway for agents outside Corral, served at /mcp (D37); null
  // when it runs on its own
  gateway: McpGateway | null
  // Reins' own link to the Stable service, when it's embedded here and Stable isn't
  reinsStableLink: StableAppClient | null
  // Library in this process, when CORRAL_LIBRARY_URL is unset (D38), and its
  // own link to the Stable service when Stable isn't here
  library: Library | null
  libraryStableLink: StableAppClient | null
}

// Wires the server's long-lived pieces together (boot.ts)
export function createServices(options: ServiceOptions, owner: Actor): Services {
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
  const blobs = options.blobs ?? new LocalBlobStore(options.blobDir ?? join(options.spoolDir, '..', 'blobs'))
  const transcripts = new Transcripts(options.spoolDir, blobs)
  const github = options.github ?? new RunnerGitHub(runner)
  const releaseNotes = new ReleaseNotes({ db, events, runner })
  // Every app's agent tools: Stable's, every other app's in Stable's
  // registry (D37), and Factory's own in this process once it exists. Runs
  // are given some of them by role; Juno, if it's here, all of them.
  const toolbox = new AppToolbox()
  if (stableLink && options.stable) {
    toolbox.add({ kind: 'remote', app: 'stable', url: options.stable.url, token: options.stable.appToken })
    toolbox.follow(stableLink, options.stable.appToken)
  } else if (runner.embedded) {
    toolbox.add({ kind: 'local', app: 'stable', tools: stableTools(runner.embedded.hub) })
    toolbox.follow(runner.embedded.hub, options.appToken ?? '')
  }
  const orchestrator = new Orchestrator({
    db,
    events,
    runner,
    github,
    blobs,
    transcripts,
    releaseNotes,
    publicUrl: options.publicUrl,
    owner,
    otherApps: toolbox,
    // Reins, in this process or over HTTP (D36); the embedded one is built below
    reins: options.reins ? reinsOverHttp(options.reins.url, options.reins.appToken) : reinsInProcess(() => embeddedReins!),
    ...(options.now && { now: options.now })
  })
  runner.setHandlers(orchestrator)
  toolbox.add({ kind: 'local', app: FACTORY_APP, tools: orchestrator.appTools })
  if (options.factoryUrl) runner.registerTools({ url: options.factoryUrl, catalogueHash: catalogueHash(FACTORY_APP, orchestrator.appTools) })
  // Reins in this process when CORRAL_REINS_URL is unset (tests, the demo):
  // Juno gets every app's tools, and Reins attaches to Stable as app `reins`
  let embeddedReins: Reins | null = null
  let reinsStableLink: StableAppClient | null = null
  if (!options.reins) {
    embeddedReins = new Reins({ db, events, actor: owner, toolbox, factory: orchestrator.forReins, ...(options.warmSeconds !== undefined && { warmSeconds: options.warmSeconds }), ...(options.now && { now: options.now }) })
    if (runner.embedded) embeddedReins.turns.embed(runner.embedded.hub)
    else if (options.stable) {
      reinsStableLink = new StableAppClient(options.stable.url, { app: REINS_APP, toolContract: AGENT_CONTRACT, token: options.stable.appToken, peer: embeddedReins.turns.peer })
      embeddedReins.turns.link(reinsStableLink)
    }
  }
  // Library in this process when CORRAL_LIBRARY_URL is unset (tests, the
  // demo): its tools join the toolbox, so runs and Juno read it (D38)
  let library: Library | null = null
  let libraryStableLink: StableAppClient | null = null
  if (!options.library) {
    library = new Library({ db, ...(options.now && { now: options.now }), syncMinutes: options.librarySyncMinutes ?? 15 })
    toolbox.add({ kind: 'local', app: LIBRARY_APP, tools: library.tools, hooks: library.hooks })
    if (runner.embedded) library.librarian.embed(runner.embedded.hub)
    else if (options.stable) {
      libraryStableLink = new StableAppClient(options.stable.url, { app: LIBRARY_APP, toolContract: AGENT_CONTRACT, token: options.stable.appToken, peer: library.librarian.peer })
      library.librarian.link(libraryStableLink)
    }
  }
  new InboxMessages(db, events, runner, orchestrator.reins)
  const mcp = new McpTokens({ db, toolbox, url: options.mcpUrl ?? null, ...(options.now && { now: options.now }) })
  const gateway = options.mcpGateway === false ? null : new McpGateway({ toolbox, auth: mcp })
  return { runner, stableLink, reinsStableLink, reins: embeddedReins, library, libraryStableLink, orchestrator, blobs, transcripts, github, releaseNotes, mcp, gateway, performance: new PerformanceSamples(db, options.slowRequestMs) }
}
