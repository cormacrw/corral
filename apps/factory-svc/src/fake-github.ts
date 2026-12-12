import type { PullRequestFile } from '@corral/contracts'
import type { GateCheck, MergeMethod } from '@corral/core'
import { GitHubError, type CheckResult, type Comparison, type GitHubClient, type PullRequest } from './github.ts'

export interface FakeGitHubSnapshot {
  nextNumber: number
  branches: [string, string][]
  pulls: [number, FakePullRequest][]
  pullFiles: [number, PullRequestFile[]][]
  checkResults: [string, CheckResult[]][]
  comparisons: [string, Comparison][]
  behind: [string, number][]
  ciLogs: [string, { step: string | null, log: string }][]
}

type FakePullRequest = PullRequest & { head: string, base: string, title: string, body: string, repository?: string | undefined }

// An in-memory GitHub for tests and the demo (src/demo/): branches, PRs,
// checks and a configurable merge result. Tests push a branch head with
// `setBranch` the way the runner would, then watch what the orchestrator does
// with it. The demo saves and reloads it with `snapshot` and `restore`.
export class FakeGitHub implements GitHubClient {
  branches = new Map<string, string>()
  pulls = new Map<number, FakePullRequest>()
  // Changed files by PR number
  pullFiles = new Map<number, PullRequestFile[]>()
  checkResults = new Map<string, CheckResult[]>()
  // Set with `setComparison`; comparing anything else fails
  comparisons = new Map<string, Comparison | Error>()
  // Each call records what the orchestrator asked for
  calls: { method: string, args: unknown[] }[] = []
  mergeResult: { merged: boolean, sha: string | null, message: string } | Error = { merged: true, sha: 'merge-sha', message: 'Pull Request successfully merged' }
  updateBranchResult = true
  rerunsJobs = false
  // Runs inside updateBranch once GitHub has accepted the rebase, before it returns
  onUpdateBranch: (() => Promise<void>) | null = null
  // Commits the base has that a head doesn't, by head SHA
  behind = new Map<string, number>()
  // What ciFailure answers, by check name; anything else can't be read
  ciLogs = new Map<string, { step: string | null, log: string }>()
  nextNumber = 1

  // Everything but what tests configure per case (call log, merge and
  // update-branch results, comparisons that fail)
  snapshot(): FakeGitHubSnapshot {
    return {
      nextNumber: this.nextNumber,
      branches: [...this.branches],
      pulls: [...this.pulls],
      pullFiles: [...this.pullFiles],
      checkResults: [...this.checkResults],
      comparisons: [...this.comparisons].filter((entry): entry is [string, Comparison] => !(entry[1] instanceof Error)),
      behind: [...this.behind],
      ciLogs: [...this.ciLogs]
    }
  }

  restore(snapshot: FakeGitHubSnapshot): void {
    this.nextNumber = snapshot.nextNumber
    this.branches = new Map(snapshot.branches)
    this.pulls = new Map(snapshot.pulls)
    this.pullFiles = new Map(snapshot.pullFiles)
    this.checkResults = new Map(snapshot.checkResults)
    this.comparisons = new Map(snapshot.comparisons)
    this.behind = new Map(snapshot.behind)
    this.ciLogs = new Map(snapshot.ciLogs)
  }

  #key(repository: string, branch: string): string {
    return `${repository}#${branch}`
  }

  setBranch(repository: string, branch: string, sha: string): void {
    this.branches.set(this.#key(repository, branch), sha)
    for (const pr of this.pulls.values()) {
      if ((!pr.repository || pr.repository === repository) && pr.head === branch && pr.state === 'open') pr.headSha = sha
    }
  }

  setChecks(sha: string, checks: CheckResult[]): void {
    this.checkResults.set(sha, checks)
  }

  setComparison(base: string, head: string, result: Comparison | Error): void {
    this.comparisons.set(`${base}...${head}`, result)
  }

  protected recordCall(method: string, ...args: unknown[]): void {
    this.calls.push({ method, args })
  }

  // Called after every call that changes what GitHub holds
  protected changed(): void {}

  async createBranch(repository: string, branch: string, sha: string): Promise<void> {
    this.recordCall('createBranch', repository, branch, sha)
    if (!this.branches.has(this.#key(repository, branch))) this.setBranch(repository, branch, sha)
    this.changed()
  }

  async branchHead(repository: string, branch: string): Promise<string | null> {
    this.recordCall('branchHead', repository, branch)
    return this.branches.get(this.#key(repository, branch)) ?? null
  }

  // Off unless a test is about reruns, so a failed Actions job is final at once
  async rerunFailedJobs(repository: string, check: GateCheck): Promise<boolean> {
    this.recordCall('rerunFailedJobs', repository, check.name)
    return this.rerunsJobs && /\/actions\/runs\/\d+\/job\//.test(check.url ?? '')
  }

  async ciFailure(repository: string, check: GateCheck) {
    this.recordCall('ciFailure', repository, check.name)
    const found = this.ciLogs.get(check.name)
    if (!found) throw new GitHubError(404, 'No such log')
    return found
  }

  async findOpenPullRequest(repository: string, branch: string): Promise<PullRequest | null> {
    this.recordCall('findOpenPullRequest', repository, branch)
    for (const pr of this.pulls.values()) {
      if ((!pr.repository || pr.repository === repository) && pr.head === branch && pr.state === 'open') return { ...pr }
    }
    return null
  }

  async openPullRequest(repository: string, input: { head: string, base: string, title: string, body: string }): Promise<PullRequest> {
    this.recordCall('openPullRequest', repository, input)
    const head = this.branches.get(this.#key(repository, input.head))
    if (!head) throw new GitHubError(422, `Branch ${input.head} doesn't exist on ${repository}`)
    const number = this.nextNumber++
    const pr = {
      number,
      nodeId: `PR_node${number}`,
      url: `https://github.com/${repository}/pull/${number}`,
      state: 'open' as const,
      merged: false,
      mergeCommitSha: null,
      headSha: head,
      mergeable: true,
      mergeableState: 'clean',
      repository,
      ...input
    }
    this.pulls.set(number, pr)
    this.changed()
    return { ...pr }
  }

  async updatePullRequest(repository: string, number: number, input: { title?: string, body?: string }): Promise<void> {
    this.recordCall('updatePullRequest', repository, number, input)
    const pr = this.pulls.get(number)
    if (!pr) throw new GitHubError(404, `No PR #${number}`)
    if (input.title !== undefined) pr.title = input.title
    if (input.body !== undefined) pr.body = input.body
    this.changed()
  }

  async getPullRequest(repository: string, number: number): Promise<PullRequest> {
    this.recordCall('getPullRequest', repository, number)
    const pr = this.pulls.get(number)
    if (!pr) throw new GitHubError(404, `No PR #${number}`)
    return { ...pr }
  }

  async getPullRequestDiff(repository: string, number: number, fileLimit: number) {
    this.recordCall('getPullRequestDiff', repository, number, fileLimit)
    const pr = this.pulls.get(number)
    if (!pr) throw new GitHubError(404, 'Not Found')
    const files = this.pullFiles.get(number) ?? []
    return {
      number,
      url: pr.url,
      title: pr.title,
      body: pr.body,
      baseBranch: pr.base,
      headBranch: pr.head,
      headSha: pr.headSha,
      changedFiles: files.length,
      files: files.slice(0, fileLimit)
    }
  }

  async checks(repository: string, sha: string): Promise<CheckResult[]> {
    this.recordCall('checks', repository, sha)
    return this.checkResults.get(sha) ?? []
  }

  async behindBy(repository: string, base: string, head: string): Promise<number> {
    this.recordCall('behindBy', repository, base, head)
    return this.behind.get(head) ?? 0
  }

  async compare(repository: string, base: string, head: string): Promise<Comparison> {
    this.recordCall('compare', repository, base, head)
    const result = this.comparisons.get(`${base}...${head}`)
    if (result === undefined) throw new GitHubError(404, `No comparison ${base}...${head}`)
    if (result instanceof Error) throw result
    return result
  }

  // Rebases onto the base: the head commit is rewritten, so the test pushes
  // the new head with `setBranch` the way GitHub would
  async updateBranch(repository: string, pull: { number: number, nodeId: string }, expectedHeadSha: string): Promise<boolean> {
    this.recordCall('updateBranch', repository, pull.number, expectedHeadSha)
    const pr = this.pulls.get(pull.number)
    if (!pr) throw new GitHubError(404, `No PR #${pull.number}`)
    if (this.onUpdateBranch) await this.onUpdateBranch()
    if (this.updateBranchResult) pr.mergeableState = 'clean'
    this.changed()
    return this.updateBranchResult
  }

  async merge(repository: string, number: number, method: MergeMethod, expectedHeadSha: string) {
    this.recordCall('merge', repository, number, method, expectedHeadSha)
    if (this.mergeResult instanceof Error) throw this.mergeResult
    const pr = this.pulls.get(number)
    if (!pr) throw new GitHubError(404, `No PR #${number}`)
    if (pr.headSha !== expectedHeadSha) {
      this.changed()
      return { merged: false, sha: null, message: 'Head branch was modified. Review and try the merge again.' }
    }
    if (this.mergeResult.merged) {
      pr.state = 'closed'
      pr.merged = true
      pr.mergeCommitSha = this.mergeResult.sha
      if (this.mergeResult.sha) this.setBranch(repository, pr.base, this.mergeResult.sha)
    }
    this.changed()
    return { ...this.mergeResult }
  }

  async closePullRequest(repository: string, number: number): Promise<void> {
    this.recordCall('closePullRequest', repository, number)
    const pr = this.pulls.get(number)
    if (pr) pr.state = 'closed'
    this.changed()
  }

  async deleteBranch(repository: string, branch: string): Promise<void> {
    this.recordCall('deleteBranch', repository, branch)
    this.branches.delete(this.#key(repository, branch))
    this.changed()
  }
}
