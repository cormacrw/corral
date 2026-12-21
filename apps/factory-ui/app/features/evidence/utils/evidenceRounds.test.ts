import type { Evidence } from '@corral/contracts'
import { describe, expect, it } from 'vitest'
import { evidenceRounds } from '#layers/factory/app/features/evidence/utils/evidenceRounds'

const at = (minute: number) => new Date(Date.UTC(2026, 10, 1, 12, minute)).toISOString()
const item = (id: string, criterionId: string | null, runId: string, round: number, minute: number): Evidence =>
  ({ id, taskId: 't', criterionId, runId, round, note: id, createdAt: at(minute), kind: 'note', fileName: null, contentType: null, size: 0, url: null })
const ids = (items: Evidence[]) => items.map(e => e.id)

describe('evidenceRounds', () => {
  it('shows the latest run per criterion and keeps older items by round, newest first', () => {
    const rounds = evidenceRounds([
      item('a1', 'a', 'r1', 0, 0), item('b1', 'b', 'r1', 0, 1), item('t1', null, 'r1', 0, 2),
      item('a2', 'a', 'r2', 1, 10), item('t2', null, 'r2', 1, 11),
      item('a3', 'a', 'r3', 2, 20)
    ], at(15))
    expect(rounds.group('a').current[0]?.state).toBe('new')
    expect(ids(rounds.group('a').current)).toEqual(['a3'])
    expect(rounds.group('a').earlier.map(r => [r.round, ids(r.items)])).toEqual([[1, ['a2']], [0, ['a1']]])
    // The latest run attached nothing here: round 1's stays, marked as such
    expect(rounds.group('b').current[0]?.state).toBe('before-request')
    expect(ids(rounds.group('b').current)).toEqual(['b1'])
    expect(rounds.group(null).ordered.map(e => e.state)).toEqual(['before-request', 'outdated'])
  })

  it('lists current screenshots first within and across criteria', () => {
    const rounds = evidenceRounds([
      item('a1', 'a', 'r1', 0, 0), item('a2', 'a', 'r1', 0, 1), item('b1', 'b', 'r1', 0, 2),
      item('a3', 'a', 'r2', 1, 10), item('a4', 'a', 'r2', 1, 11), item('b2', 'b', 'r2', 1, 12)
    ].map(e => ({ ...e, kind: 'screenshot' as const, fileName: e.id, url: '/' + e.id, contentType: 'image/png' })))
    expect(ids(rounds.group('a').ordered)).toEqual(['a3', 'a4', 'a1', 'a2'])
    expect(ids(rounds.ordered)).toEqual(['a3', 'a4', 'b2', 'a1', 'a2', 'b1'])
  })

  it('treats two runs in one round as separate submissions', () => {
    const evidence = [item('old', 'a', 'r1', 1, 0), item('new', 'a', 'r2', 1, 5)]
    const group = evidenceRounds(evidence).group('a')
    expect(ids(group.current)).toEqual(['new'])
    expect(group.earlier.map(r => [r.round, ids(r.items)])).toEqual([[1, ['old']]])
    expect(group.ordered.map(e => e.state)).toEqual([undefined, 'outdated'])
  })

  it('orders runs by when they attached, not by the order given', () => {
    const group = evidenceRounds([item('new', 'a', 'r2', 1, 9), item('old', 'a', 'r1', 0, 1)]).group('a')
    expect(ids(group.current)).toEqual(['new'])
  })

  it('orders runs across round resets and gives replacement precedence over request time', () => {
    const items = [item('one', 'a', 'r1', 3, 1), item('two', 'a', 'r2', 0, 2), item('three', 'a', 'r3', 1, 3)]
      .map(e => ({ ...e, kind: 'screenshot' as const, fileName: e.id, url: '/' + e.id, contentType: 'image/png', changesRequestedAt: at(0) }))
    const rounds = evidenceRounds(items)
    expect(rounds.ordered.map(e => [e.id, e.state])).toEqual([['three', 'new'], ['two', 'outdated'], ['one', 'outdated']])
  })

  it('keeps carried evidence ahead of outdated evidence and groups same-round retries', () => {
    const rounds = evidenceRounds([
      item('carried', 'b', 'r1', 0, 1), item('old', 'a', 'r1', 0, 1),
      item('retry', 'a', 'r2', 0, 2), item('latest', 'a', 'r3', 0, 3)
    ], at(2))
    expect(ids(rounds.ordered)).toEqual(['latest', 'carried', 'retry', 'old'])
    expect(rounds.group('a').earlier).toHaveLength(1)
  })

  it('leaves a single run as it is', () => {
    const evidence = [item('a', 'a', 'r', 0, 0), item('b', 'b', 'r', 0, 1)]
    const rounds = evidenceRounds(evidence)
    expect(rounds.ordered).toEqual(evidence)
    expect(rounds.group('missing').current).toEqual([])
  })
})
