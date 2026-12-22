import { InboxMessages } from './inbox-message-service.ts'
import { stableEnrollmentStorage, type Database } from '@corral/db'
import { join } from 'node:path'
import type { AppDeps } from './app.ts'
import { LocalBlobStore, type BlobStore } from './blob-store.ts'
import { ReleaseNotes } from './deployments.ts'
import type { EventBus } from './events.ts'
import type { GitHubClient } from './github.ts'
import { RunnerGitHub } from './runner-github.ts'
import { McpTokens } from '@corral/mcp-tokens'
import { Orchestrator } from './orchestrator.ts'
import { PerformanceSamples } from './performance.ts'
import { RunnerHub } from './runner-hub.ts'
import { factoryDesigners } from './design-link.ts'
import { AGENT_TOOL_CONTRACT } from '@corral/contracts/agent-tools'
import { FACTORY_APP } from '@corral/contracts'
import { Enrollment, StableHub } from '@corral/stable'
import { StableAppClient } from '@corral/stable/client'
import { stableTools } from '@corral/stable/tools'
import { AppToolbox, catalogueHash } from '@corral/app-tools'
import { designOverHttp, reinsOverHttp, type DesignLink, type ReinsLink } from '@corral/contracts/app-links'
import type { Actor } from '@corral/core'
import type { EmbeddedApp, StableAccess } from '@corral/stable/embed'
import type { EmbeddedGateway, EmbeddedReins, Embeds } from './embeds.ts'
import { PullRequestGuides } from './pull-request-guides.ts'
import { RepoCatalog } from './setup.ts'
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
  // The Reins service (D36). Without it Reins must be embedded.
  reins?: { url: string, appToken: string } | undefined
  // Standalone Design over HTTP (D41); embedded otherwise, or none
  design?: { url: string, appToken: string } | undefined
  // Other services in this process: the demo and tests (embeds.ts)
  embeds?: Embeds | undefined
  // How long a conversation's CLI process outlives its turn (embedded Reins)
  warmSeconds?: number | undefined
  // How often embedded Library syncs every source, in minutes (0: on request)
  librarySyncMinutes?: number | undefined
}

export type Services = Omit<AppDeps, 'db' | 'events' | 'actor'> & {
  github: GitHubClient
  stableLink: StableAppClient | null
  repos: RepoCatalog
  guides: PullRequestGuides
  inboxMessages: InboxMessages
  // The MCP gateway for agents outside Corral, served at /mcp (D37) when
  // it's embedded; on its own (apps/mcp-svc) otherwise
  gateway: EmbeddedGateway | null
  // Reins and Library, when they're embedded
  reins: EmbeddedReins | null
  library: EmbeddedApp | null
  design: EmbeddedApp | null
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
  // Declared before `new Orchestrator` so `later(() => reins?.link)` cannot hit a TDZ
  let reins: EmbeddedReins | null = null
  let designLink: DesignLink | null = options.design ? designOverHttp(options.design.url, options.design.appToken) : null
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
    // Reins, over HTTP or in this process (D36); the embedded one is built below
    reins: options.reins ? reinsOverHttp(options.reins.url, options.reins.appToken) : later(() => reins?.link),
    // Design over HTTP or in this process (D41); the embedded one is built below
    design: () => designLink,
    ...(options.now && { now: options.now })
  })
  runner.setHandlers(orchestrator)
  toolbox.add({ kind: 'local', app: FACTORY_APP, tools: orchestrator.appTools })
  if (options.factoryUrl) runner.registerTools({ url: options.factoryUrl, catalogueHash: catalogueHash(FACTORY_APP, orchestrator.appTools) })
  // Embedded services (the demo, tests) attach to the same Stable as Factory
  const stable: StableAccess = runner.embedded ? { hub: runner.embedded.hub } : { url: options.stable!.url, appToken: options.stable!.appToken }
  const { embeds = {} } = options
  if (!options.reins && !embeds.reins) throw new Error('Factory needs Reins: set CORRAL_REINS_URL, or run everything in one process with apps/demo-svc')
  // Juno gets every app's tools; Reins attaches to Stable as app `reins`
  reins = options.reins ? null : embeds.reins?.({ db, events, actor: owner, toolbox, stable, factory: orchestrator.forReins, appToken: options.appToken, warmSeconds: options.warmSeconds, now: options.now }) ?? null
  // Library's tools join the toolbox, so runs and Juno read it (D38)
  const library = embeds.library?.({ db, toolbox, stable, syncMinutes: options.librarySyncMinutes ?? 15, now: options.now }) ?? null
  const design = embeds.design?.({ db, blobs, stable, factory: factoryDesigners(db, options.now, events), reins: orchestrator.reins, owner, now: options.now }) ?? null
  designLink ??= design?.link ?? null
  const repos = new RepoCatalog(db, runner)
  const guides = new PullRequestGuides({ db, github, runner })
  const inboxMessages = new InboxMessages(db, events, runner, orchestrator.reins)
  const mcp = new McpTokens({ db, toolbox, url: options.mcpUrl ?? null, ...(options.now && { now: options.now }) })
  const gateway = embeds.gateway?.({ toolbox, auth: mcp }) ?? null
  return { runner, stableLink, reins, library, design, orchestrator, blobs, transcripts, github, releaseNotes, repos, guides, inboxMessages, mcp, gateway, performance: new PerformanceSamples(db, options.slowRequestMs) }
}

// A link whose other end is built after the orchestrator that holds it
function later(get: () => ReinsLink | undefined): ReinsLink {
  const link = () => {
    const resolved = get()
    if (!resolved) throw new Error('Reins is not ready yet')
    return resolved
  }
  return {
    ready: () => link().ready(),
    startFor: input => link().startFor(input),
    planApproved: id => link().planApproved(id),
    planChanged: id => link().planChanged(id),
    triage: ids => link().triage(ids)
  }
}
