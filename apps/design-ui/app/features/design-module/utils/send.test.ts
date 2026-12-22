import { describe, expect, it } from 'vitest'
import type { DesignSession, DesignTurn } from '@corral/contracts'
import { coverage, sendBlocked, sendLabel } from './send'

const turn = (number: number, status: DesignTurn['status'], build: DesignTurn['build'] = null): DesignTurn => ({
  id: `t${number}`, number, status, commit: 'abc1234', steps: 1, startedAt: '2026-01-01T00:00:00Z', endedAt: null, build, touched: []
})
const built = (n: number) => turn(n, 'built', { status: 'succeeded', seconds: 10, error: null, log: null })
const story = (componentId: string, storyId: string, change: 'added' | 'changed') =>
  ({ componentId, storyId, componentTitle: componentId.toUpperCase(), change, story: { id: storyId, title: storyId, path: `${componentId}/${storyId}.html`, props: {} } })
const session = (over: Partial<DesignSession>): Pick<DesignSession, 'status' | 'turns' | 'preview' | 'stories'> => ({
  status: 'idle', turns: [built(1)], preview: { turnId: 't1', turn: 1, commit: 'abc1234', builtAt: '2026-01-01T00:00:00Z' },
  stories: [story('button', 'loading', 'added')], ...over
})

describe('the Send to Factory button', () => {
  it('sends the first version, then offers the next', () => {
    expect(sendLabel({ latestVersion: null })).toBe('Send to Factory')
    expect(sendLabel({ latestVersion: { id: 'v', number: 1, sentAt: '', planSessionId: 's' } })).toContain('v2')
    expect(sendLabel({ latestVersion: { id: 'v', number: 3, sentAt: '', planSessionId: 's' } })).toContain('v4')
  })
})

describe('what blocks a send', () => {
  it('lets a session with a built preview send', () => {
    expect(sendBlocked(session({}))).toBeNull()
  })
  it('waits for a turn that is queued or running', () => {
    expect(sendBlocked(session({ status: 'running', turns: [built(1), turn(2, 'running')] }))).toBe('turn_running')
    expect(sendBlocked(session({ status: 'queued', turns: [built(1), turn(2, 'queued')] }))).toBe('turn_running')
  })
  it('waits for the preview to rebuild', () => {
    expect(sendBlocked(session({ status: 'rebuilding', turns: [built(1), turn(2, 'rebuilding', { status: 'building', seconds: null, error: null, log: null })] }))).toBe('preview_rebuilding')
  })
  it('needs a preview', () => {
    expect(sendBlocked(session({ turns: [], preview: null }))).toBe('no_preview')
  })
  it('refuses while the newest finished build failed, but not once a later turn builds', () => {
    const failed = turn(2, 'build_failed', { status: 'failed', seconds: 5, error: 'exit 1', log: null })
    expect(sendBlocked(session({ turns: [built(1), failed] }))).toBe('build_failed')
    expect(sendBlocked(session({ turns: [built(1), failed, built(3)] }))).toBeNull()
    // A stopped turn built nothing and leaves the earlier preview
    expect(sendBlocked(session({ turns: [built(1), turn(2, 'failed')] }))).toBeNull()
  })
  it('has nothing to send when no story changed', () => {
    expect(sendBlocked(session({ stories: [] }))).toBe('nothing_changed')
  })
})

describe('what a version covers', () => {
  it('groups the touched stories by component, keeping each change', () => {
    const covers = coverage({ stories: [story('button', 'loading', 'added'), story('alert', 'compact', 'added'), story('button', 'primary', 'changed')] })
    expect(covers.map(c => c.componentId)).toEqual(['button', 'alert'])
    expect(covers[0]!.stories).toEqual([{ id: 'loading', title: 'loading', change: 'added' }, { id: 'primary', title: 'primary', change: 'changed' }])
  })
})
