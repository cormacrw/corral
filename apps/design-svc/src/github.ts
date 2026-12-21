import { DESIGN_READS_APP } from '@corral/contracts/app-links'
import { emptyStatus, STABLE_PROTOCOL_VERSION, type AppPeer, type AppSession, type RunnerStatus, type StableHub } from '@corral/stable'
import { agentRunnerMessageSchema, type AgentAppMessage } from '@corral/stable-protocol/agent'
import { AGENT_CONTRACT } from '@corral/stable/agent-contract'
import { randomUUID } from 'node:crypto'
import { DECLARATION_FILES, parseDeclaration } from './declaration.ts'

// GitHub's REST API, read through a runner's `gh` (D8): Design never holds a
// credential
export interface GitHubReader {
  canRead(): boolean
  read(path: string): Promise<unknown>
}

const GITHUB_TIMEOUT_MS = 90_000

// The reads as `github` jobs of the runner's agent capability, the way
// Library's code source reads (D38, D41). They go out under their own app id,
// because Design's own capability has another contract and Stable takes one
// per app.
export class RunnerGitHub implements GitHubReader {
  #session: AppSession | null = null
  #status: RunnerStatus = emptyStatus(STABLE_PROTOCOL_VERSION)
  #reconciled = new Set<string>()
  #jobs = new Map<string, { resolve: (data: unknown) => void, reject: (error: Error) => void, timer: NodeJS.Timeout, runnerId: string }>()
  // A runner that can read came online
  onAvailable: (() => void) | null = null

  embed(hub: Pick<StableHub, 'attach'>): this {
    this.#session?.detach()
    this.#session = hub.attach(DESIGN_READS_APP, AGENT_CONTRACT, this.peer)
    return this
  }

  link(session: AppSession): this {
    this.#session?.detach()
    this.#session = session
    return this
  }

  detach(): void {
    this.#session?.detach()
    this.#session = null
    this.#reconciled.clear()
    for (const job of this.#jobs.values()) this.#settle(job, new Error('Design stopped'))
    this.#jobs.clear()
  }

  #readers() {
    return this.#status.runners.filter(r => r.online && this.#reconciled.has(r.id) && !r.draining && !r.toolContractReason && (r.apps ?? [DESIGN_READS_APP]).includes(DESIGN_READS_APP))
  }

  canRead(): boolean {
    return this.#session !== null && this.#readers().length > 0
  }

  read(path: string): Promise<unknown> {
    const runner = this.#readers()[0]
    if (!runner || !this.#session) return Promise.reject(new Error('No runner is online to read GitHub with'))
    const jobId = randomUUID()
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#jobs.delete(jobId)
        reject(new Error(`GitHub didn't answer within ${GITHUB_TIMEOUT_MS / 1000}s: ${path}`))
      }, GITHUB_TIMEOUT_MS)
      timer.unref()
      this.#jobs.set(jobId, { resolve, reject, timer, runnerId: runner.id })
      const message: AgentAppMessage = { type: 'job.request', jobId, job: { kind: 'github', path } }
      if (!this.#session!.send(runner.id, message)) {
        clearTimeout(timer)
        this.#jobs.delete(jobId)
        reject(new Error('The runner went away'))
      }
    })
  }

  #settle(job: { reject: (error: Error) => void, timer: NodeJS.Timeout }, error: Error): void {
    clearTimeout(job.timer)
    job.reject(error)
  }

  readonly peer: AppPeer = {
    runnerConnected: async (runnerId, activeRuns) => {
      this.#reconciled.add(runnerId)
      // Design starts no agent turns here: anything running is not its own
      for (const run of activeRuns) this.#session?.send(runnerId, { type: 'agent.stop', turnId: run.runId, reason: 'Design runs no turns on this capability' } satisfies AgentAppMessage)
    },
    runnerHeartbeat: () => {},
    runnerDisconnected: (runnerId) => {
      this.#reconciled.delete(runnerId)
      for (const [jobId, job] of this.#jobs) {
        if (job.runnerId !== runnerId) continue
        this.#jobs.delete(jobId)
        this.#settle(job, new Error('The runner disconnected'))
      }
    },
    message: (runnerId, raw) => {
      const parsed = agentRunnerMessageSchema.safeParse(raw)
      if (!parsed.success || parsed.data.type !== 'job.result') return
      const message = parsed.data
      const job = this.#jobs.get(message.jobId)
      if (!job || job.runnerId !== runnerId) return
      clearTimeout(job.timer)
      this.#jobs.delete(message.jobId)
      if (!message.ok) job.reject(new Error(message.error))
      else if (message.result.kind === 'github') job.resolve(message.result.data)
      else job.reject(new Error(`Expected a GitHub read, got a ${message.result.kind} result`))
    },
    status: (status) => {
      const could = this.canRead()
      this.#status = status
      if (!could && this.canRead()) this.onAvailable?.()
    }
  }
}

const missing = (error: unknown) => error instanceof Error && /\b404\b|not found/i.test(error.message)

export interface BranchHead { commit: string, title: string }

export async function readHead(github: GitHubReader, repository: string, branch: string): Promise<BranchHead> {
  const head = await github.read(`repos/${repository}/commits/${encodeURIComponent(branch)}`) as { sha: string, commit: { message: string } }
  return { commit: head.sha, title: head.commit.message.split('\n')[0] ?? '' }
}

// The declaration at a commit, from the first of the project's docs that has one
export async function readDeclaration(github: GitHubReader, repository: string, commit: string) {
  for (const file of DECLARATION_FILES) {
    const found = await github.read(`repos/${repository}/contents/${file}?ref=${commit}`).catch((error: unknown) => {
      if (missing(error)) return null
      throw error
    }) as { content?: string, encoding?: string } | null
    if (typeof found?.content !== 'string') continue
    const declaration = parseDeclaration(Buffer.from(found.content, found.encoding === 'base64' ? 'base64' : 'utf8').toString('utf8'), file)
    if (declaration) return declaration
  }
  return null
}

// The commit that last changed a path, as of `commit`
export async function readLastChange(github: GitHubReader, repository: string, commit: string, path: string): Promise<{ commit: string, at: string } | null> {
  const [last] = await github.read(`repos/${repository}/commits?path=${encodeURIComponent(path)}&sha=${commit}&per_page=1`) as { sha: string, commit: { committer: { date: string } | null, author: { date: string } | null } }[]
  const at = last?.commit.committer?.date ?? last?.commit.author?.date
  return last && at ? { commit: last.sha, at } : null
}
