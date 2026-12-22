import { describe, expect, it } from 'vitest'
import type { DesignSession, DesignTurn } from '@corral/contracts'
import { BUILD_POLL_MS, sessionInterval, sessionsInterval } from '#layers/design/app/queries/design'
import { canStop, composerDisabled, failedLatest, previewTurnId, turnBuild, turnGroups } from './session'

const turn = (id: string, number: number, status: DesignTurn['status'], build: DesignTurn['build']): DesignTurn => ({
  id, number, status, commit: `${id}c0ffee`, steps: 1, startedAt: '2026-01-01T00:00:00Z', endedAt: null, build,
  touched: [{ componentId: 'button', storyId: 'primary', change: 'changed' }]
})
const built = { status: 'succeeded' as const, seconds: 30, error: null, log: null }
const failed = { status: 'failed' as const, seconds: 5, error: 'exit 1', log: 'boom' }
const preview = (turnId: string, number: number) => ({ turnId, turn: number, commit: 'abc1234', builtAt: '2026-01-01T00:00:00Z' })

describe('the session composer', () => {
  it('takes a reply only while the session is idle', () => {
    expect(composerDisabled({ status: 'idle' })).toBe(false)
    for (const status of ['queued', 'running', 'rebuilding'] as const) expect(composerDisabled({ status })).toBe(true)
  })

  it('offers Stop while the designer works, not while the preview rebuilds', () => {
    expect(canStop({ status: 'running' })).toBe(true)
    expect(canStop({ status: 'queued' })).toBe(true)
    expect(canStop({ status: 'rebuilding' })).toBe(false)
    expect(canStop({ status: 'idle' })).toBe(false)
  })
})

describe('which turn is in the preview', () => {
  it('is the turn whose bundle the preview serves, not simply the latest', () => {
    const session = { preview: preview('t1', 1) }
    expect(previewTurnId(session)).toBe('t1')
    expect(turnBuild(turn('t1', 1, 'built', built), session)).toMatchObject({ kind: 'built', inPreview: true, stories: 1 })
    expect(turnBuild(turn('t2', 2, 'build_failed', failed), session)).toMatchObject({ kind: 'failed', showing: 1, log: 'boom' })
  })

  it('moves to a newer turn once it builds', () => {
    const session = { preview: preview('t2', 2) }
    expect(turnBuild(turn('t1', 1, 'built', built), session)).toMatchObject({ inPreview: false })
    expect(turnBuild(turn('t2', 2, 'built', built), session)).toMatchObject({ inPreview: true })
  })

  it('is no turn before anything builds', () => {
    expect(previewTurnId({ preview: null })).toBeNull()
    expect(turnBuild(turn('t1', 1, 'build_failed', failed), { preview: null })).toMatchObject({ kind: 'failed', showing: null })
  })

  it('shows a rebuilding turn as rebuilding, and a running one with nothing yet', () => {
    expect(turnBuild(turn('t1', 1, 'rebuilding', null), { preview: null })).toMatchObject({ kind: 'rebuilding', commit: 't1c0ffee' })
    expect(turnBuild(turn('t1', 1, 'running', null), { preview: null })).toBeNull()
  })
})

describe('the conversation', () => {
  it('warns above the preview only when the newest turn failed to build', () => {
    expect(failedLatest({ turns: [turn('t1', 1, 'build_failed', failed), turn('t2', 2, 'built', built)] })).toBeNull()
    expect(failedLatest({ turns: [turn('t1', 1, 'built', built), turn('t2', 2, 'build_failed', failed)] })?.id).toBe('t2')
  })

  it('groups messages by turn, the designer as the agent without a Reins run', () => {
    const message = (id: string, role: 'human' | 'designer', turnId: string) => ({ id, sessionId: 's', role, kind: 'message' as const, text: id, turnId, createdAt: '2026-01-01T00:00:00Z' })
    const session: Pick<DesignSession, 'messages' | 'turns' | 'live'> = {
      turns: [turn('t1', 1, 'built', built), turn('t2', 2, 'running', null)],
      messages: [message('a', 'human', 't1'), message('b', 'designer', 't1'), message('c', 'human', 't2')],
      live: [{ type: 'message', text: 'still going' }]
    }
    const groups = turnGroups(session)
    expect(groups.map(g => [g.turn?.id, g.messages.map(m => m.id)])).toEqual([['t1', ['a', 'b']], ['t2', ['c']]])
    expect(groups[0]!.messages[1]).toMatchObject({ role: 'pm', runId: null })
  })

  it('shows what the designer last said while its preview rebuilds, before the reply is stored', () => {
    const message = (id: string, turnId: string) => ({ id, sessionId: 's', role: 'human' as const, kind: 'message' as const, text: id, turnId, createdAt: '2026-01-01T00:00:00Z' })
    const live = [{ type: 'message' as const, text: 'first' }, { type: 'message' as const, text: 'Thinned the edge' }]
    const rebuilding = turnGroups({ turns: [turn('t1', 1, 'rebuilding', null)], messages: [message('a', 't1')], live })
    expect(rebuilding[0]!.messages.map(m => [m.role, m.text])).toEqual([['human', 'a'], ['pm', 'Thinned the edge']])
    const running = turnGroups({ turns: [turn('t1', 1, 'running', null)], messages: [message('a', 't1')], live })
    expect(running[0]!.messages).toHaveLength(1)
  })
})

describe('polling a session', () => {
  it('polls only while a turn is queued, running or rebuilding', () => {
    expect(sessionInterval(undefined)).toBe(false)
    for (const status of ['queued', 'running', 'rebuilding'] as const) {
      expect(sessionInterval({ status } as DesignSession)).toBe(BUILD_POLL_MS)
      expect(sessionsInterval([{ status: 'idle' }, { status }] as DesignSession[])).toBe(BUILD_POLL_MS)
    }
    expect(sessionInterval({ status: 'idle' } as DesignSession)).toBe(false)
    expect(sessionsInterval([{ status: 'idle' }] as DesignSession[])).toBe(false)
  })
})
