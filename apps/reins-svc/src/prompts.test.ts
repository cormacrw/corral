import { HUMAN_DECISIONS_NOTE } from '@corral/core'
import { describe, expect, it } from 'vitest'
import { cleanSessionTitle, isGrillRequest, pmFallbackPrompt, pmPrompt, questionText, type PmHistoryMessage } from './prompts.ts'

// These tests check what a prompt is built from: the data it carries, and which
// conditional sections it has. The wording itself is left free to change.

const guidance = pmPrompt({ text: '', attachedTask: null, projectName: null, prefix: null, fresh: false })
const turn = { text: 'hi', attachedTask: null, projectName: 'Test app', prefix: 'TA' }

describe('pmPrompt', () => {
  it('adds only the role guidance to a resumed session, and the project on a fresh one', () => {
    expect(pmPrompt({ ...turn, fresh: false })).toBe(`${guidance}hi`)
    const fresh = pmPrompt({ ...turn, fresh: true })
    expect(fresh).toContain('"Test app"')
    expect(pmPrompt({ ...turn, projectName: null, prefix: null, fresh: true })).not.toContain('Test app')
  })

  it.each([
    { projectName: 'Test app', prefix: 'TA' },
    { projectName: 'Another project', prefix: 'OTHER' }
  ])('names $projectName and its task prefix on a fresh session', (project) => {
    const intro = pmPrompt({ ...turn, ...project, fresh: true })
    expect(intro).toContain(project.projectName)
    expect(intro).toContain(`${project.prefix}-`)
  })

  it.each([
    ['new project session', pmPrompt({ ...turn, fresh: true })],
    ['resumed project session', pmPrompt({ ...turn, fresh: false })],
    ['new global session', pmPrompt({ ...turn, projectName: null, prefix: null, fresh: true })],
    ['resumed global session', pmPrompt({ ...turn, projectName: null, prefix: null, fresh: false })],
    ['lost session', pmFallbackPrompt({ ...turn, history: [{ role: 'human', kind: 'message', text: 'hi' }] })]
  ])('gives a %s the role guidance and ends with the message', (_name, prompt) => {
    expect(prompt).toContain(guidance)
    expect(prompt.endsWith('hi')).toBe(true)
  })

  it('points at an attached task before the message', () => {
    const prompt = pmPrompt({ ...turn, attachedTask: 'TA-3', fresh: false })
    expect(prompt.startsWith(guidance)).toBe(true)
    expect(prompt).toContain('TA-3')
    expect(prompt).toContain('get_task')
    expect(prompt.endsWith('hi')).toBe(true)
  })

  // People see tasks and subtasks; literal branch names keep their identifiers
  it.each([
    { fresh: true, projectName: 'Test app', prefix: 'TA' },
    { fresh: true, projectName: null, prefix: null },
    { fresh: false, projectName: 'Test app', prefix: 'TA' }
  ])('keeps "delivery" out of the PM prompt: %o', (turn) => {
    const prompt = pmPrompt({ text: 'Hello', attachedTask: null, ...turn })
    expect(prompt.replaceAll('corral/delivery-', '')).not.toMatch(/\bdeliveries?\b|update_delivery/i)
  })
})

describe('pmPrompt grilling', () => {
  it('recognises a request to be grilled', () => {
    for (const text of ['grill me on CSV export', 'Grill me', '/grill-me', 'Can you grill-me about this?', '/grill-me CSV export']) {
      expect(isGrillRequest(text), text).toBe(true)
    }
    for (const text of ['hi', 'plan CSV export', 'add a grill to the menu', 'grilled cheese', 'grillme.com']) {
      expect(isGrillRequest(text), text).toBe(false)
    }
  })

  it('adds the grill-me instructions only when asked', () => {
    const text = 'grill me on CSV export'
    const prompt = pmPrompt({ ...turn, text, fresh: false })
    expect(prompt.startsWith(guidance)).toBe(true)
    expect(prompt.endsWith(text)).toBe(true)
    expect(prompt.length).toBeGreaterThan(guidance.length + text.length)
    expect(prompt).toContain('grill-me')
    expect(pmPrompt({ ...turn, fresh: true })).not.toContain('grill')
  })

  it('keeps the fresh intro first, then the grill instructions, then the attached task and message', () => {
    const prompt = pmPrompt({ ...turn, text: '/grill-me', attachedTask: 'TA-3', fresh: true })
    expect(prompt.startsWith(pmPrompt({ ...turn, fresh: true }).replace(/hi$/, ''))).toBe(true)
    expect(prompt.lastIndexOf('grill-me skill')).toBeLessThan(prompt.indexOf('TA-3'))
    expect(prompt.endsWith('/grill-me')).toBe(true)
  })

  it('stays runtime-neutral', () => {
    expect(pmPrompt({ ...turn, text: 'grill me', fresh: false })).not.toMatch(/Skill tool|Claude|Codex/)
  })

  it('keeps grilling when a lost session is rebuilt mid-interview', () => {
    const history = [{ role: 'human', kind: 'message', text: 'grill me on exports' }, { role: 'pm', kind: 'question', text: 'Which format?' }, { role: 'human', kind: 'message', text: '1' }] satisfies PmHistoryMessage[]
    expect(pmFallbackPrompt({ ...turn, text: '1', history })).toContain('grill-me')
    expect(pmFallbackPrompt({ ...turn, history: [{ role: 'human', kind: 'message', text: 'hi' }] })).not.toContain('grill')
  })
})

describe('pmPrompt attachments', () => {
  const a = '11111111-1111-4111-8111-111111111111'
  const b = '22222222-2222-4222-8222-222222222222'
  const count = (text: string, part: string) => text.split(part).length - 1

  it('lists every attached image before the message', () => {
    const text = `Build this ![login](attachment:${a}) and attachment:${b}`
    const prompt = pmPrompt({ ...turn, text, fresh: false })
    const note = prompt.slice(guidance.length, -text.length)
    expect(note).toContain(a)
    expect(note).toContain(b)
    expect(note).toContain('get_attachment')
    expect(prompt.endsWith(text)).toBe(true)
  })

  it('names a repeated image once, after the attached task', () => {
    const text = `![x](attachment:${a}) again ![x](attachment:${a})`
    const prompt = pmPrompt({ ...turn, attachedTask: 'TA-3', text, fresh: false })
    const note = prompt.slice(guidance.length, -text.length)
    expect(count(note, a)).toBe(1)
    expect(note.indexOf('TA-3')).toBeLessThan(note.indexOf(a))
  })

  it('leaves a message without attachments unchanged', () => {
    expect(pmPrompt({ ...turn, text: 'see https://example.com/a.png', fresh: false })).toBe(`${guidance}see https://example.com/a.png`)
  })
})

describe('pmFallbackPrompt', () => {
  it('reuses the fresh intro and carries the earlier conversation', () => {
    const prompt = pmFallbackPrompt({ ...turn, history: [{ role: 'human', kind: 'message', text: 'earlier' }, { role: 'human', kind: 'message', text: 'hi' }] })
    expect(prompt.startsWith(pmPrompt({ ...turn, fresh: true }))).toBe(true)
    expect(prompt).toContain('earlier')
  })
})

describe('questionText', () => {
  it('leaves a plain question as it is', () => {
    expect(questionText({ text: 'Who uses exports?', recommendation: null, options: null })).toBe('Who uses exports?')
  })

  it('numbers the options and adds the recommendation', () => {
    const text = questionText({ text: 'Which format?', recommendation: 'CSV', options: ['CSV', 'Excel'] })
    expect(text.startsWith('Which format?')).toBe(true)
    expect(text).toMatch(/1\. CSV\n2\. Excel/)
    expect(text).not.toBe(questionText({ text: 'Which format?', recommendation: null, options: ['CSV', 'Excel'] }))
  })
})

describe('human decisions contract (D11)', () => {
  it('is in the PM prompt', () => {
    expect(pmPrompt({ ...turn, fresh: true })).toContain(HUMAN_DECISIONS_NOTE)
  })
})

describe('cleanSessionTitle', () => {
  it('keeps the first line, without quotes, labels or end punctuation', () => {
    expect(cleanSessionTitle('  "Login page plan."  \nExtra')).toBe('Login page plan')
    expect(cleanSessionTitle('**Title:** Dark mode')).toBe('Dark mode')
    expect(cleanSessionTitle('# `Search` revamp!')).toBe('Search revamp')
    expect(cleanSessionTitle('‘User’s settings page’')).toBe('User’s settings page')
  })

  it('allows at most 6 words and 60 characters', () => {
    expect(cleanSessionTitle('One two three four five six seven')).toBe('One two three four five six')
    const long = cleanSessionTitle('Internationalisation localisation accessibility observability maintainability')!
    expect(long.length).toBeLessThanOrEqual(60)
    expect(long).toBe('Internationalisation localisation accessibility')
    expect(cleanSessionTitle('x'.repeat(80))).toHaveLength(60)
  })

  it('gives null for an empty answer', () => {
    expect(cleanSessionTitle(' \n "" ')).toBeNull()
  })
})
