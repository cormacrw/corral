import type { Evidence } from '@corral/contracts'
import { isImage } from './evidenceFile'

export type EvidenceState = 'new' | 'outdated' | 'before-request'
export type ReviewEvidence = Evidence & { state?: EvidenceState }
interface EarlierRound { round: number, items: ReviewEvidence[] }
export interface EvidenceGroupRounds {
  current: ReviewEvidence[]
  earlier: EarlierRound[]
  ordered: ReviewEvidence[]
}

// Pair images in attachment order within a criterion. Evidence has no stable
// filename or identifier linking an image to the one it replaced.
function comparisonOrder(current: ReviewEvidence[], earlier: EarlierRound[]) {
  const older = earlier.flatMap(r => r.items)
  const images = older.filter(isImage)
  let index = 0
  const ordered = current.flatMap((item) => {
    const before = isImage(item) ? images[index++] : undefined
    return before ? [item, before] : [item]
  })
  const paired = new Set(images.slice(0, index))
  return [...ordered, ...older.filter(item => !paired.has(item))]
}

// A submission is a run. A resolve can reset the round number, and a human
// request can reuse it. Rank runs by first attachment, letting later entries win ties.
export function evidenceRounds(evidence: Evidence[], requestedAt?: string | null) {
  const started = new Map<string, number>()
  for (const e of evidence) {
    const at = Date.parse(e.createdAt)
    const known = started.get(e.runId)
    if (known === undefined || at < known) started.set(e.runId, at)
  }
  const runs = [...started.keys()].sort((a, b) => started.get(a)! - started.get(b)!).reverse()
  const rank = new Map(runs.map((id, i) => [id, i]))
  const groups = new Map<string | null, EvidenceGroupRounds>()
  for (const [key, items] of Map.groupBy(evidence, e => e.criterionId)) {
    const submissions = [...Map.groupBy(items, e => e.runId).values()]
      .sort((a, b) => rank.get(a[0]!.runId)! - rank.get(b[0]!.runId)!)
    const current = submissions[0]!.map((item): ReviewEvidence => {
      const at = requestedAt ?? item.changesRequestedAt
      if (!at) return item
      return { ...item, state: Date.parse(item.createdAt) > Date.parse(at) ? 'new' : 'before-request' }
    })
    // Keep consecutive attempts in the same round together, without mixing
    // in another round of the same number after a reset.
    const earlier: EarlierRound[] = []
    for (const run of submissions.slice(1)) {
      const round = run[0]!.round
      if (earlier.at(-1)?.round !== round) earlier.push({ round, items: [] })
      for (const item of run) earlier.at(-1)!.items.push({ ...item, state: 'outdated' })
    }
    groups.set(key, { current, earlier, ordered: comparisonOrder(current, earlier) })
  }
  const empty: EvidenceGroupRounds = { current: [], earlier: [], ordered: [] }
  return {
    group: (key: string | null) => groups.get(key) ?? empty,
    ordered: runs.length <= 1 && !requestedAt && !evidence.some(e => e.changesRequestedAt)
      ? evidence as ReviewEvidence[]
      : [...groups.values()]
          .sort((a, b) => Number(b.current[0]?.state === 'new') - Number(a.current[0]?.state === 'new'))
          .flatMap(group => group.ordered)
  }
}
