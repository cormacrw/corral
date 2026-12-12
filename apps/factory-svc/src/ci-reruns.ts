import type { GateCheck } from '@corral/core'
import { errorText } from '@corral/core'
import type { GitHubClient } from './github.ts'

// How long a commit's failure may still show the job that was rerun before
// Corral takes it as final: the rerun never started
const RERUN_START_MS = 10 * 60_000
// Commits remembered, oldest forgotten first
const KEEP = 500

// A required check can fail for reasons that have nothing to do with the
// change: a flaky test, a runner that died. Each commit's failed GitHub
// Actions jobs are rerun once before a developer run is spent on the failure,
// or counted towards MAX_CI_FIXES. A check from anything else can't be rerun.
export class CiReruns {
  #github: Pick<GitHubClient, 'rerunFailedJobs'>
  #now: () => Date
  // Commit: the failed job URLs rerun for it, and when
  #reran = new Map<string, { urls: Set<string>, at: number }>()

  constructor(github: Pick<GitHubClient, 'rerunFailedJobs'>, now: () => Date) {
    this.#github = github
    this.#now = now
  }

  // `waiting` while a rerun may still turn the failure around; `final` once
  // there's nothing left to try
  async judge(repository: string, sha: string, failed: GateCheck[]): Promise<'waiting' | 'final'> {
    const now = this.#now().getTime()
    const done = this.#reran.get(sha)
    if (done) {
      // GitHub shows the old job until the rerun's starts
      const old = failed.every(check => check.url !== null && done.urls.has(check.url))
      return old && now - done.at < RERUN_START_MS ? 'waiting' : 'final'
    }
    let started = false
    for (const check of failed) {
      try {
        if (await this.#github.rerunFailedJobs(repository, check)) started = true
      } catch (error) {
        // Two checks of one workflow run share their rerun
        console.error(`Could not rerun ${check.name} on ${sha}: ${errorText(error)}`)
      }
    }
    if (!started) return 'final'
    this.#reran.set(sha, { urls: new Set(failed.flatMap(check => check.url ? [check.url] : [])), at: now })
    for (const key of this.#reran.keys()) {
      if (this.#reran.size <= KEEP) break
      this.#reran.delete(key)
    }
    return 'waiting'
  }
}
