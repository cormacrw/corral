import type { PullRequestStatus } from '@corral/contracts'
import type { CheckResult } from './github.ts'

// GitHub branch protection accepts all three for a required check
function checkPassed(check: CheckResult): boolean {
  return check.conclusion === 'success' || check.conclusion === 'neutral' || check.conclusion === 'skipped'
}

export function requiredChecks(required: readonly string[], checks: readonly CheckResult[]) {
  const failed: CheckResult[] = []
  const passed: CheckResult[] = []
  const pending: string[] = []
  for (const name of required) {
    const check = checks.find(c => c.name === name)
    if (check && checkPassed(check)) passed.push(check)
    else {
      if (check?.conclusion === 'failure') failed.push(check)
      pending.push(name)
    }
  }
  return { failed, passed, pending }
}

// Each required check as `results` has them, for showing on any commit
export function checkRows(required: readonly string[], results: readonly CheckResult[]): PullRequestStatus['ci']['checks'] {
  return required.map((name) => {
    const check = results.find(c => c.name === name)
    return { name, conclusion: check?.conclusion ?? 'missing' as const, url: check?.url ?? null }
  })
}

export const failedCheckLine = (check: { name: string, url: string | null }): string => `${check.name}: failed${check.url ? ` (${check.url})` : ''}`
